// Who can reach the agent's private desk (agentDesks/{uid}/records), against the real rules engine: release gate
// checklist, section 1. Needs Java and packages this repo doesn't install, so it isn't part of `npm test`. From an
// empty folder outside the repo:
//   npm i @firebase/rules-unit-testing firebase firebase-tools && cp <repo>/scripts/agent-desk-rules.mjs .
//   RULES_FILE=<repo>/firestore.rules npx firebase emulators:exec --only firestore --project demo-rules "node agent-desk-rules.mjs"
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';

const rules = readFileSync(process.env.RULES_FILE, 'utf8');
const publisher = /request\.auth\.token\.email == '([^']+)'/.exec(rules)[1];
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const env = await initializeTestEnvironment({ projectId: 'demo-rules', firestore: { rules, host, port: Number(port) } });
let failed = 0;
const check = async (name, promise) => {
  try { await promise; console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message); }
};
const row = (id, revision = 1) => ({ id, revision, payload: '{}' });
const path = (uid, id) => `agentDesks/${uid}/records/${id}`;
await env.withSecurityRulesDisabled(async (ctx) => {
  await setDoc(doc(ctx.firestore(), path('owner', 'website-1')), row('website-1'));
  await setDoc(doc(ctx.firestore(), 'settings/bookOwners'), { one: 'author@example.com', authorEmails: { 'author@example,com': true } });
});
const as = (uid, email, email_verified = true) => env.authenticatedContext(uid, { email, email_verified }).firestore();
const owner = as('owner', publisher);
await check('the owner reads the desk', assertSucceeds(getDocs(collection(owner, 'agentDesks/owner/records'))));
await check('the owner adds a record', assertSucceeds(setDoc(doc(owner, path('owner', 'a')), row('a'))));
await check('the owner answers a card from the website', assertSucceeds(setDoc(doc(owner, path('owner', 'website-1')), row('website-1', 2))));
await check('a stale answer is refused', assertFails(setDoc(doc(owner, path('owner', 'website-1')), row('website-1', 2))));
await check('extra fields are refused', assertFails(setDoc(doc(owner, path('owner', 'b')), { ...row('b'), open: true })));
await check('nothing is deleted', assertFails(deleteDoc(doc(owner, path('owner', 'a')))));
for (const [who, db] of [
  ['an author', as('writer', 'author@example.com')],
  ['a stranger', as('stranger', 'someone@example.com')],
  ["the owner's address, unverified", as('owner', publisher, false)],
  ["the owner's address under another account", as('other', publisher)],
  ['nobody signed in', env.unauthenticatedContext().firestore()],
]) {
  await check(`${who} can't read a record`, assertFails(getDoc(doc(db, path('owner', 'website-1')))));
  await check(`${who} can't list the desk`, assertFails(getDocs(collection(db, 'agentDesks/owner/records'))));
  await check(`${who} can't write`, assertFails(setDoc(doc(db, path('owner', 'c')), row('c'))));
}
await env.cleanup();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
