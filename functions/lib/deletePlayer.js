'use strict';

const { FieldValue } = require('firebase-admin/firestore');
const { requireAuth, requireId, HttpsError } = require('./validate');
const { resolveCallerPlayerId } = require('./identity');

// Keep in sync with isAdmin() in firestore.rules and ADMIN_EMAILS in index.html.
const ADMIN_EMAIL = 'ashtonattar@gmail.com';

function isAdminRequest(request) {
  return !!request.auth && !!request.auth.token && request.auth.token.email === ADMIN_EMAIL;
}

/**
 * Rollout step 8. Removes a player from the new collections:
 * players/{id}, the id in every other player's `friends`, and every
 * friendRequests doc to or from them. Then purgePlayerData() removes the rest
 * of what they left (2026-12-22): email and birth-year docs, photo, block
 * list, push tokens, messages they sent, challenges, live invites, clips,
 * comments, likes, tournament entries and the video files. Games stay
 * (they're both players' history), without this player's clip. Reports stay
 * for safety, as the privacy policy says.
 *
 * Without `playerId` (or with the caller's own), it deletes the caller
 * (deleteAccount() in index.html). With another player's id it needs the
 * admin account (adminDeleteUser()).
 *
 * Why a callable: the rules only let an admin delete a players/ doc. An
 * owner delete would let a player delete and re-create their doc to reset
 * a low rating. For the same reason, a self-delete also deletes the
 * caller's Firebase Auth user here, after the transaction commits, through
 * `deleteAuthUser`. The client's own currentUser.delete() fails with
 * requires-recent-login on an older session, and then the same login could
 * self-heal a fresh players doc at the default rating. The admin path
 * leaves the target's Auth user alone, same as adminDeleteUser() always has.
 *
 * `deleteAuthUser(uid)` is injected so the emulator tests don't need the
 * Auth emulator. A failure there is reported, not thrown: the player data
 * is already gone by then.
 */
const _list = (v) => (Array.isArray(v) ? v : []);
const _without = (map, pred) => Object.fromEntries(Object.entries(map || {}).map(([k, v]) => [k, _list(v).filter(pred)]));

/** Safe to run twice. authUids: the ids users/ and usersPrivate/ may be under. */
async function purgePlayerData(db, playerId, authUids = [playerId]) {
  const refs = [];
  ['avatars', 'blocks', 'pushTokens', 'uploadQuotas', 'actionQuotas', 'chatReads'].forEach((c) => refs.push(db.collection(c).doc(playerId)));
  authUids.forEach((u) => refs.push(db.collection('users').doc(u), db.collection('usersPrivate').doc(u)));
  const queries = await Promise.all([
    db.collection('messages').where('fromId', '==', playerId).get(),
    db.collection('challenges').where('fromId', '==', playerId).get(),
    db.collection('challenges').where('toId', '==', playerId).get(),
    db.collection('liveInvites').where('members', 'array-contains', playerId).get(),
    db.collection('pendingResults').where('reporterId', '==', playerId).get(),
    db.collection('pendingResults').where('opponentId', '==', playerId).get()
  ]);
  queries.forEach((q) => q.docs.forEach((d) => refs.push(d.ref)));
  const unique = [...new Map(refs.map((r) => [r.path, r])).values()];
  for (let i = 0; i < unique.length; i += 400) {
    const batch = db.batch();
    unique.slice(i, i + 400).forEach((r) => batch.delete(r));
    await batch.commit();
  }

  const games = await Promise.all(['winnerId', 'loserId'].map((f) => db.collection('games').where(f, '==', playerId).get()));
  for (const d of games.flatMap((q) => q.docs)) {
    if (String(d.data().clipUrl || '').includes(`/skirank/clips/${playerId}/`)) await d.ref.update({ clipUrl: '' });
  }

  const globalRef = db.collection('state').doc('global');
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(globalRef);
    if (!snap.exists) return;
    const g = snap.data();
    const gone = new Set(_list(g.clips).filter((c) => c.posterId === playerId).map((c) => c.id));
    const drop = (map) => Object.fromEntries(Object.entries(map).filter(([k]) => !gone.has(k)));
    tx.update(globalRef, {
      clips: _list(g.clips).filter((c) => c.posterId !== playerId),
      comments: drop(_without(g.comments, (c) => c.userId !== playerId)),
      likes: drop(_without(g.likes, (id) => id !== playerId)),
      commentLikes: _without(g.commentLikes, (id) => id !== playerId),
      ...(g.challenges ? { challenges: _list(g.challenges).filter((c) => c.fromId !== playerId && c.toId !== playerId) } : {}),
      pending: _list(g.pending).filter((r) => r.winnerId !== playerId && r.loserId !== playerId),
      // A tournament that hasn't started loses the rider (or goes, if it's
      // theirs). A running or finished one keeps its bracket, name removed.
      tournaments: _list(g.tournaments).filter((t) => !(t.creatorId === playerId && t.status === 'setup')).map((t) => {
        const invitees = _list(t.invitees).filter((x) => x.id !== playerId);
        if (t.status === 'setup') return { ...t, invitees, participants: _list(t.participants).filter((x) => x.id !== playerId) };
        const anon = (v) => JSON.parse(JSON.stringify(v ?? null), (k, x) =>
          (x && typeof x === 'object' && x.id === playerId && 'name' in x ? { ...x, name: 'Deleted rider' } : x));
        const reser = (v) => (typeof v === 'string' ? JSON.stringify(anon(JSON.parse(v || '[]'))) : anon(v || []));
        return { ...t, invitees, participants: anon(t.participants || []), rounds: reser(t.rounds), matches: reser(t.matches),
          ...(t.creatorId === playerId ? { creatorName: 'Deleted rider' } : {}),
          ...(t.winnerId === playerId ? { winnerName: 'Deleted rider' } : {}) };
      })
    });
  });
}

async function deletePlayerHandler(db, request, { deleteAuthUser, deleteClipFiles } = {}) {
  const uid = requireAuth(request);
  const data = request.data || {};
  if (data.playerId !== undefined) requireId(data.playerId, 'playerId');

  const result = await db.runTransaction(async (tx) => {
    const callerId = await resolveCallerPlayerId(tx, db, uid);
    const targetId = data.playerId || callerId;
    const self = targetId === callerId;
    if (!self && !isAdminRequest(request)) {
      throw new HttpsError('permission-denied', 'Only an admin may delete another player.');
    }

    const playerRef = db.collection('players').doc(targetId);
    const reqs = db.collection('friendRequests');
    const [playerSnap, friendOf, sent, received] = await Promise.all([
      tx.get(playerRef),
      tx.get(db.collection('players').where('friends', 'array-contains', targetId)),
      tx.get(reqs.where('fromId', '==', targetId)),
      tx.get(reqs.where('toId', '==', targetId))
    ]);

    friendOf.docs
      .filter((d) => d.id !== targetId)
      .forEach((d) => tx.update(d.ref, { friends: FieldValue.arrayRemove(targetId) }));
    const reqDocs = new Map([...sent.docs, ...received.docs].map((d) => [d.id, d.ref]));
    reqDocs.forEach((ref) => tx.delete(ref));
    if (playerSnap.exists) tx.delete(playerRef);

    // The rules refuse to let these logins create a profile again: any other
    // phone still signed in would otherwise "heal" the missing one back.
    const linkedUid = (playerSnap.exists && playerSnap.data().firebaseUid) || null;
    new Set([targetId, linkedUid, self ? uid : null].filter(Boolean))
      .forEach((id) => tx.set(db.collection('deletedAccounts').doc(id), { at: Date.now() }));

    return {
      playerId: targetId,
      linkedUid,
      self,
      existed: playerSnap.exists,
      friendsUpdated: friendOf.docs.filter((d) => d.id !== targetId).length,
      requestsDeleted: reqDocs.size
    };
  });

  const { linkedUid } = result;
  delete result.linkedUid;
  const authUids = [...new Set([result.playerId, linkedUid, result.self ? uid : null].filter(Boolean))];
  try { await purgePlayerData(db, result.playerId, authUids); result.purged = true; }
  catch (e) { result.purged = false; console.error(`deletePlayer: purge incomplete for ${result.playerId}:`, e.message); }
  if (deleteClipFiles) {
    await deleteClipFiles(result.playerId)
      .catch((e) => console.error(`deletePlayer: clip files left for ${result.playerId}:`, e.message));
  }

  result.authDeleted = false;
  if (result.self && deleteAuthUser) {
    try {
      await deleteAuthUser(uid);
      result.authDeleted = true;
    } catch (e) {
      console.warn(`deletePlayer: auth user delete failed for ${result.playerId}:`, e.code || e.message);
    }
  }
  return result;
}

module.exports = { deletePlayerHandler, purgePlayerData, isAdminRequest, ADMIN_EMAIL };
