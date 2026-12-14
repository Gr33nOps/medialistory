/* Social sign-in must never open an account just because the email matches.
   Drives the real auth router through the Worker request/response objects
   with an in-memory users table and stubbed Google endpoints. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const appJwt = require('../../Backend/appJwt');
const { createRequest, createResponse } = require('../../worker/http');

const SECRET = 'test-secret';
let realFetch;

before(() => {
  process.env.GOOGLE_CLIENT_ID = 'gid';
  process.env.GOOGLE_CLIENT_SECRET = 'gsecret';
  process.env.FRONTEND_URL = 'https://app.test';
  process.env.BACKEND_URL = 'https://api.test';
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const body = String(url).includes('oauth2.googleapis.com/token')
      ? { access_token: 'tok' }
      : { sub: 'g-1', email: 'Victim@Example.com', email_verified: true, name: 'Victim' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
});

after(() => {
  globalThis.fetch = realFetch;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

/* Just the slice of Knex the auth routes use on `users`. */
function fakeDb(rows) {
  let nextId = 100;
  return (table) => {
    assert.equal(table, 'users');
    const filters = [];
    const q = {
      where(obj) { filters.push((r) => Object.entries(obj).every(([k, v]) => r[k] === v)); return q; },
      whereNot(obj) { filters.push((r) => !Object.entries(obj).every(([k, v]) => r[k] === v)); return q; },
      whereRaw(sql, [value]) {
        const col = /LOWER\((\w+)\)/.exec(sql)[1];
        filters.push((r) => String(r[col] || '').toLowerCase() === String(value).toLowerCase());
        return q;
      },
      async first() { return rows.find((r) => filters.every((f) => f(r))); },
      insert(row) {
        return {
          async returning() {
            const created = { id: `u${nextId++}`, is_banned: false, ...row };
            rows.push(created);
            return [{ id: created.id }];
          }
        };
      },
      async update() { return 0; }
    };
    return q;
  };
}

function callback(router) {
  const state = 'abc123';
  const cookie = 'mgl_oauth=' + encodeURIComponent(JSON.stringify({ state, provider: 'google', remember: '1' }));
  const url = new URL(`https://api.test/oauth/google/callback?code=c&state=${state}`);
  const req = createRequest(new Request(url, { headers: { cookie } }), url, undefined);
  const res = createResponse('GET');
  router.handle(req, res, (err) => res.status(err ? 500 : 404).json({ error: err && err.message }));
  return res.done;
}

function makeRouter(rows) {
  const store = new Map();
  const oauthCodes = {
    async create(entry) { store.set('code', entry); return 'code'; },
    async consume() { return store.get('code') || null; }
  };
  const pass = (_req, _res, next) => next();
  return require('../../Backend/auth')(fakeDb(rows), appJwt, SECRET, pass, pass, { oauthCodes });
}

test('Google sign-in does not open a password account that shares the email', async () => {
  const rows = [{ id: 'victim-row', auth_id: 'neon-123', email: 'victim@example.com', username: 'squatter', is_banned: false }];
  const response = await callback(makeRouter(rows));
  const location = response.headers.get('location');
  assert.match(location, /oauth_error=/);
  assert.match(decodeURIComponent(location), /email and password/);
  assert.equal(rows.length, 1, 'no second account is created either');
  assert.equal(rows[0].auth_id, 'neon-123', 'the existing account is not relinked');
});

test('Google sign-in does not open an account created through GitHub', async () => {
  const rows = [{ id: 'gh-row', auth_id: 'github:9', email: 'victim@example.com', username: 'vic', is_banned: false }];
  const response = await callback(makeRouter(rows));
  assert.match(decodeURIComponent(response.headers.get('location')), /Sign in with GitHub/);
});

test('Google sign-in opens the account created with that Google identity', async () => {
  const rows = [{ id: 'mine', auth_id: 'google:g-1', email: 'victim@example.com', username: 'vic', is_banned: false }];
  const response = await callback(makeRouter(rows));
  assert.match(response.headers.get('location'), /oauth=done&code=code/);
});

test('a new email gets a new account bound to the Google identity', async () => {
  const rows = [];
  const response = await callback(makeRouter(rows));
  assert.match(response.headers.get('location'), /oauth=done/);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].auth_id, 'google:g-1');
});

test('password sign-up refuses an email that a Google account already uses', async () => {
  const rows = [{ id: 'g', auth_id: 'google:g-1', email: 'victim@example.com', username: 'vic', is_banned: false }];
  const router = makeRouter(rows);
  const url = new URL('https://api.test/register');
  const body = { username: 'squatter', email: 'VICTIM@example.com', password: 'longenough1' };
  const req = createRequest(new Request(url, { method: 'POST' }), url, body);
  const res = createResponse('POST');
  router.handle(req, res, (err) => res.status(err ? 500 : 404).json({ error: err && err.message }));
  const response = await res.done;
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Sign in with Google/);
});
