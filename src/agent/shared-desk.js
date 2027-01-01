// The morning note, the owner's rules and the record are one for both apps. They live with the website's Assistant
// (docs/website-link.md › One note, one set of rules, one record); this keeps the last copy on the device, so the page
// opens at once and still says something useful with no connection.
import { getLocalStorage } from '../data/device.js';
import { askStockroomClaude } from '../lib/claude-chat.js';
import { toKeep } from './record.js';

const FRESH = 20 * 60000;
const TELL_DAYS = 14;
const TELL_AT_ONCE = 10;

const words = (e) => {
  if (e?.status === 401) return 'Sign in again to reach the website.';
  if (e?.status === 0) return 'The website could not be reached. Check your connection.';
  const said = String(e?.message || '').trim();
  return e?.__alreadyFriendly && said ? `${said[0].toUpperCase()}${said.slice(1)}${/[.!?]$/.test(said) ? '' : '.'}` : 'The website could not be reached just now.';
};
const sum = (text) => {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

export function sharedDesk(uid, { ask = askStockroomClaude, storage = getLocalStorage(), now = () => Date.now(), online = () => navigator.onLine } = {}) {
  const NOTE = `lm-agent-note:${uid}`;
  const TOLD = `lm-agent-told:${uid}`;
  const read = (key) => { try { return JSON.parse(storage.getItem(key) || 'null'); } catch { return null; } };
  const write = (key, value) => { try { storage.setItem(key, JSON.stringify(value)); } catch { /* a full or private browser keeps nothing */ } };
  const kept = read(NOTE);
  /** off: the website's Assistant is switched off. problem: why the last try failed. */
  const state = { note: kept?.note || null, rules: kept?.rules || [], goals: kept?.goals || [], hushed: kept?.hushed || [], off: kept?.off === true, problem: '', readAt: kept?.readAt || 0 };
  const call = (payload) => ask({ op: 'website', ...payload });
  const remember = () => write(NOTE, { note: state.note, rules: state.rules, goals: state.goals, hushed: state.hushed, off: state.off, readAt: state.readAt });

  const closedHere = new Set();
  let loading = null;
  /** Reads the note and the rules, unless they were read a moment ago. True when anything was read. */
  function load({ force = false } = {}) {
    if (loading) return loading;
    const sameDay = new Date(state.readAt).toDateString() === new Date(now()).toDateString();
    if (!online() || (!force && sameDay && now() - state.readAt < FRESH)) return Promise.resolve(false);
    loading = call({ note: 2 })
      .then((out) => {
        const goals = out.goals || [];
        // One finished or stopped just now stays in sight, so a slip can be put right.
        const closed = state.goals.filter((g) => closedHere.has(g.id) && g.status !== 'open' && !goals.some((o) => o.id === g.id));
        Object.assign(state, { note: out.note || null, rules: out.rules || [], goals: [...goals, ...closed], hushed: out.hushed || [], off: false, problem: '', readAt: now() });
      })
      .catch((e) => {
        if (e?.off) Object.assign(state, { note: null, rules: [], goals: [], hushed: [], off: true, problem: '', readAt: now() });
        else state.problem = words(e);
      })
      .then(() => { remember(); return true; })
      .finally(() => { loading = null; });
    return loading;
  }
  /** Today's note only: yesterday's list is not shown as this morning's. */
  const today = () => (state.note && new Date(state.note.at || state.readAt).toDateString() === new Date(now()).toDateString() ? state.note : null);

  async function change(payload, take, offline) {
    if (!online()) throw Error(offline);
    try {
      take(await call(payload));
      remember();
    } catch (e) {
      throw Error(words(e));
    }
  }
  const rule = (payload) => change(payload, (out) => { state.rules = out.rules || []; }, 'Connect to the internet to change your rules.');
  /** The owner's own tick on an open job ({ id, step, done }), or its stop ({ id, stop }). The list keeps its order. */
  const goal = (answer) => change({ goal: answer }, (out) => {
    const now = new Map((out.goals || []).map((g) => [g.id, g]));
    if (now.get(answer.id)?.status !== 'open') closedHere.add(answer.id);
    state.goals = [...state.goals.map((g) => now.get(g.id) || g), ...[...now.values()].filter((g) => !state.goals.some((o) => o.id === g.id))];
    if (state.note) state.note = { ...state.note, items: state.note.items.filter((i) => i.id !== `goal-${answer.id}`) };
  }, 'Connect to the internet to tick this off.');
  /** Stops mentioning something that looks wrong, or mentions it again. */
  const hush = ({ key, title }, quiet) => change({ hush: { key, title, quiet } }, (out) => {
    state.hushed = out.hushed || [];
    if (quiet && state.note) state.note = { ...state.note, items: state.note.items.filter((i) => i.hush !== key) };
  }, 'Connect to the internet first.');
  async function record({ words: said = '', kind = '', before = '' } = {}) {
    if (!online()) throw Error("You're offline, so only this app's part is shown.");
    try {
      return await call({ record: { words: said, kind, before } });
    } catch (e) {
      throw Object.assign(Error(e?.off ? 'The website\'s Assistant is off, so only this app\'s part is shown.' : words(e)), { off: e?.off });
    }
  }
  /** Tells the website about this app's own entries, each only when something in it is new. */
  async function tell(entries) {
    if (!online() || state.off) return 0;
    const told = read(TOLD) || {};
    const since = new Date(now() - TELL_DAYS * 86400000).toISOString();
    const next = {};
    let sent = 0;
    for (const e of entries) {
      if (e.changeId || e.at < since) continue;
      const keep = toKeep(e);
      const print = sum(JSON.stringify(keep));
      if (told[e.key] === print || sent >= TELL_AT_ONCE) {
        if (told[e.key]) next[e.key] = told[e.key];
        continue;
      }
      try {
        await call({ keep });
        next[e.key] = print;
        sent++;
      } catch {
        // It is told next time. One failure means the rest would fail too.
        write(TOLD, { ...told, ...next });
        return sent;
      }
    }
    write(TOLD, next);
    return sent;
  }
  return { state, load, today, addRule: (text) => rule({ addRule: text }), dropRule: (id) => rule({ dropRule: id }), goal, hush, record, tell };
}
