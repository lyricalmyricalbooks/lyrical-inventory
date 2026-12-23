// The readers: who has bought, who is on the mailing list and who asked not to be. The AI is shown what each one bought and
// how they stand, never a name or an address. Pure; readers-saves.js does what was pressed.
import { text, words } from '../change-words.js';
import { BACK, EMAIL, IDS, S, STOP, letter, plural, sign, some } from './frame.js';

const each = (n) => plural(n, 'reader');
const who = (r) => r.name || r.email;
const them = (found) => (found.length === 1 ? text(who(found[0].rec), 60) : each(found.length));
const allOf = (found) => some(found.map((h) => [h.rec.name, h.rec.email].filter(Boolean).join(', ')), 20);
export const readerId = (email) => `reader::${sign(String(email || '').trim().toLowerCase())}`;

const kinds = {
  reader: {
    fields: ['name', 'email', 'listed', 'out'], about: 'reader (someone who bought, or is on the mailing list, found by the name or address the owner used)',
    records: (f) => f.readers.map((r) => ({ id: readerId(r.email), bookId: '', rec: { ...r, date: r.last || r.added || '', hidden: `${r.name || ''} ${r.email}` } })),
    seen: (id, r) => ({ id, orders: r.orders, copies: r.units, books: r.books, spent: r.spend, lastBought: r.last || 'never', mailingList: r.out ? 'unsubscribed' : r.listed ? 'on it' : 'not on it' }),
  },
};

const steps = {
  add_readers: {
    about: 'reader', many: true, maybe: true, fromGiven: true, ask: 'Which reader is it?',
    read(press, args) {
      if (args.everyoneWhoBought) { press.all = true; return ''; }
      const people = (Array.isArray(args.people) ? args.people : []).slice(0, 500).map((p) => ({ name: text(p?.name, 90), email: text(p?.email, 120) }));
      if (people.some((p) => !EMAIL.test(p.email))) return 'Each one needs an email address. Ask the owner for the one that is missing.';
      if (people.length) press.people = people;
      return people.length || press.ids ? '' : 'Who is it? Give ids from lookUpRecords, or people with their email addresses.';
    },
    plan(r, _ctx, f, found) {
      const known = new Map(f.readers.map((x) => [x.email.toLowerCase(), x]));
      const asked = r.all ? f.readers.filter((x) => x.orders && !x.out) : [...found.map((h) => h.rec), ...(r.people || [])];
      const unique = [...new Map(asked.map((p) => [p.email.toLowerCase(), p])).values()];
      const out = unique.filter((p) => known.get(p.email.toLowerCase())?.out);
      const fresh = unique.filter((p) => !known.get(p.email.toLowerCase())?.listed && !known.get(p.email.toLowerCase())?.out);
      if (!fresh.length) return STOP(out.length ? `${out.length === 1 ? 'They have' : 'They have all'} unsubscribed. Sign them up again first, if they asked for it.` : unique.length ? 'They are on the list already.' : 'Nobody new has bought yet.');
      return {
        quiet: `Add ${each(fresh.length)}`, button: `Add ${fresh.length === 1 ? text(who(fresh[0]), 60) : each(fresh.length)}`, title: 'Add to your mailing list', summary: `${each(fresh.length)} added to the mailing list`,
        says: [{ label: 'Who', text: some(fresh.map((p) => [p.name, p.email].filter(Boolean).join(', ')), 20) }, ...(out.length ? [{ label: 'Left out', text: `${each(out.length)} who unsubscribed` }] : [])],
        warn: r.all || found.length ? '' : 'Add only people who said yes to your newsletter.', state: sign(fresh.map((p) => p.email)), back: 'You can take them off again afterwards.', people: fresh.map((p) => ({ name: p.name, email: p.email })),
      };
    },
  },
  take_off_list: {
    about: 'reader', many: true, ask: 'Which reader is it?',
    plan(_r, _ctx, _f, all) {
      const found = all.filter((h) => h.rec.listed);
      if (!found.length) return STOP('They are not on the mailing list.');
      return { quiet: `Take ${each(found.length)} off`, button: `Take ${them(found)} off the list`, title: 'Take off your mailing list', summary: `${each(found.length)} taken off the mailing list`, says: [{ label: 'Who', text: allOf(found) }], warn: 'Their sales stay as they are.', state: '', back: 'You can add them again afterwards.' };
    },
  },
  unsubscribe_reader: {
    about: 'reader', many: true, ask: 'Which reader is it?',
    plan(_r, _ctx, _f, all) {
      const found = all.filter((h) => !h.rec.out);
      if (!found.length) return STOP('They are unsubscribed already.');
      return { quiet: `Unsubscribe ${each(found.length)}`, button: `Unsubscribe ${them(found)}`, title: 'Stop newsletters to a reader', summary: `${each(found.length)} unsubscribed`, says: [{ label: 'Who', text: allOf(found) }], warn: 'No newsletter or open call email goes to them any more. Emails about an order still do.', state: '', back: BACK };
    },
  },
  subscribe_again: {
    about: 'reader', many: true, ask: 'Which reader is it?',
    plan(_r, _ctx, _f, all) {
      const found = all.filter((h) => h.rec.out);
      if (!found.length) return STOP('They have not unsubscribed.');
      return { quiet: `Subscribe ${each(found.length)} again`, button: `Subscribe ${them(found)} again`, title: 'Let newsletters go to a reader again', summary: `${each(found.length)} subscribed again`, says: [{ label: 'Who', text: allOf(found) }], warn: 'They asked not to get newsletters. Press only if they have asked for them again.', state: '', back: BACK };
    },
  },
  new_buyers_join: {
    read(press, args) { press.on = args.on !== false; return ''; },
    plan(r, _ctx, f) {
      if (f.autoAdd === r.on) return STOP(r.on ? 'New buyers join by themselves already.' : 'New buyers do not join by themselves now.');
      const now = r.on ? f.readers.filter((x) => x.orders && !x.listed && !x.out && !x.removed).length : 0;
      return { button: r.on ? 'Let new buyers join by themselves' : 'Stop adding new buyers', title: 'New buyers and your mailing list', summary: r.on ? 'New buyers join the mailing list by themselves' : 'New buyers no longer join the mailing list by themselves', says: r.on ? [{ label: 'Joining now', text: now ? each(now) : 'Nobody new' }] : [], warn: '', state: '', back: BACK };
    },
  },
  save_newsletter: {
    about: 'newsletter', maybe: true, ask: 'Which newsletter is it?',
    read(press, args, _ctx, f) {
      if (args.group && !Object.hasOwn(f.groups, args.group)) return 'Who is it for: mailing_list, repeat_buyers, big_spenders or all_buyers?';
      if (args.group) press.group = args.group;
      if (args.subject) press.subject = text(args.subject, 160);
      if (args.words) press.words = letter(args.words);
      return press.id || (press.subject && press.words) ? '' : 'It needs a subject and its words.';
    },
    plan(r, _ctx, f, [h]) {
      if (h?.rec.status === 'sent') return STOP('That newsletter has gone out already.');
      const segment = r.group ? f.groups[r.group][0] : h?.rec.segment || 'all-curated';
      return { button: 'Keep it as a draft', title: h ? 'Change a newsletter' : 'Write a newsletter for later', summary: `Newsletter “${words(r.subject ?? h?.rec.subject, 90)}” kept as a draft`, says: [{ label: 'For', text: Object.values(f.groups).find(([k]) => k === segment)?.[1] || 'One reader' }], warn: 'Nothing is sent.', edit: [{ name: 'subject', label: 'Subject', max: 160, lines: 1, value: r.subject ?? h?.rec.subject ?? '' }, { name: 'words', label: 'The newsletter', max: 6000, lines: 9, value: r.words ?? h?.rec.body ?? '' }], state: h ? sign([h.rec.subject, h.rec.body]) : '', back: BACK, segment };
    },
  },
  find_buyers: {
    read(press, args, _ctx, f) { press.older = !!args.older; return f.stripe ? '' : 'Stripe is not connected in this app yet.'; },
    plan: (r) => ({ button: r.older ? 'Look further back' : 'Look for buyers in Stripe', title: 'Find readers who paid by card', summary: 'Buyers looked for in Stripe', says: [], warn: '', state: '', back: 'It only reads. Nobody is put on your mailing list.' }),
  },
};

export const readers = {
  name: 'readers', opening: 'Your readers are still opening. Try again in a moment.', kinds, steps,
  tool: {
    name: 'readerStep',
    description: 'One step with readers and the mailing list, on a card with one button only the owner presses. Find a reader first with lookUpRecords (kind reader) by the name or address the owner said, and use the id; you never see a name. do: add_readers (to the mailing list: ids, or people with their email addresses, or everyoneWhoBought), take_off_list (ids), unsubscribe_reader (ids: no newsletters any more), subscribe_again (ids: only when they asked), new_buyers_join (on: new buyers go on the list by themselves), save_newsletter (a draft for later, nothing sent: subject and words you write from what the owner said, or a newsletter id with what changes), find_buyers (reads who paid by card in Stripe, only when the owner asks to look there; older looks further back). Sending a newsletter is prepareButton: its all_buyers group already holds everyone who bought, so nobody is looked for first.',
    parameters: {
      type: 'OBJECT', required: ['do'],
      properties: {
        do: { type: 'STRING', enum: Object.keys(steps) }, id: S, ids: IDS, people: { type: 'ARRAY', items: { type: 'OBJECT', properties: { name: S, email: S } } },
        everyoneWhoBought: { type: 'BOOLEAN' }, on: { type: 'BOOLEAN' }, older: { type: 'BOOLEAN' }, subject: S, words: S, group: { ...S, description: 'mailing_list, repeat_buyers, big_spenders or all_buyers' },
      },
    },
  },
};
