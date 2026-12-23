// One record for both apps: what was asked, what was looked at, what was prepared and what became of it. This app's own
// part is read from its journal, so it works offline; the website keeps the shared copy (docs/website-link.md) and
// hands back its own part. Pure.
import { BOOK_EXPENSE_OP_TYPE } from './expense-op.js';
import { fromWebsite } from './website.js';
import { STEP_TOOLS } from './steps/index.js';
import { workflows } from './work.js';

const PRIVATE = /contact|email|phone|address/i;
const LOOKED = {
  queryLedger: 'the money ledger',
  querySales: 'sales',
  queryExpenses: 'costs',
  queryEvents: 'fairs and trips',
  queryCatalog: 'books and stock',
  findAnomalies: 'record checks',
  lookUpRecords: 'single records',
  inspectShop: 'shop checks',
  lookAtWebsite: 'the website',
  askWebsiteHelper: 'the website',
  planJob: 'both apps',
};
const PREPARES = new Set(['proposeEdits', 'recordEntries', 'changeRecords', 'sortBank', 'changeSettings', 'prepareButton', 'prepareWork', 'prepareWebsiteChange', ...STEP_TOOLS.map((t) => t.name)]);
/** Tool names in the owner's words, each once. */
export const lookedAt = (names = []) => [
  ...new Set(names.filter((n) => !PREPARES.has(n)).map((n) => LOOKED[n] || 'your records')),
];

const iso = (v) => {
  const at = new Date(v || 0);
  return Number.isNaN(at.getTime()) ? '' : at.toISOString();
};
const shown = (v) => String(v ?? '').trim() || 'None';

/** Old beside new. A shop's or person's own contact details never leave the records. */
export function editRows(items = []) {
  return items.map((i) => (i.press ? { label: i.record, from: '', to: i.fieldLabel } : i.entry ? {
    label: i.record, from: i.beforeText, to: i.afterText || i.fieldLabel || 'Recorded',
  } : {
    label: [i.record, i.fieldLabel].filter(Boolean).join(', '),
    ...(PRIVATE.test(`${i.fieldName} ${i.fieldLabel}`)
      ? { from: '', to: 'Changed' }
      : { from: shown(i.beforeText ?? i.before), to: shown(i.afterText ?? i.after) }),
  }));
}

function batchDid(batch, receipt) {
  const items = receipt?.items?.length ? receipt.items : batch?.items || [];
  const press = receipt?.of === 'press' || batch?.of === 'press';
  const unsure = press && ['Executing', 'Check this one'].includes(receipt?.status);
  const status = receipt?.undoneAt ? 'undone' : unsure ? 'waiting'
    : receipt?.items?.length ? 'done'
      : batch?.status === 'dismissed' ? 'no' : batch?.status === 'applied' ? 'done' : 'waiting';
  const canUndo = status === 'done' && !press && receipt?.items?.length && !receipt.conflict;
  return {
    summary: batch?.name || receipt?.name || 'Changes to your records',
    status,
    answeredAt: receipt?.items?.length ? iso(receipt.doneAt || receipt.updated) : '',
    undoneAt: iso(receipt?.undoneAt),
    rows: editRows(items),
    ...(unsure ? { tag: 'Check this one' } : press && status === 'waiting' ? { tag: 'Waits for your press' } : {}),
    undo: canUndo ? { action: items.every((i) => i.restore?.length) ? 'undo-edits' : receipt.of === 'entries' ? 'undo-entries' : 'undo', key: receipt.id } : null,
  };
}
const WORK = { open: 'waiting', postponed: 'waiting', reviewed: 'done', rejected: 'no', cancelled: 'no' };
const workDid = (x) => ({
  summary: x.name || workflows[x.step?.area] || 'A job for you',
  status: WORK[x.status] || 'waiting',
  answeredAt: x.status === 'reviewed' ? iso(x.updated) : '',
  undoneAt: '',
  rows: [{ label: x.step?.reason || 'To check', from: '', to: x.step?.draft || (x.from === 'plan' ? 'A part of the plan' : 'Opened in Approvals') }],
  undo: null,
});

/** What the owner typed, without the lines the panel adds about the screen they were on. */
const owners = (words) => String(words || '').split(/\s+Current title ID:/)[0].split('\nPreviously checked:')[0];

const entry = (id, over) => ({
  id, key: id, kind: 'question', from: 'inventory', words: '', say: '', looked: [], ai: '', costMicros: 0,
  changeIds: [], wrong: null, did: [], local: true, ...over,
});
const single = (x, { words, summary, undo, rows = [] }) => entry(x.id, {
  at: iso(x.createdAt || x.updated),
  words,
  did: [{
    summary, status: x.undoneAt ? 'undone' : 'done', answeredAt: iso(x.createdAt || x.updated), undoneAt: iso(x.undoneAt),
    rows, undo: x.undoneAt || x.conflict ? null : { action: undo, key: x.id },
  }],
});
const ENDED = {
  Cancelled: 'You stopped it before it answered.',
  Interrupted: 'It could not answer that time.',
  cancelled: 'You stopped it before it answered.',
};

/** This app's part of the record, newest first, from the journal's records. */
export function localEntries(records = []) {
  const by = new Map(records.map((x) => [x.id, x]));
  const batches = records.filter((x) => x.kind === 'proposal' && x.agentId && x.id === `batch-${x.agentId}`);
  const work = records.filter((x) => x.kind === 'work' && !fromWebsite(x));
  const wrong = new Map(records.filter((x) => x.kind === 'lesson' && x.status === 'kept').map((x) => [x.task, { at: x.at, wanted: x.wanted }]));
  const asked = new Set();
  const out = [];
  for (const x of records) {
    if (x.kind === 'task' && x.status !== 'Investigating') {
      const mine = batches.filter((b) => x.batches?.includes(b.agentId));
      for (const b of mine) asked.add(b.agentId);
      out.push(entry(x.id, {
        at: iso(x.askedAt || x.updated),
        words: owners(x.name),
        say: x.summary || ENDED[x.status] || '',
        looked: lookedAt(x.steps),
        ai: x.ai || '',
        costMicros: x.costMicros || 0,
        wrong: wrong.get(x.id) || null,
        did: [
          ...mine.map((b) => batchDid(b, by.get(`execution-${b.agentId}`))),
          ...work.filter((w) => w.task === x.id && w.status !== 'cancelled').map(workDid),
          ...(x.site || []).map((s) => ({ summary: s.summary, status: s.status, answeredAt: '', undoneAt: '', rows: [], undo: null, ...(s.status === 'waiting' ? { tag: 'Waits on the website' } : {}) })),
        ],
      }));
    } else if (x.kind === 'quicklog') {
      const lines = x.lines || [];
      out.push(single(x, {
        words: x.said || lines.join('; ') || x.summary,
        summary: lines.length > 1 ? `${lines.length} entries logged` : String(lines[0] || x.summary || '').split(' · ').slice(0, 3).join(' · '),
        rows: lines.map((l) => ({ label: 'Logged', from: '', to: l })),
        undo: 'undo-log',
      }));
    } else if (x.kind === 'invoice-made') {
      out.push(single(x, { words: 'Make the invoice', summary: x.title, undo: 'undo-invoice' }));
    } else if (x.kind === 'invoice-paid') {
      out.push(single(x, { words: 'Mark the invoice paid', summary: x.title, undo: 'undo-payment' }));
    } else if (x.opType === BOOK_EXPENSE_OP_TYPE && ['verified', 'undone'].includes(x.expenseStatus)) {
      const v = x.approvedValues || {};
      out.push(single(x, {
        words: 'Save a book cost',
        summary: `Cost saved: ${v.desc || 'book cost'}`,
        rows: [{ label: x.bookTitle || 'Book', from: '', to: `${v.currency || ''} ${v.amount ?? ''}`.trim() }],
        undo: 'undo-expense',
      }));
    } else if (x.kind === 'practice' && x.at && x.say) {
      out.push(entry(x.id, {
        key: `practice-${x.at.replace(/\D/g, '').slice(0, 14)}`,
        kind: 'practice', at: x.at, words: x.why || 'Practice', say: x.say, ai: x.ai || '', costMicros: x.costMicros || 0,
      }));
    }
  }
  // Changes prepared without a question: bulk edits, and a website request opened here.
  for (const b of batches) {
    if (asked.has(b.agentId)) continue;
    const request = records.find((x) => fromWebsite(x) && x.batchId === b.agentId);
    out.push(entry(b.id, {
      at: iso(b.createdAt || b.updated),
      words: b.name,
      ...(request ? { kind: 'request', from: 'website', changeId: request.id.replace(/^website-/, '') } : {}),
      did: [batchDid(b, by.get(`execution-${b.agentId}`))],
    }));
  }
  return out.filter((e) => e.at).sort((a, b) => (a.at < b.at ? 1 : -1));
}

const CHANGE = { proposed: 'waiting', done: 'done', partly: 'done', undone: 'undone', dismissed: 'no' };
const ANSWER = {
  waiting: 'Waiting in Approvals', later: 'Put off in Approvals', seen: 'Looked at here', done: 'Done here', no: 'You said no here',
};
const money = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? 'None' : `$${Number.isInteger(Number(v)) ? Number(v) : Number(v).toFixed(2)}`);
const MONEY = new Set(['retailPrice', 'salePrice', 'price']);
const value = (field, v) => (MONEY.has(field) && typeof v !== 'string' ? money(v) : /At$|Date$/.test(field) ? String(v || '').slice(0, 10) || 'None' : typeof v === 'object' && v ? 'Set' : shown(v));

/** One of the website's own changes, as something an entry did. It is answered and undone on the website. */
export function changeDid(c) {
  const lines = c.make
    ? [{ label: c.make.data?.code || c.make.data?.title || c.summary, from: '', to: c.make.data?.text || 'New' }]
    : (c.changes || []).map((l) => ({
      label: [l.product, l.label].filter(Boolean).join(', '), from: l.field === 'request' ? '' : value(l.field, l.was ?? l.from), to: value(l.field, l.to),
    }));
  const request = c.action === 'inventory.request' && c.status === 'done';
  return {
    id: c.id, summary: c.summary, rows: lines, answeredAt: c.appliedAt || '', undoneAt: c.undoneAt || '', undo: null,
    status: request ? ({ done: 'done', no: 'no', seen: 'done' }[c.answer] || 'waiting') : CHANGE[c.status] || 'waiting',
    ...(request ? { tag: ANSWER[c.answer || 'waiting'] } : {}),
    onWebsite: !request && ['proposed', 'done', 'partly'].includes(c.status),
  };
}

/** The website's entries in the same shape. */
export function websiteEntries({ entries = [], changes = [] } = {}) {
  const by = new Map(changes.map((c) => [c.id, c]));
  return entries.map((e) => ({
    ...e,
    key: e.id.replace(/^inv-/, ''),
    local: false,
    did: [
      ...(e.changeIds || []).flatMap((id) => (by.has(id) ? [changeDid(by.get(id))] : [])),
      ...(e.did || []).map((d) => ({ undoneAt: '', undo: null, ...d })),
    ],
  }));
}

const text = (e) => `${e.words}\n${e.say}\n${JSON.stringify(e.did.map((d) => [d.summary, d.rows]))}`.toLowerCase();
export const matches = (e, { words = '', kind = '' } = {}) =>
  (!kind || e.kind === kind || (kind === 'wrong' && e.wrong)) && (!words.trim() || text(e).includes(words.trim().toLowerCase()));

/**
 * Both halves as one list, newest first. This app's own copy of an entry wins, as it can still be undone here. While the
 * website has older ones to show, this app's older ones wait for them, so the days stay in order.
 */
export function mergeRecord(local, remote, { more = false, words = '', kind = '' } = {}) {
  const mine = new Map(local.filter((e) => !e.changeId).map((e) => [e.key, e]));
  const requests = new Map(local.filter((e) => e.changeId).map((e) => [e.changeId, e]));
  const out = remote.map((e) => {
    if (e.id.startsWith('inv-') && mine.has(e.key)) return { ...mine.get(e.key) };
    const here = (e.changeIds || []).map((id) => requests.get(id)).find(Boolean);
    if (!here) return e;
    requests.delete(here.changeId);
    // The website asked and it was done here, so it is undone here.
    return { ...e, did: e.did.map((d) => (d.id === here.changeId ? { ...d, undo: here.did[0].undo } : d)) };
  });
  const have = new Set(out.map((e) => e.key));
  const last = more ? remote.at(-1)?.at || '' : '';
  const rest = [...mine.values(), ...requests.values()].filter((e) => !have.has(e.key) && matches(e, { words, kind }) && (!last || e.at >= last));
  return [...out, ...rest].sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** What the website is told about one of this app's entries: the words and the outcome, never the record itself. */
export function toKeep(e) {
  return {
    key: e.key, kind: e.kind, at: e.at, words: String(e.words || '').slice(0, 1500), say: String(e.say || '').slice(0, 4000),
    looked: e.looked.slice(0, 8), ai: e.ai, costMicros: e.costMicros, wrong: e.wrong,
    did: e.did.slice(0, 10).map(({ summary, status, answeredAt, rows }) => ({ summary, status, answeredAt, rows: rows.slice(0, 20) })),
  };
}

const TAGS = { waiting: ['Needs your yes', 'wait'], done: ['Done', 'good'], undone: ['Undone', 'wait'], no: ['You said no', 'plain'] };
export const didTag = (d) => (d.tag ? [d.tag, d.status === 'waiting' ? 'wait' : 'plain'] : TAGS[d.status] || TAGS.waiting);
export function entryTag(e) {
  if (e.wrong) return ['Marked wrong', 'wait'];
  if (e.kind === 'practice') return /rests until/.test(e.say) ? ["Didn't pass", 'wait'] : ['Passed', 'good'];
  if (e.kind === 'reply') return ['Drafted', 'plain'];
  const tags = e.did.map(didTag);
  return tags.find((t) => t[1] === 'wait') || tags[0] || ['Answered', 'plain'];
}
export const entryTitle = (e) => (!e.did.length ? e.words : e.did.length === 1 ? e.did[0].summary : `${e.did[0].summary}, and ${e.did.length - 1} more`);
export function entryWho(e) {
  if (e.kind === 'practice') return /\d+ of \d+/.exec(e.say)?.[0].concat(' right') || 'Practice';
  if (e.kind === 'request') return e.from === 'inventory' ? 'Inventory asked the website' : 'The website asked inventory';
  return e.from === 'inventory' ? 'You asked in inventory' : 'You asked on the website';
}
