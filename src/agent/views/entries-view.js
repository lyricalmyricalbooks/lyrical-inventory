// The card for what the owner said happened: one row for each thing to record, read against the records as they are now.
// Pure string builder; intel.js draws it, agent/record-entries.js saves it.
import { fmt } from '../../lib/money.js';
import { doneHtml } from './answer-view.js';

const svg = (d) => `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const SHOP = '<path d="M4 10v10h16V10M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0M10 20v-5h4v5"/>';
const BOOK = '<path d="M5 5.500A2.500 2.500 0 0 1 7.500 3H19v15H7.500A2.500 2.500 0 0 0 5 20.500zM5 20.500A2.500 2.500 0 0 0 7.500 21H19v-3"/>';
const LOOKS = {
  sale: ['<path d="M12 3v18M16.500 7.500C16 5.800 14.300 5 12 5c-2.600 0-4.500 1.200-4.500 3.300 0 4.700 9.200 2.500 9.200 7.300 0 2.200-2 3.400-4.700 3.400-2.500 0-4.400-1-4.900-3"/>', 'mint'],
  gratuity: ['<path d="M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7C9 7 7 6 7 4.500S9.500 2.500 12 7c2.500-4.500 5-4 5-2.500S15 7 12 7"/>', 'lilac'],
  expense: ['<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>', 'apricot'],
  dropoff: ['<path d="M3 6h11v11H3zM14 10h4l3 3v4h-7"/><circle cx="7.500" cy="18" r="1.800"/><circle cx="17" cy="18" r="1.800"/>', 'sky'],
  shopsale: [SHOP, 'mint'],
  shopreturn: ['<path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 1 5 5v1"/>', 'sky'],
  reprint: ['<path d="M7 8V3h10v5M5 8h14v8h-2M7 16H5M7 13h10v8H7z"/>', 'lilac'],
  newshop: [SHOP, 'sky'],
  newbook: [BOOK, 'lilac'],
  newfair: ['<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/>', 'apricot'],
};
const BILL = '<path d="M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h5"/>';
const PEN = '<path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/>';
const OFF = '<circle cx="12" cy="12" r="8.500"/><path d="m6 6 12 12"/>';
const AGAIN = '<path d="M19 12a7 7 0 1 1-2-5M19 4v4h-4"/>';
const BANK = '<path d="M4 10h16L12 4zM6 10v7M10 10v7M14 10v7M18 10v7M4 20h16"/>';
const GEAR = '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>';
const PERSON = '<circle cx="12" cy="8" r="3.500"/><path d="M5 20c.500-4 3-6 7-6s6.500 2 7 6"/>';
/** What each change on a change card looks like (change-rules.js). */
const ACTS = {
  cancel: [OFF, 'apricot'], bring_back: [AGAIN, 'mint'], correct: [PEN, 'sky'], shop_paid: [LOOKS.sale[0], 'mint'], invoice_paid: [BILL, 'mint'], bill_shop: [BILL, 'sky'], new_invoice: [BILL, 'sky'],
  change_invoice: [PEN, 'sky'], write_off: [OFF, 'apricot'], to_author: [PERSON, 'lilac'], from_author: [PERSON, 'lilac'], author_paid: [PERSON, 'mint'], settle_author: [PERSON, 'mint'],
  undo_author_payment: [PERSON, 'apricot'], remove_cost: [OFF, 'apricot'], new_subscription: [AGAIN, 'lilac'], change_subscription: [PEN, 'lilac'], pause_subscription: ['<path d="M9 6v12M15 6v12"/>', 'lilac'],
  resume_subscription: [AGAIN, 'mint'], stop_subscription: [OFF, 'apricot'], change_fair: [PEN, 'apricot'], remove_fair: [OFF, 'apricot'], remove_shop: [OFF, 'apricot'],
  file_bank: [BANK, 'mint'], match_bank: [BANK, 'sky'], bank_back: [AGAIN, 'apricot'], file_receipt: [LOOKS.expense[0], 'mint'], drop_receipt: [OFF, 'apricot'],
  change_setting: [GEAR, 'lilac'], add_rule: [AGAIN, 'lilac'], remove_rule: [OFF, 'apricot'],
};
/** The card's own words: something that happened is recorded, something already there is changed. */
const WORDS = {
  record: { one: 'One thing to record', many: 'things to record', yes: 'Record it', all: 'Record all', done: 'Recorded', not: 'Not recorded', tick: 'Record' },
  change: { one: 'One change', many: 'changes', yes: 'Yes, do it', all: 'Yes to all', done: 'Done', not: 'Not done', tick: 'Include' },
};

const amount = (n, cur) => `${n < 0 ? '−' : ''}${fmt(Math.abs(n), cur)}`;

function rowHtml(r, { b, esc, open, several, saved, say }) {
  const [path, tone] = ACTS[r.act] || LOOKS[r.type] || LOOKS.sale;
  const l = r.line;
  const missed = saved && !r.off && !saved.includes(r.ref);
  const figures = [
    l.money ? `<b class="intel-fig">${esc(amount(l.money, l.cur))}</b>` : '',
    l.now === undefined || r.off || missed ? '' : `<small class="intel-fig" aria-label="${esc(`${l.was} here before, ${l.now} after`)}">${l.was} → <strong>${l.now}</strong> here</small>`,
  ].join('');
  const tick = open && (several || r.off)
    ? `<button type="button" class="intel-tick ${r.off ? '' : 'is-on'}" role="switch" aria-checked="${r.off ? 'false' : 'true'}" aria-label="${esc(`${say.tick}: ${l.title}`)}" data-action="intel.toggle" data-batch="${esc(b.id)}" data-ref="${esc(r.ref)}">${r.off ? '' : '✓'}</button>`
    : '';
  const sub = [r.who ? (r.whose === 'bank' ? r.who : `For ${r.who}`) : '', l.sub].filter(Boolean).join(' · ');
  const notes = open ? r.notes : [];
  return `<li class="ag-entered${r.off || missed ? ' is-off' : ''}"><span class="ag-entered-look" data-tone="${tone}">${svg(path)}</span>
    <div class="ag-entered-what"><strong>${esc(l.title)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}${notes.map((n) => `<small class="ag-entered-note">${esc(n)}</small>`).join('')}${
      open && r.stop ? `<p class="ag-problem">${esc(r.stop)}</p>` : missed ? `<p class="ag-problem">${say.not}</p>` : r.off && !open ? '<small>Left out</small>' : ''}</div>
    <div class="ag-entered-figures">${figures}</div>${tick}</li>`;
}

/** `card` is cardOf's answer (agent/entries.js): fresh while the card is open, as saved once it has been answered. */
export function entriesHtml(b, card, esc) {
  const open = b.status === 'open';
  const done = b.status === 'applied';
  const count = card.rows.filter((r) => !r.off).length;
  const say = card.rows.some((r) => r.act) ? WORDS.change : WORDS.record;
  const [tag, tone] = open ? ['Needs your yes', 'wait'] : b.undone ? ['Taken back', 'plain'] : done ? [say.done, 'good'] : [b.problem ? say.not : 'Left out', 'plain'];
  const opts = { b, esc, open, several: card.rows.length > 1, saved: done && b.saved, say };
  const total = card.money && [card.money.in ? `<span>Money in <b class="intel-fig">${esc(fmt(card.money.in, card.money.cur))}</b></span>` : '', card.money.out ? `<span>Money out <b class="intel-fig">${esc(fmt(card.money.out, card.money.cur))}</b></span>` : ''].join('');
  const title = card.rows.length === 1 ? say.one : `${card.rows.length} ${say.many}`;
  const list = `<ul>${card.rows.map((r) => rowHtml(r, opts)).join('')}</ul>${total ? `<p class="ag-entries-total">${total}</p>` : ''}`;
  if (!open) {
    // A single thing says what it was; several are counted, with the list a press away.
    const missed = done && b.saved ? card.rows.filter((r) => !r.off && !b.saved.includes(r.ref)).length : 0;
    return doneHtml({
      id: b.id, cls: 'ag-entries', title: card.rows.length === 1 ? card.rows[0].line.title : title, tag: missed ? `${missed} not saved` : tag, tone: missed ? 'apricot' : done && !b.undone ? 'mint' : 'plain',
      says: b.problem ? `<p class="ag-problem">${esc(b.problem)}</p>` : '',
      undo: done && !b.undone && b.agentId ? `<button type="button" class="ag-b" data-agent="undo-entries" data-key="execution-${esc(b.agentId)}">Undo</button>` : '',
      more: list, moreTitle: say === WORDS.change ? 'What changed' : done ? 'What was recorded' : 'What it was',
    }, esc);
  }
  return `<section class="ag-entries" data-look="apricot" data-proposal="${esc(b.id)}" aria-label="${esc(title)}">
    <header><h4>${title}</h4><span class="ag-tag" data-tone="${tone}">${tag}</span></header>
    ${list}
    ${b.problem ? `<p class="ag-problem">${esc(b.problem)}</p>` : ''}
    ${b.rejected?.length ? `<div class="ag-entries-left"><strong>Not on this card</strong>${b.rejected.map((r) => `<p>${esc(r.reason)}</p>`).join('')}</div>` : ''}
    <div class="ag-answer"><button type="button" class="ag-b ag-b-ink" data-action="intel.apply" data-batch="${esc(b.id)}"${count && !card.blocked ? '' : ' disabled'}>${count === 1 ? say.yes : count ? `${say.all} ${count}` : 'Nothing ticked'}</button><button type="button" class="ag-b" data-action="intel.dismiss" data-batch="${esc(b.id)}">Leave it out</button></div>
  </section>`;
}
