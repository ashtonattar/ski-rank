// (C) 2026-12-22 security audit: remove private data that was stored where
// anyone could read it. Run AFTER the new functions, site and rules are live.
//
//   1. users/{id}.passwordHash / passwordSalt: deleted. Firebase Auth has been
//      the only real password check since July; nothing reads these now.
//   2. players/{id}.email: deleted (players/ is public; users/ holds the email).
//   3. state/global.reports: moved to reports/{id} (admin-only), then removed.
//   4. state/global.liveInvites / .challenges: stale leftovers, removed.
//   5. A rider from before Firebase Auth who never got a login (has a
//      players/ doc, no firebaseUid): gets one, so "Forgot password" works.
//      Their old password stops working, which is right: its hash was public.
//
// Safe to run twice. Prints counts and player ids, never emails or hashes.
//
// Dry run:  GCLOUD_PROJECT=skirank-b3b70 node scripts/scrub-public-data.mjs --prod
// Apply:    GCLOUD_PROJECT=skirank-b3b70 node scripts/scrub-public-data.mjs --prod --apply

import { randomBytes } from 'crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

const APPLY = process.argv.includes('--apply');
const PROD = process.argv.includes('--prod');
const projectId = process.env.GCLOUD_PROJECT;
if (!projectId) { console.error('Set GCLOUD_PROJECT.'); process.exit(2); }
if (!PROD && !process.env.FIRESTORE_EMULATOR_HOST) { console.error('Pass --prod, or run against the emulator.'); process.exit(2); }
if (PROD && process.env.FIRESTORE_EMULATOR_HOST) { console.error('--prod with an emulator set. Unset FIRESTORE_EMULATOR_HOST.'); process.exit(2); }

initializeApp({ projectId });
const db = getFirestore();
const auth = getAuth();
const del = FieldValue.delete();

const [users, players, globalSnap] = await Promise.all([
  db.collection('users').get(), db.collection('players').get(), db.doc('state/global').get()
]);
const userById = new Map(users.docs.map((d) => [d.id, d.data()]));
const g = globalSnap.data() || {};
const hashed = users.docs.filter((d) => 'passwordHash' in d.data() || 'passwordSalt' in d.data());
const withEmail = players.docs.filter((d) => 'email' in d.data());
const reports = (g.reports || []).filter((r) => r && r.id);
const stale = ['reports', 'liveInvites', 'challenges'].filter((k) => k in g);

const noLogin = [];
for (const d of players.docs) {
  if (d.data().firebaseUid) continue;
  if (await auth.getUser(d.id).catch(() => null)) continue; // native: the id is the login
  noLogin.push({ ref: d.ref, id: d.id, email: userById.get(d.id)?.email || d.data().email || null });
}

console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'} on ${projectId}`);
console.log(`  password hashes to delete:     ${hashed.length}`);
console.log(`  public player emails to delete: ${withEmail.length}`);
console.log(`  reports to move to reports/:    ${reports.length}`);
console.log(`  stale state/global fields:      ${stale.join(', ') || 'none'}`);
console.log(`  riders who need a login:        ${noLogin.map((p) => p.id + (p.email ? '' : ' (no email on file, skipped)')).join(', ') || 'none'}`);
if (!APPLY) { console.log('Nothing changed. Add --apply to do it.'); process.exit(0); }

// The login first: step 1/2 below removes the only copies of some emails.
for (const p of noLogin.filter((x) => x.email)) {
  const user = await auth.getUserByEmail(p.email).catch(() => null)
    || await auth.createUser({ email: p.email, password: randomBytes(24).toString('base64url') });
  const taken = await db.collection('players').where('firebaseUid', '==', user.uid).limit(1).get();
  const own = await db.doc(`players/${user.uid}`).get();
  if (!taken.empty || own.exists) { console.log(`  ${p.id}: that email already has another player, left alone`); continue; }
  await p.ref.update({ firebaseUid: user.uid });
  await db.doc(`users/${p.id}`).set({ firebaseUid: user.uid }, { merge: true });
  console.log(`  ${p.id}: login ready, they need "Forgot password" once`);
}
const batch = db.batch();
hashed.forEach((d) => batch.update(d.ref, { passwordHash: del, passwordSalt: del }));
withEmail.forEach((d) => {
  // Keep the address somewhere private if users/ doesn't have it.
  const uid = userById.has(d.id) ? d.id : d.data().firebaseUid || d.id;
  if (!userById.get(uid)?.email) batch.set(db.doc(`users/${uid}`), { id: d.id, email: d.data().email }, { merge: true });
  batch.update(d.ref, { email: del });
});
reports.forEach((r) => batch.set(db.collection('reports').doc(String(r.id)), r, { merge: true }));
if (stale.length) batch.update(globalSnap.ref, Object.fromEntries(stale.map((k) => [k, del])));
await batch.commit();
console.log('Done. Run it again without --apply: every count should be 0.');
