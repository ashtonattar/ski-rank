'use strict';

const { setGlobalOptions } = require('firebase-functions/v2');
const { onCall } = require('firebase-functions/v2/https');
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

initializeApp();
const db = getFirestore();

// Cost guardrail (Backend Architecture doc, 2026-09-16 scoping): bounds
// worst-case runaway cost from a bug or abuse without risking an app-wide
// outage, since this is a solo-maintained app with no on-call.
setGlobalOptions({ maxInstances: 10 });

const { submitMatchResultHandler } = require('./lib/submitMatchResult');
const { applyStrikePenaltyHandler } = require('./lib/applyStrikePenalty');
const { reportPendingResultHandler } = require('./lib/reportPendingResult');
const { cancelPendingResultHandler } = require('./lib/cancelPendingResult');
const { acceptFriendRequestHandler, removeFriendHandler } = require('./lib/friends');
const { deletePlayerHandler, isAdminRequest } = require('./lib/deletePlayer');
const { socialActionHandler, publishPending, clearPending } = require('./lib/social');
const { deleteClipFile, deletePlayerClipFiles } = require('./lib/cloudinary');
const { signClipUploadHandler } = require('./lib/signClipUpload');
const { sendPasswordResetHandler } = require('./lib/passwordReset');
const { sendApns } = require('./lib/apns');
const { registerPushTokenHandler, pushToPlayer } = require('./lib/push');
const notify = require('./lib/notify');
const { registerLiveActivityTokenHandler, pushDuelUpdate } = require('./lib/liveActivity');
const { expireNotificationsJob, clipOfWeekJob } = require('./lib/housekeeping');

// Side track A. Set with `npx firebase functions:secrets:set <NAME>`; the
// emulator reads dummy values from functions/.secret.local.
const CLOUDINARY_API_KEY = defineSecret('CLOUDINARY_API_KEY');
const CLOUDINARY_API_SECRET = defineSecret('CLOUDINARY_API_SECRET');

// The opponent's inbox reads state/global.pending, which only the server writes.
// The result itself is already settled by then, so a failure is only logged.
const settle = (handler) => async (request) => {
  const result = await handler(db, request);
  const pendingId = request.data && request.data.pendingId;
  if (pendingId) await clearPending(db, pendingId).catch((e) => console.error('clearPending failed', e.message));
  return result;
};
exports.submitMatchResult = onCall(settle(submitMatchResultHandler));
exports.applyStrikePenalty = onCall(settle(applyStrikePenaltyHandler));
exports.cancelPendingResult = onCall(settle(cancelPendingResultHandler));
exports.reportPendingResult = onCall(async (request) => {
  const result = await reportPendingResultHandler(db, request);
  await publishPending(db, result.pendingId);
  return result;
});

const CLOUDINARY = { secrets: [CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET] };
const cloudinary = () => ({ apiKey: CLOUDINARY_API_KEY.value(), apiSecret: CLOUDINARY_API_SECRET.value() });

// Clips, comments, likes and tournaments: every rider write to state/global.
exports.socialAction = onCall(CLOUDINARY, (request) => socialActionHandler(db, request, {
  del: FieldValue.delete(), isAdmin: isAdminRequest, deleteAsset: (url) => deleteClipFile(url, cloudinary())
}));

// Rollout step 8: cross-player writes the client can no longer make once
// state/global.players stops being written.
exports.acceptFriendRequest = onCall((request) => acceptFriendRequestHandler(db, request));
exports.removeFriend = onCall((request) => removeFriendHandler(db, request));
exports.deletePlayer = onCall(CLOUDINARY, (request) =>
  deletePlayerHandler(db, request, {
    deleteAuthUser: (uid) => getAuth().deleteUser(uid),
    deleteClipFiles: (playerId) => deletePlayerClipFiles(playerId, cloudinary())
  }));

// Side track A: signs one Cloudinary clip upload, so the unsigned preset can go.
exports.signClipUpload = onCall({ secrets: [CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET] }, (request) =>
  signClipUploadHandler(db, request, {
    apiKey: CLOUDINARY_API_KEY.value(),
    apiSecret: CLOUDINARY_API_SECRET.value(),
    now: Date.now()
  }));

// Branded password reset email via Resend. Callable while signed out.
const RESEND_API_KEY = defineSecret('RESEND_API_KEY');
exports.sendPasswordReset = onCall({ secrets: [RESEND_API_KEY] }, (request) =>
  sendPasswordResetHandler(db, request, { auth: getAuth(), apiKey: RESEND_API_KEY.value().trim() }));

// ── iOS push notifications + Live Activities ─────────────────────────────
// APNs token auth: the .p8 key's contents, its Key ID, and the Team ID.
// Set with `pbpaste | npx firebase functions:secrets:set APNS_KEY --data-file=-`
// (APNS_KEY_ID and APNS_TEAM_ID the same way).
const APNS_KEY = defineSecret('APNS_KEY');
const APNS_KEY_ID = defineSecret('APNS_KEY_ID');
const APNS_TEAM_ID = defineSecret('APNS_TEAM_ID');
const APNS_SECRETS = [APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID];
const apns = () => ({
  creds: { key: APNS_KEY.value(), keyId: APNS_KEY_ID.value().trim(), teamId: APNS_TEAM_ID.value().trim() },
  send: sendApns
});

async function nameOf(playerId) {
  if (!playerId) return '';
  const snap = await db.collection('players').doc(playerId).get();
  return snap.exists ? (snap.data().name || '') : '';
}

// `fromName` on a client-written doc can say anything; a lock-screen push must
// carry the sender's real name.
async function realNames(d) {
  return d ? { ...d, fromName: await nameOf(d.fromId) } : d;
}

async function deliver(msgs) {
  const deps = apns();
  await Promise.all(msgs.map((m) => pushToPlayer(db, m.to, m, deps)));
}

exports.registerPushToken = onCall((request) => registerPushTokenHandler(db, request));
exports.registerLiveActivityToken = onCall((request) => registerLiveActivityTokenHandler(db, request));

exports.pushOnFriendRequest = onDocumentCreated({ document: 'friendRequests/{id}', secrets: APNS_SECRETS },
  async (e) => deliver(notify.friendRequestCreated(await realNames(e.data && e.data.data()))));
exports.pushOnLiveInvite = onDocumentCreated({ document: 'liveInvites/{id}', secrets: APNS_SECRETS },
  async (e) => deliver(notify.liveInviteCreated(await realNames(e.data && e.data.data()))));
exports.pushOnChallenge = onDocumentCreated({ document: 'challenges/{id}', secrets: APNS_SECRETS },
  async (e) => deliver(notify.challengeCreated(await realNames(e.data && e.data.data()))));
exports.pushOnChallengeAccepted = onDocumentUpdated({ document: 'challenges/{id}', secrets: APNS_SECRETS },
  (e) => deliver(notify.challengeUpdated(e.data.before.data(), e.data.after.data())));
exports.pushOnMessage = onDocumentCreated({ document: 'messages/{id}', secrets: APNS_SECRETS },
  async (e) => deliver(notify.messageCreated(await realNames(e.data && e.data.data()))));
exports.pushOnPendingResult = onDocumentCreated({ document: 'pendingResults/{id}', secrets: APNS_SECRETS },
  async (e) => {
    const p = e.data && e.data.data();
    if (p) await deliver(notify.pendingResultCreated(p, await nameOf(p.reporterId)));
  });

// Tournament invites, clip likes and comments all live on state/global.
exports.pushOnGlobalChange = onDocumentUpdated({ document: 'state/global', secrets: APNS_SECRETS },
  async (e) => {
    const posterOf = async (itemId, after) => {
      const clip = (after.clips || []).find((c) => c && c.id === itemId);
      if (clip) return [clip.posterId];
      const game = await db.collection('games').doc(itemId).get();
      return game.exists ? [game.data().winnerId, game.data().loserId].filter(Boolean) : [];
    };
    await deliver(await notify.globalChanged(e.data.before.data(), e.data.after.data(), { posterOf, nameOf }));
  });

exports.pushLiveActivity = onDocumentUpdated({ document: 'liveGames/{gameId}', secrets: APNS_SECRETS },
  (e) => pushDuelUpdate(db, e.params.gameId, e.data.before.data(), e.data.after.data(), { ...apns(), nameOf }));

// ── Scheduled housekeeping ───────────────────────────────────────────────
exports.expireNotifications = onSchedule({ schedule: 'every day 04:00', timeZone: 'America/Denver' },
  async () => { console.log('expired', await expireNotificationsJob(db)); });

exports.clipOfWeek = onSchedule({ schedule: 'every monday 00:05', timeZone: 'America/Denver', secrets: APNS_SECRETS },
  async () => {
    const doc = await clipOfWeekJob(db);
    if (doc.already || !doc.itemId) return;
    await deliver((doc.posterIds || []).map((to) => ({
      to, view: 'explore', title: 'Clip of the Week 🏆', body: 'Your clip won Clip of the Week. It\'s pinned to the top of Explore.'
    })));
  });
