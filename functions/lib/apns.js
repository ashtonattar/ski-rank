'use strict';

const http2 = require('node:http2');
const crypto = require('node:crypto');

/**
 * Minimal APNs client: token-based auth (.p8 key) over HTTP/2, no deps.
 * The same key serves regular alerts and Live Activity updates.
 *
 * TestFlight/App Store builds get production tokens; a debug build run from
 * Xcode gets sandbox tokens. We don't know which a token is, so send to
 * production first and retry the sandbox host on BadDeviceToken.
 */
const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
const BUNDLE_ID = 'com.slopebattles.app';

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// Apple accepts a provider token for up to an hour; refresh well before.
let _jwt = null;
function providerToken({ key, keyId, teamId }, now = Date.now()) {
  if (_jwt && _jwt.keyId === keyId && now - _jwt.at < 40 * 60 * 1000) return _jwt.token;
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: keyId }));
  const claims = b64url(JSON.stringify({ iss: teamId, iat: Math.floor(now / 1000) }));
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  const token = `${header}.${claims}.${b64url(sig)}`;
  _jwt = { token, keyId, at: now };
  return token;
}

function _post(host, token, headers, body) {
  return new Promise((resolve) => {
    const client = http2.connect(host);
    client.on('error', (e) => resolve({ status: 0, reason: e.message }));
    const req = client.request({ ':method': 'POST', ':path': `/3/device/${token}`, ...headers });
    let status = 0, data = '';
    req.on('response', (h) => { status = h[':status']; });
    req.setEncoding('utf8');
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      client.close();
      let reason = '';
      try { reason = data ? JSON.parse(data).reason : ''; } catch (_) { reason = data; }
      resolve({ status, reason });
    });
    req.on('error', (e) => { client.close(); resolve({ status: 0, reason: e.message }); });
    req.end(JSON.stringify(body));
  });
}

/**
 * kind: 'alert' | 'liveactivity'. Returns { ok, status, reason, dead } where
 * dead means the token will never work again and should be dropped.
 */
async function sendApns(creds, deviceToken, body, { kind = 'alert', collapseId, priority } = {}) {
  const headers = {
    authorization: `bearer ${providerToken(creds)}`,
    'apns-push-type': kind,
    'apns-topic': kind === 'liveactivity' ? `${BUNDLE_ID}.push-type.liveactivity` : BUNDLE_ID,
    'apns-priority': String(priority || 10),
    'content-type': 'application/json'
  };
  if (collapseId) headers['apns-collapse-id'] = collapseId.slice(0, 64);
  let res = await _post(HOSTS.production, deviceToken, headers, body);
  if (res.status === 400 && res.reason === 'BadDeviceToken') {
    res = await _post(HOSTS.sandbox, deviceToken, headers, body);
  }
  const dead = res.status === 410 || (res.status === 400 && res.reason === 'BadDeviceToken');
  return { ok: res.status === 200, status: res.status, reason: res.reason, dead };
}

module.exports = { sendApns, providerToken, BUNDLE_ID };
