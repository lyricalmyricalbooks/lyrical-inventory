// The three safety-rule files tried against the real rules engines (the Firestore, Realtime Database and Storage
// emulators): what the publisher can do, that an author reaches only their own book, and that everyone else gets
// nothing. tests/security-rules.test.js reads the rules as text; this one asks them.
//
// Nothing here touches the live database: the emulators run on this machine under a made-up project (demo-…).
// CI runs it when a rules file or this script changes (job `rules` in .github/workflows/ci.yml). It needs Java:
//   npm run test:rules
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, documentId, getCountFromServer, getDoc, query, setDoc, setLogLevel, updateDoc, where } from 'firebase/firestore';
import { get, ref, set } from 'firebase/database';
import { deleteObject, getBytes, ref as fileRef, uploadString } from 'firebase/storage';
import { readFileSync } from 'node:fs';
import path from 'node:path';

setLogLevel('silent'); // every refusal is expected here, so don't print each one

const dir = process.env.RULES_DIR;
const rules = file => readFileSync(path.join(dir, file), 'utf8');
const at = (name, fallback) => { const [host, port] = (process.env[name] || fallback).split(':'); return { host, port: Number(port) }; };
// The publisher's address is read from the rules, so it is written down in one place.
const PUBLISHER = rules('firestore.rules').match(/token\.email == '([^']+)'/)[1];
const AUTHOR = 'author.one@example.com', OTHER = 'author.two@example.com';
const OWNERS = { b1: AUTHOR, b2: OTHER, authorEmails: { 'author,one@example,com': true, 'author,two@example,com': true } };

const env = await initializeTestEnvironment({
  projectId: process.env.GCLOUD_PROJECT || 'demo-inventory',
  firestore: { rules: rules('firestore.rules'), ...at('FIRESTORE_EMULATOR_HOST', '127.0.0.1:8080') },
  database: { rules: rules('database.rules.json'), ...at('FIREBASE_DATABASE_EMULATOR_HOST', '127.0.0.1:9000') },
  storage: { rules: rules('storage.rules'), ...at('FIREBASE_STORAGE_EMULATOR_HOST', '127.0.0.1:9199') },
});

let passed = 0;
const failed = [];
async function check(name, attempt) {
  try { await attempt; passed++; } catch (error) { failed.push(`${name}: ${String(error.message).split('\n')[0]}`); }
}
const can = (name, attempt) => check(`${name} should be allowed`, assertSucceeds(attempt));
const cannot = (name, attempt) => check(`${name} should be refused`, assertFails(attempt));

/** One person's view of the three stores. */
function as(ctx) {
  const fs = ctx.firestore(), db = ctx.database(), files = ctx.storage();
  return {
    read: p => getDoc(doc(fs, p)),
    // How the Storage check asks whether the new storage has a record (data/firebase/moving.js readOldExtras).
    count: async (kind, id) => (await getCountFromServer(query(collection(fs, kind), where(documentId(), '==', id)))).data().count,
    write: (p, data) => setDoc(doc(fs, p), data),
    change: (p, data) => updateDoc(doc(fs, p), data),
    remove: p => deleteDoc(doc(fs, p)),
    readOld: p => get(ref(db, `lyrical/${p}`)),
    writeOld: (p, data) => set(ref(db, `lyrical/${p}`), data),
    file: p => getBytes(fileRef(files, p)),
    upload: (p, type = 'application/pdf') => uploadString(fileRef(files, p), 'x', 'raw', { contentType: type }),
    removeFile: p => deleteObject(fileRef(files, p)),
  };
}
const signIn = (uid, email, verified = true) => as(env.authenticatedContext(uid, { email, email_verified: verified }));

const publisher = signIn('publisher', PUBLISHER);
const author = signIn('author', AUTHOR);
const strangers = {
  'a signed-out visitor': as(env.unauthenticatedContext()),
  'someone with a Google account': signIn('stranger', 'stranger@example.com'),
  'the publisher address, not verified': signIn('fake-publisher', PUBLISHER, false),
  'an author address, not verified': signIn('fake-author', AUTHOR, false),
};

const AUTHOR_SETTINGS = ['modeFlags', 'notifyEndpoint', 'analyticsConfig', 'catalog', 'paymentLinks', 'productionCosts', 'websitePaymentMethods'];
const SECRET_SETTINGS = ['taxCenter', 'bookOwners', 'mailingList', 'somethingAddedLater'];
const SERVER_ONLY = ['privateConfig/plaid', 'idempotencyKeys/k1'];
const PUBLISHER_ONLY = ['backups/x', 'emailReceiptInbox/m1', 'websiteOrders/o1', 'websiteStockFeed/b1', 'websiteLink/app', 'sheetsOutbox/s1', 'opsState/daily', 'clientErrors/e1'];
const blob = { data: '{}', ts: 1 };
const order = { web: { total: 24 }, pending: true };

await env.withSecurityRulesDisabled(async ctx => {
  const all = as(ctx);
  const docs = { 'settings/bookOwners': OWNERS, 'websiteOrders/o1': order, 'books/b1/data/hist': { data: '[]', chunks: 2 } };
  for (const p of [...PUBLISHER_ONLY, ...SERVER_ONLY, 'books/b1', 'books/b2', 'books/b1/data/ledger', 'books/b2/data/ledger', 'books/b1/data/expenses',
    'submissions/b1/expense/s1', 'submissions/b2/expense/s1', ...[...AUTHOR_SETTINGS, ...SECRET_SETTINGS].map(s => `settings/${s}`)]) docs[p] ||= blob;
  for (const [p, data] of Object.entries(docs)) await all.write(p, data);
  await all.writeOld('settings', { bookOwners: OWNERS, ...Object.fromEntries([...AUTHOR_SETTINGS, ...SECRET_SETTINGS].filter(s => s !== 'bookOwners').map(s => [s, blob])) });
  await all.writeOld('books', { b1: blob, b2: blob });
  await all.writeOld('submissions', { b1: { s1: blob }, b2: { s1: blob } });
  await all.writeOld('backups', { x: blob });
  for (const p of ['receipts/b1/r.pdf', 'receipts/b2/r.pdf', 'receipts/email-imports/r.pdf']) await all.upload(p);
});

// ── Everyone who is nobody here ─────────────────────────────────────────────
for (const [who, them] of Object.entries(strangers)) {
  for (const p of [...PUBLISHER_ONLY, ...SERVER_ONLY, 'books/b1', 'books/b1/data/ledger', 'submissions/b1/expense/s1', 'settings/catalog', 'settings/taxCenter']) {
    await cannot(`${who} reading ${p}`, them.read(p));
    await cannot(`${who} writing ${p}`, them.write(p, blob));
  }
  for (const p of ['books/b1', 'submissions/b1', 'settings/catalog', 'settings/taxCenter', 'backups', 'settings']) {
    await cannot(`${who} reading ${p} in the older database`, them.readOld(p));
    await cannot(`${who} writing ${p} in the older database`, them.writeOld(p, blob));
  }
  await cannot(`${who} opening a receipt`, them.file('receipts/b1/r.pdf'));
  await cannot(`${who} adding a receipt`, them.upload('receipts/b1/new.pdf'));
  await cannot(`${who} deleting a receipt`, them.removeFile('receipts/b1/r.pdf'));
}

// ── The Storage check's server count: right answer for the publisher, nothing for an author ──
for (const [kind, id, n] of [['settings', 'taxCenter', 1], ['settings', 'neverSaved', 0], ['backups', 'x', 1], ['backups', 'gone', 0]]) {
  await check(`the publisher counting ${kind}/${id} should get ${n}`, async () => {
    const count = await publisher.count(kind, id);
    if (count !== n) throw new Error(`got ${count}`);
  });
}
await cannot('an author counting a backup', author.count('backups', 'x'));

// ── An author: their own book, and the few settings its screens need ────────
await can('an author reading their own book', author.read('books/b1/data/ledger'));
for (const part of ['stores', 'ledger', 'hist', 'metadata', 'ledger@1']) await can(`an author saving ${part} of their own book`, author.write(`books/b1/data/${part}`, { data: '[]', chunks: 0 }));
await cannot('an author changing the expenses of their own book', author.write('books/b1/data/expenses', blob));
await cannot('an author changing the book itself', author.write('books/b1', blob));
await can('an author sending in an expense for their own book', author.write('submissions/b1/expense/s2', blob));
await can('an author using their own book in the older database', author.readOld('books/b1'));
await can('an author saving their own book in the older database', author.writeOld('books/b1', { data: '{}', ts: 2 }));
await cannot('an author saving a book in the wrong shape', author.writeOld('books/b1', { data: 5, ts: 2 }));
for (const p of ['books/b2', 'books/b2/data/ledger', 'submissions/b2/expense/s1', ...PUBLISHER_ONLY, ...SERVER_ONLY]) {
  await cannot(`an author reading ${p}`, author.read(p));
  await cannot(`an author writing ${p}`, author.write(p, blob));
}
for (const p of ['books/b2', 'submissions/b2', 'backups', 'settings']) {
  await cannot(`an author reading ${p} in the older database`, author.readOld(p));
  await cannot(`an author writing ${p} in the older database`, author.writeOld(p, blob));
}
for (const s of AUTHOR_SETTINGS) {
  await can(`an author reading the ${s} setting`, author.read(`settings/${s}`));
  await can(`an author reading the ${s} setting in the older database`, author.readOld(`settings/${s}`));
}
for (const s of [...AUTHOR_SETTINGS, ...SECRET_SETTINGS]) await cannot(`an author writing the ${s} setting`, author.write(`settings/${s}`, blob));
for (const s of SECRET_SETTINGS) {
  await cannot(`an author reading the ${s} setting`, author.read(`settings/${s}`));
  await cannot(`an author reading the ${s} setting in the older database`, author.readOld(`settings/${s}`));
}
await cannot('an author making themselves the author of another book', author.writeOld('settings/bookOwners/b2', AUTHOR));
// An author opening their OWN receipt can't be tried here: the Storage emulator refuses the look at settings/bookOwners in
// Firestore that this rule makes. So these two show a refusal, not that the right author gets in.
await cannot('an author opening another book’s receipt', author.file('receipts/b2/r.pdf'));
await cannot('an author opening an emailed receipt', author.file('receipts/email-imports/r.pdf'));

// ── The publisher: everything the app does ──────────────────────────────────
for (const p of [...PUBLISHER_ONLY, 'books/b1', 'books/b2/data/ledger', 'submissions/b2/expense/s1', 'settings/taxCenter', 'settings/bookOwners']) await can(`the publisher reading ${p}`, publisher.read(p));
for (const p of ['books/b2', 'books/b2/data/expenses', 'settings/taxCenter', 'backups/y', 'emailReceiptInbox/m2', 'submissions/b1/expense/s1']) await can(`the publisher saving ${p}`, publisher.write(p, blob));
for (const p of ['books/b2', 'submissions/b2', 'settings/taxCenter', 'backups']) await can(`the publisher reading ${p} in the older database`, publisher.readOld(p));
await can('the publisher saving a book in the older database', publisher.writeOld('books/b2', { data: '{}', ts: 3 }));
for (const p of SERVER_ONLY) {
  await cannot(`even the publisher reading ${p}`, publisher.read(p));
  await cannot(`even the publisher writing ${p}`, publisher.write(p, blob));
}
await cannot('even the publisher writing the server’s own notes', publisher.write('opsState/daily', blob));
await can('the publisher opening a receipt', publisher.file('receipts/b2/r.pdf'));
await can('the publisher adding a photo of a receipt', publisher.upload('receipts/b1/photo.jpg', 'image/jpeg'));
await can('the publisher keeping an email’s text', publisher.upload('receipts/email-imports/mail.txt', 'text/plain'));
await cannot('adding a web page as a receipt', publisher.upload('receipts/b1/page.html', 'text/html'));
await cannot('adding a file outside the receipts', publisher.upload('elsewhere/r.pdf'));
await can('the publisher deleting a receipt', publisher.removeFile('receipts/b2/r.pdf'));

// A sales history kept in pieces: an app too old to know about pieces must not write over it.
await env.withSecurityRulesDisabled(ctx => as(ctx).write('books/b2/data/hist', { data: '', chunks: 2 }));
await cannot('an old copy of the app writing over a history kept in pieces', publisher.write('books/b2/data/hist', { data: '[]' }));
await can('today’s app writing over a history kept in pieces', publisher.write('books/b2/data/hist', { data: '[]', chunks: 0 }));

// ── The website link: each side writes only its own part ────────────────────
await can('recording a website order', publisher.change('websiteOrders/o1', { imported: { at: 'x' }, pending: false }));
await cannot('putting a website order back to waiting', publisher.change('websiteOrders/o1', { pending: true }));
await cannot('rewriting what the website sent', publisher.change('websiteOrders/o1', { web: { total: 1 } }));
await cannot('making up a website order', publisher.write('websiteOrders/o2', order));
await cannot('deleting a website order', publisher.remove('websiteOrders/o1'));
const feed = { bookId: 'b1', title: 'B1', onHand: 5, webCopies: 5, base: 5, derived: true, at: 'x', build: 'x' };
await can('publishing a stock count', publisher.write('websiteStockFeed/b1', feed));
await cannot('publishing a stock count below zero', publisher.write('websiteStockFeed/b1', { ...feed, onHand: -1 }));
await cannot('publishing one book’s count under another', publisher.write('websiteStockFeed/b2', feed));
await can('saving this app’s side of the link', publisher.write('websiteLink/app', { build: 'x', todo: { at: 'x', items: [] } }));
await cannot('writing the website’s side of the link', publisher.write('websiteLink/website', { build: 'x' }));
await cannot('sending the website a to-do list of eleven', publisher.write('websiteLink/app', { todo: { at: 'x', items: Array(11).fill('x') } }));

// ── The Google Sheet queue, the assistant’s journal and error reports ───────
await can('queuing a row for the Google Sheet', publisher.write('sheetsOutbox/s2', { status: 'pending', payload: { a: 1 }, attempts: 0 }));
await cannot('queuing a row with a made-up state', publisher.write('sheetsOutbox/s3', { status: 'sent' }));
const record = { id: 'r1', revision: 1, payload: '{}' };
await can('starting a journal record', publisher.write('agentDesks/publisher/records/r1', record));
await can('saving the next version of it', publisher.write('agentDesks/publisher/records/r1', { ...record, revision: 2 }));
await cannot('saving over a newer version of it', publisher.write('agentDesks/publisher/records/r1', { ...record, revision: 2 }));
await cannot('writing in someone else’s journal', publisher.write('agentDesks/author/records/r1', record));
await cannot('an author reading the journal', author.read('agentDesks/publisher/records/r1'));
const report = { kind: 'error', message: 'It broke', stack: '', ua: 'x', ts: 1 };
await can('an author’s app reporting an error', author.write('clientErrors/e2', report));
await cannot('changing an error report', author.write('clientErrors/e2', report));
await cannot('filing an enormous error report', author.write('clientErrors/e3', { ...report, message: 'x'.repeat(501) }));
await cannot('a signed-out visitor reporting an error', strangers['a signed-out visitor'].write('clientErrors/e4', report));

await env.cleanup();
for (const line of failed) console.log(`✗ ${line}`);
console.log(`${passed} rule checks passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
