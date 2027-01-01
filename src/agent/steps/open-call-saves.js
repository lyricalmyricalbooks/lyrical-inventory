// Open Call's steps (open-call.js), through the same functions as its own page.
import { hasBackend } from '../../lib/cloud-api.js';
import { _isCustomerSuppressed } from '../../features/customers.js';
import { escapeHtml } from '../../lib/html.js';
import { newContributor, ocApplyProposal, ocMergeTemplate, ocOutboxKey, ocProposalKey } from '../../lib/opencall.js';
import { storageRead } from '../../lib/safe-storage.js';
import { parseMarkdownToHtml } from '../../lib/markdown.js';
import { keyOf, plural } from './frame.js';
import { EMAILS, callOf, named, partOf, sortOutEmail, sortOutQueue, stageKey } from './open-call.js';
import { today } from '../../lib/calendar-day.js';
import { sheetsUrl } from '../../core/sheet-address.js';
import { openCallScreen } from '../../core/lazy-screens.js';
import { sendSingleEmailViaBackend } from '../../features/send-email.js';

const EVERY = [30, 60];
const page = () => openCallScreen.module();

function facts() {
  const oc = page();
  if (!oc) return null;
  return {
    data: oc.ocNow_(), now: Date.now(), date: storageRead('lm-oc-last-deadline') || '', schedule: oc._ocScheduleCache(), everyChoices: EVERY,
    canMail: hasBackend('mail', sheetsUrl), canRead: hasBackend('gmail', sheetsUrl), isSuppressed: _isCustomerSuppressed,
    templates(p) { oc.ocEnsureTemplates_(p); return p.templates; },
    eligible: (p, key) => oc.ocBulkEligible_(p, key, false),
    findSubmissions: (p, words, days) => oc.ocFindSubmissions_(p, words, days),
    mailLeft: () => oc.ocFetchMailSenderInfo().then((i) => i.remainingQuota, () => undefined),
  };
}

const done = (said = '') => ({ ok: true, said });
const setPhotos = (c, photos) => {
  Object.assign(c, { photos, photo: photos.join(', ') });
  if (Array.isArray(c.selectedPhotos)) c.selectedPhotos = c.selectedPhotos.filter((p) => photos.includes(p));
};
const peopleOf = (ids) => {
  const f = facts();
  return ids.map((id) => { const p = f.data.projects[callOf(id)]; return { p, id: partOf(id), c: p.contributors.find((c) => c.id === partOf(id)) }; });
};

/** Send one after another. What went is kept even when a later one does not. */
async function sendEach(jobs, sendOne, onStep) {
  const oc = page();
  let sent = 0; let failed = 0; let why = '';
  for (const job of jobs) {
    try {
      await sendOne(job);
      sent++;
    } catch (e) {
      console.error('Assistant: an open call email did not go', e);
      failed++;
      why = e?.message || '';
      // Nobody knows whether that one went: stop, so nothing more is guessed about.
      if (!navigator.onLine || /network|failed to fetch|timed? ?out|abort/i.test(`${e?.name} ${why}`)) break;
    }
    onStep?.(`${sent} of ${jobs.length} sent`);
  }
  await oc.ocKeep_();
  if (!sent && failed) throw Error(why || 'None of them went.');
  const left = jobs.length - sent - failed;
  return done(failed ? `${sent} of ${jobs.length} went. ${plural(failed, 'email')} did not: ${why}${left ? `. ${left} ${left === 1 ? 'was' : 'were'} not tried.` : ''}` : '');
}
const replyTo = () => storageRead('lm-oc-replyto') || '';
const mergeWith = (p, c, t, date) => ({ subject: ocMergeTemplate(t.subject, c, { project: p.title, date }), body: ocMergeTemplate(t.body, c, { project: p.title, date }), replyTo: replyTo() });

const does = {
  async new_call(p) {
    const { data } = facts();
    const id = `oc-proj-${Date.now().toString(36)}`;
    data.projects[id] = { id, title: p.title, createdAt: today(), contributors: [] };
    page().ocSwitchProject(id);
    await page().ocKeep_();
    return done();
  },
  async rename_call(p) { facts().data.projects[keyOf(p.id)].title = p.title; await page().ocKeep_(); return done(); },
  async delete_call(p) {
    const { data } = facts();
    const id = keyOf(p.id);
    const was = data.activeProjectId;
    delete data.projects[id];
    if (!Object.keys(data.projects).length) data.projects.default = { id: 'default', title: 'General Open Call', createdAt: today(), contributors: [] };
    if (was === id) page().ocSwitchProject(Object.keys(data.projects)[0]);
    await page().ocKeep_();
    return done();
  },
  async add_people(p) {
    const project = named(p, facts());
    const here = new Set(project.contributors.map((c) => String(c.email || '').toLowerCase()).filter(Boolean));
    for (const one of p.people) {
      if (one.email && here.has(one.email.toLowerCase())) continue;
      if (one.email) here.add(one.email.toLowerCase());
      project.contributors.push(newContributor({ ...one, photo: one.photos.join(', '), createdAt: today() }));
    }
    await page().ocKeep_();
    return done();
  },
  async bring_in_from_email(p) { page().ocTakeSubmissions_(named(p, facts()), p.found); await page().ocKeep_(); return done(); },
  async change_person(p) {
    const [{ c }] = peopleOf([p.id]);
    const { photos, ...plain } = p.set;
    Object.assign(c, plain);
    if (photos) setPhotos(c, photos);
    await page().ocKeep_();
    return done();
  },
  async mark_stage(p) {
    const key = stageKey(p.stage);
    let ready = 0;
    for (const { p: project, c } of peopleOf(p.ids)) {
      if (!!c[key] === p.on) continue;
      c[key] = p.on;
      page().ocStamp_(c);
      if (p.on && ['creditReceived', 'filesReceived'].includes(key)) { page().ocEnsureQueues_(project); ready += page().ocQueueNextStep_(project, c); }
    }
    await page().ocKeep_();
    return done(ready ? `${plural(ready, 'email')} ready to send.` : '');
  },
  async remove_people(p) {
    for (const { p: project, id } of peopleOf(p.ids)) project.contributors.splice(project.contributors.findIndex((c) => c.id === id), 1);
    await page().ocKeep_();
    return done();
  },
  async clear_bounce(p) { const [{ c }] = peopleOf([p.id]); c.undeliverable = false; delete c.bounceThreadId; await page().ocKeep_(); return done(); },
  async look_for_replies(p) {
    const project = p.id ? facts().data.projects[callOf(p.id)] : named(p, facts());
    const who = p.id ? project.contributors.filter((c) => c.id === partOf(p.id)) : project.contributors;
    const found = await page().ocScanFor_(project, who, parseInt(storageRead('lm-oc-scan-days') || 120, 10));
    if (!p.id) project.lastScanned = new Date().toISOString();
    await page().ocKeep_();
    return done(found.length ? `${plural(found.length, 'new answer')} found. ${found.length === 1 ? 'It waits' : 'They wait'} for your yes in Open Call.` : 'Nothing new was found.');
  },
  async approve_answers(p) {
    let ready = 0;
    for (const id of p.ids) {
      const project = facts().data.projects[callOf(id)];
      page().ocEnsureQueues_(project);
      const x = project.inbox.find((i) => i.id === partOf(id));
      const c = project.contributors.find((one) => one.id === x.contributorId);
      project.inbox = project.inbox.filter((i) => i !== x);
      if (!c) continue;
      ocApplyProposal(c, x);
      page().ocStamp_(c);
      ready += page().ocQueueNextStep_(project, c);
    }
    await page().ocKeep_();
    return done(ready ? `${plural(ready, 'email')} ready to send.` : '');
  },
  async dismiss_answers(p) {
    for (const id of p.ids) {
      const project = facts().data.projects[callOf(id)];
      page().ocEnsureQueues_(project);
      project.inboxDismissed[ocProposalKey(project.inbox.find((x) => x.id === partOf(id)))] = new Date().toISOString();
      project.inbox = project.inbox.filter((x) => x.id !== partOf(id));
    }
    await page().ocKeep_();
    return done();
  },
  async leave_out_emails(p) {
    for (const id of p.ids) {
      const project = facts().data.projects[callOf(id)];
      page().ocEnsureQueues_(project);
      project.outboxDismissed[ocOutboxKey(project.outbox.find((x) => x.id === partOf(id)))] = new Date().toISOString();
      project.outbox = project.outbox.filter((x) => x.id !== partOf(id));
    }
    await page().ocKeep_();
    return done();
  },
  send_ready_emails(p, _w, { onStep }) {
    const f = facts();
    const project = named(p, f);
    return sendEach(sortOutQueue(f, project).go, async ({ e, c, template }) => {
      await page().ocSendStage_(c, e.stageKey, mergeWith(project, c, template, f.date));
      project.outbox = project.outbox.filter((x) => x.id !== e.id);
    }, onStep);
  },
  email_people(p, _w, { onStep }) {
    const f = facts();
    const project = named(p, f);
    const { key, template, go } = sortOutEmail(p, f, project);
    return sendEach(go, async (c) => {
      await page().ocSendStage_(c, key, mergeWith(project, c, template, p.date || ''));
      // It has gone, so it is not offered again among the ones that wait.
      if (project.outbox) project.outbox = project.outbox.filter((x) => x.contributorId !== c.id || x.stageKey !== key);
    }, onStep);
  },
  async write_to_person(p, w) {
    const [{ p: project, c }] = peopleOf([p.id]);
    const thread = c.gmailThreadId || null;
    const out = await sendSingleEmailViaBackend(c.email, thread ? `Re: ${project.title}` : w.subject, w.words, replyTo(), escapeHtml(w.words).replace(/\n/g, '<br>'), thread, !thread);
    if (!thread && out?.threadId) { c.gmailThreadId = out.threadId; await page().ocKeep_(); }
    return done();
  },
  async change_email_words(p, w) {
    const f = facts();
    const t = f.templates(named(p, f));
    const key = EMAILS[p.email][0];
    t[key] = { subject: w.subject, body: w.words === undefined ? t[key]?.body || '' : parseMarkdownToHtml(w.words) };
    await page().ocKeep_();
    return done();
  },
  async look_by_itself(p) { const now = await page().ocSaveSchedule_(p.minutes, p.digest); await page().ocKeep_(); return now.enabled === p.minutes > 0 ? done() : { ok: false, unsure: false, problem: 'It could not be changed. Try again.' }; },
};

export const openCallSaves = { ready: () => openCallScreen.get(), facts, does };
