'use strict';

const { requireAuth, requireNonEmptyString, HttpsError } = require('./validate');
const { resolveCallerPlayerId } = require('./identity');

/**
 * Dynamic Island / Lock Screen Live Activity for a live duel, pushed from
 * the server so it keeps updating while the phone is locked (the app's own
 * WidgetBridge.syncDuel only runs while the web view is awake).
 *
 * Each device's ActivityKit push token is stored in
 * liveActivityTokens/{gameId} as { tokens: { [playerId]: hex } }, written
 * only through registerLiveActivityToken. Server-only collection.
 */

/**
 * Same shape as index.html's _widgetDuel().state, which is the Swift
 * DuelActivityAttributes.ContentState. Keep the two in sync.
 */
function duelState(g, names) {
  const nm = (id) => String(names[id] || 'Rider').split(' ')[0].slice(0, 16);
  const setter = nm(g.setterId), copier = nm(g.setterId === g.p1 ? g.p2 : g.p1);
  const trick = g.over ? null : (g.trick || null);
  const status = g.over ? `${nm(g.winnerId)} wins`
    : ({ 'waiting-for-judge': 'Waiting for the judge',
         'pick-setter': 'Picking who sets first', 'judge-pick-setter': 'Judge picking the setter',
         'setting': `${setter} is setting`,
         'judging-setter': trick ? `${setter} going for ${trick}` : `${setter} is going for it`,
         'copying': trick ? `${setter} set ${trick} · ${copier} to land` : `${copier} is copying`,
         'revenge': `${setter} gets a revenge try`,
         'dispute': 'Call disputed' })[g.phase] || 'Live duel';
  return {
    p1Letters: Math.min(3, (g.letters || {})[g.p1] || 0),
    p2Letters: Math.min(3, (g.letters || {})[g.p2] || 0),
    setterIsP1: g.setterId === g.p1,
    trick,
    status,
    over: !!g.over,
    winnerIsP1: g.over ? g.winnerId === g.p1 : null
  };
}

async function registerLiveActivityTokenHandler(db, request) {
  const uid = requireAuth(request);
  const data = request.data || {};
  const gameId = requireNonEmptyString(data.gameId, 'gameId');
  const token = requireNonEmptyString(data.token, 'token');
  if (!/^[0-9a-f]{32,400}$/i.test(token)) throw new HttpsError('invalid-argument', 'token must be hex.');
  return db.runTransaction(async (tx) => {
    const playerId = await resolveCallerPlayerId(tx, db, uid);
    const gameSnap = await tx.get(db.collection('liveGames').doc(gameId));
    if (!gameSnap.exists) throw new HttpsError('not-found', 'No such live game.');
    const g = gameSnap.data();
    if (![g.p1, g.p2, g.judgeId].includes(playerId)) {
      throw new HttpsError('permission-denied', 'Only players in this duel can follow it.');
    }
    tx.set(db.collection('liveActivityTokens').doc(gameId),
      { tokens: { [playerId]: token }, updatedAt: Date.now() }, { merge: true });
    return { ok: true };
  });
}

/**
 * Called on every liveGames/{gameId} update. Pushes only when the visible
 * state changed; ends the activity when the duel is over or cancelled.
 */
async function pushDuelUpdate(db, gameId, before, after, { creds, send, nameOf, now = Date.now() }) {
  if (!after) return 0;
  const ref = db.collection('liveActivityTokens').doc(gameId);
  const snap = await ref.get();
  const tokens = snap.exists ? Object.values(snap.data().tokens || {}) : [];
  if (!tokens.length) return 0;

  const ids = [after.p1, after.p2, after.winnerId].filter(Boolean);
  const names = {};
  for (const id of ids) names[id] = await nameOf(id);
  const state = duelState(after, names);
  const ending = !!(after.over || after.cancelled);
  if (before && !ending) {
    const prev = duelState(before, names);
    if (JSON.stringify(prev) === JSON.stringify(state)) return 0;
  }
  const aps = {
    timestamp: Math.floor(now / 1000),
    event: ending ? 'end' : 'update',
    'content-state': state
  };
  if (ending) aps['dismissal-date'] = Math.floor(now / 1000) + 15 * 60;
  const results = await Promise.all(tokens.map((t) => send(creds, t, { aps }, { kind: 'liveactivity', priority: 10 })));
  if (ending) await ref.delete().catch(() => {});
  return results.filter((r) => r.ok).length;
}

module.exports = { duelState, registerLiveActivityTokenHandler, pushDuelUpdate };
