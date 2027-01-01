// Every server the practice copy would ask, answered here. Rates and the assistant get a made-up answer so the screens that
// need one work; anything that would send, charge or buy is told plainly that nothing was sent.
import { NOTHING_SENT, notice } from './guards.js';

const RATES = { CAD: 1, USD: 0.72, EUR: 0.66, GBP: 0.56, AUD: 1.09, JPY: 108, CHF: 0.63, MXN: 13.1 };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const rates = (from) => Object.fromEntries(Object.entries(RATES).map(([c, n]) => [c, Math.round(n / (RATES[from] || 1) * 1e6) / 1e6]));

/** @type {() => any} the app, once it has started: what its books say, for the assistant to answer from */
let shop = () => null;
export const answerFrom = (fn) => { shop = fn; };

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[^a-z0-9 ]/g, '');
const cad = (n) => `CA$${(Math.round(n * 100) / 100).toLocaleString('en-CA')}`;
/** What the last message asks, and what has come back from the app's own tools since. */
function asked(messages) {
  const last = messages.at(-1), back = last?.content?.find?.((b) => b.type === 'tool_result');
  const said = [...messages].reverse().flatMap((m) => (m.role === 'user' ? m.content : [])).find((b) => b.type === 'text')?.text || '';
  return { said, back };
}
/** The assistant. It reads the made-up books, and stages a change only through the app's own list that waits for a yes. */
function assistant({ messages = [], tools = [] }) {
  const { said, back } = asked(messages), q = fold(said.split('\n').at(-1) || said), books = shop() ? Object.values(shop().BOOKS).filter((b) => shop().states[b.id]) : [];
  const say = (text) => [{ type: 'text', text }];
  if (back) return say('It’s ready for you to look at. Nothing changes until you say yes.');
  const book = books.find((b) => fold(b.title).split(' ').some((w) => w.length > 4 && q.includes(w))), figure = /(\d+(?:\.\d\d?)?)/.exec(said.replace(/#\d+/g, ''));
  if (book && figure && /price|sell for|charge|cost/.test(q) && tools.some((t) => t.name === 'proposeEdits')) return [{ type: 'text', text: 'I’ve set it out for you.' }, { type: 'tool_use', id: 'try-1', name: 'proposeEdits', input: { summary: `${book.title} at CA$${figure[1]}`, edits: [{ target: 'book', id: book.id, field: 'listPrice', value: figure[1], reason: 'You asked for it' }] } }];
  const sold = books.map((b) => ({ b, n: shop().states[b.id].hist.filter((h) => !h.voided && Date.now() - Date.parse(h.date) < 31 * 86400000).reduce((n, h) => n + h.qty, 0) })).sort((a, b) => b.n - a.n);
  if (/reprint|run out|low|left|stock/.test(q)) return say(`These are lowest on the shelf: ${books.map((b) => ({ t: b.title, n: shop().states[b.id].stock })).sort((a, b) => a.n - b.n).slice(0, 4).map((x) => `${x.t} (${x.n})`).join(', ')}.`);
  if (/owe|paid|invoice|shop|late/.test(q)) { const due = books.flatMap((b) => (shop().states[b.id].invoices || []).filter((i) => i.status !== 'paid')); return say(due.length ? `${due.length} invoices are waiting: ${due.map((i) => `${i.storeName}, ${i.num}, ${i.currency === 'EUR' ? `€${i.total}` : cad(i.total)}`).join('; ')}.` : 'Nobody owes you anything right now.'); }
  if (/sold|sell|sale|month|best/.test(q)) return say(`In the last month: ${sold.filter((x) => x.n).slice(0, 5).map((x) => `${x.b.title}, ${x.n}`).join('; ')}.`);
  return say('This is the practice page, so I only know its made-up books. Ask me what sold, what is running low, which shops owe you, or to change a price.');
}
const receipt = () => ({ vendor: 'Ink and Paper Co', date: new Date().toLocaleDateString('en-CA'), amount: 23.45, currency: 'CAD', description: 'Packing paper', reference: 'IP-2045', category: 'Packaging Materials', confidence: 0.93, subtotal: 20.75, tax: 2.7, taxIncluded: false, uncertain: [] });

/** @param {any} input @param {any} [init] */
export async function practiceFetch(input, init = {}) {
  const url = String(input?.url || input), method = String(init.method || input?.method || 'GET').toUpperCase(), host = (() => { try { return new URL(url, document.baseURI).host; } catch { return ''; } })();
  if (host === 'open.er-api.com') return json({ result: 'success', time_last_update_unix: Math.floor(Date.now() / 1000), base_code: url.split('/').at(-1), rates: rates(url.split('/').at(-1)) });
  if (host === 'api.frankfurter.dev') { const p = new URL(url).searchParams, day = new URL(url).pathname.split('/').at(-1); return json({ amount: 1, base: p.get('from'), date: day === 'latest' ? new Date().toLocaleDateString('en-CA') : day, rates: rates(p.get('from')) }); }
  if (url.endsWith('/stockroomClaude')) {
    const body = JSON.parse(init.body || '{}'), meter = { configured: true, spentMicros: 0, capDollars: 5, requests: 0, rest: '' };
    if (body.op !== 'message' && body.op !== 'read') return json({ ok: true, meter });
    const picture = (body.messages || []).some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'image' || b.type === 'document'));
    return json({ ok: true, meter, message: { model: 'practice', stop_reason: 'end_turn', content: picture || body.op === 'read' ? [{ type: 'text', text: JSON.stringify(receipt()) }] : assistant(body) } });
  }
  if (method !== 'GET') notice(NOTHING_SENT);
  return json({ ok: false, error: NOTHING_SENT, message: NOTHING_SENT }, 503);
}
