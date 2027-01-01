// Everything to do, in full: the same list as the To-do page (features/attention.js), grouped, each with the button that fixes it.
import { BOOKS } from '../../core/store.js';
import { on } from '../../lib/actions.js';
import { GROUP_LABELS, SIGNAL_GROUPS, isUrgent } from '../../lib/attention-signals.js';
import { visibleAttentionResult } from '../../features/attention.js';
import { S, big, btn, chips, clear, coverOf, esc, ic, many, pageTop, sec, tool } from './kit.js';
import { fixButton } from './today.js';

/** Shorter names for the line of choices. @type {Record<string, string>} */
const SHORT = { orders: 'Orders', website: 'Website', stock: 'Stock', money: 'Money', catalogue: 'Book details', setup: 'Setup' };

/** @param {any} s */
const card = (s) => `<div class="card todo" data-signal="${esc(s.id || '')}"><div class="top1">${s.fix?.bookId && BOOKS[s.fix.bookId] ? coverOf(s.fix.bookId, 'th') : ''}<span class="grow"><span class="b6 blk">${esc(s.label || '')}</span><span class="sm blk${isUrgent(s) ? ' warn b6' : ''}">${esc(s.detail || '')}</span></span><button type="button" class="rb no" ${on.click('phonePutAside', s.id || '')} aria-label="Not for me: ${esc(s.label || '')}">${ic('x')}</button></div>
  ${s.items?.length ? s.items.map((/** @type {any} */ i) => `<div class="between in1"><span>${esc(i.label)}</span>${i.quick ? fixButton(i.quick, 'i s') : ''}</div>`).join('') : ''}
  ${s.fix || s.quick ? `<div class="acts">${s.quick ? fixButton(s.quick, 'k w s') : ''}${s.fix ? fixButton(s.fix, `${s.quick ? 'i' : 'k'} w s`) : ''}</div>` : ''}</div>`;

/** @returns {import('./kit.js').Screen} */
export function todoScreen() {
  const all = visibleAttentionResult(), by = all.byGroup || {}, k = S.pick.todo || '', full = SIGNAL_GROUPS.filter((g) => by[g]?.length), shown = full.includes(k) ? [k] : full, n = all.signals.length;
  return {
    hd: pageTop('To-do'),
    bd: `${big(n ? many(n, 'thing') : 'All done', !n ? 'New things show up here by themselves' : !all.urgent ? 'None of them is urgent' : `${all.urgent === 1 ? 'One' : all.urgent} of them can’t wait`)}
      ${full.length > 1 ? chips('todo', [['', 'All', n], ...full.map((g) => /** @type {[string, string, number]} */ ([g, SHORT[g], by[g].length]))], '') : ''}
      ${shown.map((g) => `${shown.length > 1 ? sec(esc(GROUP_LABELS[g])) : ''}${by[g].map(card).join('')}`).join('') || clear('Nothing needs you')}
      ${all.hiddenCount ? `<p class="sm pad">${many(all.hiddenCount, 'thing')} put aside.</p><div class="acts">${btn('Show them again', tool('todo-back'), 'w s')}</div>` : n ? '<p class="sm pad">Something that will never matter to you? The cross puts it aside on this phone.</p>' : ''}`,
  };
}
