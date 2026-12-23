// (C) Security regression (2026-12-22, pre-iOS-submission audit). Each check is
// an attack that worked, or a normal write that must keep working.
// Run: npm run test:rules
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';

let passed = 0; const failures = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { failures.push(name); console.log(`  FAIL - ${name}: ${String(e.message).slice(0, 120)}`); }
}
const env = await initializeTestEnvironment({ projectId: 'demo-attacks', firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
const as = (uid, email = `${uid}@x.com`) => env.authenticatedContext(uid, { email }).firestore();
const anon = env.unauthenticatedContext().firestore();
const mallory = as('mallory'), vic = as('victim'), bob = as('bob'), legacy = as('legacy-auth'), admin = as('adm', 'ashtonattar@gmail.com');
const seed = () => env.withSecurityRulesDisabled(async (c) => {
  const d = c.firestore();
  await d.doc('users/victim').set({ id: 'victim', email: 'victim@x.com', name: 'Vic', firebaseUid: 'victim' }); // no players doc yet
  await d.doc('users/legacy1').set({ id: 'legacy1', email: 'old@x.com', name: 'Leg', passwordHash: 'h' });
  await d.doc('users/bob').set({ id: 'bob', email: 'bob@x.com', name: 'Bob' });
  await d.doc('players/bob').set({ id: 'bob', name: 'Bob', rating: 450, friends: [], following: [] });
  await d.doc('players/legacy1').set({ id: 'legacy1', name: 'Leg', firebaseUid: 'legacy-auth' });
  await d.doc('players/mallory').set({ id: 'mallory', name: 'Mal' });
  await d.doc('messages/m1').set({ id: 'm1', fromId: 'bob', toId: 'victim', text: 'private', date: 1 });
  await d.doc('liveGames/g1').set({ id: 'g1', p1: 'bob', p2: 'mallory', judgeId: null, letters: {} });
  await d.doc('challenges/c1').set({ id: 'c1', fromId: 'bob', toId: 'victim', status: 'pending' });
  await d.doc('reports/r1').set({ id: 'r1', reporterId: 'bob', reportedId: 'mallory' });
  await d.doc('state/global').set({ clips: [{ id: 'c', posterId: 'bob' }], comments: {}, likes: {}, tournaments: [], pending: [], reports: [] });
});
await seed();

// Emails and password hashes
await check('signed-out visitor cannot list users (emails, hashes)', () => assertFails(anon.collection('users').get()));
await check('signed-out visitor cannot read one user', () => assertFails(anon.doc('users/bob').get()));
await check('signed-in stranger cannot list users', () => assertFails(mallory.collection('users').get()));
await check('signed-in stranger cannot read another user', () => assertFails(mallory.doc('users/bob').get()));
await check('stranger cannot look a user up by email', () => assertFails(mallory.collection('users').where('email', '==', 'bob@x.com').get()));
await check('owner reads own user doc', () => assertSucceeds(bob.doc('users/bob').get()));
await check('new sign-in may check its own missing user doc', () => assertSucceeds(as('fresh').doc('users/fresh').get()));
await check('linked legacy account reads its user doc', () => assertSucceeds(legacy.doc('users/legacy1').get()));
await check('admin lists users', () => assertSucceeds(admin.collection('users').get()));
await check('email cannot be put on the public player doc', () => assertFails(bob.doc('players/bob').set({ email: 'bob@x.com' }, { merge: true })));

// Taking over another rider
await check('cannot claim a rider who has no players doc', () => assertFails(mallory.doc('players/victim').set({ id: 'victim', name: 'x', firebaseUid: 'mallory' })));
await seed();
await check('cannot create extra fake riders', () => assertFails(mallory.doc('players/fake1').set({ id: 'fake1', name: 'x', firebaseUid: 'mallory' })));
await check('cannot read others DMs', () => assertFails(mallory.doc('messages/m1').get()));
await check('own player doc creates', () => assertSucceeds(vic.doc('players/victim').set({ id: 'victim', name: 'Vic', riderType: 'skier', homeResort: '', location: '', following: [], createdAt: 1, firebaseUid: 'victim' })));
await check('own doc cannot be created pointing at someone else', () => assertFails(as('n1').doc('players/n1').set({ id: 'n1', name: 'N', firebaseUid: 'bob' })));

// Hostile profile content
await check('no markup in a name', () => assertFails(bob.doc('players/bob').update({ name: '<img src=x onerror=alert(1)>' })));
await check('no huge bio', () => assertFails(bob.doc('players/bob').update({ bio: 'x'.repeat(5000) })));
await check('no unknown profile fields', () => assertFails(bob.doc('players/bob').update({ isAdmin: true })));
await check('id cannot be changed', () => assertFails(bob.doc('players/bob').update({ id: 'victim' })));
await check('rating stays server-only', () => assertFails(bob.doc('players/bob').update({ rating: 1600 })));
await check('normal profile edit works', () => assertSucceeds(bob.doc('players/bob').set({ name: "Bob O'Brien", bio: 'park rat <3', homeResort: 'Mad River', location: 'Mad River', instagram: 'bob.ski', riderType: 'skier', onboarded: true, following: ['victim'] }, { merge: true })));
await check('avatar must be an image', () => assertFails(bob.doc('avatars/bob').set({ url: 'x" onerror="alert(1)' })));
await check('real avatar works (300 KB)', () => assertSucceeds(bob.doc('avatars/bob').set({ url: 'data:image/jpeg;base64,' + 'A'.repeat(300000) })));
await check('legacy rider saves an avatar', () => assertSucceeds(legacy.doc('avatars/legacy1').set({ url: 'data:image/jpeg;base64,AAAA' })));

// Who a rider chats with (chatReads/, was public on players/)
await check('chat list cannot go on the public player doc', () => assertFails(bob.doc('players/bob').set({ lastRead: { victim: 5 } }, { merge: true })));
await check('own chat reads save', () => assertSucceeds(bob.doc('chatReads/bob').set({ victim: 5 }, { merge: true })));
await check('own chat reads load, even before the first save', async () => { await assertSucceeds(bob.doc('chatReads/bob').get()); await assertSucceeds(vic.doc('chatReads/victim').get()); });
await check('linked legacy account uses its chat reads', async () => { await assertSucceeds(legacy.doc('chatReads/legacy1').set({ bob: 1 }, { merge: true })); await assertSucceeds(legacy.doc('chatReads/legacy1').get()); });
await check('nobody else sees who I chat with', async () => { await assertFails(anon.doc('chatReads/bob').get()); await assertFails(mallory.doc('chatReads/bob').get()); await assertFails(mallory.collection('chatReads').get()); });
await check('nobody else writes my chat reads', () => assertFails(mallory.doc('chatReads/bob').set({ mallory: 9 }, { merge: true })));

// Shared data
await check('cannot wipe everyone\'s clips', () => assertFails(mallory.doc('state/global').update({ clips: [] })));
await check('cannot write shared data at all', () => assertFails(mallory.doc('state/global').set({ comments: { c: [{ userId: 'bob', text: 'forged' }] } }, { merge: true })));
await check('admin still can', () => assertSucceeds(admin.doc('state/global').set({ clips: [{ id: 'c', posterId: 'bob' }] }, { merge: true })));

// Messages / requests
const msg = (o) => ({ id: 'm2', fromId: 'bob', fromName: 'Bob', toId: 'victim', text: 'yo', date: 2, ...o });
await check('normal DM sends', () => assertSucceeds(bob.doc('messages/m2').set(msg())));
await check('reply DM sends', () => assertSucceeds(bob.doc('messages/m4').set(msg({ id: 'm4', replyTo: 'm1' }))));
await check('giant DM refused', () => assertFails(bob.doc('messages/m3').set(msg({ id: 'm3', text: 'x'.repeat(20000) }))));
await check('DM as someone else refused', () => assertFails(mallory.doc('messages/m5').set(msg({ id: 'm5' }))));

// Live games
await check('outsider cannot create a duel between others', () => assertFails(mallory.doc('liveGames/g2').set({ id: 'g2', p1: 'bob', p2: 'victim', judgeId: null })));
await check('player creates own duel', () => assertSucceeds(bob.doc('liveGames/g3').set({ id: 'g3', p1: 'bob', p2: 'victim', judgeId: null })));
await check('player cannot swap the opponent', () => assertFails(mallory.doc('liveGames/g1').update({ p1: 'victim' })));
await check('normal duel update works', () => assertSucceeds(bob.doc('liveGames/g1').set({ id: 'g1', p1: 'bob', p2: 'mallory', judgeId: null, letters: { bob: 1 } })));
await check('signed-out visitor cannot follow duels (rider locations)', () => assertFails(anon.collection('liveGames').get()));

// Challenges + reports (moved off the public doc)
const ch = { id: 'c2', fromId: 'bob', fromName: 'Bob', toId: 'victim', toName: 'Vic', judgeId: null, judgeName: null, date: '2027-01-02', time: null, resort: 'Mad River', message: null, status: 'pending', createdAt: 1 };
await check('challenge sends', () => assertSucceeds(bob.doc('challenges/c2').set(ch)));
await check('challenge forged from someone else refused', () => assertFails(mallory.doc('challenges/c3').set({ ...ch, id: 'c3' })));
await check('outsider cannot read a challenge', () => assertFails(mallory.doc('challenges/c1').get()));
await check('members list their challenges', () => assertSucceeds(vic.collection('challenges').where('toId', '==', 'victim').get()));
await check('legacy member lists challenges', () => assertSucceeds(legacy.collection('challenges').where('fromId', '==', 'legacy1').get()));
await check('sender cannot accept for the recipient', () => assertFails(bob.doc('challenges/c1').update({ status: 'accepted' })));
await check('recipient accepts', () => assertSucceeds(vic.doc('challenges/c1').update({ status: 'accepted' })));
await check('either side removes it', () => assertSucceeds(bob.doc('challenges/c1').delete()));
const rp = { id: 'r2', reportedId: 'mallory', reportedName: 'Mal', reporterId: 'bob', reporterName: 'Bob', reason: 'Harassment', details: null, status: 'open', createdAt: 1 };
await check('report files', () => assertSucceeds(bob.doc('reports/r2').set(rp)));
await check('legacy rider can file a report', () => assertSucceeds(legacy.doc('reports/r4').set({ ...rp, id: 'r4', reporterId: 'legacy1' })));
await check('forged report refused', () => assertFails(mallory.doc('reports/r3').set({ ...rp, id: 'r3' })));
await check('reported rider cannot read reports', () => assertFails(mallory.collection('reports').get()));
await check('admin reads reports', () => assertSucceeds(admin.collection('reports').get()));

// A deleted account stays deleted, even from another phone still signed in.
await env.withSecurityRulesDisabled((c) => c.firestore().doc('deletedAccounts/gone').set({ at: 1 }));
const gone = as('gone');
await check('deleted account cannot re-create its profile', () => assertFails(gone.doc('players/gone').set({ id: 'gone', name: 'Back' })));
await check('deleted account cannot re-create its user doc', () => assertFails(gone.doc('users/gone').set({ id: 'gone', email: 'g@x.com' })));
await check('deleted account cannot clear its marker', () => assertFails(gone.doc('deletedAccounts/gone').delete()));
await check('a fresh account still can sign up', () => assertSucceeds(as('fresh').doc('players/fresh').set({ id: 'fresh', name: 'Fresh' })));

await env.cleanup();
console.log(`attacks: ${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
