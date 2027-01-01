// The assistant's page: Chat, Record and (on a phone) Your rules. It owns the page's own buttons and what is showing;
// everything that changes the shop still goes through desk.js. The conversation itself belongs to intel.js, so its
// parts are moved into this page while it is up and put back where they were when it goes.
import { sharedDesk } from './shared-desk.js';
import { localEntries, mergeRecord, websiteEntries } from './record.js';
import { ICONS, noteRows, renderNote, renderRules, renderYes, renderYesBar } from './views/note-view.js';
import { renderEntry, renderFind, renderRecordList } from './views/record-view.js';
import { renderOpenJobs } from './views/jobs-view.js';
import { JOB_MENU } from './jobs.js';
import { createGiven } from './given.js';
import { websiteAdmin } from '../lib/app-switch.js';
import './home.css';
import './answers.css';

const CONVERSATION = ['#intel-disclosure', '#intel-privacy-line', '#intel-notice', '.intel-panel'];
const JUST_NOW = 3600000;
const el = (id) => document.getElementById(id);
const wide = () => window.matchMedia?.('(min-width: 1024px)').matches !== false;

/** The home screen's tiles, still empty. */
function buildHome(esc) {
  const desk = document.createElement('section');
  desk.className = 'ag-desk';
  desk.hidden = true;
  desk.innerHTML = `<section class="ag-tile ag-chat" aria-label="Chat">
      <div class="ag-talk-head"><button type="button" class="ag-b ag-b-sm" data-agent="today">Today's list</button><span data-slot="model"></span><button type="button" class="ag-b ag-b-sm" data-agent="new-chat">New chat</button></div>
      <div class="ag-scroll"><div data-slot="draft"></div><div class="ag-note" data-part="note"></div><div class="ag-open-small ag-phone-only" data-part="jobs-small"></div><div data-slot="conversation"></div><div id="ag-home-ledger"></div><div data-part="yes-bar"></div></div>
      <div class="ag-given-wrap" data-slot="given" hidden></div>
      <form class="ag-asks" id="ag-ask-form"><button type="button" class="ag-round ag-jobs" popovertarget="ag-jobs" aria-label="Add a file or pick a job" title="Add a file or pick a job">${ICONS.add}</button><label class="sr-only" for="ag-ask">Ask, or tell me what happened</label>
        <textarea id="ag-ask" rows="1" enterkeyhint="send" autocomplete="off" placeholder="Ask, or tell me what happened"></textarea>
        <button type="button" class="ag-round ag-mic" data-agent="voice" data-key="home" aria-label="Speak" title="Speak">${ICONS.mic}</button>
        <button type="submit" class="ag-round ag-send" aria-label="Ask" title="Ask">${ICONS.send}</button>
        <button type="button" class="ag-round ag-send ag-stop" data-agent="stop" aria-label="Stop" title="Stop" hidden>${ICONS.stop}</button></form>
      <div class="cl-menu ag-jobs-menu" id="ag-jobs" popover aria-label="Add a file or pick a job"><button type="button" class="cl-menu-item ag-jobs-file" data-agent="given-pick"><span><strong>Give it a file</strong><small>A spreadsheet or a saved message. You can also paste one</small></span></button>${JOB_MENU.map((j, i) => `<button type="button" class="cl-menu-item" data-agent="job-pick" data-key="${i}"><span><strong>${esc(j.title)}</strong><small>${esc(j.sub)}</small></span></button>`).join('')}</div>
      <input type="file" id="ag-given-file" hidden accept=".xlsx,.csv,.tsv,.txt" aria-label="A file for the assistant">
    </section>
    <div class="ag-side"><section class="ag-tile ag-yes" data-part="yes" aria-label="Needs your yes"></section><section class="ag-tile ag-open" data-part="jobs" aria-label="Open jobs"></section><section class="ag-tile ag-rules" data-part="rules" aria-label="Your rules"></section></div>
    <section class="ag-tile ag-record" aria-label="Record">${renderFind({ esc })}<div class="ag-record-scroll" data-part="record"></div></section>
    <section class="ag-tile ag-detail" data-part="detail" aria-label="One entry"></section>`;
  return desk;
}

/**
 * host: { uid, esc, patch(node, html), listen, records(), needs(), ready(), resting(), busyWith() (a card is being
 * checked), linked() (the website answers), planned(job, words), plans(), fixHtml, intel(), warn, clearError, ask, teach(id, wanted), forget(id) }.
 */
export function createHome(host) {
  const { esc, patch, listen } = host;
  const shared = host.shared || sharedDesk(host.uid);
  const desk = buildHome(esc);
  const part = (name) => desk.querySelector(`[data-part="${name}"]`);
  const slot = (name) => desk.querySelector(`[data-slot="${name}"]`);

  const given = createGiven({ node: slot('given'), esc, changed: () => placeholder() });

  let view = 'chat';
  let talking = null;
  let busy = false;
  let open = '';
  const mark = { open: false, busy: false, problem: '' };
  const unmark = () => Object.assign(mark, { open: false, busy: false, problem: '' });
  const rules = { adding: false, busy: false, problem: '', gone: null };
  const goals = { open: '', busy: false, problem: '' };
  const quiet = { last: null, busy: false, problem: '' };
  const log = { entries: [], changes: [], more: false, words: '', kind: '', loading: false, loaded: false, problem: '' };

  // ── the conversation's own parts ──
  const homes = new Map();
  function wrap() {
    if (homes.size) return;
    const tab = el('tab-intel');
    const take = (node, into) => {
      if (!node) return;
      const mark = document.createComment('assistant');
      node.before(mark);
      homes.set(node, mark);
      into.append(node);
    };
    for (const sel of CONVERSATION) take(tab.querySelector(sel), slot('conversation'));
    take(el('intel-model-switch'), slot('model'));
  }
  function unwrap() {
    for (const [node, mark] of homes) mark.replaceWith(node);
    homes.clear();
  }

  const chatting = () => Boolean(el('intel-thread')?.querySelector('.intel-msg.is-you'));
  // A conversation from the last hour is carried on; after that the page opens on today's list.
  const showsTalk = () => {
    if (talking === null) talking = chatting() && Date.now() - (host.intel()?.lastIntelMessageAt?.() || 0) < JUST_NOW;
    return talking || busy;
  };
  const list = () => mergeRecord(localEntries(host.records()), websiteEntries(log), log);

  function measure() {
    const top = Math.round(desk.getBoundingClientRect().top + (window.scrollY || 0));
    if (top > 0) desk.style.setProperty('--ag-top', `${top}px`);
  }

  function placeholder() {
    desk.querySelector('#ag-ask').setAttribute('placeholder', given?.part() ? 'What should I do with it?' : talking || busy ? 'Ask a follow-up' : desk.offsetWidth && desk.offsetWidth < 480 ? 'Ask or tell me' : 'Ask, or tell me what happened');
  }

  function paintNote(needs) {
    const note = shared.today();
    const waiting = !note && !shared.state.off && !shared.state.problem && loading;
    const rows = host.ready() ? noteRows({ note, goals: shared.state.goals, shop: needs.filter((r) => r.group !== 'yes'), websiteAdmin: websiteAdmin() }) : [];
    patch(part('note'), renderNote({
      rows, ready: host.ready(), waiting, both: Boolean(note) || waiting, missing: note?.missing === true,
      problem: note ? '' : shared.state.problem, resting: host.resting(), last: chatting() && !showsTalk(), quiet: quiet.last, wrong: quiet.problem, esc, fixHtml: host.fixHtml,
    }));
  }
  function paintRecord() {
    const entries = list();
    if (wide() && !entries.some((e) => e.key === open)) open = entries[0]?.key || '';
    patch(part('record'), renderRecordList({
      entries, open, more: log.more, loading: log.loading, problem: log.problem, searching: Boolean(log.words || log.kind), esc,
    }));
    const entry = entries.find((e) => e.key === open);
    desk.dataset.entry = entry ? 'open' : '';
    patch(part('detail'), entry ? renderEntry({ entry, websiteAdmin: websiteAdmin(), mark, esc }) : '');
  }
  function paint() {
    const needs = host.needs();
    const yes = needs.filter((r) => r.group === 'yes');
    desk.dataset.view = view;
    const talks = showsTalk() ? 'on' : '';
    const opened = desk.dataset.talk !== talks;
    desk.dataset.talk = talks;
    desk.dataset.card = host.busyWith() ? 'on' : '';
    desk.querySelector('.ag-stop').hidden = !busy;
    desk.querySelector('.ag-send:not(.ag-stop)').hidden = busy;
    desk.querySelector('.ag-mic').hidden = busy;
    desk.querySelector('.ag-jobs').hidden = busy;
    // The jobs need the website; a file can be read without it.
    for (const b of desk.querySelectorAll('[data-agent="job-pick"]')) b.hidden = !host.linked?.();
    placeholder();
    paintNote(needs);
    patch(part('yes'), renderYes({ rows: yes, esc }));
    part('yes').hidden = !yes.length;
    patch(part('yes-bar'), renderYesBar(yes));
    const jobs = renderOpenJobs({ goals: shared.state.off ? [] : shared.state.goals, ...goals, esc });
    for (const name of ['jobs', 'jobs-small']) {
      patch(part(name), jobs);
      part(name).hidden = !jobs;
    }
    patch(part('rules'), renderRules({ ...rules, rules: shared.state.rules, used: shared.today()?.used || [], off: shared.state.off, esc }));
    if (view === 'record') paintRecord();
    if (!desk.hidden) measure();
    if (opened && talks) toLatest();
    else if (opened) desk.querySelector('.ag-scroll').scrollTop = 0;
  }
  // The last question at the top with its answer under it, so a long answer is read from its start.
  function toLatest() {
    const last = [...desk.querySelectorAll('.intel-msg.is-you')].at(-1);
    const box = desk.querySelector('.ag-scroll');
    if (last && desk.dataset.talk) box.scrollTop += last.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
  }
  const bar = () => {
    const pill = (id, label) => `<button type="button" data-agent="view" data-key="${id}" aria-pressed="${view === id}"${id === 'rules' ? ' class="ag-phone-only"' : ''}>${label}</button>`;
    return `<div class="ag-bar"><div class="ag-seg" role="group" aria-label="What to show">${pill('chat', 'Chat')}${pill('record', 'Record')}${pill('rules', 'Your rules')}</div><button type="button" class="ag-round ag-round-tile" data-agent="page" data-key="settings" aria-label="Assistant settings" title="Settings">${ICONS.settings}</button></div>`;
  };

  // ── what the website keeps ──
  let loading = false;
  async function load(force = false) {
    if (loading) return;
    loading = true;
    const read = shared.load({ force });
    if (!shared.today()) host.redraw();
    await read;
    loading = false;
    host.redraw();
  }
  let turn = 0;
  async function loadRecord({ next = false } = {}) {
    const mine = ++turn;
    Object.assign(log, { loading: true, problem: '' });
    paintRecord();
    try {
      const out = await shared.record({ words: log.words, kind: log.kind, before: next ? log.entries.at(-1)?.at || '' : '' });
      if (mine !== turn) return;
      log.entries = next ? [...log.entries, ...(out.entries || [])] : out.entries || [];
      log.changes = next ? [...log.changes, ...(out.changes || [])] : out.changes || [];
      log.more = out.more === true;
      log.loaded = true;
    } catch (e) {
      if (mine !== turn) return;
      if (!next) Object.assign(log, { entries: [], changes: [], more: false });
      log.problem = e.message;
    }
    log.loading = false;
    if (view === 'record') paintRecord();
  }
  async function tell() {
    if (await shared.tell(localEntries(host.records())) && view === 'record' && !log.words && !log.kind && !log.loading) await loadRecord();
  }

  async function changeRules(job) {
    if (rules.busy) return;
    Object.assign(rules, { busy: true, problem: '' });
    paint();
    try {
      await job();
    } catch (e) {
      rules.problem = e.message;
    }
    rules.busy = false;
    host.redraw();
  }
  const addRule = (text) => changeRules(async () => {
    const said = String(text || '').trim();
    if (!said) throw Error('Say what the rule is.');
    await shared.addRule(said);
    Object.assign(rules, { adding: false, gone: null });
  });

  /** One answer to an open job at a time; a slip is put right with the same button. */
  async function answerGoal(key) {
    if (goals.busy) return;
    const answer = JSON.parse(key);
    Object.assign(goals, { open: answer.id, busy: true, problem: '' });
    paint();
    try {
      await shared.goal(answer);
    } catch (e) {
      goals.problem = e.message;
    }
    goals.busy = false;
    host.redraw();
  }
  async function mention(item, on) {
    if (quiet.busy) return;
    Object.assign(quiet, { busy: true, problem: '' });
    try {
      await shared.hush(item, !on);
      quiet.last = on ? null : item;
      if (on) void load(true);
    } catch (e) {
      quiet.problem = e.message;
    }
    quiet.busy = false;
    host.redraw();
  }

  /** "This was wrong": what it should have said, or "" to take that back. */
  async function markWrong(wanted) {
    if (mark.busy) return;
    const entry = list().find((e) => e.key === open);
    Object.assign(mark, { busy: true, problem: '' });
    paintRecord();
    try {
      await (wanted === null ? host.forget(entry.id) : host.teach(entry.id, wanted));
      unmark();
    } catch (e) {
      Object.assign(mark, { busy: false, problem: e.message });
    }
    paintRecord();
    if (!mark.problem) void tell().catch(() => {});
  }

  async function planned(job, words) {
    talking = true;
    host.redraw();
    await host.planned(job, words);
  }

  const acts = {
    'job-pick'(at) {
      const { job, words, title } = JOB_MENU[at];
      el('ag-jobs').hidePopover?.();
      if (job) return planned(job, title);
      const box = el('ag-ask');
      box.value = words;
      box.focus();
      box.setSelectionRange(words.length, words.length);
    },
    'given-pick'() {
      el('ag-jobs').hidePopover?.();
      el('ag-given-file').click();
    },
    'given-see': () => given.see(),
    'given-drop'() {
      given.clear();
      el('ag-ask').focus();
    },
    job(key) {
      const { job, words } = JSON.parse(key);
      return host.linked?.() ? planned(job, words) : host.ask(words);
    },
    'plan-numbers': (key) => host.plans().acts['plan-numbers'](key),
    'plan-back': (key) => host.plans().acts['plan-back'](key),
    'plan-side': (key) => host.plans().acts['plan-side'](key),
    wrong() {
      mark.open = true;
      paintRecord();
      el('ag-wrong')?.focus();
      el('ag-wrong-form')?.scrollIntoView?.({ block: 'center' });
    },
    // From under an answer: its place in the record, with the box to say what it should have said.
    async 'not-right'(id) {
      unmark();
      view = 'record';
      open = id;
      mark.open = list().some((e) => e.key === id && e.ai && !e.wrong);
      host.redraw();
      const box = el('ag-wrong');
      box?.focus();
      box?.scrollIntoView?.({ block: 'center' });
      await loadRecord();
    },
    'wrong-cancel'() {
      const box = el('ag-wrong');
      if (box) box.value = '';
      unmark();
      paintRecord();
      part('detail').querySelector('[data-agent="wrong"]')?.focus();
    },
    'wrong-back': () => markWrong(null),
    view(id) {
      view = ['record', 'rules'].includes(id) ? id : 'chat';
      if (view !== 'record' || !wide()) open = '';
      host.redraw();
      if (view === 'record') return loadRecord();
    },
    entry(id) {
      if (id !== open) unmark();
      open = id;
      paintRecord();
      if (!wide()) window.scrollTo?.(0, 0);
      part('detail').querySelector('h2')?.focus({ preventScroll: true });
    },
    'entry-close'() {
      const was = open;
      open = '';
      paintRecord();
      [...part('record').querySelectorAll('.ag-entry')].find((b) => b.dataset.key === was)?.focus();
    },
    'record-more': () => loadRecord({ next: true }),
    'record-retry': () => loadRecord(),
    today() { talking = false; host.redraw(); },
    talk() { talking = true; host.redraw(); },
    async 'new-chat'() {
      await host.intel().clearIntelThread();
      if (!chatting()) talking = false;
      host.redraw();
    },
    stop: () => host.intel().stopIntelTurn(),
    'note-retry': () => load(true),
    'goal-open'(id) {
      Object.assign(goals, { open: goals.open === id ? '' : id, problem: '' });
      paint();
    },
    'goal-tick': answerGoal,
    'goal-stop': answerGoal,
    hush: (key) => mention(JSON.parse(key), false),
    'hush-back': (key) => mention(key ? JSON.parse(key) : quiet.last, true),
    'rule-new'() {
      Object.assign(rules, { adding: true, gone: null, problem: '' });
      paint();
      el('ag-rule')?.focus();
    },
    'rule-cancel'() {
      const box = el('ag-rule');
      if (box) box.value = '';
      Object.assign(rules, { adding: false, problem: '' });
      paint();
    },
    'rule-drop': (id) => changeRules(async () => {
      const was = shared.state.rules.find((r) => r.id === id);
      await shared.dropRule(id);
      rules.gone = was || null;
    }),
    'rule-back': () => addRule(rules.gone?.text),
  };

  listen(desk, 'intel-drawn', toLatest);
  const giveFile = (file) => {
    void given.file(file);
    el('ag-ask').focus();
  };
  const chat = desk.querySelector('.ag-chat');
  const over = (on) => chat.classList.toggle('is-over', on);
  listen(chat, 'dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    over(true);
  });
  listen(chat, 'dragleave', (e) => { if (!chat.contains(e.relatedTarget)) over(false); });
  listen(chat, 'drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    over(false);
    giveFile(e.dataTransfer.files[0]);
  });
  listen(chat, 'paste', (e) => {
    if (e.target.id !== 'ag-ask') return;
    // A copied picture of cells comes with its words: the words are what counts.
    const pasted = e.clipboardData?.getData('text/plain');
    const file = e.clipboardData?.files?.[0];
    if (pasted ? given.paste(pasted) : file) e.preventDefault();
    if (!pasted && file) giveFile(file);
  });
  listen(desk, 'keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset?.planRow) {
      e.preventDefault();
      e.target.closest('.ag-plan').querySelector('[data-agent="plan-numbers"]')?.click();
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !['ag-ask', 'ag-rule', 'ag-wrong'].includes(e.target.id)) return;
    e.preventDefault();
    e.target.form.requestSubmit();
  });
  let later;
  listen(desk, 'input', (e) => {
    const row = e.target.dataset?.planRow;
    if (row) {
      const card = e.target.closest('.ag-plan');
      card.dataset.typing = 'on';
      host.plans().type(card.dataset.plan, row, e.target.value);
    }
    if (e.target.id !== 'ag-find') return;
    clearTimeout(later);
    later = setTimeout(() => { log.words = e.target.value.trim(); void loadRecord(); }, 300);
  });
  listen(desk, 'change', (e) => {
    if (e.target.id === 'ag-given-file') {
      giveFile(e.target.files?.[0]);
      e.target.value = '';
      return;
    }
    if (e.target.id !== 'ag-find-kind') return;
    log.kind = e.target.value;
    void loadRecord();
  });
  listen(window, 'resize', () => { if (!desk.hidden) measure(); });

  return {
    desk,
    shared,
    draftSlot: slot('draft'),
    given,
    bar,
    wrap,
    unwrap,
    paint,
    load,
    tell,
    acts,
    addRule,
    markWrong,
    /** Back to the chat, on the conversation when one was just asked for. */
    toChat(/** @type {{ talk?: any }} */ { talk } = {}) {
      view = 'chat';
      if (talk !== undefined) talking = talk;
    },
    busy(on) { busy = on; if (on) talking = true; },
    chatting,
    reset() { given.clear(); view = 'chat'; talking = null; busy = false; open = ''; unmark(); Object.assign(goals, { open: '', problem: '' }); Object.assign(quiet, { last: null, problem: '' }); clearTimeout(later); },
  };
}
