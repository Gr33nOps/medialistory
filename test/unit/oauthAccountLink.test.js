/* The explicit "connect Google/GitHub" flow from settings. A signed-in user may
   attach a provider identity to their own account; nothing else may. Drives the
   real auth router and auth middleware through the Worker request/response
   objects, with an in-memory users table and stubbed Google endpoints. */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const appJwt = require('../../Backend/appJwt');
const { createAuthMiddleware } = require('../../Backend/middleware');
const { createRequest, createResponse } = require('../../worker/http');

const SECRET = 'test-secret';
let realFetch;
let googleSub; // the Google identity the stubbed provider signs in as

before(() => {
  process.env.GOOGLE_CLIENT_ID = 'gid';
  process.env.GOOGLE_CLIENT_SECRET = 'gsecret';
  process.env.FRONTEND_URL = 'https://app.test';
  process.env.BACKEND_URL = 'https://api.test';
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const body = String(url).includes('oauth2.googleapis.com/token')
      ? { access_token: 'tok' }
      : { sub: googleSub, email: 'someone.else@gmail.com', email_verified: true, name: 'Me On Google' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
});

after(() => {
  globalThis.fetch = realFetch;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

beforeEach(() => { googleSub = 'g-77'; });

/* Just the slice of Knex the auth routes and middleware use on `users`,
   including the unique index on auth_id. */
function fakeDb(rows) {
  const db = (table) => {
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
      insert() { throw new Error('the link flow must never create an account'); },
      async update(patch) {
        const targets = rows.filter((r) => filters.every((f) => f(r)));
        if (patch.auth_id && rows.some((r) => r.auth_id === patch.auth_id && !targets.includes(r))) {
          throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
        }
        targets.forEach((r) => Object.assign(r, patch));
        return targets.length;
      }
    };
    return q;
  };
  db.fn = { now: () => 'now()' };
  return db;
}

function makeRouter(rows) {
  const db = fakeDb(rows);
  const { verifyToken, checkBanned } = createAuthMiddleware(db, SECRET);
  return require('../../Backend/auth')(db, appJwt, SECRET, verifyToken, checkBanned);
}

function call(router, method, path, { headers = {}, body } = {}) {
  const url = new URL(`https://api.test${path}`);
  const req = createRequest(new Request(url, { method, headers }), url, body);
  const res = createResponse(method);
  router.handle(req, res, (err) => res.status(err ? 500 : 404).json({ error: err && err.message }));
  return res.done;
}

function cookieValue(response, name) {
  const all = response.headers.getSetCookie ? response.headers.getSetCookie() : [response.headers.get('set-cookie') || ''];
  for (const c of all) {
    const m = new RegExp(`(?:^|,\\s*)${name}=([^;]*)`).exec(c);
    if (m) return m[1];
  }
  return null;
}

const session = (userId, tv = 0) => appJwt.sign({ userId, tv }, SECRET, { expiresIn: '7d' });

// Start a link as `userId` and return what the browser holds when the provider
// redirects it back: the state and the mgl_oauth cookie.
async function startLink(router, userId) {
  const token = await session(userId);
  const minted = await call(router, 'POST', '/oauth/google/link', { headers: { authorization: `Bearer ${token}` } });
  assert.equal(minted.status, 200);
  const { ticket } = await minted.json();
  assert.match(ticket, /^[0-9a-f]{64}$/);

  const started = await call(router, 'GET', `/oauth/google/link?ticket=${ticket}`);
  assert.equal(started.status, 302);
  const location = new URL(started.headers.get('location'));
  assert.equal(location.origin + location.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const cookie = cookieValue(started, 'mgl_oauth');
  assert.ok(cookie, 'the link intent is stored in the state cookie');
  return { ticket, state: location.searchParams.get('state'), cookie };
}

function finish(router, { state, cookie }, extraCookies = '') {
  return call(router, 'GET', `/oauth/google/callback?code=c&state=${state}`, {
    headers: { cookie: `mgl_oauth=${cookie}${extraCookies}` }
  });
}

// The callback parks the identity and sends the browser to settings to confirm.
function pendingCode(response) {
  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin + location.pathname, 'https://app.test/profile.html');
  assert.equal(location.searchParams.get('provider'), 'google');
  const code = location.searchParams.get('link_pending');
  assert.match(code || '', /^[0-9a-f]{64}$/, 'a confirmation code comes back to settings');
  return code;
}

async function confirm(router, code, userId, tv = 0) {
  const headers = userId ? { authorization: `Bearer ${await session(userId, tv)}` } : {};
  return call(router, 'POST', '/oauth/link/confirm', { headers, body: { code } });
}

const passwordAccount = () => ({
  id: 'pw-user', auth_id: 'pw-user', email: 'me@example.com', username: 'me', is_banned: false, token_version: 0
});

test('a signed-in password account connects Google and can then sign in with it', async () => {
  const rows = [passwordAccount()];
  const router = makeRouter(rows);

  const done = await finish(router, await startLink(router, 'pw-user'));
  const code = pendingCode(done);
  assert.equal(cookieValue(done, 'mgl_oauth'), '', 'the state cookie is cleared');
  assert.equal(rows[0].auth_id, 'pw-user', 'nothing is connected before the account confirms');

  const confirmed = await confirm(router, code, 'pw-user');
  assert.equal(confirmed.status, 200);
  assert.deepEqual(await confirmed.json(), { linked: 'google' });
  assert.equal(rows[0].auth_id, 'google:g-77');
  assert.equal(rows.length, 1);

  // An ordinary Google sign-in now opens this same account, even though the
  // Google email is not the account's email.
  const signIn = await call(router, 'GET', '/oauth/google/start');
  const state = new URL(signIn.headers.get('location')).searchParams.get('state');
  const back = await finish(router, { state, cookie: cookieValue(signIn, 'mgl_oauth') });
  assert.match(back.headers.get('location'), /\/auth\.html\?oauth=done&code=/);
  const signInCode = new URL(back.headers.get('location')).searchParams.get('code');
  const exchanged = await call(router, 'POST', '/oauth/exchange', { body: { code: signInCode } });
  assert.equal((await exchanged.json()).user.id, 'pw-user');

  const status = await call(router, 'GET', '/linked-accounts', {
    headers: { authorization: `Bearer ${await session('pw-user')}` }
  });
  assert.deepEqual(await status.json(), { providers: ['google'], linked: 'google' });
});

test('linking is refused when the Google identity belongs to another account', async () => {
  const rows = [
    passwordAccount(),
    { id: 'other', auth_id: 'google:g-77', email: 'other@example.com', username: 'other', is_banned: false, token_version: 0 }
  ];
  const router = makeRouter(rows);

  const done = await finish(router, await startLink(router, 'pw-user'));
  const location = done.headers.get('location');
  assert.match(location, /^https:\/\/app\.test\/profile\.html\?link_error=/);
  assert.match(decodeURIComponent(location), /already connected to another MediaListory account/);
  assert.equal(rows[0].auth_id, 'pw-user', 'the signed-in account is unchanged');
  assert.equal(rows[1].auth_id, 'google:g-77', 'the other account keeps its identity');
  assert.equal(cookieValue(done, 'mgl_token'), null, 'no session for the other account is issued');
});

test('linking cannot start without a session', async () => {
  const rows = [passwordAccount()];
  const router = makeRouter(rows);

  const anonymous = await call(router, 'POST', '/oauth/google/link');
  assert.equal(anonymous.status, 401);

  const forged = await call(router, 'POST', '/oauth/google/link', {
    headers: { authorization: `Bearer ${await appJwt.sign({ userId: 'pw-user', tv: 0 }, 'wrong-secret', { expiresIn: '7d' })}` }
  });
  assert.equal(forged.status, 401);

  // A client-chosen user id in place of a server-issued ticket gets nowhere.
  const noTicket = await call(router, 'GET', '/oauth/google/link?ticket=pw-user');
  assert.match(noTicket.headers.get('location'), /^https:\/\/app\.test\/profile\.html\?link_error=/);
  assert.equal(cookieValue(noTicket, 'mgl_oauth'), null);
  assert.equal(rows[0].auth_id, 'pw-user');
});

test('a state cookie edited to name another user is refused, not treated as a sign-in', async () => {
  const rows = [passwordAccount(), { id: 'attacker', auth_id: 'attacker', email: 'a@example.com', username: 'a', is_banned: false, token_version: 0 }];
  const router = makeRouter(rows);

  const real = await startLink(router, 'attacker');
  const intent = JSON.parse(decodeURIComponent(real.cookie));
  const tampered = encodeURIComponent(JSON.stringify({ ...intent, uid: 'pw-user' }));
  const done = await finish(router, { state: real.state, cookie: tampered });
  assert.match(decodeURIComponent(done.headers.get('location')), /profile\.html\?link_error=.*could not be verified/);
  assert.equal(rows[0].auth_id, 'pw-user');
  assert.equal(rows[1].auth_id, 'attacker');

  const unsigned = encodeURIComponent(JSON.stringify({ state: 's1', provider: 'google', intent: 'link', uid: 'pw-user', tv: 0 }));
  const done2 = await finish(router, { state: 's1', cookie: unsigned });
  assert.match(done2.headers.get('location'), /profile\.html\?link_error=/);
  assert.equal(rows[0].auth_id, 'pw-user');
});

test('a link ticket is single use and is never accepted as a sign-in code', async () => {
  const rows = [passwordAccount()];
  const router = makeRouter(rows);
  const { ticket } = await startLink(router, 'pw-user');

  const again = await call(router, 'GET', `/oauth/google/link?ticket=${ticket}`);
  assert.match(again.headers.get('location'), /link_error=/);

  const token = await session('pw-user');
  const minted = await call(router, 'POST', '/oauth/google/link', { headers: { authorization: `Bearer ${token}` } });
  const fresh = (await minted.json()).ticket;
  const exchanged = await call(router, 'POST', '/oauth/exchange', { body: { code: fresh } });
  assert.equal(exchanged.status, 400);
});

test('signing out everywhere during the link cancels it', async () => {
  const rows = [passwordAccount()];
  const router = makeRouter(rows);
  const pending = await startLink(router, 'pw-user');
  rows[0].token_version = 1; // e.g. a password change

  const done = await finish(router, pending);
  assert.match(done.headers.get('location'), /profile\.html\?link_error=/);
  assert.equal(rows[0].auth_id, 'pw-user');
});

test('a link someone else started cannot be confirmed by the person they send it to', async () => {
  // The attacker starts a link on their own account and gets the victim to
  // open it and sign in with Google. The victim's session is not the
  // attacker's, so the confirmation is refused and nothing is connected.
  const rows = [passwordAccount(), { id: 'attacker', auth_id: 'attacker', email: 'a@example.com', username: 'a', is_banned: false, token_version: 0 }];
  const router = makeRouter(rows);
  const code = pendingCode(await finish(router, await startLink(router, 'attacker')));

  const asVictim = await confirm(router, code, 'pw-user');
  assert.equal(asVictim.status, 403);
  assert.match((await asVictim.json()).error, /different account/);
  assert.equal(rows[0].auth_id, 'pw-user');
  assert.equal(rows[1].auth_id, 'attacker');

  // The refused attempt used the code up, so the attacker cannot finish it either.
  const asAttacker = await confirm(router, code, 'attacker');
  assert.equal(asAttacker.status, 400);
  assert.equal(rows[1].auth_id, 'attacker');
});

test('confirming needs the same session, a fresh code, and is never a sign-in code', async () => {
  const rows = [passwordAccount()];
  const router = makeRouter(rows);

  let code = pendingCode(await finish(router, await startLink(router, 'pw-user')));
  assert.equal((await confirm(router, code, null)).status, 401);
  // The 401 came from the session check, before the code was read: still usable.
  assert.equal((await call(router, 'POST', '/oauth/exchange', { body: { code } })).status, 400,
    'a confirmation code is not a sign-in');
  // ...and /oauth/exchange used it up.
  assert.equal((await confirm(router, code, 'pw-user')).status, 400);
  assert.equal(rows[0].auth_id, 'pw-user');

  // A password change between the callback and the confirmation cancels it.
  code = pendingCode(await finish(router, await startLink(router, 'pw-user')));
  rows[0].token_version = 1;
  assert.equal((await confirm(router, code, 'pw-user', 1)).status, 403);
  assert.equal(rows[0].auth_id, 'pw-user');

  assert.equal((await confirm(router, 'f'.repeat(64), 'pw-user', 1)).status, 400);
});
