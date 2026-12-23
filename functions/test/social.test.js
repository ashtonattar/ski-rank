'use strict';
// socialAction, the pending display list, and full account deletion.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { FieldValue } = require('firebase-admin/firestore');
const { getDb, clearEmulatorData, fakeRequest } = require('./testUtils');
const { socialActionHandler, publishPending, clearPending, DAILY_LIMITS } = require('../lib/social');
const { reportPendingResultHandler } = require('../lib/reportPendingResult');
const { deletePlayerHandler } = require('../lib/deletePlayer');
const { registerPushTokenHandler } = require('../lib/push');
const { deleteClipFile } = require('../lib/cloudinary');

const db = getDb();
const g = async () => (await db.doc('state/global').get()).data();
const removed = [];
const act = (uid, op, data = {}, extra = {}) => socialActionHandler(db, fakeRequest(uid, { op, ...data }),
  { del: FieldValue.delete(), deleteAsset: async (u) => { removed.push(u); }, ...extra });
const url = (p, f = '1_ab') => `https://res.cloudinary.com/dlswxctw9/video/upload/v1/skirank/clips/${p}/${f}.mov`;
const code = (c) => (e) => { assert.equal(e.code, c, e.message); return true; };

beforeEach(async () => {
  await clearEmulatorData(); removed.length = 0;
  for (const [id, name, rating] of [['ann', 'Ann', 500], ['bob', 'Bob', 450], ['cat', 'Cat', 700], ['mal', 'Mal', 400]]) {
    await db.doc(`players/${id}`).set({ id, name, rating, riderType: 'skier', friends: [], following: [] });
  }
  await db.doc('players/leg').set({ id: 'leg', name: 'Leg', firebaseUid: 'leg-auth' });
  await db.doc('state/global').set({ clips: [{ id: 'clip1', posterId: 'ann', clipUrl: url('ann') }], comments: {}, likes: {}, commentLikes: {}, tournaments: [], pending: [] });
});

test('signed out and unknown ops are refused', async () => {
  await assert.rejects(act(null, 'like', { itemId: 'clip1', on: true }), code('unauthenticated'));
  await assert.rejects(act('bob', 'constructor'), code('invalid-argument'));
  await assert.rejects(act('ghost', 'like', { itemId: 'clip1', on: true }), code('failed-precondition'));
});

test('likes are the caller\'s own, idempotent, and work for legacy accounts', async () => {
  await act('bob', 'like', { itemId: 'clip1', on: true });
  await act('bob', 'like', { itemId: 'clip1', on: true });
  await act('leg-auth', 'like', { itemId: 'clip1', on: true });
  assert.deepEqual((await g()).likes.clip1, ['bob', 'leg']);
  await act('bob', 'like', { itemId: 'clip1', on: false });
  assert.deepEqual((await g()).likes.clip1, ['leg']);
  await assert.rejects(act('bob', 'like', { itemId: 'a.b', on: true }), code('invalid-argument'));
});

test('12 riders liking at once all count', async () => {
  await Promise.all(Array.from({ length: 12 }, (_, i) => db.doc(`players/r${i}`).set({ id: `r${i}`, name: `R${i}` })));
  await Promise.all(Array.from({ length: 12 }, (_, i) => act(`r${i}`, 'like', { itemId: 'clip1', on: true })));
  assert.equal((await g()).likes.clip1.length, 12);
});

test('comments carry the server\'s name and id, not the payload\'s', async () => {
  const r = await act('bob', 'comment', { itemId: 'clip1', commentId: 'k1', text: ' sick ', userId: 'ann', userName: 'Ann' });
  assert.equal(r.comment.userId, 'bob');
  assert.equal(r.comment.userName, 'Bob');
  assert.equal((await g()).comments.clip1[0].text, 'sick');
  await assert.rejects(act('bob', 'comment', { itemId: 'clip1', commentId: 'k2', text: 'x'.repeat(281) }), code('invalid-argument'));
  await assert.rejects(act('bob', 'comment', { itemId: 'nope', commentId: 'k2', text: 'x' }), code('not-found'));
  await assert.rejects(act('mal', 'deleteComment', { itemId: 'clip1', commentId: 'k1' }), code('permission-denied'));
  await act('ann', 'deleteComment', { itemId: 'clip1', commentId: 'k1' }); // clip owner moderates
  assert.equal((await g()).comments.clip1.length, 0);
});

test('a blocked rider cannot comment', async () => {
  await db.doc('blocks/ann').set({ blocked: ['mal'] });
  await assert.rejects(act('mal', 'comment', { itemId: 'clip1', commentId: 'k', text: 'hi' }), code('permission-denied'));
});

test('clips: own uploads only; only the poster deletes, and the file goes too', async () => {
  await assert.rejects(act('mal', 'postClip', { id: 'c2', clipUrl: url('ann') }), code('invalid-argument'));
  await assert.rejects(act('mal', 'postClip', { id: 'c2', clipUrl: 'javascript:alert(1)' }), code('invalid-argument'));
  await act('bob', 'postClip', { id: 'c2', clipUrl: url('bob'), caption: 'rail', posterId: 'ann' });
  assert.equal((await g()).clips[1].posterId, 'bob');
  await assert.rejects(act('mal', 'deleteClip', { id: 'clip1' }), code('permission-denied'));
  await act('ann', 'deleteClip', { id: 'clip1' });
  assert.deepEqual((await g()).clips.map((c) => c.id), ['c2']);
  assert.deepEqual(removed, [url('ann')]);
});

test('single-elim tournament, start to champion', async () => {
  await act('ann', 'createTournament', { id: 't1', name: 'Jam', format: 'single-elim', inviteeIds: ['bob', 'cat', 'mal'] });
  await assert.rejects(act('leg-auth', 'answerTournament', { id: 't1', accept: true }), code('permission-denied'));
  await act('bob', 'answerTournament', { id: 't1', accept: true });
  await assert.rejects(act('ann', 'startTournament', { id: 't1' }), code('failed-precondition'));
  await act('cat', 'answerTournament', { id: 't1', accept: true });
  await assert.rejects(act('bob', 'startTournament', { id: 't1' }), code('permission-denied'));
  await act('ann', 'startTournament', { id: 't1' });
  let t = (await g()).tournaments[0], r = JSON.parse(t.rounds);
  assert.equal(r[0][0].status, 'bye');
  assert.equal(r[1][0].p1.id, 'cat'); // top seed gets the bye
  const semi = r[0][1];
  assert.deepEqual([semi.p1.id, semi.p2.id].sort(), ['ann', 'bob']);
  await assert.rejects(act('mal', 'recordMatch', { id: 't1', round: 0, match: 1, winnerId: 'bob' }), code('permission-denied'));
  await assert.rejects(act('ann', 'recordMatch', { id: 't1', round: 0, match: 1, winnerId: 'mal' }), code('invalid-argument'));
  await act('bob', 'recordMatch', { id: 't1', round: 0, match: 1, winnerId: 'bob' });
  await act('ann', 'recordMatch', { id: 't1', round: 0, match: 1, winnerId: 'bob' }); // other phone
  await assert.rejects(act('ann', 'recordMatch', { id: 't1', round: 0, match: 1, winnerId: 'ann' }), code('already-exists'));
  await act('cat', 'recordMatch', { id: 't1', round: 1, match: 0, winnerId: 'cat' });
  t = (await g()).tournaments[0];
  assert.equal(t.status, 'complete'); assert.equal(t.winnerName, 'Cat');
  await assert.rejects(act('mal', 'deleteTournament', { id: 't1' }), code('permission-denied'));
  await act('ann', 'deleteTournament', { id: 't1' });
  assert.equal((await g()).tournaments.length, 0);
});

test('round robin completes with the most wins', async () => {
  await act('ann', 'createTournament', { id: 't2', name: 'RR', format: 'round-robin', inviteeIds: ['bob', 'cat'] });
  await act('bob', 'answerTournament', { id: 't2', accept: true });
  await act('cat', 'answerTournament', { id: 't2', accept: true });
  await act('ann', 'startTournament', { id: 't2' });
  for (const m of JSON.parse((await g()).tournaments[0].matches)) {
    const w = [m.p1.id, m.p2.id].includes('bob') ? 'bob' : m.p1.id;
    await act('ann', 'recordMatch', { id: 't2', matchId: m.id, winnerId: w });
  }
  assert.equal((await g()).tournaments[0].winnerId, 'bob');
});

test('daily limit holds', async () => {
  await db.doc('actionQuotas/bob').set({ day: new Date().toISOString().slice(0, 10), comment: DAILY_LIMITS.comment });
  await assert.rejects(act('bob', 'comment', { itemId: 'clip1', commentId: 'z', text: 'x' }), code('resource-exhausted'));
});

test('pending results: published by the server, cleared when settled', async () => {
  const rep = (d) => reportPendingResultHandler(db, fakeRequest('bob', { pendingId: 'p1', winnerId: 'bob', loserId: 'ann', score: 'S — SKI', ...d }));
  await assert.rejects(rep({ clipUrl: 'javascript:alert(1)' }), code('invalid-argument'));
  await assert.rejects(rep({ loserId: 'nobody' }), code('not-found'));
  await assert.rejects(rep({ pendingId: "x');alert(1)//" }), code('invalid-argument'));
  await rep({});
  await publishPending(db, 'p1'); await publishPending(db, 'p1');
  const p = (await g()).pending;
  assert.equal(p.length, 1); assert.equal(p[0].loserName, 'Ann'); assert.equal(p[0].opponentId, 'ann');
  await clearPending(db, 'p1');
  assert.equal((await g()).pending.length, 0);
  await db.doc('blocks/ann').set({ blocked: ['bob'] });
  await assert.rejects(rep({ pendingId: 'p2' }), code('permission-denied'));
});

test('a phone that changes riders stops getting the old rider\'s pushes', async () => {
  const token = 'a'.repeat(64);
  await registerPushTokenHandler(db, fakeRequest('ann', { token }));
  await registerPushTokenHandler(db, fakeRequest('bob', { token }));
  assert.deepEqual((await db.doc('pushTokens/ann').get()).data().tokens, []);
  assert.deepEqual((await db.doc('pushTokens/bob').get()).data().tokens, [token]);
});

test('deleting an account removes everything personal', async () => {
  await act('ann', 'like', { itemId: 'clip1', on: true });
  await act('bob', 'comment', { itemId: 'clip1', commentId: 'k1', text: 'x' });
  await act('bob', 'postClip', { id: 'c2', clipUrl: url('bob') });
  await act('ann', 'comment', { itemId: 'c2', commentId: 'k2', text: 'mine' });
  await act('bob', 'createTournament', { id: 't1', name: 'Jam', inviteeIds: ['ann', 'cat'] });
  await act('ann', 'answerTournament', { id: 't1', accept: true });
  for (const c of ['users', 'usersPrivate', 'avatars', 'blocks', 'pushTokens', 'chatReads']) await db.doc(`${c}/ann`).set({ x: 1 });
  await db.doc('messages/m1').set({ fromId: 'ann', toId: 'bob', text: 'hi' });
  await db.doc('messages/m2').set({ fromId: 'bob', toId: 'ann', text: 'yo' });
  await db.doc('challenges/c1').set({ fromId: 'bob', toId: 'ann' });
  await db.doc('games/g1').set({ winnerId: 'ann', loserId: 'bob', clipUrl: url('ann') });
  let files = null, auth = null;
  const r = await deletePlayerHandler(db, fakeRequest('ann', {}), { deleteAuthUser: async (u) => { auth = u; }, deleteClipFiles: async (p) => { files = p; } });
  assert.equal(r.purged, true); assert.equal(auth, 'ann'); assert.equal(files, 'ann');
  for (const p of ['players/ann', 'users/ann', 'usersPrivate/ann', 'avatars/ann', 'blocks/ann', 'pushTokens/ann', 'chatReads/ann', 'messages/m1', 'challenges/c1']) {
    assert.equal((await db.doc(p).get()).exists, false, p);
  }
  assert.equal((await db.doc('deletedAccounts/ann').get()).exists, true, 'marker stops a second phone writing it back');
  assert.equal((await db.doc('messages/m2').get()).exists, true);
  assert.equal((await db.doc('games/g1').get()).data().clipUrl, '');
  const s = await g();
  assert.equal(JSON.stringify(s).includes('"ann"'), false, 'no trace on state/global');
  await assert.rejects(deletePlayerHandler(db, fakeRequest('mal', { playerId: 'bob' })), code('permission-denied'));
});

test('the Cloudinary delete is signed for exactly that file', async () => {
  let sent;
  await deleteClipFile(url('ann'), { apiKey: 'k', apiSecret: 's', now: 1000, fetchImpl: async (u, i) => { sent = [u, i.body]; return { ok: true, json: async () => ({ result: 'ok' }) }; } });
  assert.match(sent[0], /video\/destroy$/);
  assert.equal(sent[1].get('public_id'), 'skirank/clips/ann/1_ab');
  assert.equal(await deleteClipFile('https://evil.example/x.mp4', { apiKey: 'k', apiSecret: 's' }), null);
});

test('a gameover clip is saved to the match, by a player only', async () => {
  await db.doc('games/g1').set({ winnerId: 'ann', loserId: 'bob', clipUrl: '' });
  await assert.rejects(act('mal', 'attachClip', { gameId: 'g1', clipUrl: url('mal') }), code('permission-denied'));
  await act('bob', 'attachClip', { gameId: 'g1', clipUrl: url('bob') });
  assert.equal((await db.doc('games/g1').get()).data().clipUrl, url('bob'));
  await assert.rejects(act('ann', 'attachClip', { gameId: 'g1', clipUrl: url('ann') }), code('already-exists'));
});

test('the duel judge\'s phone can record a bracket match, but only what the duel says', async () => {
  await act('ann', 'createTournament', { id: 't1', name: 'Jam', inviteeIds: ['bob', 'cat'] });
  await act('bob', 'answerTournament', { id: 't1', accept: true });
  await act('cat', 'answerTournament', { id: 't1', accept: true });
  await act('ann', 'startTournament', { id: 't1' });
  await db.doc('liveGames/l1').set({ p1: 'ann', p2: 'bob', judgeId: 'mal', over: true, winnerId: 'ann', tournamentId: 't1' });
  await assert.rejects(act('mal', 'recordMatch', { id: 't1', round: 0, match: 1, winnerId: 'bob', liveGameId: 'l1' }), code('permission-denied'));
  await act('mal', 'recordMatch', { id: 't1', round: 0, match: 1, winnerId: 'ann', liveGameId: 'l1' });
  assert.equal(JSON.parse((await g()).tournaments[0].rounds)[0][1].winnerId, 'ann');
});
