import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHarness, appSource } from './helpers/extract-decl.js';
import { escapeHtml } from '../src/lib/html.js';
import { PUBLISHER_ONLY_TABS } from '../src/lib/help-guide.js';
import { claudeOn, withClaude } from '../src/lib/claude-chat.js';
import { lockedBankPeriodFor } from '../src/lib/bank-reconcile.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_HTML = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

// ── What the model writes is untrusted text ─────────────────────────────────

describe('rendering an answer', () => {
  const intelText = buildHarness({ names: ['intelText'], deps: { escapeHtml }, returns: 'intelText' });

  it('cannot be talked into emitting markup', () => {
    const out = intelText('<script>steal()</script>');
    expect(out).not.toContain('<script');
    expect(out).toContain('&lt;script&gt;');
  });

  it('does not restore styled tags the way the email editor does', () => {
    // parseMarkdownToHtml() in opencall.js deliberately un-escapes <span style> and
    // <mark style> from its input. That is right for the Open Call template
    // editor, where the publisher wrote the text, and wrong here, where a
    // remote service did. Reusing it would be the bug this test exists to stop.
    const out = intelText('<span style="position:fixed">x</span><mark style="x">y</mark>');
    expect(out).not.toContain('<span');
    expect(out).not.toContain('<mark');
  });

  it('keeps an image payload inert', () => {
    expect(intelText('<img src=x onerror=alert(1)>')).not.toContain('<img');
  });

  it('still renders the light formatting it wrote itself', () => {
    expect(intelText('**$120** at the *fair*')).toBe('<strong>$120</strong> at the <em>fair</em>');
    expect(intelText('one\ntwo')).toBe('one<br>two');
  });

  it('handles nothing at all without printing "undefined"', () => {
    expect(intelText(null)).toBe('');
    expect(intelText(undefined)).toBe('');
  });
});

describe('saying what an answer was worked out from', () => {
  const TOOL_LABELS = {
    queryLedger: 'the money ledger', querySales: 'sales history',
    queryExpenses: 'expenses', queryEvents: 'fairs and trips',
    queryCatalog: 'the catalogue and stock', findAnomalies: 'record checks',
    proposeCorrection: 'a suggested fix',
  };
  const toolTrace = buildHarness({ names: ['toolTrace'], deps: { escapeHtml, TOOL_LABELS }, returns: 'toolTrace' });

  it('names the sources in the publisher own words, not tool names', () => {
    const out = toolTrace(['queryEvents', 'queryExpenses']);
    expect(out).toContain('fairs and trips');
    expect(out).toContain('expenses');
    expect(out).not.toContain('queryEvents');
  });

  it('does not repeat a source that was consulted twice', () => {
    expect(toolTrace(['querySales', 'querySales']).match(/sales history/g)).toHaveLength(1);
  });

  it('says nothing when nothing was looked up', () => {
    expect(toolTrace([])).toBe('');
  });
});

// ── The approve-or-dismiss card ─────────────────────────────────────────────

describe('a staged batch on screen', () => {
  const intelBatchHtml = buildHarness({
    names: ['intelBatchHtml'], deps: { escapeHtml }, returns: 'intelBatchHtml',
  });
  const batch = (over = {}) => ({
    id: 'b1', summary: 'Add ISBNs to two books', status: 'open', skipped: [],
    rejected: [], warnings: [], moneyEditCount: 0,
    items: [
      { ref: 'e1', target: 'book', id: 'hound', record: 'The Hound', fieldLabel: 'ISBN',
        risk: 'descriptive', beforeText: '—', afterText: '978-0-306-40615-7', reason: 'from the printer' },
      { ref: 'e2', target: 'book', id: 'altrove', record: 'Un Fantastico Altrove', fieldLabel: 'List price',
        risk: 'money', beforeText: '40', afterText: '45' },
    ],
    ...over,
  });

  it('shows every row with what it is now and what it becomes', () => {
    const html = intelBatchHtml(batch());
    expect(html).toContain('The Hound');
    expect(html).toContain('978-0-306-40615-7');
    expect(html).toContain('Un Fantastico Altrove');
    expect(html).toContain('2 changes need your OK');
  });

  it('lets a single row be unticked without losing the rest', () => {
    const html = intelBatchHtml(batch());
    expect(html).toContain('data-action="intel.toggle" data-batch="b1" data-ref="e1"');
    const one = intelBatchHtml(batch({ skipped: ['e1'] }));
    expect(one).toContain('1 change needs your OK');
    expect(one).toContain('Make this change');
  });

  it('cannot be approved once every row is unticked', () => {
    expect(intelBatchHtml(batch({ skipped: ['e1', 'e2'] }))).toContain('disabled');
  });

  it('calls out the changes that move money', () => {
    const html = intelBatchHtml(batch());
    expect(html).toMatch(/affects money/i);
    expect(html).toContain('intel-money-flag');
  });

  it('surfaces a warning the tool raised rather than burying it', () => {
    const html = intelBatchHtml(batch({ warnings: ['Shares would add up to 110%, not 100%.'] }));
    expect(html).toContain('110%');
  });

  it('shows what could not be prepared, and why', () => {
    const html = intelBatchHtml(batch({ rejected: [{ at: 'change 3', reason: 'its check digit does not match' }] }));
    expect(html).toContain('1 could not be prepared');
    expect(html).toContain('check digit');
  });

  it('stops offering the buttons once it is settled', () => {
    for (const status of ['applied', 'dismissed']) {
      const html = intelBatchHtml(batch({ status }));
      expect(html).not.toContain('data-action="intel.apply"');
      expect(html).not.toContain('data-action="intel.toggle"');
    }
  });

  it('escapes anything that came back from the model', () => {
    const html = intelBatchHtml(batch({
      summary: '<img src=x onerror=1>',
      items: [{ ref: 'e1', target: 'book', id: 'h', record: '<script>bad()</script>', fieldLabel: 'ISBN',
        risk: 'descriptive', beforeText: '—', afterText: '<b>x</b>' }],
    }));
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<b>x</b>');
  });

  it('carries ids the model wrote as text, never as code a quote could break out of', () => {
    // Inside onclick="toggleIntelEdit('…','…')", escaping for HTML did not
    // help: the browser decodes &#39; back to a quote before running the JS.
    const ref = "e1');alert(document.cookie);('";
    const html = intelBatchHtml(batch({
      items: [{ ref, target: 'book', id: 'h', record: 'Book', fieldLabel: 'ISBN', risk: 'descriptive', beforeText: '—', afterText: 'x' }],
    }));
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    const box = document.createElement('div');
    box.innerHTML = html;
    expect(box.querySelector('[data-action="intel.toggle"]').dataset.ref).toBe(ref);
  });

  it('sets values in tabular figures so a column of them lines up', () => {
    expect(intelBatchHtml(batch())).toContain('intel-fig');
    expect(fs.readFileSync(path.join(root, 'src/style.css'), 'utf8'))
      .toMatch(/\.intel-fig\s*\{[^}]*tnum/);
  });
});

// ── Why the composer might be unavailable ───────────────────────────────────

describe('when a question cannot be asked', () => {
  const blocker = (TAX_CENTER, onLine = true) => buildHarness({
    // intelBlocker now consults backupProvider(), so it has to come across too.
    names: ['backupProvider', 'intelBlocker'],
    deps: { TAX_CENTER, navigator: { onLine }, claudeOn, vertexOn: () => false, aiOff: () => false },
    returns: 'intelBlocker',
  })();

  it('points at Settings when no key is set', () => {
    expect(blocker({ settings: {} })).toMatch(/Settings/);
  });

  it('explains the offline case without losing the thread', () => {
    const msg = blocker({ settings: { geminiKey: 'k' } }, false);
    expect(msg).toMatch(/offline/i);
    expect(msg).toMatch(/still here/i);
  });

  it('gets out of the way once a key is set and there is a connection', () => {
    expect(blocker({ settings: { geminiKey: 'k' } })).toBe('');
  });
});

// ── Approving a change actually writes, and writes the right way ────────────

describe('approving a batch of changes', () => {
  function harness({ confirm = true, author = false, failSave = null, bankData = null } = {}) {
    const BOOKS = { hound: { title: 'The Hound', isbn: '—', listPrice: 65 }, other: { title: 'Other', isbn: '—' } };
    const TAX_CENTER = {
      businessExpenses: [{ id: 'b1', desc: 'Train', cat: 'travel', amount: 120, currency: 'CAD', baseAmount: 120 }],
      tripBudgets: { 'Toronto Word Fair': 400 },
    };
    const states = {
      hound: { expenses: [{ id: 'e1', desc: 'Table fee', cat: 'Events' }], stores: [{ id: 's1', name: 'Bookshop', rate: 40 }] },
    };
    const mk = (name) => {
      const fn = vi.fn().mockResolvedValue(undefined);
      if (failSave === name) fn.mockRejectedValue(new Error('offline'));
      return fn;
    };
    const deps = {
      INTEL_PROPOSALS: new Map(), BOOKS, TAX_CENTER, states,
      saveCatalogWithDeletions: mk('catalog'),
      saveTaxCenter: mk('taxCenter'),
      saveState: mk('bookState'),
      showToast: vi.fn(),
      currentBankData: () => bankData,
      lockedBankPeriodFor,
      isAuthor: () => author, isPublisherSession: () => !author,
      confirmDialog: vi.fn().mockResolvedValue(confirm),
      expensesRepaidBySettlement: () => new Set(),
      setIntelStatus: vi.fn(), saveIntelThread: vi.fn(), renderIntel: vi.fn(),
      console: { error: vi.fn() },
      window: {},
    };
    const api = buildHarness({
      names: ['saveGroupFor', 'liveRecordFor', 'setKey', 'saveGroups', 'planEditUndo', 'undoAppliedEdits', 'applyIntelProposal', 'toggleIntelEdit'],
      deps,
      returns: '({ apply: applyIntelProposal, toggle: toggleIntelEdit, undo: undoAppliedEdits })',
    });
    return { ...api, ...deps };
  }

  const item = (over = {}) => ({
    ref: 'e1', target: 'book', id: 'hound', bookId: 'hound', record: 'The Hound',
    field: 'isbn', fieldLabel: 'ISBN', risk: 'descriptive',
    beforeText: '—', afterText: '9780306406157', after: '9780306406157', ...over,
  });
  const batch = (items) => ({ id: 'b1', summary: 's', status: 'open', skipped: [], items, rejected: [], warnings: [] });

  it('undoes only what the batch wrote, including a key that did not exist', async () => {
    const h = harness();
    const items = [item(), item({ ref: 'e2', target: 'store', id: 's1', bookId: 'hound', field: 'rate', before: 40, after: 45 }),
      item({ ref: 'e3', field: 'subtitle', after: 'A case' })];
    h.INTEL_PROPOSALS.set('b1', batch(items));
    await h.apply('b1');
    h.BOOKS.hound.title = 'Renamed since';
    expect((await h.undo(items)).length).toBe(3);
    expect(h.BOOKS.hound.isbn).toBe('—');
    expect('subtitle' in h.BOOKS.hound).toBe(false);
    expect(h.states.hound.stores[0].rate).toBe(40);
    expect(h.BOOKS.hound.title).toBe('Renamed since');
  });

  it('refuses to undo over a later edit, and does nothing if the publisher says no', async () => {
    const h = harness();
    const items = [item()];
    h.INTEL_PROPOSALS.set('b1', batch(items));
    await h.apply('b1');
    h.confirmDialog.mockResolvedValueOnce(false);
    expect(await h.undo(items)).toBeNull();
    expect(h.BOOKS.hound.isbn).toBe('9780306406157');
    h.BOOKS.hound.isbn = 'typed by hand';
    await expect(h.undo(items)).rejects.toThrow('has changed since');
    expect(h.BOOKS.hound.isbn).toBe('typed by hand');
  });

  it('keeps the new value when the undo cannot be saved', async () => {
    const h = harness();
    const items = [item()];
    h.INTEL_PROPOSALS.set('b1', batch(items));
    await h.apply('b1');
    h.saveCatalogWithDeletions.mockRejectedValueOnce(new Error('offline'));
    expect(await h.undo(items)).toEqual([]);
    expect(h.BOOKS.hound.isbn).toBe('9780306406157');
  });

  it('stops a stale bulk edit before writing any selected rows', async () => {
    const h = harness();
    h.INTEL_PROPOSALS.set('b1', batch([item({
      field: 'listPrice', before: 60, after: 75, snapshot: ['The Hound', null, null],
    })]));
    await h.apply('b1');
    expect(h.BOOKS.hound.listPrice).toBe(65);
    expect(h.saveCatalogWithDeletions).not.toHaveBeenCalled();
  });

  it('rolls back a refused catalogue save and keeps the proposal open', async () => {
    const h = harness();
    h.saveCatalogWithDeletions.mockResolvedValueOnce(false);
    h.INTEL_PROPOSALS.set('b1', batch([item()]));
    await h.apply('b1');
    expect(h.BOOKS.hound.isbn).toBe('—');
    expect(h.INTEL_PROPOSALS.get('b1').status).toBe('open');
  });

  it('asks first, then writes through the app own save path', async () => {
    const h = harness();
    h.INTEL_PROPOSALS.set('b1', batch([item()]));
    await h.apply('b1');

    expect(h.confirmDialog).toHaveBeenCalled();
    expect(h.BOOKS.hound.isbn).toBe('9780306406157');
    // The catalogue save is what carries the ownership map and the merge.
    expect(h.saveCatalogWithDeletions).toHaveBeenCalledTimes(1);
    expect(h.INTEL_PROPOSALS.get('b1').status).toBe('applied');
  });

  it('saves once per kind of record, not once per change', async () => {
    // Twenty ISBNs is one catalogue write. Doing it twenty times is twenty
    // round trips and twenty chances to half-finish.
    const h = harness();
    h.INTEL_PROPOSALS.set('b1', batch([
      item({ ref: 'e1', id: 'hound' }),
      item({ ref: 'e2', id: 'other', record: 'Other', after: '0306406152' }),
      item({ ref: 'e3', target: 'businessExpense', id: 'b1', field: 'cat', after: 'Travel & Meals' }),
      item({ ref: 'e4', target: 'bookExpense', id: 'e1', bookId: 'hound', field: 'cat', after: 'Events & Exhibitions' }),
      item({ ref: 'e5', target: 'store', id: 's1', bookId: 'hound', field: 'rate', after: 45 }),
    ]));
    await h.apply('b1');

    expect(h.saveCatalogWithDeletions).toHaveBeenCalledTimes(1);
    expect(h.saveTaxCenter).toHaveBeenCalledTimes(1);
    // Both the book expense and the shop live on the same book's state.
    expect(h.saveState).toHaveBeenCalledTimes(1);
    expect(h.saveState).toHaveBeenCalledWith('hound');
    expect(h.states.hound.stores[0].rate).toBe(45);
  });

  it('writes a trip budget onto the map rather than into a record', async () => {
    const h = harness();
    h.INTEL_PROPOSALS.set('b1', batch([
      item({ target: 'tripBudget', id: 'Toronto Word Fair', mapKey: 'Toronto Word Fair', field: null, after: 500 }),
    ]));
    await h.apply('b1');
    expect(h.TAX_CENTER.tripBudgets['Toronto Word Fair']).toBe(500);
    expect(h.saveTaxCenter).toHaveBeenCalledTimes(1);
  });

  it('applies the side effect alongside the change it belongs to', async () => {
    const h = harness();
    h.INTEL_PROPOSALS.set('b1', batch([
      item({ target: 'businessExpense', id: 'b1', field: 'currency', after: 'USD',
        sidePatch: { baseAmount: null, fxMissing: true } }),
    ]));
    await h.apply('b1');
    const e = h.TAX_CENTER.businessExpenses[0];
    expect(e.currency).toBe('USD');
    // A stale Canadian figure would look applied on screen and be wrong in
    // every total, so it is cleared and flagged instead.
    expect(e.baseAmount).toBeNull();
    expect(e.fxMissing).toBe(true);
  });

  it('leaves out a row the publisher unticked', async () => {
    const h = harness();
    h.INTEL_PROPOSALS.set('b1', batch([item({ ref: 'e1' }), item({ ref: 'e2', id: 'other', record: 'Other' })]));
    h.toggle('b1', 'e2');
    await h.apply('b1');

    expect(h.BOOKS.hound.isbn).toBe('9780306406157');
    expect(h.BOOKS.other.isbn).toBe('—');
  });

  it('changes nothing when the publisher says no', async () => {
    const h = harness({ confirm: false });
    h.INTEL_PROPOSALS.set('b1', batch([item()]));
    await h.apply('b1');

    expect(h.BOOKS.hound.isbn).toBe('—');
    expect(h.saveCatalogWithDeletions).not.toHaveBeenCalled();
    expect(h.INTEL_PROPOSALS.get('b1').status).toBe('open');
  });

  it('skips a record that has gone rather than recreating it', async () => {
    // The thread survives a reload, so a staged change can outlive its record.
    const h = harness();
    h.INTEL_PROPOSALS.set('b1', batch([item({ id: 'vanished' })]));
    await h.apply('b1');

    expect(h.saveCatalogWithDeletions).not.toHaveBeenCalled();
    expect(h.showToast).toHaveBeenCalledWith(expect.stringMatching(/no longer there/i), 'warn', expect.any(Number));
  });

  it('reports a failed save instead of claiming it worked', async () => {
    const h = harness({ failSave: 'catalog' });
    h.INTEL_PROPOSALS.set('b1', batch([item()]));
    await h.apply('b1');

    expect(h.showToast).toHaveBeenCalledWith(expect.stringMatching(/could not be saved/i), 'warn', expect.any(Number));
    expect(h.showToast).not.toHaveBeenCalledWith(expect.stringMatching(/saved$/), 'ok', expect.any(Number));
  });

  it('refuses outright in an author session', async () => {
    const h = harness({ author: true });
    h.INTEL_PROPOSALS.set('b1', batch([item()]));
    await h.apply('b1');
    expect(h.confirmDialog).not.toHaveBeenCalled();
    expect(h.BOOKS.hound.isbn).toBe('—');
  });

  it('cannot be applied twice', async () => {
    const h = harness();
    h.INTEL_PROPOSALS.set('b1', { ...batch([item()]), status: 'applied' });
    await h.apply('b1');
    expect(h.confirmDialog).not.toHaveBeenCalled();
  });

  it('blocks editing an expense that falls in a locked bank reconciliation period', async () => {
    const h = harness({
      bankData: {
        reconciliations: {
          r1: { id: 'r1', account: 'TD Chequing', statementDate: '2026-11-30', status: 'locked', clearedIds: [] },
        },
      },
    });
    h.TAX_CENTER.businessExpenses.push({ id: 77, desc: 'Paper', date: '2026-11-15', bankAccount: 'TD Chequing', cat: 'Supplies', amount: 25, currency: 'CAD' });
    h.INTEL_PROPOSALS.set('b1', batch([item({
      target: 'businessExpense', id: 77, bookId: null, record: 'Paper', field: 'cat', fieldLabel: 'Category', before: 'Supplies', after: 'Other', beforeText: 'Supplies', afterText: 'Other',
    })]));
    await h.apply('b1');
    expect(h.saveTaxCenter).not.toHaveBeenCalled();
    expect(h.TAX_CENTER.businessExpenses.find(e => e.id === 77).cat).toBe('Supplies');
    expect(h.showToast).toHaveBeenCalledWith(expect.stringContaining('TD Chequing · 2026-11-30'), 'warn', expect.any(Number));
  });
});

// ── Falling back to the second provider ─────────────────────────────────────

describe('when Google will not answer', () => {
  function harness({ gemini = null, backup = null, geminiKey = 'g', backupKey = 'b', backupModel = 'vendor/m:free', resting = false } = {}) {
    const TAX_CENTER = { settings: { geminiKey, openRouterKey: backupKey, openRouterModel: backupModel } };
    const runIntelTurn = vi.fn(gemini || (async () => ({ text: 'from google', via: undefined, toolCalls: [], proposals: [], history: [] })));
    const runOpenRouterTurn = vi.fn(backup || (async () => ({ text: 'from backup', via: 'openrouter', model: backupModel, toolCalls: [], proposals: [], history: [] })));
    const deps = {
      TAX_CENTER, runIntelTurn, runOpenRouterTurn,
      _geminiResting: () => resting, _geminiNoteSpent: vi.fn(),
      INTEL_HISTORY: [], INTEL_TOOL_SCHEMAS: [],
      intelContext: () => ({}), questionFor: () => ({ systemInstruction: 'sys' }),
      intelAbort: { signal: undefined },
      setIntelStatus: vi.fn(),
      friendlyChatError: (e) => `google: ${e.message}`,
      friendlyOpenRouterError: (e) => `backup: ${e.message}`,
      console: { warn: vi.fn() },
    };
    const ask = buildHarness({
      names: ['backupProvider', 'askWithFallback', 'askOthers', 'askGeminiOrBackup'], deps: { claudeOn, withClaude, runClaudeTurn: vi.fn(), vertexOn: () => false, runVertexTurn: vi.fn(), shortVertexModelLabel: (m) => m, ...deps }, returns: 'askWithFallback',
    });
    return { ask, ...deps };
  }

  it('uses Google when Google works, and does not touch the backup', async () => {
    const h = harness();
    expect((await h.ask('q')).text).toBe('from google');
    expect(h.runOpenRouterTurn).not.toHaveBeenCalled();
  });

  it.each([
    ['the allowance is used up', 'quota exceeded'],
    ['the key was rotated', 'Request had invalid authentication credentials'],
    ['the service is down', 'HTTP 503'],
    ['the project is misconfigured', 'SERVICE_DISABLED'],
  ])('falls back when %s', async (_label, message) => {
    // A backup that only covers an exhausted allowance is a backup that is
    // missing whenever it is actually needed.
    const h = harness({ gemini: async () => { throw new Error(message); } });
    expect((await h.ask('q')).text).toBe('from backup');
    expect(h.runOpenRouterTurn).toHaveBeenCalledTimes(1);
  });

  it('passes the same conversation and tools to whichever answers', async () => {
    const h = harness({ gemini: async () => { throw new Error('down'); } });
    await h.ask('what did I sell?');
    const [geminiArgs] = h.runIntelTurn.mock.calls[0];
    const [backupArgs] = h.runOpenRouterTurn.mock.calls[0];
    expect(backupArgs.userText).toBe(geminiArgs.userText);
    expect(backupArgs.systemInstruction).toBe(geminiArgs.systemInstruction);
    expect(backupArgs.model).toBe('vendor/m:free');
  });

  it('never falls back on a cancel', async () => {
    // The publisher pressed stop. Quietly asking somebody else instead is the
    // opposite of what that means.
    const abort = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const h = harness({ gemini: async () => { throw abort; } });
    await expect(h.ask('q')).rejects.toThrow(/Abort/);
    expect(h.runOpenRouterTurn).not.toHaveBeenCalled();
  });

  it('reports both failures when neither can answer', async () => {
    const h = harness({
      gemini: async () => { throw new Error('quota exceeded'); },
      backup: async () => { throw new Error('out of credits'); },
    });
    await expect(h.ask('q')).rejects.toThrow(/google: quota exceeded.*backup: out of credits/);
  });

  it('re-raises Google own error when no backup is configured', async () => {
    const h = harness({ gemini: async () => { throw new Error('quota exceeded'); }, backupKey: '' });
    await expect(h.ask('q')).rejects.toThrow(/quota exceeded/);
    expect(h.runOpenRouterTurn).not.toHaveBeenCalled();
  });

  it('uses a default model when only the backup key is saved', async () => {
    const h = harness({ gemini: async () => { throw new Error('quota exceeded'); }, backupModel: '' });
    expect((await h.ask('q')).text).toBe('from backup');
    expect(h.runOpenRouterTurn).toHaveBeenCalledWith(expect.objectContaining({ model: 'openrouter/free' }));
  });

  it('goes straight to the backup when there is no Google key at all', async () => {
    const h = harness({ geminiKey: '' });
    expect((await h.ask('q')).text).toBe('from backup');
    expect(h.runIntelTurn).not.toHaveBeenCalled();
  });

  it('says it is switching, rather than looking stuck', async () => {
    const h = harness({ gemini: async () => { throw new Error('down'); } });
    await h.ask('q');
    expect(h.setIntelStatus).toHaveBeenCalledWith(expect.stringMatching(/backup/i));
  });

  it('records a Google failure so other AI tools can skip a spent allowance', async () => {
    const quota = Object.assign(new Error('quota exceeded'), { status: 429 });
    const h = harness({ gemini: async () => { throw quota; } });
    await h.ask('q');
    expect(h._geminiNoteSpent).toHaveBeenCalledWith(quota);
  });

  it('goes straight to the backup while Google’s allowance is known to be spent', async () => {
    // Asking again would only be refused, after seconds of backoff, before the
    // backup got the question anyway.
    const h = harness({ resting: true });
    expect((await h.ask('q')).text).toBe('from backup');
    expect(h.runIntelTurn).not.toHaveBeenCalled();
    expect(h.setIntelStatus).toHaveBeenCalledWith(expect.stringMatching(/used up/i));
  });

  it('still asks Google while resting when there is no backup to go to', async () => {
    const h = harness({ resting: true, backupKey: '' });
    expect((await h.ask('q')).text).toBe('from google');
  });

  it('tags a failure of the skip-ahead backup for the backup wording', async () => {
    const h = harness({ resting: true, backup: async () => { throw new Error('bad key'); } });
    await expect(h.ask('q')).rejects.toMatchObject({ __viaOpenRouter: true });
  });
});

// ── A manual pick is a promise kept ──────────────────────────────────────────

describe('when the publisher picks a model themselves', () => {
  function harness({ gemini = null, backup = null, geminiKey = 'g', backupKey = 'b', backupModel = 'vendor/m:free', resting = false } = {}) {
    const TAX_CENTER = { settings: { geminiKey, openRouterKey: backupKey, openRouterModel: backupModel } };
    const runIntelTurn = vi.fn(gemini || (async () => ({ text: 'from google', via: undefined, toolCalls: [], proposals: [], history: [] })));
    const runOpenRouterTurn = vi.fn(backup || (async () => ({ text: 'from backup', via: 'openrouter', model: backupModel, toolCalls: [], proposals: [], history: [] })));
    const deps = {
      TAX_CENTER, runIntelTurn, runOpenRouterTurn,
      _geminiResting: () => resting, _geminiNoteSpent: vi.fn(),
      INTEL_HISTORY: [], INTEL_TOOL_SCHEMAS: [],
      intelContext: () => ({}), questionFor: () => ({ systemInstruction: 'sys' }),
      intelAbort: { signal: undefined },
      setIntelStatus: vi.fn(),
      friendlyChatError: (e) => `google: ${e.message}`,
      friendlyOpenRouterError: (e) => `backup: ${e.message}`,
      console: { warn: vi.fn() },
    };
    const ask = buildHarness({
      names: ['backupProvider', 'askWithFallback', 'askOthers', 'askGeminiOrBackup'], deps: { claudeOn, withClaude, runClaudeTurn: vi.fn(), vertexOn: () => false, runVertexTurn: vi.fn(), shortVertexModelLabel: (m) => m, ...deps }, returns: 'askWithFallback',
    });
    return { ask, ...deps };
  }

  it('never asks Google when pinned to the backup', async () => {
    const h = harness();
    expect((await h.ask('q', 'backup')).text).toBe('from backup');
    expect(h.runIntelTurn).not.toHaveBeenCalled();
  });

  it('still asks Google when pinned to it, even while its allowance is spent', async () => {
    const h = harness({ resting: true });
    expect((await h.ask('q', 'gemini')).text).toBe('from google');
    expect(h.runOpenRouterTurn).not.toHaveBeenCalled();
  });

  it('fails outright when pinned to Google and Google fails, even with a backup configured', async () => {
    const h = harness({ gemini: async () => { throw new Error('down'); } });
    await expect(h.ask('q', 'gemini')).rejects.toThrow(/down/);
    expect(h.runOpenRouterTurn).not.toHaveBeenCalled();
  });

  it('tags a backup-only failure for the backup-specific error wording', async () => {
    const h = harness({ backup: async () => { throw new Error('bad key'); } });
    await expect(h.ask('q', 'backup')).rejects.toMatchObject({ __viaOpenRouter: true });
  });

  it('never tags a cancel while pinned to the backup', async () => {
    const abort = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const h = harness({ backup: async () => { throw abort; } });
    await expect(h.ask('q', 'backup')).rejects.not.toMatchObject({ __viaOpenRouter: true });
  });

  it('degrades a stale pin to auto instead of refusing to answer', async () => {
    // The publisher picked the backup, then removed its key — the pin
    // shouldn't survive its own provider disappearing.
    const h = harness({ backupKey: '' });
    expect((await h.ask('q', 'backup')).text).toBe('from google');
  });
});

describe('the composer with only a backup key', () => {
  const blocker = (settings, onLine = true) => buildHarness({
    names: ['backupProvider', 'intelBlocker'],
    deps: { TAX_CENTER: { settings }, navigator: { onLine }, claudeOn, vertexOn: () => false, aiOff: () => false },
    returns: 'intelBlocker',
  })();

  it('lets the panel work on the backup alone', () => {
    // Requiring Google would lock the publisher out in exactly the situation
    // the backup exists for.
    expect(blocker({ openRouterKey: 'b', openRouterModel: 'm' })).toBe('');
  });

  it('still asks for a key when neither is set up', () => {
    expect(blocker({})).toMatch(/Settings › AI and receipts/i);
    expect(blocker({ openRouterKey: 'b' })).toBe('');
  });
});

describe('Model Garden dropdown and default-first routing', () => {
  it('renders a dropdown with DeepSeek V4.1 Flash selected first and calls it before backups', async () => {
    const runVertexTurn = vi.fn(async () => ({
      text: 'from deepseek', via: 'vertex', model: 'deepseek-ai/deepseek-v4.1-flash-maas',
      toolCalls: [], proposals: [], history: [],
    }));
    const runIntelTurn = vi.fn(async () => ({ text: 'from gemini', toolCalls: [], proposals: [], history: [] }));
    const runOpenRouterTurn = vi.fn(async () => ({ text: 'from backup', via: 'openrouter', toolCalls: [], proposals: [], history: [] }));
    const settings = {
      aiProvider: 'vertex',
      vertexModel: 'deepseek-ai/deepseek-v4.1-flash-maas',
      vertexLocation: 'global',
      geminiKey: 'g',
      openRouterKey: 'b',
      openRouterModel: 'vendor/m:free',
    };
    const deps = {
      TAX_CENTER: { settings },
      vertexOn: (s) => s?.aiProvider === 'vertex' && Boolean(s?.vertexModel),
      shortVertexModelLabel: () => 'DeepSeek V4.1 Flash',
      runVertexTurn,
      runIntelTurn,
      runOpenRouterTurn,
      runClaudeTurn: vi.fn(),
      claudeOn,
      withClaude,
      escapeHtml: (s) => String(s ?? ''),
      localStorage: { getItem: () => null },
      PROVIDER_KEY: 'lm_intel_provider',
      _geminiResting: () => false,
      _geminiNoteSpent: vi.fn(),
      INTEL_HISTORY: [],
      INTEL_TOOL_SCHEMAS: [],
      intelContext: () => ({}),
      questionFor: () => ({ systemInstruction: 'sys' }),
      intelAbort: { signal: undefined },
      setIntelStatus: vi.fn(),
      friendlyChatError: (e) => e.message,
      friendlyOpenRouterError: (e) => e.message,
      console: { warn: vi.fn() },
    };
    const html = buildHarness({
      names: ['backupProvider', 'intelProviderPref', 'intelModelSwitchHtml'],
      deps,
      returns: 'intelModelSwitchHtml',
    })();
    expect(html).toContain('<select id="intel-provider-select"');
    expect(html).toMatch(/<option value="vertex" selected>DeepSeek V4\.1 Flash \(Cloud\)<\/option>/);
    expect(html).toContain('<option value="auto">');

    const ask = buildHarness({
      names: ['backupProvider', 'askWithFallback', 'askOthers', 'askGeminiOrBackup'],
      deps,
      returns: 'askWithFallback',
    });
    expect((await ask('hi', 'auto')).via).toBe('vertex');
    expect(runVertexTurn).toHaveBeenCalledTimes(1);
    expect(runIntelTurn).not.toHaveBeenCalled();
    expect(runOpenRouterTurn).not.toHaveBeenCalled();
  });
});

// ── Wiring the panel into the shell ─────────────────────────────────────────

describe('the panel in the app shell', () => {
  it('is a destination like every other tab', () => {
    expect(INDEX_HTML).toContain('id="tab-intel"');
    expect(INDEX_HTML).toContain("switchTab('intel')");
    expect(appSource).toMatch(/intel: 'Intelligence'/);
    expect(appSource).toMatch(/if \(name === 'intel'\) intelScreen\.call\('renderIntel'\);/);
  });

  it('sends an author back to the dashboard', () => {
    // The boundary that matters is firestore.rules, which already denies an
    // author settings/taxCenter. This stops them landing on a screen that
    // could only ever error.
    expect(appSource).toMatch(/if \(isAuthor\(\) && PUBLISHER_ONLY_TABS\.has\(name\)\) name = 'dashboard';/);
    expect(PUBLISHER_ONLY_TABS.has('intel')).toBe(true);
  });

  it('keeps the composer out of the rebuilt thread', () => {
    // A textarea rebuilt by innerHTML on every render drops the caret
    // mid-word. The composer is permanent markup and is only enabled/disabled.
    expect(INDEX_HTML).toMatch(/<div class="intel-composer"[\s\S]*?<textarea id="intel-input"/);
    const render = appSource.slice(appSource.indexOf('function renderIntel('));
    const body = render.slice(0, render.indexOf('\n}'));
    expect(body).toContain("innerHTML");
    expect(body).not.toContain('intel-input"');   // never re-rendered, only referenced by id
  });

  it('announces through a live region that outlives the render', () => {
    expect(INDEX_HTML).toMatch(/id="intel-status"[^>]*aria-live="polite"/);
    expect(INDEX_HTML.indexOf('id="intel-status"')).toBeLessThan(INDEX_HTML.indexOf('id="intel-thread"'));
  });

  it('can actually hide the controls it toggles', () => {
    // `hidden` is a UA rule and loses to any component that sets its own
    // display. .btn is inline-flex and .intel-disclosure is flex, so without
    // these the Stop button never goes away and the privacy note reappears on
    // every visit after it has been accepted.
    const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8');
    for (const sel of ['#intel-clear[hidden]', '#intel-stop[hidden]', '#intel-disclosure[hidden]']) {
      expect(css).toContain(sel);
    }
  });

  it('tells the publisher where their figures go before the first question', () => {
    expect(INDEX_HTML).toContain('id="intel-disclosure"');
    expect(INDEX_HTML).toMatch(/Gemini/);
    expect(appSource).toMatch(/function disclosureAccepted\(\)/);
  });
});
