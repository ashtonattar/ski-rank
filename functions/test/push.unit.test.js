'use strict';

// Pure-logic tests for push notifications, Live Activity state, expiry and
// Clip of the Week. No emulator: `node --test test/push.unit.test.js`.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const notify = require('../lib/notify');
const { duelState } = require('../lib/liveActivity');
const { pickClipOfWeek, challengeExpired, weekStart } = require('../lib/housekeeping');
const { providerToken } = require('../lib/apns');
const { _validToken } = require('../lib/push');

test('friend request, live invite, message and pending result builders', () => {
  assert.deepEqual(notify.friendRequestCreated({ status: 'accepted' }), []);
  const [fr] = notify.friendRequestCreated({ status: 'pending', fromId: 'a', fromName: 'Ari Cole', toId: 'b' });
  assert.equal(fr.to, 'b'); assert.equal(fr.fromId, 'a'); assert.match(fr.body, /Ari Cole wants to be friends/);

  const [judge] = notify.liveInviteCreated({ id: 'i1', status: 'pending', role: 'judge', fromId: 'a', fromName: 'Ari', toId: 'j' });
  assert.equal(judge.title, 'Judge a live duel');

  const [dm] = notify.messageCreated({ fromId: 'a', fromName: 'Ari', toId: 'b', text: 'x'.repeat(300) });
  assert.equal(dm.body.length, 140); assert.equal(dm.view, 'friends');

  const [pr] = notify.pendingResultCreated({ reporterId: 'a', opponentId: 'b', winnerId: 'b', score: 'S vs S-K-I' }, 'Ari');
  assert.match(pr.body, /logged a win for you \(S vs S-K-I\)/);
});

test('globalChanged: new + accepted challenges, tournament invites, likes, comments', async () => {
  const before = {
    challenges: [{ id: 'c1', status: 'pending', fromId: 'a', toId: 'b', toName: 'Bo' }],
    tournaments: [{ id: 't1', creatorId: 'a', name: 'Jam', invitees: [{ id: 'b', status: 'pending' }] }],
    likes: { clip1: ['x'] },
    comments: { clip1: [{ id: 'k1', userId: 'x' }] }
  };
  const after = {
    challenges: [
      { id: 'c1', status: 'accepted', fromId: 'a', toId: 'b', toName: 'Bo' },
      { id: 'c2', status: 'pending', fromId: 'b', fromName: 'Bo', toId: 'c' }
    ],
    tournaments: [{ id: 't1', creatorId: 'a', creatorName: 'Ari', name: 'Jam', invitees: [{ id: 'b', status: 'pending' }, { id: 'c', status: 'pending' }] }],
    likes: { clip1: ['x', 'y'] },
    comments: { clip1: [{ id: 'k1', userId: 'x' }, { id: 'k2', userId: 'y', userName: 'Yan Lee', text: 'sick' }] },
    clips: [{ id: 'clip1', posterId: 'p' }]
  };
  const out = await notify.globalChanged(before, after, {
    posterOf: async (id, a) => [a.clips.find((c) => c.id === id).posterId],
    nameOf: async (id) => ({ y: 'Yan Lee' })[id] || ''
  });
  const summary = out.map((m) => `${m.to}:${m.title}`).sort();
  assert.deepEqual(summary, [
    'a:Challenge accepted',
    'c:New challenge',
    'c:Tournament invite',
    'p:New like',
    'p:Yan commented on your clip'
  ]);
  assert.match(out.find((m) => m.title === 'New like').body, /Yan and 1 other liked your clip/);
});

test('duelState matches the Swift ContentState shape and Letter Race status lines', () => {
  const names = { p1: 'Ari Cole', p2: 'Jamie Park' };
  const s = duelState({ p1: 'p1', p2: 'p2', setterId: 'p1', phase: 'copying', trick: 'Switch 540', letters: { p1: 2, p2: 5 } }, names);
  assert.deepEqual(Object.keys(s).sort(), ['over', 'p1Letters', 'p2Letters', 'setterIsP1', 'status', 'trick', 'winnerIsP1']);
  assert.equal(s.p2Letters, 3);
  assert.equal(s.status, 'Ari set Switch 540 · Jamie to land');
  const over = duelState({ p1: 'p1', p2: 'p2', over: true, winnerId: 'p2', trick: 'x', letters: {} }, names);
  assert.equal(over.trick, null); assert.equal(over.winnerIsP1, false); assert.equal(over.status, 'Jamie wins');
});

test('challengeExpired: pending after 7 days, accepted the day after it was scheduled', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  assert.equal(challengeExpired({ status: 'pending', createdAt: now - 8 * 864e5 }, now), true);
  assert.equal(challengeExpired({ status: 'pending', createdAt: now - 2 * 864e5 }, now), false);
  assert.equal(challengeExpired({ status: 'accepted', date: '2026-12-10' }, now), true);
  assert.equal(challengeExpired({ status: 'accepted', date: '2026-12-25' }, now), false);
});

test('pickClipOfWeek: engagement score, poster excluded, tie-breaks', () => {
  const ws = weekStart(Date.parse('2026-12-09T12:00:00Z'));
  assert.equal(new Date(ws).toISOString(), '2026-12-07T07:00:00.000Z'); // Monday 00:00 MST
  const items = [
    { id: 'a', _type: 'clip', posterId: 'pa', clipUrl: 'u', date: ws + 1 },
    { id: 'b', _type: 'clip', posterId: 'pb', clipUrl: 'u', date: ws + 2 },
    { id: 'g', _type: 'game', winnerId: 'w', loserId: 'l', clipUrl: 'u', date: ws + 3 },
    { id: 'late', _type: 'clip', posterId: 'z', clipUrl: 'u', date: ws + 7 * 864e5 }
  ];
  const likes = { a: ['pa', 'x', 'y'], b: ['x'], g: ['w', 'l'], late: ['1', '2', '3', '4'] };
  const comments = { b: [{ userId: 'x' }, { userId: 'x' }, { userId: 'y' }], g: [{ userId: 'w' }] };
  const best = pickClipOfWeek(items, likes, comments, ws);
  assert.equal(best.itemId, 'b'); assert.equal(best.score, 5);
  // Tie on score → more likers wins.
  const tie = pickClipOfWeek(items.slice(0, 2), { a: ['x', 'y'], b: [] }, { b: [{ userId: 'x' }] }, ws);
  assert.equal(tie.itemId, 'a');
  assert.equal(pickClipOfWeek(items, {}, {}, ws), null);
});

test('APNs provider token is a valid ES256 JWT', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const jwt = providerToken({ key: pem, keyId: 'KEY123', teamId: 'TEAM456' }, 1_800_000_000_000);
  const [h, c, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY123' });
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url')), { iss: 'TEAM456', iat: 1_800_000_000 });
  const ok = crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  assert.equal(ok, true);
});

test('push token validation', () => {
  assert.equal(_validToken('a'.repeat(64)), true);
  assert.equal(_validToken('zz'), false);
  assert.equal(_validToken('<script>'), false);
});
