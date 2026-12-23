'use strict';

const { FieldValue } = require('firebase-admin/firestore');
const { requireAuth, requireNonEmptyString, HttpsError } = require('./validate');
const { resolveCallerPlayerId } = require('./identity');

/**
 * iOS push notifications. Device tokens live in pushTokens/{playerId}
 * ({ tokens: [hex], updatedAt }), written only through registerPushToken
 * (server-resolved player id) and read only by the Admin SDK, so nobody can
 * point another rider's notifications at their own phone.
 */
const MAX_TOKENS = 5; // a rider's phones/reinstalls; oldest drop off

function _validToken(t) {
  return typeof t === 'string' && /^[0-9a-f]{32,200}$/i.test(t);
}

async function registerPushTokenHandler(db, request) {
  const uid = requireAuth(request);
  const data = request.data || {};
  const token = requireNonEmptyString(data.token, 'token');
  if (!_validToken(token)) throw new HttpsError('invalid-argument', 'token must be an APNs hex token.');
  const remove = data.remove === true;
  return db.runTransaction(async (tx) => {
    const playerId = await resolveCallerPlayerId(tx, db, uid);
    const ref = db.collection('pushTokens').doc(playerId);
    const [snap, holders] = await Promise.all([
      tx.get(ref), tx.get(db.collection('pushTokens').where('tokens', 'array-contains', token))
    ]);
    // One phone, one rider: if the last sign-out couldn't unregister (no
    // signal), the previous rider's DMs must not keep arriving here.
    if (!remove) {
      holders.docs.filter((d) => d.id !== playerId)
        .forEach((d) => tx.update(d.ref, { tokens: FieldValue.arrayRemove(token) }));
    }
    let tokens = (snap.exists && Array.isArray(snap.data().tokens)) ? snap.data().tokens : [];
    tokens = tokens.filter((t) => t !== token);
    if (!remove) tokens = [...tokens, token].slice(-MAX_TOKENS);
    tx.set(ref, { tokens, updatedAt: Date.now() });
    return { playerId, count: tokens.length };
  });
}

async function _blocked(db, recipientId, senderId) {
  if (!senderId) return false;
  const snap = await db.collection('blocks').doc(recipientId).get();
  return snap.exists && (snap.data().blocked || []).includes(senderId);
}

/**
 * Sends one alert to every device of `playerId`. msg: { title, body, view,
 * fromId?, collapseId? }. view is the in-app screen a tap opens. Never
 * throws: a push failure must not fail the write that triggered it.
 */
async function pushToPlayer(db, playerId, msg, { creds, send }) {
  try {
    if (!playerId || playerId === msg.fromId) return 0;
    if (await _blocked(db, playerId, msg.fromId)) return 0;
    const ref = db.collection('pushTokens').doc(playerId);
    const snap = await ref.get();
    const tokens = snap.exists ? (snap.data().tokens || []) : [];
    if (!tokens.length) return 0;
    const body = {
      aps: { alert: { title: msg.title, body: msg.body }, sound: 'default', 'thread-id': msg.view || 'general' },
      view: msg.view || ''
    };
    const results = await Promise.all(tokens.map((t) => send(creds, t, body, { collapseId: msg.collapseId })));
    const dead = tokens.filter((t, i) => results[i].dead);
    if (dead.length) await ref.update({ tokens: FieldValue.arrayRemove(...dead) });
    return results.filter((r) => r.ok).length;
  } catch (e) {
    console.warn('pushToPlayer failed', playerId, e.message);
    return 0;
  }
}

module.exports = { registerPushTokenHandler, pushToPlayer, _validToken };
