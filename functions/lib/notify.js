'use strict';

/**
 * What each Firestore change should push, as plain data so it's testable
 * without the emulator. Every builder returns [{ to, title, body, view,
 * fromId, collapseId? }]; index.js hands each one to pushToPlayer().
 * view names the in-app screen a tap opens (index.html nav()).
 */

const first = (name) => String(name || 'Someone').split(' ')[0];

function friendRequestCreated(r) {
  if (!r || r.status !== 'pending') return [];
  return [{ to: r.toId, fromId: r.fromId, view: 'confirmations',
    title: 'New friend request', body: `${r.fromName || 'Someone'} wants to be friends` }];
}

function liveInviteCreated(i) {
  if (!i || i.status !== 'pending') return [];
  const judge = i.role === 'judge';
  return [{ to: i.toId, fromId: i.fromId, view: 'confirmations', collapseId: `live-${i.id || ''}`,
    title: judge ? 'Judge a live duel' : 'Live duel challenge',
    body: judge ? `${i.fromName || 'Someone'} wants you to judge their game` : `${i.fromName || 'Someone'} challenged you. Accept to start.` }];
}

function challengeCreated(c) {
  if (!c || c.status !== 'pending') return [];
  return [{ to: c.toId, fromId: c.fromId, view: 'confirmations',
    title: 'New challenge', body: `${c.fromName || 'Someone'} challenged you to a duel${c.resort ? ` at ${c.resort}` : ''}` }];
}

function challengeUpdated(before, after) {
  if (!before || !after || before.status !== 'pending' || after.status !== 'accepted') return [];
  return [{ to: after.fromId, fromId: after.toId, view: 'confirmations',
    title: 'Challenge accepted', body: `${after.toName || 'Your opponent'} accepted. See you on the mountain.` }];
}

function messageCreated(m) {
  if (!m || !m.toId) return [];
  const text = String(m.text || '').trim();
  return [{ to: m.toId, fromId: m.fromId, view: 'friends', collapseId: `dm-${m.fromId}`,
    title: m.fromName || 'New message', body: text ? text.slice(0, 140) : 'Sent you a message' }];
}

function pendingResultCreated(p, reporterName) {
  if (!p || !p.opponentId) return [];
  const youWon = p.winnerId === p.opponentId;
  return [{ to: p.opponentId, fromId: p.reporterId, view: 'confirmations',
    title: 'Confirm your duel',
    body: `${reporterName || 'Your opponent'} logged a ${youWon ? 'win' : 'loss'} for you${p.score ? ` (${p.score})` : ''}. Confirm or dispute it.` }];
}

const _byId = (arr) => new Map((Array.isArray(arr) ? arr : []).filter((x) => x && x.id).map((x) => [x.id, x]));

/**
 * state/global changes: new challenges, accepted challenges, new tournament
 * invites, new likes and new comments on clips. posterOf(itemId) resolves
 * who posted a clip (standalone clips are on the doc; game clips need a
 * games/ lookup) and returns [ids] or [].
 */
async function globalChanged(before, after, { posterOf, nameOf }) {
  before = before || {}; after = after || {};
  const out = [];

  const oldCh = _byId(before.challenges);
  for (const c of (Array.isArray(after.challenges) ? after.challenges : [])) {
    const prev = oldCh.get(c.id);
    if (!prev && c.status === 'pending') {
      out.push({ to: c.toId, fromId: c.fromId, view: 'confirmations',
        title: 'New challenge', body: `${c.fromName || 'Someone'} challenged you to a duel${c.resort ? ` at ${c.resort}` : ''}` });
    } else if (prev && prev.status === 'pending' && c.status === 'accepted') {
      out.push({ to: c.fromId, fromId: c.toId, view: 'confirmations',
        title: 'Challenge accepted', body: `${c.toName || 'Your opponent'} accepted. See you on the mountain.` });
    }
  }

  const oldT = _byId(before.tournaments);
  for (const t of (Array.isArray(after.tournaments) ? after.tournaments : [])) {
    const was = new Set(((oldT.get(t.id) || {}).invitees || []).filter((i) => i.status === 'pending').map((i) => i.id));
    for (const inv of (t.invitees || [])) {
      if (inv.status === 'pending' && !was.has(inv.id)) {
        out.push({ to: inv.id, fromId: t.creatorId, view: 'confirmations',
          title: 'Tournament invite', body: `${t.creatorName || 'Someone'} invited you to ${t.name || 'a tournament'}` });
      }
    }
  }

  const likesB = before.likes || {}, likesA = after.likes || {};
  for (const itemId of Object.keys(likesA)) {
    const was = new Set(likesB[itemId] || []);
    const added = (likesA[itemId] || []).filter((id) => !was.has(id));
    if (!added.length) continue;
    const posters = await posterOf(itemId, after);
    const liker = added[added.length - 1];
    const others = (likesA[itemId] || []).length - 1;
    const name = first(await nameOf(liker));
    for (const to of posters) {
      out.push({ to, fromId: liker, view: 'explore', collapseId: `like-${itemId}`,
        title: 'New like', body: others > 0 ? `${name} and ${others} other${others === 1 ? '' : 's'} liked your clip` : `${name} liked your clip` });
    }
  }

  const comB = before.comments || {}, comA = after.comments || {};
  for (const itemId of Object.keys(comA)) {
    const was = new Set((comB[itemId] || []).map((c) => c && c.id));
    const added = (comA[itemId] || []).filter((c) => c && !was.has(c.id));
    if (!added.length) continue;
    const posters = await posterOf(itemId, after);
    for (const c of added) {
      for (const to of posters) {
        out.push({ to, fromId: c.userId, view: 'explore', collapseId: `cmt-${itemId}`,
          title: `${first(c.userName)} commented on your clip`, body: String(c.text || '').slice(0, 140) });
      }
    }
  }
  return out;
}

module.exports = { friendRequestCreated, challengeCreated, challengeUpdated, liveInviteCreated, messageCreated, pendingResultCreated, globalChanged };
