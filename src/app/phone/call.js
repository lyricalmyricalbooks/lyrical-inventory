// The open call: who is in it, what each artist waits for, and one artist. Whose turn it is, the emails and the reading of
// replies are features/opencall*.js; an email is always seen and sent from its own window there.
import { now as value, on } from '../../lib/actions.js';
import { openCallScreen } from '../../core/lazy-screens.js';
import { OC_STAGES, ocFilterCounts, ocMatchesFilter, ocMatchesSearch, ocNextEmailKey, ocSortContributors, ocStageStates } from '../../lib/opencall.js';
import { OC_INBOX_LABELS, ocRowStatus_ } from '../../features/opencall-words.js';
import { _isCustomerSuppressed } from '../../features/customers.js';
import { S, app, big, btn, chips, choose, dots, esc, ic, initials, item, list, loading, many, note, pageTop, row, sec, sheet, to, tool } from './kit.js';

const room = () => { const m = openCallScreen.module(); if (!m) void openCallScreen.get().then(() => dispatchEvent(new Event('open-call-changed')), () => {}); return m; };
/** The call that is open now. @param {any} m */
const openOne = (m) => { const all = m?.ocNow_(); return all?.projects?.[all.activeProjectId] || null; };
const by = { isSuppressed: _isCustomerSuppressed };
/** The app's own sentence about where somebody is, in this phone's way of writing. @param {string} s */
const plain = (s) => s.replace(/^Your move: (.)/, (_, c) => c.toUpperCase()).replaceAll(' — ', ', ').replaceAll(' · ', ', ');
/** What Gmail found, without its picture. @param {string} s */
const found = (s) => s.replace(/^[^\p{L}]+/u, '');
/** @param {any} c */
const steps = (c) => `<span class="segs">${ocStageStates(c).map((s) => `<i class="${s === 'done' ? 'y' : ''}"></i>`).join('')}</span>`;
const nameOf = (/** @type {any} */ c) => c.name || c.email || 'No name yet';
const startOn = (/** @type {Record<string, number>} */ n) => (n.you ? 'you' : n.nudge ? 'nudge' : '');

/** The rows that fit what is picked and typed. */
export function callList() {
  const m = room();
  if (!m) return '';
  const all = m.ocList(), n = ocFilterCounts(all, by), q = S.typed.call || '', k = q ? '' : S.pick.call ?? startOn(n);
  const shown = ocSortContributors(all.filter((/** @type {any} */ c) => ocMatchesFilter(c, k, by) && ocMatchesSearch(c, q)), S.pick.callsort || 'waitingDesc');
  return `<div class="list">${shown.map((c) => { const at = ocRowStatus_(c); return `<button type="button" class="row wr" ${to('caller', c.id)}><span class="av">${initials(nameOf(c))}</span><span class="m"><span class="t">${esc(nameOf(c))}</span><span class="d${['warn', 'alert'].includes(at.tone) ? ' warn b6' : ''}">${esc(plain(at.text))}</span>${steps(c)}</span>${ic('next', 'g')}</button>`; }).join('') || `<p class="quiet">${q ? 'Nobody matches that.' : all.length ? 'Nobody here just now.' : 'No artists yet. Add them one at a time, or from a list.'}</p>`}</div>`;
}
/** @returns {import('./kit.js').Screen} */
export function callScreen() {
  const m = room();
  if (!m) return { hd: pageTop('Open call'), bd: loading('Opening the open call') };
  const proj = openOne(m), all = m.ocList(), n = ocFilterCounts(all, by), ids = new Set(all.map((/** @type {any} */ c) => c.id));
  const answers = (proj?.inbox || []).filter((/** @type {any} */ p) => ids.has(p.contributorId)).length, mails = (proj?.outbox || []).filter((/** @type {any} */ p) => ids.has(p.contributorId)).length;
  return {
    hd: pageTop('Open call', dots(sheet('call'))),
    bd: `${big(esc(proj?.title || 'Open call'), all.length ? `${many(all.length, 'artist')}, ${n.complete} finished` : 'Nobody in it yet')}
      ${all.length ? `<div class="prog"><i style="width:${Math.round(n.complete / all.length * 100)}%"></i></div><div class="in1"></div>` : ''}
      ${answers || mails ? `<button type="button" class="late fullw between" ${to('callmail')}><span class="grow"><span class="b6 blk">${[answers && many(answers, 'answer'), mails && `${many(mails, 'email')} ready`].filter(Boolean).join(', ')}</span><span class="blk in1">Nothing is saved or sent until you say so</span></span><span class="arrow">${ic('next')}</span></button>` : ''}
      ${all.length ? `<label class="find fullw">${ic('search')}<span class="vh">Name</span><input id="ph-call-find" value="${esc(S.typed.call || '')}" ${on.input('showPhoneFound', 'call', value('value'))} placeholder="Name" autocomplete="off" enterkeyhint="search"></label><div class="in1"></div>${chips('call', [['you', 'Your move', n.you], ['waiting', 'Waiting', n.waiting], ['nudge', 'Late', n.nudge], ['problems', 'Problems', n.problems], ['complete', 'Finished', n.complete], ['', 'Everyone', all.length]], startOn(n))}` : ''}
      <div data-found>${callList()}</div>
      ${sec('Also here')}<div class="apps">${app('Check for answers', 'mail', tool('call-scan'))}${app('Email one step', 'send', tool('call-bulk'))}${app('Wording', 'pencil', to('page', 'opencall'))}</div>`,
    ft: btn(`${ic('plus')}Add artists`, tool('call-add'), 'k w'),
  };
}
/** @returns {import('./kit.js').Sheet} */
export function callSheet() {
  const m = openCallScreen.module(), calls = Object.values(m?.ocNow_().projects || {}), now = openOne(m)?.id;
  return {
    t: 'Open calls',
    b: `${list(calls.map((/** @type {any} */ p) => row({ t: p.title || 'Open call', d: many((p.contributors || []).length, 'artist'), end: p.id === now ? ic('check') : '', act: tool('call-switch', p.id) })))}
      ${choose('First in the list', 'callsort', [['waitingDesc', 'Waiting longest'], ['dateDesc', 'Newest'], ['nameAsc', 'Name'], ['progressDesc', 'Furthest along']], 'waitingDesc')}
      ${list([item('Start a new one', 'plus', tool('call-do', 'ocCreateProject')), item('Rename this one', 'pencil', tool('call-do', 'ocRenameProject')), item('Copy every email', 'copy', tool('call-do', 'ocCopyEmails')), item('Find artists in Gmail', 'mail', tool('call-do', 'openOcImportGmailModal')), item('The full page', 'layers', to('page', 'opencall'), 'How it checks mail, and deleting one')])}`,
  };
}
/** What came in and what is ready to go out. @returns {import('./kit.js').Screen} */
export function callMailScreen() {
  const m = room();
  if (!m) return { hd: pageTop('Mail to look at'), bd: loading('Opening the open call') };
  const proj = openOne(m), who = new Map(m.ocList().map((/** @type {any} */ c) => [c.id, c])), into = (proj?.inbox || []).filter((/** @type {any} */ p) => who.has(p.contributorId)), out = (proj?.outbox || []).filter((/** @type {any} */ p) => who.has(p.contributorId));
  const what = { cmykSent: 'Asks for the files', preorderSent: 'The pre-order email' };
  return {
    hd: pageTop('Mail to look at'),
    bd: `${into.length ? sec('They wrote back') + into.map((/** @type {any} */ p) => { const c = /** @type {any} */ (who.get(p.contributorId)); return `<div class="card"><h2>${esc(nameOf(c))}</h2><p class="in1">${esc(found(OC_INBOX_LABELS[p.type] || p.type))}${p.creditName ? `: “${esc(p.creditName)}”` : ''}</p><div class="acts">${btn('Right', on.click('phoneCallAnswer', p.id, true), 'k w s')}${btn('Not that', on.click('phoneCallAnswer', p.id, false), 'i w s')}</div></div>`; }).join('') : ''}
      ${out.length ? sec('Ready to send') + list(out.map((/** @type {any} */ e) => { const c = /** @type {any} */ (who.get(e.contributorId)); return row({ t: nameOf(c), d: what[e.stageKey] || 'An email', pic: `<span class="av">${ic('mail')}</span>`, act: tool('call-do', 'ocComposeStageEmail', c.id, e.stageKey) }); })) : ''}
      ${into.length || out.length ? '' : note('Nothing waiting. New answers show up here after the app has looked in Gmail.', 'ok')}`,
    ft: out.length > 1 ? btn('Send them all', tool('call-do', 'ocOutboxSendAll'), 'k w') : '',
  };
}
/** @param {string} id @returns {import('./kit.js').Screen} */
export function callerScreen(id) {
  const m = room();
  if (!m) return { hd: pageTop('Artist'), bd: loading('Opening the open call') };
  const c = m.ocList().find((/** @type {any} */ x) => x.id === id);
  if (!c) return { hd: pageTop('Artist'), bd: note('They aren’t in this open call any more.') };
  const at = ocRowStatus_(c), states = ocStageStates(c), next = ocNextEmailKey(c, by), photos = Array.isArray(c.photos) ? c.photos : [], picked = c.selectedPhotos || [], answers = (openOne(m)?.inbox || []).filter((/** @type {any} */ p) => p.contributorId === id).length;
  const WORD = { selectionSent: 'Send “You’re in”', cmykSent: 'Ask for the files', preorderSent: 'Send the pre-order email', nudgeCredit: 'Send a reminder', nudgeFiles: 'Send a reminder' };
  return {
    hd: pageTop('Artist', dots(sheet('caller', id))),
    bd: `${big(esc(nameOf(c)), esc(plain(at.text)))}
      ${answers ? `<button type="button" class="late fullw between" ${to('callmail')}><span class="b6 grow">${many(answers, 'answer')} to look at</span>${ic('next')}</button>` : ''}
      ${sec('Steps')}<p class="sm by">Press one to tick it by hand.</p>${OC_STAGES.map((s, i) => `<button type="button" class="pick" ${on.click('phoneCallStep', id, s.key)} aria-pressed="${states[i] === 'done'}"><span class="box">${ic('check')}</span><span class="m"><span class="b6 blk">${esc(s.label)}</span>${states[i] === 'you' ? '<span class="sm blk">Your move</span>' : states[i] === 'artist' ? '<span class="sm blk">Waiting on them</span>' : ''}</span></button>`).join('')}
      ${photos.length ? `${sec('Photos')}<p class="sm by">The ticked ones are named in your emails.</p>${photos.map((/** @type {string} */ p, /** @type {number} */ i) => `<button type="button" class="pick" ${on.click('phoneCallPhoto', id, i)} aria-pressed="${picked.includes(p)}"><span class="box">${ic('check')}</span><span class="m b6">${esc(p)}</span></button>`).join('')}` : ''}
      ${sec('Their details')}${list([row({ t: c.email || 'No email yet', d: 'Email', warn: !c.email, pic: `<span class="av">${ic('mail')}</span>`, act: tool('call-do', 'openOcEditModal', id) }), row({ t: c.creditName || 'Not given yet', d: 'Credited as', pic: `<span class="av">${ic('person')}</span>`, act: tool('call-do', 'openOcEditModal', id) }), c.notes ? row({ t: c.notes, d: 'Your note', pic: `<span class="av">${ic('pencil')}</span>`, act: tool('call-do', 'openOcEditModal', id) }) : '', row({ t: 'Your conversation', d: c.gmailThreadId ? 'Read it and answer' : 'No Gmail conversation yet', pic: `<span class="av">${ic('chat')}</span>`, act: tool('call-page', id) })])}`,
    ft: next ? btn(WORD[next], tool('call-do', next.startsWith('nudge') ? 'ocComposeNudge' : 'ocComposeStageEmail', id, next), 'k w') : '',
  };
}
/** @param {string} id @returns {import('./kit.js').Sheet} */
export function callerSheet(id) {
  const c = openCallScreen.module()?.ocList().find((/** @type {any} */ x) => x.id === id);
  if (!c) return { t: 'Artist', b: note('They aren’t in this open call any more.') };
  return {
    t: esc(nameOf(c)),
    b: list([
      item('Change their details', 'pencil', tool('call-do', 'openOcEditModal', id)), item('Look for their answer', 'mail', tool('call-do', 'ocScanRepliesSingle', id)), item('Add a photo', 'image', tool('call-page', id)),
      c.undeliverable ? item('The address works again', 'undo', tool('call-do', 'ocClearUndeliverable', id)) : '', item('Remove them', 'bin', tool('call-drop', id), 'Asks first'),
    ]),
  };
}
