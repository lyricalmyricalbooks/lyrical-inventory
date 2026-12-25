import { describe, it, expect } from 'vitest';
import { answerHtml, doneHtml, footHtml, oopsHtml } from '../src/agent/views/answer-view.js';
import { escapeHtml as esc } from '../src/lib/html.js';

const draw = (text, over = {}) => {
  const box = document.createElement('div');
  box.innerHTML = answerHtml(text, { esc, now: new Date('2026-12-25T12:00:00'), ...over });
  return box;
};

describe('an answer as a card', () => {
  it('never lets the helper write markup, whatever shape the words are in', () => {
    const bad = '<img src=x onerror=alert(1)>';
    for (const text of [bad, `**${bad}**`, `Hello ${bad}.\n- ${bad}: 3 left\n- **B**: 4 left`, `Which one?\n- ${bad}\n- B`,
      `Do this:\n1. ${bad}\n2. b`, `Side by side:\n| ${bad} | b |\n|---|---|\n| ${bad} | 2 |\n| c | 3 |`]) {
      const box = draw(text, { last: true });
      expect(box.querySelector('img')).toBeNull();
      expect(box.textContent).toContain('onerror');
    }
  });

  it('leaves no word out when it does not know the shape', () => {
    const text = 'A first line about the shop\nand a second one.\n\nThen a longer paragraph that wanders.\n\n- one\n- two';
    const said = draw(text).textContent.replace(/\s+/g, ' ');
    for (const words of ['A first line about the shop', 'and a second one', 'Then a longer paragraph that wanders', 'one', 'two']) expect(said).toContain(words);
  });

  it('offers a choice as buttons only while it is the newest answer', () => {
    const text = 'Which book do you mean?\n- Harbour Lights\n- Meadow Hymns';
    const now = [...draw(text, { last: true }).querySelectorAll('[data-action="intel.retry"]')];
    expect(now.map((b) => b.dataset.question)).toEqual(['Harbour Lights', 'Meadow Hymns']);
    const later = draw(text);
    expect(later.querySelector('button')).toBeNull();
    expect(later.textContent).toContain('Meadow Hymns');
    expect(draw(text, { last: true, busy: true }).querySelector('button').disabled).toBe(true);
  });

  it('puts a cover beside a book, and none on a list that is not of books', () => {
    const text = 'These run low.\n- **Harbour Lights**: 3 left\n- **Night Walks**: 5 left';
    const cover = (t) => (t === 'Harbour Lights' ? '<span class="bn-cover"></span>' : '');
    expect(draw(text, { cover }).querySelectorAll('.bn-cover')).toHaveLength(1);
    expect(draw(text, { cover }).querySelectorAll('.hc-nocover')).toHaveLength(1);
    expect(draw(text).querySelector('.hc-nocover')).toBeNull();
  });
});

describe('under and after an answer', () => {
  it('only asks "Not right?" about an answer that is in the record', () => {
    expect(footHtml({ sources: ['expenses'], at: 3 }, esc)).not.toContain('not-right');
    expect(footHtml({ sources: ['expenses'], at: 3, task: 't1' }, esc)).toContain('data-agent="not-right" data-key="t1"');
  });

  it('says nothing was changed when it could not answer, with the question to ask again', () => {
    const html = oopsHtml({ text: 'I could not answer that — the line dropped.', question: 'How "many"?' }, esc);
    expect(html).toContain('The line dropped.');
    expect(html).toContain('Nothing was changed.');
    expect(html).toContain('data-question="How &quot;many&quot;?"');
  });

  it('folds what was done into one line, its title escaped', () => {
    const html = doneHtml({ id: 'b1', title: '<b>x</b>', tag: 'Done', tone: 'mint', more: '<ul></ul>' }, esc);
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('<summary>What changed</summary>');
  });
});
