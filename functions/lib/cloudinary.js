'use strict';

const crypto = require('crypto');
const { CLOUD } = require('./social');

/**
 * Removes clip files from Cloudinary, so "delete clip" and "delete account"
 * delete the video itself and not just the link to it. Failures are the
 * caller's to log: the rider's data is already gone by then.
 */
async function _call(url, init, fetchImpl) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Cloudinary ${res.status}`);
  return res.json();
}

async function deleteClipFile(clipUrl, { apiKey, apiSecret, now = Date.now(), fetchImpl = fetch }) {
  const m = /\/(skirank\/clips\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)(?:\.\w+)?$/.exec(clipUrl);
  if (!m) return null;
  const timestamp = Math.floor(now / 1000);
  const signature = crypto.createHash('sha1')
    .update(`invalidate=true&public_id=${m[1]}&timestamp=${timestamp}${apiSecret}`).digest('hex');
  return _call(`https://api.cloudinary.com/v1_1/${CLOUD}/video/destroy`, {
    method: 'POST',
    body: new URLSearchParams({ public_id: m[1], timestamp: String(timestamp), invalidate: 'true', api_key: apiKey, signature })
  }, fetchImpl);
}

/** Every clip this player ever uploaded. */
async function deletePlayerClipFiles(playerId, { apiKey, apiSecret, fetchImpl = fetch }) {
  const auth = `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}`;
  let cursor = '';
  do {
    const q = new URLSearchParams({ prefix: `skirank/clips/${playerId}/`, invalidate: 'true', ...(cursor ? { next_cursor: cursor } : {}) });
    const r = await _call(`https://api.cloudinary.com/v1_1/${CLOUD}/resources/video/upload?${q}`,
      { method: 'DELETE', headers: { Authorization: auth } }, fetchImpl);
    cursor = r.next_cursor || '';
  } while (cursor);
}

module.exports = { deleteClipFile, deletePlayerClipFiles };
