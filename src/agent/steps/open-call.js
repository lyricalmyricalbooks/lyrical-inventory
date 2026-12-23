// Open Call for the helper: the artists of a call for contributors, what they answered and the emails that go to them. The
// AI is shown where each one stands and never a name, an address or a photo: it finds a person by the words the owner
// used. Pure; open-call-saves.js does what was pressed.
import {
  OC_STAGES, findUnfilledMergeFields, ocCurrentStage, ocFieldWords, ocFilterCounts, ocMatchesFilter, ocNudgeTemplateKey, ocProblems, ocWaitingDays,
} from '../../lib/opencall.js';
import { text, words } from '../change-words.js';
import { BACK, EMAIL, IDS, NO_MAIL, S, STOP, keyOf, letter, plural, sign, some } from './frame.js';

/** The five emails, by the AI's word: the app's key, what the card calls it. */
export const EMAILS = {
  selected: ['selectionSent', 'the selection email'], ask_for_files: ['cmykSent', 'the request for files'], preorder: ['preorderSent', 'the pre-order email'],
  remind_credit_name: ['nudgeCredit', 'the reminder about their credit name'], remind_files: ['nudgeFiles', 'the reminder about their files'],
};
const STAGES = { selected: 'selectionSent', credit_name: 'creditReceived', files_asked: 'cmykSent', files_in: 'filesReceived', preorder: 'preorderSent' };
const emailWord = (key) => Object.values(EMAILS).find(([k]) => k === key)?.[1] || 'an email';
const FOUND = { creditReceived: 'sent their credit name', filesReceived: 'sent their files', undeliverable: 'the email bounced' };
const PROBLEMS = { noEmail: 'no email address', bounced: 'the last email bounced', unsubscribed: 'unsubscribed', noThread: 'no email conversation yet' };
const NEXT = { selectionSent: 'send the selection email', creditReceived: 'waiting for their credit name', cmykSent: 'ask for their files', filesReceived: 'waiting for their files', preorderSent: 'send the pre-order email', complete: 'finished' };

const who = (c) => c.name || c.email || 'No name';
const callOf = (id) => keyOf(id).split('/')[0];
const partOf = (id) => keyOf(id).split('/').slice(1).join('/');
const calls = (f) => Object.values(f.data?.projects || {}).filter(Boolean);
/** The call a step is about: the one named, or the one that is open. */
const named = (press, f) => f.data.projects[press.call || f.data.activeProjectId];
const inEach = (kind, part, of) => (f) => calls(f).flatMap((p) => (p[part] || []).filter(Boolean).map((x) => ({ id: `${kind}::${p.id}/${x.id}`, bookId: '', rec: of(x, p, f) })));
const personIn = (p, id) => (p.contributors || []).find((c) => c.id === id);
const hidden = (c) => [c?.name, c?.email, c?.creditName, ...(c?.photos || [])].filter(Boolean).join(' ');

const kinds = {
  oc_call: {
    fields: ['title'], about: 'oc_call (an open call for artists: how many people, what waits)',
    records: (f) => calls(f).map((p) => ({ id: `oc_call::${p.id}`, bookId: '', rec: { title: p.title, date: p.createdAt, p, f } })),
    seen: (id, { title, date, p, f }) => {
      const n = ocFilterCounts(p.contributors, { now: f.now, isSuppressed: f.isSuppressed });
      return { id, name: words(title, 90), date, ...(p.id === f.data.activeProjectId ? { open: true } : {}), people: n[''], finished: n.complete, waitingForYou: n.you, waitingForThem: n.waiting, reminderDue: n.nudge, withAProblem: n.problems, answersToLookAt: (p.inbox || []).length, emailsReady: (p.outbox || []).length, ...(p.lastScanned ? { repliesLastLookedFor: String(p.lastScanned).slice(0, 10) } : {}), looksForRepliesByItself: f.schedule.enabled ? `every ${f.schedule.minutes} minutes` : 'no' };
    },
  },
  oc_person: {
    fields: ['name', 'email', 'creditName', 'notes', 'photos', 'undeliverable', ...OC_STAGES.map((s) => s.key)], about: 'oc_person (an artist in an open call, found by the name or address the owner used)',
    records: inEach('oc_person', 'contributors', (c, p, f) => ({ ...c, date: c.createdAt, hidden: hidden(c), p, f })),
    seen: (id, c) => ({ id, call: words(c.p.title, 60), since: c.date, next: NEXT[ocCurrentStage(c)], waitingDays: ocWaitingDays(c, c.f.now), photos: (c.photos || []).length, creditName: c.creditName ? 'given' : 'not yet', ...(ocProblems(c, c.f.isSuppressed).length ? { problem: ocProblems(c, c.f.isSuppressed).map((k) => PROBLEMS[k] || k).join(', ') } : {}) }),
  },
  oc_answer: {
    fields: ['type', 'creditName'], about: 'oc_answer (what a look through the email found, waiting for a yes)',
    records: inEach('oc_answer', 'inbox', (x, p) => ({ ...x, date: String(x.detectedAt || '').slice(0, 10), person: personIn(p, x.contributorId), hidden: hidden(personIn(p, x.contributorId)), p })),
    seen: (id, x) => ({ id, call: words(x.p.title, 60), date: x.date, found: FOUND[x.type] || 'something' }),
  },
  oc_email: {
    fields: ['stageKey'], about: 'oc_email (an open call email that is written and waits to be sent)',
    records: inEach('oc_email', 'outbox', (x, p) => ({ ...x, date: String(x.createdAt || '').slice(0, 10), person: personIn(p, x.contributorId), hidden: hidden(personIn(p, x.contributorId)), p })),
    seen: (id, x) => ({ id, call: words(x.p.title, 60), date: x.date, email: emailWord(x.stageKey) }),
  },
};

const inCall = (press, args, f) => {
  if (args.call) {
    const id = keyOf(args.call);
    if (!Object.hasOwn(f.data.projects, id)) return 'Which open call is it? Look it up with lookUpRecords (oc_call) and give its id.';
    press.call = id;
  } else press.call = f.data.activeProjectId;
  return '';
};
const photosOf = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[;,]/)).map((x) => text(x, 160)).filter(Boolean);

/** Who really gets one email, and who is left out and why. */
export function sortOutEmail(press, f, project) {
  const [key] = EMAILS[press.email];
  const all = project.contributors || [];
  const fits = press.ids ? all.filter((c) => press.ids.some((id) => partOf(id) === c.id && callOf(id) === project.id))
    : key.startsWith('nudge') ? all.filter((c) => ocMatchesFilter(c, 'nudge', { now: f.now }) && ocNudgeTemplateKey(c) === key)
      : f.eligible(project, key);
  const template = f.templates(project)[key];
  const go = []; const held = [];
  for (const c of fits) {
    const missing = template ? findUnfilledMergeFields(`${template.subject}\n${template.body}`, c, { project: project.title, date: press.date || '' }) : [];
    const why = !template ? 'there is no wording for this email yet' : !EMAIL.test(String(c.email || '').trim()) ? 'no email address' : c.undeliverable ? 'the last email bounced' : f.isSuppressed(c.email) ? 'unsubscribed' : missing.length ? `the email needs ${ocFieldWords(missing).join(' and ')}` : '';
    if (why) held.push([c, why]); else go.push(c);
  }
  return { key, template, go, held };
}
/** The queue, the same way. */
export function sortOutQueue(f, project) {
  const go = []; const held = [];
  for (const e of project.outbox || []) {
    const c = personIn(project, e.contributorId);
    const template = project.templates?.[e.stageKey];
    if (!c?.email) continue;
    const missing = template ? findUnfilledMergeFields(`${template.subject || ''}\n${template.body || ''}`, c, { project: project.title, date: f.date }) : [];
    const why = f.isSuppressed(c.email) ? 'unsubscribed' : !template ? 'there is no wording for this email yet' : missing.length ? `the email needs ${ocFieldWords(missing).join(' and ')}` : '';
    if (why) held.push([c, why]); else go.push({ e, c, template });
  }
  return { go, held };
}
const heldLine = (held) => (held.length ? [{ label: 'Left out', text: some(held.map(([c, why]) => `${who(c)} (${why})`), 6) }] : []);
const tooMany = (n, left) => (typeof left === 'number' && n > left ? `Gmail can send only ${left} more today, so the last ${n - left} would not go.` : '');
const quota = async (press, f) => { press.left = await f.mailLeft(); };

const each = (n) => plural(n, 'person', 'people');
/** "Ada Quill", or "4 people". */
const them = (found) => (found.length === 1 ? text(who(found[0].rec), 60) : each(found.length));

const steps = {
  new_call: {
    read(press, args) { press.title = words(args.title, 90); return press.title ? '' : 'What is the open call called?'; },
    plan: (r, _ctx, f) => (calls(f).some((p) => p.title === r.title) ? STOP(`There is an open call named ${r.title} already.`) : { button: `Start ${r.title}`, title: 'Start a new open call', summary: `Open call ${r.title} started`, says: [{ label: 'Name', text: r.title }], warn: '', state: '', back: 'You can rename or delete it afterwards.' }),
  },
  rename_call: {
    about: 'oc_call', ask: 'Which open call is it?',
    read(press, args) { press.title = words(args.title, 90); return press.title ? '' : 'What should it be called?'; },
    plan: (r, _c, _f, [h]) => ({ button: `Rename it to ${r.title}`, title: 'Rename an open call', summary: `Open call ${h.rec.title} renamed ${r.title}`, says: [{ label: 'Now', text: h.rec.title }, { label: 'Becomes', text: r.title }], warn: '', state: '', back: BACK }),
  },
  delete_call: {
    about: 'oc_call', ask: 'Which open call is it?',
    plan: (_r, _c, _f, [h]) => {
      const n = (h.rec.p.contributors || []).length;
      return { button: `Delete ${words(h.rec.title, 60)} for good`, title: 'Delete an open call and everyone in it', summary: `Open call ${h.rec.title} deleted, with ${each(n)}`, says: [{ label: 'Open call', text: h.rec.title }, { label: 'Goes with it', text: n ? `${each(n)}, their stages, notes and photo names` : 'Nobody is in it' }], warn: n ? 'Emails already sent stay in Gmail. The list itself is gone for good.' : '', state: '' };
    },
  },
  add_people: {
    fromGiven: true,
    read(press, args, _ctx, f) {
      const asked = (Array.isArray(args.people) ? args.people : []).slice(0, 200).map((p) => ({ name: text(p?.name, 90), email: text(p?.email, 120), creditName: text(p?.creditName, 90), notes: letter(p?.notes, 600), photos: photosOf(p?.photos) })).filter((p) => p.name || p.email);
      if (!asked.length) return 'Who is it? A name or an email address is needed.';
      const bad = asked.find((p) => p.email && !EMAIL.test(p.email));
      if (bad) return 'One of those is not an email address. Ask the owner for the right one.';
      press.people = asked;
      return inCall(press, args, f);
    },
    plan(r, _ctx, f) {
      const project = named(r, f);
      if (!project) return STOP('That open call is not there any more.');
      const here = new Set((project.contributors || []).map((c) => String(c.email || '').toLowerCase()).filter(Boolean));
      const fresh = r.people.filter((p) => !p.email || !here.has(p.email.toLowerCase()));
      if (!fresh.length) return STOP(r.people.length === 1 ? 'They are in that open call already.' : 'They are all in that open call already.');
      return { quiet: `Add ${each(fresh.length)}`, button: `Add ${fresh.length === 1 ? text(who(fresh[0]), 60) : each(fresh.length)}`, title: `Add to ${project.title}`, summary: `${each(fresh.length)} added to ${project.title}`, says: [{ label: fresh.length === 1 ? 'Artist' : 'Artists', text: some(fresh.map((p) => [p.name, p.email].filter(Boolean).join(', '))) }, ...(r.people.length > fresh.length ? [{ label: 'Left out', text: `${each(r.people.length - fresh.length)} already there` }] : [])], warn: '', state: project.id, back: 'You can take them out again afterwards.' };
    },
  },
  bring_in_from_email: {
    async read(press, args, _ctx, f) {
      if (!f.canRead) return 'Gmail is not connected in this app yet.';
      const find = text(args.find, 160);
      if (!find) return 'What do the emails say in their subject or text? Give the words to search for in find.';
      const no = inCall(press, args, f);
      if (no) return no;
      press.found = (await f.findSubmissions(named(press, f), find, Math.min(Math.max(Number(args.days) || 120, 1), 720))).slice(0, 200);
      return press.found.length ? '' : 'No email from someone new matched that search.';
    },
    plan(r, _ctx, f) {
      const project = named(r, f);
      if (!project) return STOP('That open call is not there any more.');
      const here = new Set((project.contributors || []).map((c) => String(c.email || '').toLowerCase()));
      const fresh = r.found.filter((s) => s.email && !here.has(s.email.toLowerCase()));
      if (!fresh.length) return STOP('They are all in that open call already.');
      return { quiet: `Add ${each(fresh.length)} from your email`, button: `Add ${each(fresh.length)} from your email`, title: `Bring people into ${project.title}`, summary: `${each(fresh.length)} added to ${project.title} from email`, says: [{ label: 'Who wrote', text: some(fresh.map((s) => s.name || s.email)) }], warn: '', state: project.id, back: 'You can take them out again afterwards.' };
    },
  },
  change_person: {
    about: 'oc_person', ask: 'Who is it?',
    read(press, args, ctx, f) {
      const set = {};
      if (args.name) set.name = text(args.name, 90);
      if (args.email) { set.email = text(args.email, 120); if (!EMAIL.test(set.email)) return 'That is not an email address.'; }
      if (args.creditName) set.creditName = text(args.creditName, 90);
      if (args.notes !== undefined) set.notes = letter(args.notes, 2000);
      const add = photosOf(args.addPhotos); const drop = photosOf(args.removePhotos);
      const now = personIn(f.data.projects[callOf(press.id)], partOf(press.id)).photos || [];
      const flat = (x) => x.toLowerCase();
      const gone = drop.find((d) => !now.some((p) => flat(p) === flat(d)));
      if (gone) return `They have no photo named ${gone}.`;
      if (add.length || drop.length) set.photos = [...now.filter((p) => !drop.some((d) => flat(d) === flat(p))), ...add.filter((a) => !now.some((p) => flat(p) === flat(a)))];
      press.set = set;
      return Object.keys(set).length ? '' : 'What should change?';
    },
    plan(r, _ctx, _f, [h]) {
      const label = { name: 'Name', email: 'Email', creditName: 'Credit name', notes: 'Notes', photos: 'Photos' };
      const show = (v) => (Array.isArray(v) ? v.join(', ') : v) || 'nothing';
      const says = Object.entries(r.set).filter(([k, v]) => show(v) !== show(h.rec[k])).map(([k, v]) => ({ label: label[k], text: `${show(h.rec[k])} becomes ${show(v)}` }));
      if (!says.length) return STOP('It says that already.');
      return { quiet: 'Change these details', button: `Change ${text(who(h.rec), 60)}`, title: 'Change an artist’s details', summary: `An artist’s ${says.map((s) => s.label.toLowerCase()).join(', ')} changed in ${h.rec.p.title}`, says, warn: '', state: '', back: BACK };
    },
  },
  mark_stage: {
    about: 'oc_person', many: true, ask: 'Who is it?',
    read(press, args) {
      if (!Object.hasOwn(STAGES, args.stage)) return 'Which stage is it?';
      Object.assign(press, { stage: args.stage, on: args.done !== false });
      return '';
    },
    plan(r, _ctx, _f, found) {
      const key = STAGES[r.stage];
      const label = OC_STAGES.find((s) => s.key === key).label;
      const change = found.filter((h) => !!h.rec[key] !== r.on);
      if (!change.length) return STOP('That is marked so already.');
      return { quiet: `${r.on ? 'Mark' : 'Clear'} ${each(change.length)}`, button: r.on ? `Mark “${label}” done for ${them(change)}` : `Clear “${label}” for ${them(change)}`, title: 'Move someone along', summary: `“${label}” ${r.on ? 'marked done' : 'cleared'} for ${each(change.length)}`, says: [{ label: 'For', text: some(change.map((h) => who(h.rec))) }], warn: r.on && ['creditReceived', 'filesReceived'].includes(key) ? 'Their next email is put with the ones ready to send. Nothing is sent yet.' : '', state: change.map((h) => h.id).join(' '), back: BACK };
    },
  },
  remove_people: {
    about: 'oc_person', many: true, ask: 'Who is it?',
    plan: (_r, _c, _f, found) => ({ quiet: `Remove ${each(found.length)}`, button: `Remove ${them(found)}`, title: `Take ${found.length === 1 ? 'an artist' : each(found.length)} out of ${found[0].rec.p.title}`, summary: `${each(found.length)} removed from ${found[0].rec.p.title}`, says: [{ label: 'Goes', text: some(found.map((h) => who(h.rec)), 30) }], warn: 'Their stages, notes and photo names go too. Emails already sent stay in Gmail.', state: '' }),
  },
  clear_bounce: {
    about: 'oc_person', ask: 'Who is it?',
    plan: (_r, _c, _f, [h]) => (h.rec.undeliverable ? { quiet: 'Let emails go to them again', button: `Write to ${text(who(h.rec), 60)} again`, title: 'Clear a bounced address', summary: 'A bounced address cleared', says: [{ label: 'Address', text: h.rec.email || 'None' }], warn: 'If the address is still wrong, the next email comes back too.', state: '', back: 'It is marked again if an email bounces.' } : STOP('Their emails are not marked as bounced.')),
  },
  look_for_replies: {
    about: 'oc_person', maybe: true, ask: 'Who is it?',
    read: (press, args, _ctx, f) => (f.canRead ? (press.id ? '' : inCall(press, args, f)) : 'Gmail is not connected in this app yet.'),
    plan(r, _ctx, f, [h]) {
      const project = h ? h.rec.p : named(r, f);
      const n = h ? 1 : (project?.contributors || []).length;
      if (!n) return STOP('Nobody is in that open call yet.');
      return { quiet: 'Look for replies now', button: 'Look for replies now', title: h ? 'Look for one artist’s reply' : `Look for replies in ${project.title}`, summary: `Email looked through for ${each(n)}`, says: [{ label: 'From', text: h ? who(h.rec) : each(n) }], warn: '', state: '', back: 'It only reads. What it finds waits for your yes.' };
    },
  },
  approve_answers: {
    about: 'oc_answer', many: true, ask: 'Which answer is it?',
    plan: (_r, _c, _f, found) => ({ quiet: `Approve ${plural(found.length, 'answer')}`, button: found.length === 1 ? `Approve it for ${text(who(found[0].rec.person || {}), 60)}` : `Approve ${plural(found.length, 'answer')}`, title: 'What the emails say', summary: `${plural(found.length, 'answer')} approved`, says: found.slice(0, 20).map(({ rec }) => ({ label: who(rec.person || {}), text: `${FOUND[rec.type]}${rec.creditName ? `: ${rec.creditName}` : ''}` })), warn: 'Their next email is put with the ones ready to send. Nothing is sent yet.', state: '', back: 'You can clear a stage again afterwards.' }),
  },
  dismiss_answers: {
    about: 'oc_answer', many: true, ask: 'Which answer is it?',
    plan: (_r, _c, _f, found) => ({ quiet: `Leave out ${plural(found.length, 'answer')}`, button: `Leave out ${plural(found.length, 'answer')}`, title: 'Not what the emails say', summary: `${plural(found.length, 'answer')} left out`, says: found.slice(0, 20).map(({ rec }) => ({ label: who(rec.person || {}), text: FOUND[rec.type] })), warn: 'The same email is not offered again. You can still mark the stage yourself.', state: '' }),
  },
  leave_out_emails: {
    about: 'oc_email', many: true, ask: 'Which waiting email is it?',
    plan: (_r, _c, _f, found) => ({ quiet: `Take ${plural(found.length, 'email')} off`, button: `Take ${plural(found.length, 'email')} off the list`, title: 'Don’t send these', summary: `${plural(found.length, 'waiting email')} taken off the list`, says: found.slice(0, 20).map(({ rec }) => ({ label: who(rec.person || {}), text: emailWord(rec.stageKey) })), warn: 'It is not put back by itself. You can still email them one by one.', state: '' }),
  },
  send_ready_emails: {
    async read(press, args, _ctx, f) { const no = inCall(press, args, f); if (!no) await quota(press, f); return no; },
    plan(r, _ctx, f) {
      if (!f.canMail) return NO_MAIL;
      const project = named(r, f);
      const { go, held } = project ? sortOutQueue(f, project) : { go: [], held: [] };
      if (!go.length) return STOP(held.length ? `None can go: ${who(held[0][0])}, ${held[0][1]}.` : 'No email is waiting to be sent.');
      return { quiet: `Send ${plural(go.length, 'email')}`, button: `Send ${plural(go.length, 'email')}`, title: `Send what is ready in ${project.title}`, summary: `${plural(go.length, 'open call email')} sent for ${project.title}`, says: [...new Set(go.map((g) => g.e.stageKey))].map((k) => ({ label: emailWord(k).replace(/^the /, '').replace(/^./, (x) => x.toUpperCase()), text: some(go.filter((g) => g.e.stageKey === k).map((g) => who(g.c))) })).concat(heldLine(held)), warn: tooMany(go.length, r.left), state: sign([go.map((g) => [g.c.id, g.c.email, g.e.stageKey]), project.templates, f.date]) };
    },
  },
  email_people: {
    about: 'oc_person', many: true, maybe: true, ask: 'Who is it?',
    async read(press, args, _ctx, f) {
      if (!Object.hasOwn(EMAILS, args.email || '')) return 'Which email is it: selected, ask_for_files, preorder, remind_credit_name or remind_files?';
      press.email = args.email;
      const no = press.ids ? '' : inCall(press, args, f);
      if (no) return no;
      if (press.ids) {
        press.call = callOf(press.ids[0]);
        if (press.ids.some((id) => callOf(id) !== press.call)) return 'They are in different open calls. Call this once for each open call.';
      }
      if (args.date) press.date = text(args.date, 60);
      const t = f.templates(named(press, f))[EMAILS[args.email][0]];
      if (!press.date && `${t?.subject}${t?.body}`.includes('{{date}}')) return 'That email names a day to answer by. Ask the owner which day.';
      await quota(press, f);
      return '';
    },
    plan(r, _ctx, f) {
      if (!f.canMail) return NO_MAIL;
      const project = named(r, f);
      if (!project) return STOP('That open call is not there any more.');
      const { key, template, go, held } = sortOutEmail(r, f, project);
      if (!go.length) return STOP(held.length ? `It can’t go: ${who(held[0][0])}, ${held[0][1]}.` : 'Nobody is waiting for that email.');
      const again = go.filter((c) => c[key]).length;
      const what = EMAILS[r.email][1];
      return {
        quiet: `Send ${what} to ${each(go.length)}`, button: `Send ${what} to ${go.length === 1 ? text(who(go[0]), 60) : each(go.length)}`, title: `Email ${go.length === 1 ? 'an artist' : 'artists'} of ${project.title}`, summary: `${what.replace(/^./, (x) => x.toUpperCase())} sent to ${each(go.length)}, ${project.title}`,
        says: [{ label: 'To', text: go.length === 1 ? [go[0].name, go[0].email].filter(Boolean).join(', ') : some(go.map(who), 30) }, ...heldLine(held), { label: 'Subject', text: template.subject }, { label: 'It says', text: text(String(template.body).replace(/<[^>]*>/g, ' '), 500) }, ...(r.date ? [{ label: 'Answer by', text: r.date }] : [])],
        warn: [again ? `${again === go.length && again === 1 ? 'They have' : `${each(again)} ${again === 1 ? 'has' : 'have'}`} had this email before.` : '', tooMany(go.length, r.left)].filter(Boolean).join(' '), state: sign([go.map((c) => [c.id, c.email]), template, r.date]),
      };
    },
  },
  write_to_person: {
    about: 'oc_person', ask: 'Who is it?',
    read(press, args) { if (args.subject) press.subject = text(args.subject, 160); press.words = letter(args.words); return press.words ? '' : 'What should it say? Write it from what the owner said.'; },
    plan(r, _ctx, f, [h]) {
      const c = h.rec;
      if (!f.canMail) return NO_MAIL;
      if (!EMAIL.test(String(c.email || '').trim())) return STOP('There is no email address for them yet. Add one first.');
      return { quiet: 'Send this message', button: `Send it to ${text(who(c), 60)}`, title: 'Write to an artist', summary: `A message sent to one artist of ${c.p.title}`, says: [{ label: 'To', text: [c.name, c.email].filter(Boolean).join(', ') }, ...(c.gmailThreadId ? [{ label: 'Goes', text: 'Into the conversation you already have' }] : [])], warn: c.undeliverable ? 'The last email to them bounced.' : f.isSuppressed(c.email) ? 'They asked not to get newsletters.' : '', edit: [...(c.gmailThreadId ? [] : [{ name: 'subject', label: 'Subject', max: 160, lines: 1, value: r.subject ?? c.p.title }]), { name: 'words', label: 'Your message', max: 6000, lines: 7, value: r.words }], state: `${c.email} ${c.gmailThreadId || ''}` };
    },
  },
  change_email_words: {
    read(press, args, _ctx, f) {
      if (!Object.hasOwn(EMAILS, args.email || '')) return 'Which email is it: selected, ask_for_files, preorder, remind_credit_name or remind_files?';
      press.email = args.email;
      const no = inCall(press, args, f);
      if (no) return no;
      if (args.subject) press.subject = text(args.subject, 200);
      if (args.words) press.words = letter(args.words);
      return press.subject || press.words ? '' : 'What should it say? Give subject, words or both.';
    },
    plan(r, _ctx, f) {
      const project = named(r, f);
      if (!project) return STOP('That open call is not there any more.');
      const now = f.templates(project)[EMAILS[r.email][0]] || {};
      return { button: 'Keep these words', title: `Change ${EMAILS[r.email][1]}`, summary: `The words of ${EMAILS[r.email][1]} changed for ${project.title}`, says: [{ label: 'Now', text: `${now.subject || 'No subject'}. ${text(String(now.body || '').replace(/<[^>]*>/g, ' '), 200)}` }], warn: 'Nothing is sent. The next one that goes out uses these words.', edit: [{ name: 'subject', label: 'Subject', max: 200, lines: 1, value: r.subject ?? now.subject ?? '' }, ...(r.words === undefined ? [] : [{ name: 'words', label: 'The email ({{name}} becomes the artist’s name)', max: 6000, lines: 9, value: r.words }])], state: sign(now), back: BACK };
    },
  },
  look_by_itself: {
    read(press, args, _ctx, f) {
      if (!f.canRead) return 'Gmail is not connected in this app yet.';
      const minutes = Number(args.minutes) || 0;
      press.minutes = minutes <= 0 ? 0 : f.everyChoices.find((m) => m >= minutes) || f.everyChoices.at(-1);
      press.digest = args.emailMe === undefined ? !!f.schedule.digest : !!args.emailMe;
      return '';
    },
    plan(r, _ctx, f) {
      const now = f.schedule;
      if (!r.minutes && !now.enabled) return STOP('It does not look for replies by itself at the moment.');
      if (now.enabled && now.minutes === r.minutes && !!now.digest === r.digest) return STOP('It is set that way already.');
      return { button: r.minutes ? `Look every ${r.minutes} minutes` : 'Stop looking by itself', title: 'Look for replies by itself', summary: r.minutes ? `Open Call looks for replies every ${r.minutes} minutes` : 'Open Call stopped looking for replies by itself', says: [{ label: 'Now', text: now.enabled ? `Every ${now.minutes} minutes` : 'Only when you ask' }, ...(r.minutes ? [{ label: 'An email to you', text: r.digest ? 'Yes, when something is found' : 'No' }] : [])], warn: '', state: '', back: BACK };
    },
  },
};

export const openCall = {
  name: 'openCall', opening: 'Open Call is still opening. Try again in a moment.', kinds, steps,
  tool: {
    name: 'openCallStep',
    description: 'One step in Open Call (artists asked for work for a book), on a card with one button only the owner presses. Look people, answers and emails up first with lookUpRecords (oc_call, oc_person, oc_answer, oc_email) and use their ids; you never see a name, so find a person by the name the owner said. do: new_call (title), rename_call (id, title), delete_call (id), add_people (people), bring_in_from_email (find: words their emails hold), change_person (id and only what changes), mark_stage (ids, stage, done), remove_people (ids), clear_bounce (id), look_for_replies (everyone, or id), approve_answers or dismiss_answers (ids of oc_answer), leave_out_emails (ids of oc_email), send_ready_emails (everything that waits), email_people (email, with ids or without them for everyone who is due that email), write_to_person (id, words you write from what the owner said), change_email_words (email, subject, words), look_by_itself (minutes, 0 to stop). call: an oc_call id when it is not the one that is open.',
    parameters: {
      type: 'OBJECT', required: ['do'],
      properties: {
        do: { type: 'STRING', enum: Object.keys(steps) }, id: { ...S, description: 'From lookUpRecords' }, ids: IDS, call: S, title: S,
        people: { type: 'ARRAY', items: { type: 'OBJECT', properties: { name: S, email: S, creditName: S, notes: S, photos: { type: 'ARRAY', items: S } } } },
        find: S, days: { type: 'INTEGER', description: 'bring_in_from_email: how far back, 120 when not said' },
        name: S, email: { ...S, description: `change_person: the new address. email_people and change_email_words: one of ${Object.keys(EMAILS).join(', ')}` }, creditName: S, notes: S,
        addPhotos: { type: 'ARRAY', items: S }, removePhotos: { type: 'ARRAY', items: S },
        stage: { type: 'STRING', enum: Object.keys(STAGES) }, done: { type: 'BOOLEAN', description: 'false clears the stage' },
        date: { ...S, description: 'email_people: the day to answer by, as the owner said it' },
        subject: S, words: S, minutes: { type: 'INTEGER' }, emailMe: { type: 'BOOLEAN' },
      },
    },
  },
};
export const stageKey = (stage) => STAGES[stage];
export { callOf, named, partOf };
