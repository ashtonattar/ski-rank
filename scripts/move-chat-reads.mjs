// (C) 2026-12-22: move players/{id}.lastRead (public) to chatReads/{id}, which
// only that rider can read. Run AFTER the new site and rules are live. Keeps the
// newer time per friend. Safe to run twice; prints counts only.
//
// Dry run:  GCLOUD_PROJECT=skirank-b3b70 node scripts/move-chat-reads.mjs --prod
// Apply:    GCLOUD_PROJECT=skirank-b3b70 node scripts/move-chat-reads.mjs --prod --apply
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const APPLY = process.argv.includes('--apply');
const PROD = process.argv.includes('--prod');
const projectId = process.env.GCLOUD_PROJECT;
if (!projectId) { console.error('Set GCLOUD_PROJECT.'); process.exit(2); }
if (PROD === !!process.env.FIRESTORE_EMULATOR_HOST) { console.error('Pass --prod, or set FIRESTORE_EMULATOR_HOST, not both.'); process.exit(2); }

initializeApp({ projectId });
const db = getFirestore();
const docs = (await db.collection('players').get()).docs.filter((d) => 'lastRead' in d.data());
console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'} on ${projectId}: ${docs.length} riders with a public chat list`);
if (!APPLY) { console.log('Nothing changed. Add --apply to do it.'); process.exit(0); }
for (const d of docs) {
  await db.runTransaction(async (tx) => {
    const ref = db.doc(`chatReads/${d.id}`);
    const [p, r] = await Promise.all([tx.get(d.ref), tx.get(ref)]);
    if (!p.exists) return;
    const out = { ...(r.data() || {}) };
    Object.entries(p.data().lastRead || {}).forEach(([k, t]) => { if (typeof t === 'number' && t > (out[k] || 0)) out[k] = t; });
    tx.set(ref, out);
    tx.update(d.ref, { lastRead: FieldValue.delete() });
  });
}
console.log('Done. Run it again without --apply: it should say 0.');
