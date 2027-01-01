// The parts of the app around the screens, used the way a person uses them:
// day and night mode, Help, What's new, Author view and Web Analytics.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app;
const $ = (id) => document.getElementById(id);

beforeAll(async () => {
  app = await loadApp({
    books: [makeBook({ id: 'bk', title: 'Harbour Lights' })],
    storage: { 'lm-last-seen-version': 'an older version' },
  });
}, 30000);
beforeEach(() => { vi.stubGlobal('fetch', noNetwork); return app.resetBook('bk'); });
// Every test starts with no network; `answers` stands in for a site that replies.
const noNetwork = async () => { throw new TypeError('no network'); };
const answers = (reply) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => reply() })));
afterEach(() => vi.stubGlobal('fetch', noNetwork));

describe('day and night mode', () => {
  const buttons = () => [...document.querySelectorAll('[data-theme-opt]')];
  const chosen = () => buttons().filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.dataset.themeOpt);

  it('the three buttons choose, show and remember the mode', () => {
    buttons().find((b) => b.dataset.themeOpt === 'dark').click();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(chosen()).toEqual(['dark']);
    expect(app.toast()).toBe('Appearance: Dark');
    buttons().find((b) => b.dataset.themeOpt === 'light').click();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(chosen()).toEqual(['light']);
  });

  it('the arrow keys move between them, and the phone button flips what is on screen', () => {
    const light = buttons().find((b) => b.dataset.themeOpt === 'light');
    light.click();
    light.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(chosen()).toEqual(['dark']);
    expect($('more-sheet-theme').textContent).toBe('Day mode');
    app.window.toggleTheme();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect($('more-sheet-theme').textContent).toBe('Night mode');
  });
});

describe('Author view', () => {
  it('previews one book as its author, is remembered for this tab, and goes back', () => {
    app.window.switchBook('bk');
    app.window.toggleCurrentBookView();
    expect(app.main.isAuthor()).toBe(true);
    expect(app.main.isPublisherSession()).toBe(true);
    expect($('role-toggle-btn').textContent).toBe('Publisher view');
    expect($('author-watermark').textContent).toBe('Harbour Lights · Author view preview');
    expect(JSON.parse(sessionStorage.getItem('lm-author-view-overrides'))).toEqual({ bk: true });
    app.window.toggleCurrentBookView();
    expect(app.main.isAuthor()).toBe(false);
    expect($('role-toggle-btn').textContent).toBe('Author view');
  });
});

describe('Help', () => {
  const shown = () => [...document.querySelectorAll('#tab-help .help-q')].filter((q) => !q.hidden && !q.closest('.help-sec').hidden);

  it('opens on the publisher guide, searches it, and says so when nothing matches', () => {
    app.window.switchTab('help');
    expect(document.querySelector('#tab-help .help-page').dataset.audience).toBe('publisher');
    const all = shown().length;
    expect($('help-count').textContent).toBe(`${all} questions`);
    app.window.filterHelp('zzzz');
    expect(shown()).toHaveLength(0);
    expect($('help-empty').hidden).toBe(false);
    app.window.filterHelp('fair');
    expect(shown().length).toBeGreaterThan(0);
    expect(shown().length).toBeLessThan(all);
    expect(shown().every((q) => q.open)).toBe(true);
    app.window.filterHelp('');
    expect(shown()).toHaveLength(all);
  });

  it('opens and closes every answer, and its buttons go to the page they name', () => {
    app.window.switchTab('help');
    app.window.filterHelp('');
    app.window.toggleAllHelp();
    expect(shown().every((q) => q.open)).toBe(true);
    expect($('help-toggle-all').textContent).toBe('Close all');
    app.window.toggleAllHelp();
    expect(shown().some((q) => q.open)).toBe(false);
    const go = shown().map((q) => q.querySelector('.help-go-row:not([hidden]) [data-go="customers"]')).find(Boolean)
      || document.querySelector('#tab-help .help-go-row:not([hidden]) [data-go]');
    go.click();
    expect($(`tab-${go.dataset.go}`)?.classList.contains('active') || $('tab-select-book').classList.contains('active') || $('tab-all-overview').classList.contains('active')).toBe(true);
  });
});

describe('What’s new', () => {
  it('shows the badge until it is opened, then lists the changes under each day', async () => {
    expect($('pub-update-badge').classList.contains('is-visible')).toBe(true);
    const commit = (sha, message) => ({ sha: sha.padEnd(40, '0'), commit: { message, author: { date: '2026-12-30T15:00:00Z' } } });
    answers(() => [
      commit('abc', 'Fix totals\n\nFor you: Totals add up <again>.\nTry it: Open Today.'),
      commit('def', 'Add notes\n\nFor you: You can keep notes.'),
    ]);
    await app.window.showWhatsNew();
    const list = $('whats-new-list');
    expect(list.querySelectorAll('.wn-item')).toHaveLength(2);
    expect(list.querySelectorAll('.wn-day')).toHaveLength(1);
    expect(list.textContent).toContain('Totals add up <again>.');
    expect(list.querySelector('.wn-tech').href).toMatch(/commit\/abc0+$/);
    expect($('pub-update-badge').classList.contains('is-visible')).toBe(false);
  });

  it('says so when the list can’t be fetched, and is not for authors', async () => {
    await app.window.showWhatsNew();
    expect($('whats-new-list').textContent).toContain("Couldn't load the list of changes.");
    app.window.switchBook('bk');
    app.window.toggleCurrentBookView();
    $('whats-new-list').textContent = 'untouched';
    await app.window.showWhatsNew();
    expect($('whats-new-list').textContent).toBe('untouched');
    app.window.toggleCurrentBookView();
  });
});

describe('Web Analytics', () => {
  it('connects a shared page, shows its five figures against the day before, and disconnects', async () => {
    const replies = [
      { websiteId: 'w1', token: 't1' },
      { visitors: { value: 30 }, visits: 40, pageviews: 90, bounces: 10, totaltime: 4800 },
      { visitors: { value: 20 }, visits: 40, pageviews: 90, bounces: 20, totaltime: 2400 },
    ];
    answers(() => replies.shift());
    $('webanalytics-url-input').value = 'https://umami.example/share/abc/shop';
    await app.window.saveAnalyticsUrl();
    await app.settle();
    const figure = (name) => [$(`umami-kpi-${name}`).textContent, $(`umami-change-${name}`).textContent, $(`umami-change-${name}`).className.split(' ').pop()];
    expect(figure('visitors')).toEqual(['30', '↑ 50%', 'up']);
    expect(figure('visits')).toEqual(['40', '0%', 'neutral']);
    expect(figure('bounces')).toEqual(['25%', '↓ 50%', 'up']);
    expect(figure('duration')).toEqual(['2m', '↑ 100%', 'up']);
    expect($('webanalytics-status-badge').textContent).toBe('Connected');
    await app.window.disconnectAnalytics();
    expect(localStorage.getItem('lm-analytics-url')).toBeNull();
    expect($('webanalytics-status-badge').textContent).toBe('Not Connected');
  });
});
