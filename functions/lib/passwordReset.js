'use strict';

const crypto = require('crypto');
const { HttpsError } = require('firebase-functions/v2/https');

/**
 * Branded password reset email (2026-12-22).
 *
 * Google has locked template edits on this Firebase project ("Email template
 * updates are currently unavailable"), so this callable has Firebase mint the
 * reset link and sends our own email through Resend. The client falls back to
 * Firebase's plain sendPasswordResetEmail on any failure other than the
 * per-email / per-network limits, so a Resend outage never locks a rider out.
 *
 * Callable while signed OUT, by design. So:
 *   - it answers { ok: true } whether or not the account exists, after the
 *     same minimum delay, and limits count unknown emails too;
 *   - limits live in authEmailQuotas (Admin SDK only; no rule matches it, so
 *     clients are denied). Emails and IPs are stored only as hashes.
 *   - the daily total stays under Resend's free-plan daily cap.
 */
const PER_EMAIL_HOURLY_LIMIT = 5;
const PER_IP_HOURLY_LIMIT = 20; // lodge / school wifi shares one IP
const GLOBAL_DAILY_LIMIT = 90;
const MIN_RESPONSE_MS = 1500;

const FROM = 'Slope Battles <noreply@slopebattles.com>';
const REPLY_TO = 'support@slopebattles.com';
const SUBJECT = 'Reset your Slope Battles password';

const EMAIL_RE = /^[^\s@<>"',;:\\()[\]]+@[^\s@<>"',;:\\()[\]]+\.[^\s@<>"',;:\\()[\]]+$/;

function normalizeEmail(raw) {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw new HttpsError('invalid-argument', 'Please enter a valid email.');
  }
  return email;
}

// Google's front end appends the real client IP last; anything before it was
// sent by the caller and can be faked.
function clientIp(rawRequest) {
  const xff = String(rawRequest?.headers?.['x-forwarded-for'] || '');
  return xff.split(',').pop().trim() || rawRequest?.socket?.remoteAddress || 'unknown';
}

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 40);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function takeQuota(db, email, ip, now) {
  const iso = new Date(now).toISOString();
  const day = iso.slice(0, 10), hour = iso.slice(0, 13);
  const col = db.collection('authEmailQuotas');
  const slots = [
    { limit: 'global', ref: col.doc('total'), window: day, max: GLOBAL_DAILY_LIMIT },
    { limit: 'email', ref: col.doc(`email_${hash(email)}`), window: hour, max: PER_EMAIL_HOURLY_LIMIT },
    { limit: 'ip', ref: col.doc(`ip_${hash(ip)}`), window: hour, max: PER_IP_HOURLY_LIMIT }
  ];
  await db.runTransaction(async (tx) => {
    const snaps = await Promise.all(slots.map((s) => tx.get(s.ref)));
    const counts = snaps.map((snap, i) => {
      const d = snap.exists ? snap.data() : {};
      return d.window === slots[i].window ? (d.count || 0) : 0;
    });
    // Report the personal limits first: the client falls back only on 'global'.
    for (const i of [1, 2, 0]) {
      if (counts[i] >= slots[i].max) {
        throw new HttpsError('resource-exhausted', 'Too many reset requests. Try again later.',
          { limit: slots[i].limit });
      }
    }
    slots.forEach((s, i) => tx.set(s.ref, { window: s.window, count: counts[i] + 1 }));
  });
}

function buildEmail(email, link) {
  const e = esc(email), l = esc(link);
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${SUBJECT}</title></head>
<body style="margin:0;padding:0;background-color:#0b0d10;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#0b0d10" style="background-color:#0b0d10;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#171b20" style="max-width:480px;background-color:#171b20;border:1px solid #2a3037;border-radius:16px;font-family:Inter,Helvetica,Arial,sans-serif;">
<tr><td align="center" style="padding:36px 28px 0;"><img src="https://slopebattles.com/assets/icon-192.png" width="72" height="72" alt="Slope Battles" style="display:block;border:0;border-radius:16px;color:#f2f4f6;font-size:16px;"></td></tr>
<tr><td align="center" style="padding:24px 28px 0;color:#f2f4f6;font-size:26px;line-height:32px;font-weight:700;">Reset your password</td></tr>
<tr><td align="center" style="padding:12px 28px 0;color:#b4bcc5;font-size:16px;line-height:24px;">We got a request to reset the Slope Battles password for<br><strong style="color:#f2f4f6;word-break:break-word;">${e}</strong></td></tr>
<tr><td align="center" style="padding:28px 28px 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#ff3e7f" style="background-color:#ff3e7f;border-radius:12px;"><a href="${l}" style="display:inline-block;padding:16px 36px;color:#1a0610;font-size:16px;line-height:20px;font-weight:700;text-decoration:none;">Reset password</a></td></tr></table></td></tr>
<tr><td align="center" style="padding:28px 28px 0;color:#9aa3ad;font-size:13px;line-height:20px;">Button not working? Paste this link into your browser:<br><a href="${l}" style="color:#22e0c2;word-break:break-all;">${l}</a></td></tr>
<tr><td style="padding:28px 28px 0;"><div style="border-top:1px solid #2a3037;font-size:0;line-height:0;">&nbsp;</div></td></tr>
<tr><td align="center" style="padding:20px 28px 32px;color:#9aa3ad;font-size:13px;line-height:20px;">Didn't ask for this? Ignore this email and your password stays the same.</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
  const text = `Reset your password

We got a request to reset the Slope Battles password for ${email}.

Open this link to choose a new one:
${link}

Didn't ask for this? Ignore this email and your password stays the same.

Slope Battles`;
  return { from: FROM, to: [email], reply_to: REPLY_TO, subject: SUBJECT, html, text };
}

async function sendViaResend(apiKey, message, fetchImpl = fetch) {
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

/** `auth`, `apiKey`, `send`, `now` and `wait` are injected for the tests. */
async function sendPasswordResetHandler(db, request, {
  auth, apiKey, send = sendViaResend, now = Date.now(),
  wait = (ms) => new Promise((r) => setTimeout(r, ms))
}) {
  const email = normalizeEmail(request.data?.email);
  if (!apiKey) throw new HttpsError('failed-precondition', 'Reset emails are not configured.');
  await takeQuota(db, email, clientIp(request.rawRequest), now);

  const floor = wait(MIN_RESPONSE_MS);
  let failed = null;
  try {
    const user = await auth.getUserByEmail(email);
    if (!user.disabled) {
      const link = await auth.generatePasswordResetLink(email);
      await send(apiKey, buildEmail(email, link));
    }
  } catch (e) {
    if (e.code !== 'auth/user-not-found') failed = e;
  }
  await floor;
  if (failed) {
    // Never log the email or link.
    console.error('password reset email failed:', failed.code || failed.message);
    throw new HttpsError('unavailable', 'Could not send the reset email.');
  }
  return { ok: true };
}

module.exports = {
  sendPasswordResetHandler, sendViaResend, buildEmail, clientIp,
  PER_EMAIL_HOURLY_LIMIT, PER_IP_HOURLY_LIMIT, GLOBAL_DAILY_LIMIT
};
