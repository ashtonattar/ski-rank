'use strict';

const crypto = require('crypto');
const { requireAuth, requireId, HttpsError } = require('./validate');
const { resolveCallerPlayerId } = require('./identity');

/**
 * Every rider-made change to state/global (2026-12-22 security audit).
 *
 * That doc holds everyone's clips, comments, likes, tournaments and pending
 * results. Clients used to write it directly, and rules can't see who owns
 * which array element, so any signed-in account could wipe or forge all of it.
 * Rules now refuse client writes. This callable makes ONE checked change per
 * call: the caller is the server-resolved player, and names, dates and owner
 * ids come from the server, never the payload.
 *
 * request.data = { op, ...args }. See OPS below.
 */

const CLOUD = 'dlswxctw9'; // _CLOUDINARY_CLOUD in index.html
const DAILY_LIMITS = { like: 1000, comment: 150, clip: 15, tournament: 40, match: 300 };
const MAX_COMMENTS_PER_ITEM = 300;
const MAX_TOURNAMENTS_PER_CREATOR = 20;
// Firestore's hard limit is 1 MiB. Stop well short, so one busy account can't
// fill the doc and block every other write to it.
const MAX_GLOBAL_BYTES = 900 * 1024;

const list = (v) => (Array.isArray(v) ? v : []);
const deny = (m) => { throw new HttpsError('permission-denied', m); };
const bad = (m) => { throw new HttpsError('invalid-argument', m); };

function text(v, max, field, { required = false } = {}) {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  if (required && !s) bad(`${field} is required.`);
  if (s.length > max) bad(`${field} is too long.`);
  return s;
}

/** Only a clip this rider uploaded through signClipUpload. */
function isOwnClipUrl(url, playerId) {
  return typeof url === 'string' && url.length < 500 && !/["'<>\s\\]/.test(url) &&
    url.startsWith(`https://res.cloudinary.com/${CLOUD}/video/upload/`) &&
    url.includes(`/skirank/clips/${playerId}/`);
}

// ── Brackets (same math as index.html's seedParticipants & co.) ──
const newId = () => crypto.randomBytes(6).toString('hex');

function buildSingleElim(seeded) {
  let slots = 1;
  while (slots < seeded.length) slots *= 2;
  const padded = [...seeded];
  while (padded.length < slots) padded.push(null);
  const rounds = [[]];
  for (let i = 0; i < slots / 2; i++) {
    rounds[0].push({ id: newId(), p1: padded[i], p2: padded[slots - 1 - i], winnerId: null, status: 'pending', round: 1, matchIndex: i });
  }
  for (let count = slots / 4, r = 2; count >= 1; count /= 2, r++) {
    rounds.push(Array.from({ length: count }, (_, i) =>
      ({ id: newId(), p1: null, p2: null, winnerId: null, status: 'pending', round: r, matchIndex: i })));
  }
  return rounds;
}

function propagate(rounds) {
  rounds.forEach((round, ri) => round.forEach((m, mi) => {
    if (ri === 0 && m.p2 === null && m.p1 !== null && !m.winnerId) { m.winnerId = m.p1.id; m.status = 'bye'; }
    if (m.winnerId && ri + 1 < rounds.length) {
      rounds[ri + 1][Math.floor(mi / 2)][mi % 2 === 0 ? 'p1' : 'p2'] = m.p1 && m.p1.id === m.winnerId ? m.p1 : m.p2;
    }
  }));
}

function buildRoundRobin(ps) {
  const out = [];
  for (let i = 0; i < ps.length; i++) {
    for (let j = i + 1; j < ps.length; j++) out.push({ id: newId(), p1: ps[i], p2: ps[j], winnerId: null, status: 'pending' });
  }
  return out;
}

const parse = (v) => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (_) { return []; } };

/** Applies fn to one tournament (rounds/matches parsed) and re-serializes it. */
function editTournament(g, id, fn) {
  const all = list(g.tournaments);
  const i = all.findIndex((t) => t && t.id === id);
  if (i < 0) throw new HttpsError('not-found', 'That tournament no longer exists.');
  const t = { ...all[i], rounds: parse(all[i].rounds), matches: parse(all[i].matches),
    invitees: list(all[i].invitees).map((x) => ({ ...x })), participants: list(all[i].participants) };
  fn(t);
  const next = [...all];
  next[i] = { ...t, rounds: JSON.stringify(t.rounds), matches: JSON.stringify(t.matches) };
  return { tournaments: next };
}

/**
 * Each op: { quota?, run({ g, me, meName, data, admin, tx, db, now }) }.
 * run returns { update, result? }, where update is a tx.update() patch for
 * state/global ({} = nothing to do). Dot paths use ids checked by requireId.
 */
const OPS = {
  like: { quota: 'like', run: ({ g, me, data }) => toggle(g.likes, 'likes', requireId(data.itemId, 'itemId'), me, data.on) },
  commentLike: { quota: 'like', run: ({ g, me, data }) => toggle(g.commentLikes, 'commentLikes', requireId(data.commentId, 'commentId'), me, data.on) },

  comment: {
    quota: 'comment',
    async run({ g, me, meName, data, tx, db, now }) {
      const itemId = requireId(data.itemId, 'itemId');
      const id = requireId(data.commentId, 'commentId');
      const body = text(data.text, 280, 'Comment', { required: true });
      const existing = list((g.comments || {})[itemId]);
      if (existing.some((c) => c.id === id)) return { update: {} }; // retry
      if (existing.length >= MAX_COMMENTS_PER_ITEM) throw new HttpsError('resource-exhausted', 'This clip has reached its comment limit.');
      const clip = list(g.clips).find((c) => c.id === itemId);
      let posters = clip ? [clip.posterId] : null;
      if (!posters) {
        const game = await tx.get(db.collection('games').doc(itemId));
        if (!game.exists) throw new HttpsError('not-found', 'That clip no longer exists.');
        posters = [game.data().winnerId, game.data().loserId];
      }
      const blocks = await Promise.all(posters.filter((p) => p && p !== me).map((p) => tx.get(db.collection('blocks').doc(p))));
      if (blocks.some((b) => b.exists && list(b.data().blocked).includes(me))) deny('You can\'t comment on this clip.');
      const comment = { id, userId: me, userName: meName, text: body, date: now };
      return { update: { [`comments.${itemId}`]: [...existing, comment] }, result: { comment } };
    }
  },
  deleteComment: {
    run({ g, me, data, admin, del }) {
      const itemId = requireId(data.itemId, 'itemId');
      const id = requireId(data.commentId, 'commentId');
      const existing = list((g.comments || {})[itemId]);
      const c = existing.find((x) => x.id === id);
      if (!c) return { update: {} };
      const clip = list(g.clips).find((x) => x.id === itemId);
      if (c.userId !== me && !admin && !(clip && clip.posterId === me)) deny('You can only delete your own comments.');
      const update = { [`comments.${itemId}`]: existing.filter((x) => x.id !== id) };
      if ((g.commentLikes || {})[id]) update[`commentLikes.${id}`] = del;
      return { update };
    }
  },

  postClip: {
    quota: 'clip',
    run({ g, me, data, now }) {
      const id = requireId(data.id, 'id');
      if (!isOwnClipUrl(data.clipUrl, me)) bad('That clip was not uploaded from your account.');
      const same = list(g.clips).find((c) => c.id === id);
      if (same && same.posterId === me) return { update: {} }; // retry
      if (same) throw new HttpsError('already-exists', 'Try posting that clip again.');
      const clip = { id, _type: 'clip', posterId: me, clipUrl: data.clipUrl,
        caption: text(data.caption, 120, 'Caption'), resort: text(data.resort, 120, 'Resort'), date: now };
      return { update: { clips: [...list(g.clips), clip] } };
    }
  },
  deleteClip: {
    run({ g, me, data, admin, del }) {
      const id = requireId(data.id, 'id');
      const clip = list(g.clips).find((c) => c.id === id);
      if (!clip) return { update: {} };
      if (clip.posterId !== me && !admin) deny('You can only delete your own clips.');
      const update = { clips: list(g.clips).filter((c) => c.id !== id) };
      if ((g.comments || {})[id]) update[`comments.${id}`] = del;
      if ((g.likes || {})[id]) update[`likes.${id}`] = del;
      return { update, deleteAsset: isOwnClipUrl(clip.clipUrl, clip.posterId) ? clip.clipUrl : null };
    }
  },

  /** A clip added on the gameover screen, saved to the match record. */
  attachClip: {
    async run({ me, data, tx, db }) {
      const ref = db.collection('games').doc(requireId(data.gameId, 'gameId'));
      if (!isOwnClipUrl(data.clipUrl, me)) bad('That clip was not uploaded from your account.');
      const snap = await tx.get(ref);
      if (!snap.exists) throw new HttpsError('not-found', 'That match is still saving. Try again in a moment.');
      const game = snap.data();
      if (game.winnerId !== me && game.loserId !== me) deny('You did not play in that match.');
      if (game.clipUrl && !isOwnClipUrl(game.clipUrl, me)) throw new HttpsError('already-exists', 'Your opponent already added a clip to this match.');
      tx.update(ref, { clipUrl: data.clipUrl });
      return { update: {} };
    }
  },

  createTournament: {
    quota: 'tournament',
    async run({ g, me, meName, meType, data, tx, db, now }) {
      const id = requireId(data.id, 'id');
      const all = list(g.tournaments);
      const same = all.find((t) => t.id === id);
      if (same && same.creatorId === me) return { update: {} }; // retry
      if (same) throw new HttpsError('already-exists', 'Try creating that tournament again.');
      if (all.filter((t) => t.creatorId === me && t.status !== 'complete').length >= MAX_TOURNAMENTS_PER_CREATOR) {
        throw new HttpsError('resource-exhausted', 'Finish or delete an open tournament first.');
      }
      const ids = [...new Set(list(data.inviteeIds).map((x) => requireId(x, 'inviteeId')))].filter((x) => x !== me);
      if (ids.length < 1 || ids.length > 31) bad('Invite between 1 and 31 riders.');
      const [snaps, blocks] = await Promise.all([
        Promise.all(ids.map((x) => tx.get(db.collection('players').doc(x)))),
        Promise.all(ids.map((x) => tx.get(db.collection('blocks').doc(x))))
      ]);
      const invitees = snaps
        .filter((s, i) => s.exists && !(blocks[i].exists && list(blocks[i].data().blocked).includes(me)))
        .map((s) => ({ id: s.id, name: s.data().name || 'Rider', status: 'pending' }));
      if (!invitees.length) bad('None of those riders can be invited.');
      const dateVal = /^\d{4}-\d{2}-\d{2}$/.test(data.dateVal || '') ? data.dateVal : null;
      const t = {
        id, name: text(data.name, 60, 'Name', { required: true }),
        format: data.format === 'round-robin' ? 'round-robin' : 'single-elim',
        dateVal, resort: text(data.resort, 120, 'Resort') || null, sport: meType,
        creatorId: me, creatorName: meName, invitees, participants: [{ id: me, name: meName }],
        rounds: '[]', matches: '[]', status: 'setup', createdAt: now
      };
      return { update: { tournaments: [...all, t] } };
    }
  },
  answerTournament: {
    quota: 'tournament',
    run({ g, me, meName, data }) {
      return { update: editTournament(g, requireId(data.id, 'id'), (t) => {
        const inv = t.invitees.find((i) => i.id === me);
        if (!inv) deny('You are not invited to this tournament.');
        if (t.status !== 'setup') throw new HttpsError('failed-precondition', 'This tournament has already started.');
        inv.status = data.accept === true ? 'accepted' : 'declined';
        t.participants = t.participants.filter((p) => p.id !== me);
        if (data.accept === true) t.participants.push({ id: me, name: meName });
      }) };
    }
  },
  startTournament: {
    async run({ g, me, data, tx, db }) {
      const id = requireId(data.id, 'id');
      const cur = list(g.tournaments).find((t) => t.id === id);
      const people = cur ? list(cur.participants) : [];
      const snaps = await Promise.all(people.map((p) => tx.get(db.collection('players').doc(p.id))));
      const rating = new Map(snaps.map((s) => [s.id, (s.exists && s.data().rating) ?? 400]));
      return { update: editTournament(g, id, (t) => {
        if (t.creatorId !== me) deny('Only the organizer can start this tournament.');
        if (t.status !== 'setup') return; // retry
        if (people.length < 3 || people.length > 32) throw new HttpsError('failed-precondition', 'A tournament needs 3 to 32 riders.');
        t.invitees = t.invitees.filter((i) => i.status !== 'pending');
        const seeded = [...people].sort((a, b) => rating.get(b.id) - rating.get(a.id));
        if (t.format === 'single-elim') { t.rounds = buildSingleElim(seeded); propagate(t.rounds); }
        else t.matches = buildRoundRobin(seeded);
        t.status = 'active';
      }) };
    }
  },
  /**
   * { id, winnerId, round, match } for a bracket, { id, winnerId, matchId } for
   * round robin. A duel's judge isn't in the bracket, so their phone also sends
   * liveGameId and the finished duel vouches for them.
   */
  recordMatch: {
    quota: 'match',
    async run({ g, me, data, tx, db }) {
      const winnerId = requireId(data.winnerId, 'winnerId');
      const liveSnap = data.liveGameId ? await tx.get(db.collection('liveGames').doc(requireId(data.liveGameId, 'liveGameId'))) : null;
      const live = liveSnap && liveSnap.exists ? liveSnap.data() : {};
      const judged = (m) => live.judgeId === me && live.over === true && live.winnerId === winnerId &&
        live.tournamentId === data.id && [live.p1, live.p2].includes(m.p1.id) && [live.p1, live.p2].includes(m.p2.id);
      return { update: editTournament(g, requireId(data.id, 'id'), (t) => {
        const bracket = t.format === 'single-elim';
        const m = bracket ? (t.rounds[data.round] || [])[data.match] : t.matches.find((x) => x.id === data.matchId);
        if (!m || !m.p1 || !m.p2) throw new HttpsError('failed-precondition', 'That match is not ready.');
        if (winnerId !== m.p1.id && winnerId !== m.p2.id) bad('The winner must be one of the two riders.');
        if (t.creatorId !== me && m.p1.id !== me && m.p2.id !== me && !judged(m)) deny('Only the organizer or the two riders can record this match.');
        if (m.winnerId) { // both riders' phones report the same duel
          if (m.winnerId === winnerId) return;
          throw new HttpsError('already-exists', 'This match already has a result.');
        }
        if (t.status !== 'active') throw new HttpsError('failed-precondition', 'This tournament is not running.');
        m.winnerId = winnerId; m.status = 'played';
        let champ = null;
        if (bracket) {
          propagate(t.rounds);
          champ = t.rounds[t.rounds.length - 1][0].winnerId;
        } else if (t.matches.every((x) => x.status === 'played')) {
          const wins = new Map(t.participants.map((p) => [p.id, 0]));
          t.matches.forEach((x) => wins.set(x.winnerId, (wins.get(x.winnerId) || 0) + 1));
          champ = [...wins].sort((a, b) => b[1] - a[1])[0][0];
        }
        if (champ) {
          t.status = 'complete'; t.winnerId = champ;
          t.winnerName = (t.participants.find((p) => p.id === champ) || {}).name || 'Rider';
        }
      }) };
    }
  },
  deleteTournament: {
    run({ g, me, data, admin }) {
      const id = requireId(data.id, 'id');
      const t = list(g.tournaments).find((x) => x.id === id);
      if (!t) return { update: {} };
      if (t.creatorId !== me && !admin) deny('Only the organizer can delete this tournament.');
      return { update: { tournaments: list(g.tournaments).filter((x) => x.id !== id) } };
    }
  }
};

function toggle(map, field, id, me, on) {
  const cur = list((map || {})[id]);
  const has = cur.includes(me);
  if ((on === true) === has) return { update: {} };
  return { update: { [`${field}.${id}`]: on === true ? [...cur, me] : cur.filter((x) => x !== me) } };
}

async function socialActionHandler(db, request, { del, isAdmin = () => false, deleteAsset, now = Date.now() }) {
  const uid = requireAuth(request);
  const data = request.data || {};
  const op = Object.prototype.hasOwnProperty.call(OPS, data.op) ? OPS[data.op] : null;
  if (!op) bad('Unknown action.');
  const admin = isAdmin(request);

  const out = await db.runTransaction(async (tx) => {
    const me = await resolveCallerPlayerId(tx, db, uid);
    const globalRef = db.collection('state').doc('global');
    const quotaRef = db.collection('actionQuotas').doc(me);
    const [meSnap, globalSnap, quotaSnap] = await Promise.all([
      tx.get(db.collection('players').doc(me)), tx.get(globalRef), tx.get(quotaRef)
    ]);
    if (!meSnap.exists && !admin) throw new HttpsError('failed-precondition', 'Finish setting up your profile first.');
    const p = meSnap.exists ? meSnap.data() : {};
    const g = globalSnap.exists ? globalSnap.data() : {};

    const { update, result, deleteAsset: asset } = await op.run({
      g, me, meName: p.name || 'Rider', meType: p.riderType || 'skier', data, admin, tx, db, now, del
    });
    if (Object.keys(update).length) {
      if (op.quota) {
        const day = new Date(now).toISOString().slice(0, 10);
        const q = quotaSnap.exists && quotaSnap.data().day === day ? quotaSnap.data() : { day };
        const n = (q[op.quota] || 0) + 1;
        if (n > DAILY_LIMITS[op.quota]) throw new HttpsError('resource-exhausted', 'That\'s the limit for today. Try again tomorrow.');
        if (Buffer.byteLength(JSON.stringify(g)) > MAX_GLOBAL_BYTES) {
          console.error('state/global is near the 1 MiB limit');
          throw new HttpsError('resource-exhausted', 'Posting is paused for a moment. Try again later.');
        }
        tx.set(quotaRef, { ...q, [op.quota]: n });
      }
      if (globalSnap.exists) tx.update(globalRef, update);
      else { tx.set(globalRef, {}); tx.update(globalRef, update); }
    }
    return { ok: true, ...(result || {}), _asset: asset || null };
  });

  const { _asset, ...reply } = out;
  if (_asset && deleteAsset) await deleteAsset(_asset).catch((e) => console.warn('clip file delete failed:', e.message));
  return reply;
}

// ── state/global.pending: what the opponent's inbox shows ──
/** Copies a stored pendingResults doc onto the display list. */
async function publishPending(db, pendingId) {
  const globalRef = db.collection('state').doc('global');
  await db.runTransaction(async (tx) => {
    const [pSnap, rSnap, gSnap] = await Promise.all([
      tx.get(db.collection('pendingResults').doc(pendingId)),
      tx.get(db.collection('resolutions').doc(`pending_${pendingId}`)), tx.get(globalRef)
    ]);
    const cur = list(gSnap.exists ? gSnap.data().pending : null);
    if (!pSnap.exists || rSnap.exists || cur.some((r) => r.id === pendingId)) return;
    const p = pSnap.data();
    const [w, l] = await Promise.all([p.winnerId, p.loserId].map((id) => tx.get(db.collection('players').doc(id))));
    const nm = (s) => (s.exists && s.data().name) || 'Rider';
    const entry = {
      id: pendingId, reporterId: p.reporterId, reporterName: nm(p.reporterId === p.winnerId ? w : l),
      opponentId: p.opponentId, winnerId: p.winnerId, winnerName: nm(w), loserId: p.loserId, loserName: nm(l),
      tricks: p.tricks || [], notes: p.notes || '', score: p.score || '', clipUrl: p.clipUrl || '',
      resort: p.resort || '', date: p.createdAt, status: 'pending'
    };
    tx.set(globalRef, { pending: [...cur, entry] }, { merge: true });
  });
}

/** Drops a settled entry from the display list. */
async function clearPending(db, pendingId) {
  const globalRef = db.collection('state').doc('global');
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(globalRef);
    const cur = list(snap.exists ? snap.data().pending : null);
    if (cur.some((r) => r.id === pendingId)) tx.update(globalRef, { pending: cur.filter((r) => r.id !== pendingId) });
  });
}

module.exports = { socialActionHandler, publishPending, clearPending, isOwnClipUrl, DAILY_LIMITS, CLOUD };
