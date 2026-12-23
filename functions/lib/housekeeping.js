'use strict';

/**
 * Scheduled jobs: notification expiry (daily) and Clip of the Week (Monday).
 * Pure helpers are exported for tests; the *Job functions take db.
 */

const DAY = 864e5;
const NOTIF_TTL_MS = 7 * DAY;        // index.html NOTIF_TTL_MS
const LIVE_INVITE_TTL_MS = 2 * 36e5; // index.html LIVE_INVITE_TTL_MS

const ts = (v) => (typeof v === 'number' ? v : (Date.parse(v || '') || 0));
const expired = (v, ttl, now) => { const t = ts(v); return !!t && now - t >= ttl; };

function challengeExpired(c, now) {
  if (c.status === 'accepted') {
    const day = Date.parse(`${c.date || ''}T23:59`);
    return !isNaN(day) && now >= day + DAY;
  }
  return c.status === 'pending' && expired(c.createdAt, NOTIF_TTL_MS, now);
}

async function expireNotificationsJob(db, now = Date.now()) {
  const counts = { friendRequests: 0, liveInvites: 0, pendingResults: 0, pending: 0, challenges: 0 };

  const fr = await db.collection('friendRequests').where('status', '==', 'pending').get();
  for (const d of fr.docs) {
    if (expired(d.data().date, NOTIF_TTL_MS, now)) { await d.ref.delete(); counts.friendRequests++; }
  }

  const li = await db.collection('liveInvites').where('status', '==', 'pending').get();
  for (const d of li.docs) {
    if (expired(d.data().createdAt, LIVE_INVITE_TTL_MS, now)) { await d.ref.delete(); counts.liveInvites++; }
  }

  for (const d of (await db.collection('challenges').get()).docs) {
    if (challengeExpired(d.data(), now)) { await d.ref.delete(); counts.challenges++; }
  }

  // An expired result is settled as 'expired' so neither confirm nor dispute
  // can act on it later (both require their own resolution kind).
  const pr = await db.collection('pendingResults').get();
  for (const d of pr.docs) {
    if (!expired(d.data().createdAt, NOTIF_TTL_MS, now)) continue;
    const resRef = db.collection('resolutions').doc(`pending_${d.id}`);
    const created = await db.runTransaction(async (tx) => {
      if ((await tx.get(resRef)).exists) return false;
      tx.set(resRef, { kind: 'expired', pendingId: d.id, resolvedAt: now });
      return true;
    });
    if (created) counts.pendingResults++;
    await d.ref.delete();
  }

  // Every writer of state/global uses a transaction, so one here is safe.
  // .challenges is only what older builds left behind (challenges/ now).
  const globalRef = db.collection('state').doc('global');
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(globalRef);
    if (!snap.exists) return;
    const g = snap.data();
    const pending = Array.isArray(g.pending) ? g.pending : [];
    const challenges = Array.isArray(g.challenges) ? g.challenges : [];
    const keepP = pending.filter((p) => !(p && p.status === 'pending' && expired(p.date, NOTIF_TTL_MS, now)));
    const keepC = challenges.filter((c) => !(c && challengeExpired(c, now)));
    counts.pending = pending.length - keepP.length;
    const oldC = challenges.length - keepC.length;
    counts.challenges += oldC;
    const upd = {};
    if (counts.pending) upd.pending = keepP;
    if (oldC) upd.challenges = keepC;
    if (Object.keys(upd).length) tx.update(globalRef, upd);
  });
  return counts;
}

// ── Clip of the Week (mirrors index.html currentClipOfWeek) ──
const WEEK = 7 * DAY;
const COTW_ANCHOR = Date.UTC(2026, 0, 5, 7); // a Monday 00:00 MST
const weekStart = (t) => COTW_ANCHOR + Math.floor((t - COTW_ANCHOR) / WEEK) * WEEK;

function pickClipOfWeek(items, likes, comments, ws) {
  let best = null;
  for (const item of items) {
    if (!item || !item.clipUrl || String(item.clipUrl).startsWith('blob:')) continue;
    if (!(item.date >= ws && item.date < ws + WEEK)) continue;
    const posters = new Set(item._type === 'game' ? [item.winnerId, item.loserId] : [item.posterId]);
    const likers = new Set((likes[item.id] || []).filter((id) => !posters.has(id)));
    const commenters = new Set((comments[item.id] || []).map((c) => c && c.userId).filter((id) => id && !posters.has(id)));
    const score = likers.size + 2 * commenters.size;
    if (score <= 0) continue;
    if (!best || score > best.score ||
        (score === best.score && (likers.size > best.likers ||
          (likers.size === best.likers && item.date < best.date)))) {
      best = { itemId: item.id, score, likers: likers.size, date: item.date, posterIds: [...posters] };
    }
  }
  return best;
}

async function clipOfWeekJob(db, now = Date.now()) {
  const ws = weekStart(now) - WEEK;
  const ref = db.collection('config').doc('clipOfWeek');
  const existing = await ref.get();
  if (existing.exists && existing.data().weekStart === ws) return { already: true, ...existing.data() };

  const g = (await db.collection('state').doc('global').get()).data() || {};
  const games = await db.collection('games').where('date', '>=', ws).where('date', '<', ws + WEEK).get();
  const items = [
    ...games.docs.map((d) => ({ ...d.data(), id: d.data().id || d.id, _type: 'game' })),
    ...(Array.isArray(g.clips) ? g.clips : []).map((c) => ({ ...c, _type: 'clip' }))
  ];
  const best = pickClipOfWeek(items, g.likes || {}, g.comments || {}, ws);
  const doc = best
    ? { weekStart: ws, itemId: best.itemId, score: best.score, likers: best.likers, posterIds: best.posterIds, decidedAt: now }
    : { weekStart: ws, itemId: null, decidedAt: now };
  await ref.set(doc);
  return doc;
}

module.exports = { expireNotificationsJob, clipOfWeekJob, pickClipOfWeek, challengeExpired, weekStart, NOTIF_TTL_MS };
