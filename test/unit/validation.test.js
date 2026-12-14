const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  parseScore, isStatus, cleanText, isHexColor, cleanImageUrl, intParam, escapeLike
} = require('../../Backend/validation');
const { createRequest, createResponse } = require('../../worker/http');

test('parseScore accepts 1..10 and treats empty and 0 as unrated', () => {
  for (const empty of [undefined, null, '', 0, '0']) assert.deepEqual(parseScore(empty), { ok: true, value: null });
  assert.deepEqual(parseScore(7), { ok: true, value: 7 });
  assert.deepEqual(parseScore('10'), { ok: true, value: 10 });
  assert.deepEqual(parseScore(7.6), { ok: true, value: 8 });
  for (const bad of [11, -1, 0.5, 9999, 'abc', true, {}, []]) assert.equal(parseScore(bad).ok, false, String(bad));
});

test('isStatus only knows the five library statuses', () => {
  for (const s of ['playing', 'completed', 'plan_to_play', 'on_hold', 'dropped']) assert.equal(isStatus(s), true);
  for (const s of ['watching', '', null, 'PLAYING', ['playing']]) assert.equal(isStatus(s), false);
});

test('cleanText trims, caps and drops non-text', () => {
  assert.equal(cleanText('  hi  ', 10), 'hi');
  assert.equal(cleanText('abcdef', 3), 'abc');
  assert.equal(cleanText('   ', 10), null);
  assert.equal(cleanText({ a: 1 }, 10), null);
  assert.equal(cleanText(['x'], 10), null);
});

test('isHexColor and cleanImageUrl refuse unsafe values', () => {
  assert.equal(isHexColor('#3a7bd5'), true);
  assert.equal(isHexColor('red;background:url(x)'), false);
  assert.equal(cleanImageUrl('https://images.igdb.com/a.jpg'), 'https://images.igdb.com/a.jpg');
  assert.equal(cleanImageUrl('javascript:alert(1)'), null);
  assert.equal(cleanImageUrl('http://example.com/a.jpg'), null);
  assert.equal(cleanImageUrl('data:image/png;base64,AAAA'), null);
});

test('intParam clamps and falls back', () => {
  const opts = { min: 1, max: 100, fallback: 20 };
  assert.equal(intParam('0', opts), 1);
  assert.equal(intParam('5000', opts), 100);
  assert.equal(intParam('abc', opts), 20);
  assert.equal(intParam(undefined, opts), 20);
});

test('escapeLike makes % and _ literal', () => {
  assert.equal(escapeLike('50%_off\\'), '50\\%\\_off\\\\');
});

/* Drive a real router with a db that fails the test if it is touched, to
   prove the checks run before any query. */
function untouchableDb() {
  const fail = () => { throw new Error('database should not be reached'); };
  return new Proxy(fail, { get: fail, apply: fail });
}

async function call(router, method, path, body) {
  const url = new URL('https://api.test/api/user' + path);
  const request = new Request(url, { method, headers: { 'content-type': 'application/json' } });
  const req = createRequest(request, url, body);
  req.url = path;
  const res = createResponse(method);
  router.handle(req, res, (err) => res.status(err ? 500 : 404).json({ error: err ? err.message : 'nf' }));
  const response = await res.done;
  return { status: response.status, body: await response.json() };
}

test('library writes refuse bad scores and statuses before touching the database', async () => {
  const pass = (req, _res, next) => { req.userId = 'u1'; next(); };
  const router = require('../../Backend/library')(untouchableDb(), pass, pass, {});

  let r = await call(router, 'POST', '/games', { game_id: 5, score: 9999 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /1 to 10/);

  r = await call(router, 'POST', '/games', { game_id: 5, status: 'hacked' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'Invalid status value');

  r = await call(router, 'PUT', '/games/5', { score: -3 });
  assert.equal(r.status, 400);

  r = await call(router, 'POST', '/lists', { name: 'x', cover_color: 'red;}body{display:none' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /hex color/);
});

test('moderator activity joins compare target_id as text, never cast it', () => {
  // The old ::uuid / ::bigint casts threw on the first row of the other kind.
  const source = require('fs').readFileSync(require.resolve('../../Backend/moderator.js'), 'utf8');
  assert.doesNotMatch(source, /moderator_activity\.target_id::/);
  assert.match(source, /target_id = target_user\.id::text/);
});
