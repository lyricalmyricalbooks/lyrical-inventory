// The morning note, the owner's rules and the record are one for both apps. They live with the website's Assistant
// (docs/website-link.md › One note, one set of rules, one record); this keeps the last copy on the device, so the page
// opens at once and still says something useful with no connection.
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

export function sharedDesk(uid, { ask = askStockroomClaude, storage = localStorage, now = () => Date.now(), online = () => navigator.onLine } = {}) {
  const NOTE = `lm-agent-note:${uid}`;
  const TOLD = `lm-agent-told:${uid}`;
  const read = (key) => { try { return JSON.parse(storage.getItem(key) || 'null'); } catch { return null; } };
  const write = (key, value) => { try { storage.setItem(key, JSON.stringify(value)); } catch { /* a full or private browser keeps nothing */ } };
  const kept = read(NOTE);
  /** off: the website's Assistant is switched off. problem: why the last try failed. */
  const state = { note: kept?.note || null, rules: kept?.rules || [], off: kept?.off === true, problem: '', readAt: kept?.readAt || 0 };
  const call = (payload) => ask({ op: 'website', ...payload });
  const remember = () => write(NOTE, { note: state.note, rules: state.rules, off: state.off, readAt: state.readAt });

  let loading = null;
  /** Reads the note and the rules, unless they were read a moment ago. True when anything was read. */
  function load({ force = false } = {}) {
    if (loading) return loading;
    const sameDay = new Date(state.readAt).toDateString() === new Date(now()).toDateString();
    if (!online() || (!force && sameDay && now() - state.readAt < FRESH)) return Promise.resolve(false);
    loading = call({ note: true })
      .then((out) => {
        Object.assign(state, { note: out.note || null, rules: out.rules || [], off: false, problem: '', readAt: now() });
      })
      .catch((e) => {
        if (e?.off) Object.assign(state, { note: null, rules: [], off: true, problem: '', readAt: now() });
        else state.problem = words(e);
      })
      .then(() => { remember(); return true; })
      .finally(() => { loading = null; });
    return loading;
  }
  /** Today's note only: yesterday's list is not shown as this morning's. */
  const today = () => (state.note && new Date(state.note.at || state.readAt).toDateString() === new Date(now()).toDateString() ? state.note : null);

  async function rule(payload) {
    if (!online()) throw Error('Connect to the internet to change your rules.');
    try {
      state.rules = (await call(payload)).rules || [];
      remember();
    } catch (e) {
      throw Error(words(e));
    }
  }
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
  return { state, load, today, addRule: (text) => rule({ addRule: text }), dropRule: (id) => rule({ dropRule: id }), record, tell };
}
