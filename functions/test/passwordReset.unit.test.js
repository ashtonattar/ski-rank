'use strict';

// Branded password reset. No emulator, no real email.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/passwordReset');

function fakeDb() {
  const docs = new Map();
  return {
    docs,
    collection: (c) => ({ doc: (id) => `${c}/${id}` }),
    runTransaction: async (fn) => {
      const writes = [];
      await fn({
        get: async (ref) => ({ exists: docs.has(ref), data: () => docs.get(ref) }),
        set: (ref, v) => writes.push([ref, v])
      });
      writes.forEach(([k, v]) => docs.set(k, v));
    }
  };
}
const LINK = 'https://x.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=abc&lang=en';
function setup(over = {}) {
  const sent = [], waits = [];
  const deps = {
    apiKey: 'k', now: Date.parse('2026-12-22T10:00:00Z'),
    wait: async (ms) => { waits.push(ms); },
    send: async (key, m) => { sent.push(m); },
    auth: {
      getUserByEmail: async (e) => {
        if (!e.startsWith('rider')) throw Object.assign(new Error('none'), { code: 'auth/user-not-found' });
        return { uid: 'u' };
      },
      generatePasswordResetLink: async () => LINK
    }, ...over
  };
  const db = fakeDb();
  const call = (email, ip = '1.1.1.1') => R.sendPasswordResetHandler(db,
    { data: { email }, rawRequest: { headers: { 'x-forwarded-for': ip } } }, deps);
  return { sent, waits, deps, db, call };
}

test('sends the branded email for a real account', async () => {
  const s = setup();
  assert.deepEqual(await s.call('  Rider@Email.com '), { ok: true });
  const [m] = s.sent;
  assert.deepEqual(m.to, ['rider@email.com']);
  assert.match(m.from, /noreply@slopebattles\.com/);
  assert.equal(m.reply_to, 'support@slopebattles.com');
  assert.ok(m.text.includes(LINK));
  assert.ok(m.html.includes('mode=resetPassword&#38;oobCode=abc'));
});

test('unknown and disabled accounts look identical and send nothing', async () => {
  const s = setup();
  assert.deepEqual(await s.call('ghost@email.com'), { ok: true });
  assert.equal(s.sent.length, 0);
  assert.equal(s.waits.length, 1);
  s.deps.auth.getUserByEmail = async () => ({ disabled: true });
  assert.deepEqual(await s.call('rider@email.com'), { ok: true });
  assert.equal(s.sent.length, 0);
});

test('bad input is rejected before any quota is used', async () => {
  const s = setup();
  for (const bad of ['', 'nope', null, {}, 'a@b.com,c@d.com', 'a@b.com\nBcc: x@y.com', '<a@b.com>']) {
    await assert.rejects(s.call(bad), { code: 'invalid-argument' });
  }
  assert.equal(s.db.docs.size, 0);
});

test('per-email, per-network and daily limits, and the window resets', async () => {
  const s = setup();
  for (let i = 0; i < R.PER_EMAIL_HOURLY_LIMIT; i++) await s.call('ghost@email.com', `2.2.2.${i}`);
  await assert.rejects(s.call('ghost@email.com', '3.3.3.3'), (e) => e.details.limit === 'email');
  s.deps.now += 3600e3;
  await s.call('ghost@email.com', '3.3.3.3');

  const ip = setup();
  for (let i = 0; i < R.PER_IP_HOURLY_LIMIT; i++) await ip.call(`g${i}@email.com`, `fake${i}, 9.9.9.9`);
  await assert.rejects(ip.call('new@email.com', 'other, 9.9.9.9'), (e) => e.details.limit === 'ip');

  const g = setup();
  for (let i = 0; i < R.GLOBAL_DAILY_LIMIT; i++) await g.call(`g${i}@email.com`, `ip${i}`);
  await assert.rejects(g.call('new@email.com', 'z'), (e) => e.details.limit === 'global');
});

test('no raw email or IP is stored', async () => {
  const s = setup();
  await s.call('rider@email.com', '7.7.7.7');
  const dump = JSON.stringify([...s.db.docs]);
  assert.ok(!dump.includes('rider') && !dump.includes('7.7.7.7'));
});

test('a Resend failure surfaces as unavailable so the client falls back', async () => {
  const s = setup({ send: async () => { throw new Error('Resend 500'); } });
  await assert.rejects(s.call('rider@email.com'), { code: 'unavailable' });
  await assert.rejects(R.sendViaResend('k', {}, async () => ({ ok: false, status: 403, text: async () => 'no' })), /Resend 403/);
});
