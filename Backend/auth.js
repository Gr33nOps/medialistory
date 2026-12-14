const { Router } = require('./http/router');
const crypto = require('crypto');
const neonAuth = require('./neonAuth');
const avatars = require('./avatars');
const { clientError } = require('./errors');
const {
  ensureLocalUser,
  findUserByUsername,
  isUsernameTaken,
  allocateUsername
} = require('./localUser');
const {
  attachAuthCookie,
  clearAuthCookieHeader,
  getTokenFromRequest,
  parseCookies
} = require('./sessionCookies');

// Direct OAuth2 (authorization-code) providers. Same-origin: the callback lives on
// our own domain, so the session cookie is first-party (no cross-domain cookie issues).
const OAUTH_PROVIDERS = {
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    clientId: () => process.env.GOOGLE_CLIENT_ID,
    clientSecret: () => process.env.GOOGLE_CLIENT_SECRET,
    extraAuthParams: { access_type: 'online', prompt: 'select_account' },
    async fetchIdentity(accessToken) {
      const r = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      const u = await r.json().catch(() => ({}));
      if (!r.ok || !u.email || u.email_verified === false) return null;
      return { sub: String(u.sub), email: u.email, name: u.name || null, image: u.picture || null };
    }
  },
  github: {
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
    clientId: () => process.env.GITHUB_CLIENT_ID,
    clientSecret: () => process.env.GITHUB_CLIENT_SECRET,
    extraAuthParams: {},
    async fetchIdentity(accessToken) {
      const headers = { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'MediaListory', Accept: 'application/vnd.github+json' };
      const ur = await fetch('https://api.github.com/user', { headers });
      const u = await ur.json().catch(() => ({}));
      if (!ur.ok || !u.id) return null;
      let email = u.email;
      if (!email) {
        const er = await fetch('https://api.github.com/user/emails', { headers });
        const emails = await er.json().catch(() => []);
        const primary = Array.isArray(emails)
          ? (emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified))
          : null;
        email = primary && primary.email;
      }
      if (!email) return null;
      return { sub: String(u.id), email, name: u.name || u.login || null, image: u.avatar_url || null };
    }
  }
};

// ── Account linking ──────────────────────────────────────────────────────────
// A social sign-in only ever opens the account that was created with that same
// provider identity (users.auth_id = '<provider>:<id>'). It never attaches to an
// existing account just because the email matches: email/password sign-up does
// not verify the address, so anyone could register a password account under
// someone else's email and wait for them to arrive through Google or GitHub.
// Linking on email would hand the victim's sign-in to an account the attacker
// still holds the password for. When the email is already taken, the person is
// told which sign-in method that account uses instead.
//
// The only way to attach Google or GitHub to an existing account is the
// explicit link flow below, started by a signed-in user from settings:
//   1. POST /oauth/:provider/link (session required) mints a single-use,
//      two-minute link ticket bound to the session's user id and token version.
//   2. The browser navigates to GET /oauth/:provider/link?ticket=..., which
//      redeems the ticket and stores the link intent in the mgl_oauth state
//      cookie, HMAC-signed with the server's JWT secret.
//   3. The callback checks the signature and re-checks the account (still
//      exists, not banned, same token version). It does not link yet: it parks
//      the identity under a single-use, two-minute confirmation code and sends
//      the browser to settings.
//   4. Settings asks "Connect Google to @username?" and, on yes, posts the code
//      to POST /oauth/link/confirm with the session. Only there is
//      users.auth_id written, and only if the session is the same user (and
//      token version) that started the link, and no other account already
//      holds the identity.
// Step 4 is what stops a planted link: someone could start a link on their own
// account and get another person to open its URL and sign in with Google. That
// person's session is not the one the link was started from, so the code is
// refused and nothing is connected.
// users.auth_id holds one identity, so linking replaces whatever was there.
// Password sign-in never reads auth_id (it finds the row by users.id, which is
// the Neon Auth id), so a password account keeps its password. An account that
// was created through one provider and links the other moves to that provider.
const PROVIDER_LABELS = { google: 'Google', github: 'GitHub' };
const LINK_TICKET_KIND = 'oauth-link';
const LINK_PENDING_KIND = 'oauth-link-pending';

function providerOfAuthId(authId) {
  const prefix = String(authId || '').split(':')[0];
  return PROVIDER_LABELS[prefix] && String(authId).includes(':') ? prefix : null;
}

function signInMethodFor(user) {
  const prefix = String((user && user.auth_id) || '').split(':')[0];
  return PROVIDER_LABELS[prefix] ? `Sign in with ${PROVIDER_LABELS[prefix]}` : 'Sign in with your email and password';
}

function emailInUseMessage(user) {
  return `An account with this email already exists. ${signInMethodFor(user)} instead.`;
}

// ── One-time OAuth hand-off codes ────────────────────────────────────────────
// The callback sets an httpOnly session cookie, but when the frontend is on a
// different origin (Vercel) than this API, SameSite=Lax stops that cookie from
// being sent on the frontend's fetches. So the callback also mints a
// short-lived, single-use code; the frontend exchanges it for the JWT (which it
// stores in localStorage, exactly like email/password login).
//
// A store is { create(entry) -> code, consume(code) -> entry | null }, both
// async. The same store also holds the account-link tickets
// ({ kind: 'oauth-link', ... }); each redeeming route only accepts its own
// kind. This one keeps codes in memory, which is right for a single Node
// process. The Worker passes a Durable Object-backed store instead, because the
// callback and the exchange can land on different isolates.
const OAUTH_CODE_TTL_MS = 2 * 60 * 1000;

function createMemoryOauthCodeStore() {
  const codes = new Map(); // code -> { token, user, expiresAt }
  function prune() {
    const now = Date.now();
    for (const [code, entry] of codes) {
      if (!entry || entry.expiresAt <= now) codes.delete(code);
    }
  }
  return {
    async create(entry) {
      prune();
      const code = crypto.randomBytes(32).toString('hex');
      codes.set(code, { ...entry, expiresAt: Date.now() + OAUTH_CODE_TTL_MS });
      return code;
    },
    async consume(code) {
      prune();
      const key = String(code || '');
      const entry = codes.get(key);
      if (!entry) return null;
      codes.delete(key); // single use
      if (entry.expiresAt <= Date.now()) return null;
      const { expiresAt: _expiresAt, ...value } = entry;
      return value;
    }
  };
}

module.exports = (db, jwt, JWT_SECRET, verifyToken, checkBanned, options = {}) => {
  const router = Router();
  const oauthCodes = options.oauthCodes || createMemoryOauthCodeStore();

  function sendAuthSession(res, token, user, extra = {}) {
    attachAuthCookie(res, token, !!extra.rememberMe);
    res.json({ token, user, ...extra });
  }

  // Build the client user shape from the local users row (+ optional identity).
  function formatUser(dbUser, identity = null, req = null) {
    const id = (dbUser && dbUser.id) || (identity && identity.id) || null;
    const email = (dbUser && dbUser.email) || (identity && identity.email) || '';
    return {
      id,
      email,
      username:     (dbUser && dbUser.username) || (email ? email.split('@')[0] : ''),
      display_name: (dbUser && dbUser.display_name) || (identity && identity.name) || (dbUser && dbUser.username) || '',
      // An uploaded picture is served from its own cacheable URL rather than
      // inlined here; this call runs on every page load. See avatars.js.
      avatar_url:   avatars.fromValue(req, id, (dbUser && dbUser.avatar_url) || (identity && identity.image) || null, dbUser && dbUser.updated_at),
      is_admin:     (dbUser && dbUser.is_admin) || false,
      is_moderator: (dbUser && dbUser.is_moderator) || false,
      is_banned:    (dbUser && dbUser.is_banned) || false,
      ban_reason:   (dbUser && dbUser.ban_reason) || null,
    };
  }

  function isUniqueViolation(err) {
    return err && (err.code === '23505' || /unique|duplicate/i.test(err.message || ''));
  }

  async function issueJwt(userId, rememberMe = false) {
    let tv = 0;
    try {
      const row = await db('users').where({ id: userId }).first('token_version');
      tv = Number(row?.token_version || 0);
    } catch (_) {}
    const expiresIn = rememberMe ? '30d' : '7d';
    return await jwt.sign({ userId, tv }, JWT_SECRET, { expiresIn });
  }

  function enabledProviders() {
    return Object.keys(OAUTH_PROVIDERS).filter((p) => OAUTH_PROVIDERS[p].clientId() && OAUTH_PROVIDERS[p].clientSecret());
  }

  // Where to send the browser once auth finishes - the app front end. On the
  // split deploy this is the Vercel site (FRONTEND_URL); locally / on a server
  // service self-serving the app it falls back to the request host.
  function publicOrigin(req) {
    let url = String(process.env.FRONTEND_URL || '').trim().replace(/\/$/, '');
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (!url) url = `${req.protocol}://${req.get('host')}`;
    return url;
  }
  // Where the OAuth provider redirects back to - this must be THIS backend
  // (BACKEND_URL) and must exactly match the redirect URI registered with Google /
  // GitHub. It is resolved independently of FRONTEND_URL so moving the frontend
  // to Vercel doesn't change (or require re-registering) the callback URL.
  function backendOrigin(req) {
    let url = String(process.env.BACKEND_URL || '').trim().replace(/\/$/, '');
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (!url) url = `${req.protocol}://${req.get('host')}`;
    return url;
  }
  function oauthCallbackUrl(req, provider) {
    return `${backendOrigin(req)}/api/auth/oauth/${provider}/callback`;
  }

  /** Which social providers the browser should offer (those actually configured). */
  router.get('/public-config', (req, res) => {
    res.json({ providers: enabledProviders() });
  });

  function configuredProvider(name) {
    const provider = String(name || '').toLowerCase();
    const P = Object.prototype.hasOwnProperty.call(OAUTH_PROVIDERS, provider) ? OAUTH_PROVIDERS[provider] : null;
    return P && P.clientId() && P.clientSecret() ? { provider, P } : null;
  }

  // Set the mgl_oauth state cookie and send the browser to the provider.
  // `extra` is merged into the cookie (the signed link intent, for linking).
  function redirectToProvider(req, res, provider, P, extra = {}) {
    const state = crypto.randomBytes(20).toString('hex');
    const remember = req.query.remember === '0' ? '0' : '1';
    const fields = typeof extra === 'function' ? extra(state) : extra;
    const payload = encodeURIComponent(JSON.stringify({ state, provider, remember, ...fields }));
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    // nosemgrep: javascript.express.session-fixation.session-fixation -- value is a server-generated CSRF state (crypto.randomBytes), never user input
    res.setHeader('Set-Cookie', `mgl_oauth=${payload}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);

    const params = new URLSearchParams({
      client_id: P.clientId(),
      redirect_uri: oauthCallbackUrl(req, provider),
      response_type: 'code',
      scope: P.scope,
      state
    });
    Object.entries(P.extraAuthParams || {}).forEach(([k, v]) => params.set(k, v));
    // nosemgrep: javascript.express.web.tainted-redirect-express.tainted-redirect-express -- P.authorizeUrl is a hardcoded provider endpoint; provider is validated against the OAUTH_PROVIDERS allowlist
    res.redirect(`${P.authorizeUrl}?${params.toString()}`);
  }

  // ── Link intent signature ──────────────────────────────────────────────────
  // The intent in the state cookie names the account to link, so it is signed:
  // a cookie edited to carry someone else's user id fails verification.
  function linkIntentSignature(state, provider, uid, tv) {
    return crypto.createHmac('sha256', String(JWT_SECRET))
      .update(['mgl-oauth-link', state, provider, uid, tv].join('|'))
      .digest('hex');
  }
  function verifyLinkIntent(stored, provider) {
    if (!stored || stored.intent !== 'link' || typeof stored.sig !== 'string') return null;
    if (typeof stored.state !== 'string' || typeof stored.uid !== 'string' || !stored.uid) return null;
    const tv = Number(stored.tv);
    if (!Number.isInteger(tv) || tv < 0) return null;
    const expected = Buffer.from(linkIntentSignature(stored.state, provider, stored.uid, tv), 'hex');
    const given = Buffer.from(stored.sig, 'hex');
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    return { uid: stored.uid, tv };
  }

  // ---- Direct OAuth2 (same-origin) --------------------------------------------
  // Step 1: redirect the browser to the provider with a CSRF state bound to a cookie.
  router.get('/oauth/:provider/start', (req, res) => {
    const found = configuredProvider(req.params.provider);
    if (!found) return res.status(404).send('This sign-in method is not available.');
    redirectToProvider(req, res, found.provider, found.P);
  });

  // ---- Linking a provider to the signed-in account ----------------------------
  // Which providers are offered and which one (if any) this account signs in with.
  router.get('/linked-accounts', verifyToken, checkBanned, async (req, res) => {
    try {
      const dbUser = await db('users').where({ id: req.userId }).first('auth_id');
      if (!dbUser) return res.status(404).json({ error: 'User not found' });
      res.json({ providers: enabledProviders(), linked: providerOfAuthId(dbUser.auth_id) });
    } catch (error) {
      return clientError(res, 500, 'Could not load connected accounts', error);
    }
  });

  // Link step 1 (fetch, with the session): mint a single-use ticket for this
  // user. The browser can't carry the Bearer token on a top-level navigation,
  // so the ticket is what proves the session to the next step.
  router.post('/oauth/:provider/link', verifyToken, checkBanned, async (req, res) => {
    const found = configuredProvider(req.params.provider);
    if (!found) return res.status(404).json({ error: 'This sign-in method is not available.' });
    try {
      const ticket = await oauthCodes.create({
        kind: LINK_TICKET_KIND,
        provider: found.provider,
        userId: String(req.userId),
        tv: Number(req.tokenVersion || 0)
      });
      res.json({ ticket });
    } catch (error) {
      return clientError(res, 500, 'Could not start connecting your account', error);
    }
  });

  // Link step 2 (top-level navigation): redeem the ticket, store the signed
  // intent in the state cookie, and go to the provider.
  router.get('/oauth/:provider/link', async (req, res) => {
    const frontend = publicOrigin(req);
    const fail = (msg) => res.redirect(`${frontend}/profile.html?link_error=${encodeURIComponent(msg)}`);
    const found = configuredProvider(req.params.provider);
    if (!found) return fail('This sign-in method is not available.');
    try {
      const entry = await oauthCodes.consume(String(req.query.ticket || '')).catch(() => null);
      if (!entry || entry.kind !== LINK_TICKET_KIND || entry.provider !== found.provider || !entry.userId) {
        return fail('This link request has expired. Please try again.');
      }
      const dbUser = await db('users').where({ id: entry.userId }).first();
      if (!dbUser || dbUser.is_banned || Number(dbUser.token_version || 0) !== Number(entry.tv)) {
        return fail('Your session has ended. Please sign in again.');
      }
      const uid = String(entry.userId);
      const tv = Number(entry.tv);
      redirectToProvider(req, res, found.provider, found.P, (state) => ({
        intent: 'link',
        uid,
        tv,
        sig: linkIntentSignature(state, found.provider, uid, tv)
      }));
    } catch (error) {
      console.error('OAuth link start error:', error.message);
      return fail('Could not start connecting your account. Please try again.');
    }
  });

  // Link step 3, run by the callback once the provider identity is known.
  // Nothing is written here; see step 4 in the note at the top of this file.
  async function completeLink(req, res, provider, intent, authId, clearState) {
    const frontend = publicOrigin(req);
    const fail = (msg) => {
      res.setHeader('Set-Cookie', clearState);
      return res.redirect(`${frontend}/profile.html?link_error=${encodeURIComponent(msg)}`);
    };

    const dbUser = await db('users').where({ id: intent.uid }).first();
    if (!dbUser || dbUser.is_banned || Number(dbUser.token_version || 0) !== intent.tv) {
      return fail('Your session has ended. Please sign in again.');
    }
    // Checked again on confirm; asking now saves a pointless confirmation.
    const owner = await db('users').where({ auth_id: authId }).first('id');
    if (owner && String(owner.id) !== intent.uid) return fail(identityTakenMessage(provider));

    const code = await oauthCodes.create({
      kind: LINK_PENDING_KIND,
      provider,
      userId: intent.uid,
      tv: intent.tv,
      authId
    });
    res.setHeader('Set-Cookie', clearState);
    return res.redirect(`${frontend}/profile.html?link_pending=${encodeURIComponent(code)}&provider=${encodeURIComponent(provider)}`);
  }

  function identityTakenMessage(provider) {
    return `This ${PROVIDER_LABELS[provider]} account is already connected to another MediaListory account.`;
  }

  // Link step 4 (fetch, with the session): the person confirmed in settings.
  router.post('/oauth/link/confirm', verifyToken, checkBanned, async (req, res) => {
    const expired = 'This connection request has expired. Please start again from settings.';
    try {
      const code = String(req.body?.code || '').trim();
      if (!code) return res.status(400).json({ error: expired });
      const entry = await oauthCodes.consume(code).catch(() => null);
      if (!entry || entry.kind !== LINK_PENDING_KIND || !PROVIDER_LABELS[entry.provider] ||
          typeof entry.authId !== 'string' || !entry.authId.startsWith(`${entry.provider}:`)) {
        return res.status(400).json({ error: expired });
      }
      // The session confirming must be the one that started the link.
      if (String(entry.userId) !== String(req.userId) || Number(entry.tv) !== Number(req.tokenVersion || 0)) {
        return res.status(403).json({ error: 'This connection request was started from a different account, so nothing was connected.' });
      }

      const owner = await db('users').where({ auth_id: entry.authId }).first('id');
      if (owner && String(owner.id) !== String(req.userId)) {
        return res.status(409).json({ error: identityTakenMessage(entry.provider) });
      }
      if (!owner) {
        try {
          await db('users').where({ id: req.userId }).update({ auth_id: entry.authId, updated_at: db.fn.now() });
        } catch (err) {
          if (isUniqueViolation(err)) return res.status(409).json({ error: identityTakenMessage(entry.provider) });
          throw err;
        }
      }
      return res.json({ linked: entry.provider });
    } catch (error) {
      return clientError(res, 500, 'Could not connect your account', error);
    }
  });

  // Step 2: provider redirects back here (same-origin). Exchange the code, map the
  // user, mint the app JWT, set the httpOnly cookie, and bounce to the app.
  router.get('/oauth/:provider/callback', async (req, res) => {
    const provider = String(req.params.provider || '').toLowerCase();
    const P = OAUTH_PROVIDERS[provider];
    const frontend = publicOrigin(req);
    let stored = {};
    try { stored = JSON.parse(parseCookies(req).mgl_oauth || '{}') || {}; } catch (_) {}
    // A link flow returns to settings rather than the sign-in page.
    const linking = !!(stored && stored.intent);
    const fail = (msg) => res.redirect(linking
      ? `${frontend}/profile.html?link_error=${encodeURIComponent(msg || 'Could not connect your account')}`
      : `${frontend}/auth.html?oauth_error=${encodeURIComponent(msg || 'Sign-in failed')}`);
    try {
      if (!P) return fail('Unknown sign-in provider');
      const { code, state, error } = req.query;
      const clearState = `mgl_oauth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
      if (error) { res.setHeader('Set-Cookie', clearState); return fail('Sign-in was cancelled'); }

      if (!code || !state || state !== stored.state || stored.provider !== provider) {
        res.setHeader('Set-Cookie', clearState);
        return fail('Your sign-in session expired. Please try again.');
      }

      // Any intent other than a correctly signed link is refused outright; it
      // never falls through to an ordinary sign-in.
      let linkIntent = null;
      if (linking) {
        linkIntent = verifyLinkIntent(stored, provider);
        if (!linkIntent) {
          res.setHeader('Set-Cookie', clearState);
          return fail('This link request could not be verified. Please try again from settings.');
        }
      }

      const tokenRes = await fetch(P.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          client_id: P.clientId(),
          client_secret: P.clientSecret(),
          code: String(code),
          redirect_uri: oauthCallbackUrl(req, provider),
          grant_type: 'authorization_code'
        }).toString()
      });
      const tokenData = await tokenRes.json().catch(() => ({}));
      const accessToken = tokenData.access_token;
      if (!accessToken) { res.setHeader('Set-Cookie', clearState); return fail('Could not complete sign-in'); }

      const identity = await P.fetchIdentity(accessToken);
      if (!identity || !identity.email) { res.setHeader('Set-Cookie', clearState); return fail('Could not read a verified email from your account'); }

      // Only the account created with this exact provider identity; see the
      // note on account linking at the top of this file.
      const authId = `${provider}:${identity.sub}`;
      if (linkIntent) return await completeLink(req, res, provider, linkIntent, authId, clearState);

      let dbUser = await db('users').where({ auth_id: authId }).first();
      if (!dbUser) {
        const sameEmail = await db('users').whereRaw('LOWER(email) = LOWER(?)', [identity.email]).first('auth_id');
        if (sameEmail) {
          res.setHeader('Set-Cookie', clearState);
          return fail(emailInUseMessage(sameEmail));
        }
        const username = await allocateUsername(db, identity.name || identity.email.split('@')[0]);
        try {
          const [row] = await db('users').insert({
            auth_id: authId,
            username,
            email: identity.email,
            display_name: String(identity.name || username).slice(0, 100),
            avatar_url: identity.image || null
          }).returning('id');
          dbUser = await db('users').where({ id: row.id ?? row }).first();
        } catch (_) {
          // A second callback for the same identity may have created it first.
          dbUser = await db('users').where({ auth_id: authId }).first();
        }
      }
      if (!dbUser) { res.setHeader('Set-Cookie', clearState); return fail('Could not create your profile'); }
      if (dbUser.is_banned) { res.setHeader('Set-Cookie', clearState); return fail('Your account has been banned'); }

      const rememberMe = stored.remember !== '0';
      const appToken = await issueJwt(dbUser.id, rememberMe);
      const maxAgeSec = rememberMe ? 30 * 24 * 60 * 60 : 7 * 24 * 60 * 60;
      const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
      // Set the cookie (works when the frontend shares this origin) AND mint a
      // one-time code (used when the frontend is cross-origin, e.g. Vercel).
      // nosemgrep: javascript.express.session-fixation.session-fixation -- appToken is a server-signed JWT (jwt.sign), not user-controlled
      res.setHeader('Set-Cookie', [
        clearState,
        `mgl_token=${encodeURIComponent(appToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`
      ]);
      const handoff = await oauthCodes.create({ token: appToken, user: formatUser(dbUser, null, req) });
      return res.redirect(`${frontend}/auth.html?oauth=done&code=${encodeURIComponent(handoff)}`);
    } catch (error) {
      console.error('OAuth callback error:', error.message);
      return fail('Sign-in failed. Please try again.');
    }
  });

  // Exchange a one-time OAuth hand-off code (from the callback redirect) for the
  // app JWT. Used by the cross-origin frontend, where the session cookie set on
  // this origin can't be read. Codes are single-use and short-lived.
  router.post('/oauth/exchange', async (req, res) => {
    const code = String(req.body?.code || '').trim();
    if (!code) return res.status(400).json({ error: 'code is required' });
    const entry = await oauthCodes.consume(code).catch((error) => {
      console.error('OAuth code lookup failed:', error.message);
      return null;
    });
    // A link ticket lives in the same store but is never a sign-in.
    if (!entry || entry.kind || !entry.token) return res.status(400).json({ error: 'This sign-in link has expired. Please try again.' });
    return res.json({ token: entry.token, user: entry.user });
  });

  /**
   * Finish social (Google) OAuth. The browser exchanges its Neon Auth session for a
   * JWT (GET {authBaseUrl}/token) and posts it here. Body: { token, rememberMe? }.
   */
  router.post('/oauth/complete', async (req, res) => {
    try {
      const token = String(req.body?.token || req.body?.access_token || '').trim();
      const rememberMe = !!req.body?.rememberMe;
      if (!token) return res.status(400).json({ error: 'token is required' });

      let identity;
      try {
        identity = await neonAuth.verifyJwt(token);
      } catch (_) {
        return res.status(401).json({ error: 'Invalid or expired sign-in token' });
      }

      const existing = await db('users').where({ id: identity.id }).first();
      const isNewUser = !existing;

      const preferred = identity.name || (identity.email || '').split('@')[0] || 'player';
      const username = isNewUser
        ? await allocateUsername(db, preferred, identity.id)
        : (existing.username || await allocateUsername(db, preferred, identity.id));

      let dbUser;
      try {
        dbUser = await ensureLocalUser(db, identity, {
          username,
          display_name: (identity.name || preferred).toString().slice(0, 100),
          avatar_url: identity.image || null
        });
      } catch (err) {
        console.warn('ensureLocalUser on oauth:', err.message);
        dbUser = await db('users').where({ id: identity.id }).first();
      }
      if (!dbUser) return res.status(500).json({ error: 'Could not create local user profile' });
      if (dbUser.is_banned) {
        return res.status(403).json({ error: 'Your account has been banned.', reason: dbUser.ban_reason || null });
      }

      const appToken = await issueJwt(dbUser.id, rememberMe);
      sendAuthSession(res, appToken, formatUser(dbUser, identity, req), {
        rememberMe,
        needsUsername: false,
        suggestedUsername: dbUser.username
      });
    } catch (error) {
      return clientError(res, 500, 'OAuth login failed', error);
    }
  });

  /** Claim / change username. */
  router.put('/username', verifyToken, checkBanned, async (req, res) => {
    try {
      const clean = String(req.body?.username || '').trim();
      if (!/^[a-zA-Z0-9_]{3,50}$/.test(clean)) {
        return res.status(400).json({ error: 'Username must be 3-50 characters (letters, numbers, underscores).' });
      }
      if (await isUsernameTaken(db, clean, req.userId)) {
        return res.status(400).json({ error: 'Username already taken' });
      }
      await db('users').where({ id: req.userId }).update({ username: clean, updated_at: db.fn.now() });
      const dbUser = await db('users').where({ id: req.userId }).first();
      res.json({ message: 'Username saved', user: formatUser(dbUser, null, req) });
    } catch (error) {
      return clientError(res, 500, 'Could not save username', error);
    }
  });

  router.post('/register', async (req, res) => {
    try {
      const { username, email, display_name, password } = req.body || {};
      if (typeof username !== 'string' || typeof email !== 'string' || typeof password !== 'string' ||
          !username || !email || !password) {
        return res.status(400).json({ error: 'Username, email, and password are required' });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }
      const cleanUsername = username.trim();
      // The same rule PUT /username enforces, so a name chosen at sign-up can
      // always be saved again later.
      if (!/^[a-zA-Z0-9_]{3,50}$/.test(cleanUsername)) {
        return res.status(400).json({ error: 'Username must be 3-50 characters (letters, numbers, underscores).' });
      }
      const cleanDisplayName = typeof display_name === 'string' && display_name.trim()
        ? display_name.trim().slice(0, 100)
        : cleanUsername;
      if (await isUsernameTaken(db, cleanUsername)) {
        return res.status(400).json({ error: 'Username already taken' });
      }
      // Neon Auth only knows its own password accounts. Accounts created through
      // Google or GitHub live only here, so check the email against them too.
      const emailOwner = await db('users').whereRaw('LOWER(email) = LOWER(?)', [email.trim()]).first('auth_id');
      if (emailOwner) {
        return res.status(400).json({ error: emailInUseMessage(emailOwner) });
      }

      let identity;
      try {
        const result = await neonAuth.signUpEmail({
          name: cleanDisplayName,
          email: email.trim(),
          password
        });
        identity = result.user;
      } catch (err) {
        if (err.code === 'USER_ALREADY_EXISTS' || /already/i.test(err.message || '')) {
          return res.status(400).json({ error: 'An account with this email already exists. Please log in.' });
        }
        return clientError(res, err.status || 400, 'Registration failed', err);
      }

      let dbUser;
      try {
        dbUser = await ensureLocalUser(db, identity, {
          username: cleanUsername,
          display_name: cleanDisplayName
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          return res.status(400).json({ error: 'Username already taken' });
        }
        console.warn('ensureLocalUser on register:', err.message);
        dbUser = await db('users').where({ id: identity.id }).first();
      }
      if (!dbUser) return res.status(500).json({ error: 'Could not create user profile' });

      // Neon Auth is configured with verification not required, so sign the user in immediately.
      const appToken = await issueJwt(dbUser.id, false);
      sendAuthSession(res, appToken, formatUser(dbUser, identity, req), {
        success: true,
        message: 'Account created!'
      });
    } catch (error) {
      console.error('Registration error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  // Email verification is not required with the current Neon Auth configuration.
  router.post('/verify-email', (req, res) => {
    res.json({ success: true, message: 'Your email is ready to use. You can log in.' });
  });
  router.post('/resend-verification', (req, res) => {
    res.json({ success: true, message: 'No verification needed - you can log in.' });
  });

  router.get('/check-username/:username', async (req, res) => {
    try {
      const exists = await isUsernameTaken(db, req.params.username);
      res.json({ exists });
    } catch (error) {
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.post('/login', async (req, res) => {
    try {
      const { password, rememberMe } = req.body || {};
      const emailOrUsername = typeof req.body?.emailOrUsername === 'string' ? req.body.emailOrUsername.trim() : '';
      if (!emailOrUsername || typeof password !== 'string' || !password) {
        return res.status(400).json({ error: 'Email/username and password are required' });
      }

      let email = emailOrUsername;
      if (!emailOrUsername.includes('@')) {
        const match = await findUserByUsername(db, emailOrUsername);
        if (!match?.email) return res.status(401).json({ error: 'Invalid credentials' });
        email = match.email;
      }

      let identity;
      try {
        const result = await neonAuth.signInEmail({ email, password });
        identity = result.user;
      } catch (err) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      let dbUser;
      try {
        dbUser = await ensureLocalUser(db, identity);
      } catch (err) {
        console.warn('ensureLocalUser on login:', err.message);
        dbUser = await db('users').where({ id: identity.id }).first();
      }
      // Every other route needs the local row, so a session without one would
      // only fail later with a less useful message.
      if (!dbUser) return res.status(500).json({ error: 'Could not load your profile. Please try again.' });
      if (dbUser.is_banned) {
        return res.status(403).json({ error: 'Your account has been banned.', reason: dbUser.ban_reason || null });
      }

      const appToken = await issueJwt(dbUser.id, !!rememberMe);
      sendAuthSession(res, appToken, formatUser(dbUser, identity, req), { rememberMe: !!rememberMe });
    } catch (error) {
      return clientError(res, 500, 'Login failed', error);
    }
  });

  /** Restore / slide a session from the app's own JWT (Bearer or cookie). */
  router.get('/session', async (req, res) => {
    try {
      const existing = getTokenFromRequest(req);
      if (!existing) return res.status(401).json({ error: 'Unauthorized' });

      let payload;
      try {
        payload = await jwt.verify(existing, JWT_SECRET);
      } catch (_) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      const userId = payload.userId || payload.id;
      if (!userId) return res.status(401).json({ error: 'Unauthorized' });

      const dbUser = await db('users').where({ id: userId }).first();
      if (!dbUser) return res.status(401).json({ error: 'Unauthorized' });
      if (dbUser.is_banned) {
        return res.status(403).json({ error: 'Your account has been banned.', reason: dbUser.ban_reason || null });
      }
      if (payload.tv != null && Number(payload.tv) !== Number(dbUser.token_version || 0)) {
        return res.status(401).json({ error: 'Session expired. Please sign in again.' });
      }

      // Keep the lifetime the user chose at sign-in: refreshing a 7-day session
      // must not quietly turn it into a 30-day "remember me" one.
      const rememberMe = Number(payload.exp) - Number(payload.iat) > 7 * 24 * 60 * 60;
      const token = await issueJwt(userId, rememberMe);
      sendAuthSession(res, token, formatUser(dbUser, null, req), { rememberMe });
    } catch (error) {
      return clientError(res, 500, 'Session restore failed', error);
    }
  });

  router.get('/verify', verifyToken, async (req, res) => {
    try {
      const dbUser = await db('users').where({ id: req.userId }).first();
      if (!dbUser) return res.status(404).json({ error: 'User not found' });
      if (dbUser.is_banned) return res.status(403).json({ error: 'Your account has been banned.' });
      res.json({ valid: true, user: formatUser(dbUser, null, req) });
    } catch (error) {
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.get('/me', verifyToken, async (req, res) => {
    try {
      const dbUser = await db('users').where({ id: req.userId }).first();
      if (!dbUser) return res.status(404).json({ error: 'User not found' });
      res.json({ user: formatUser(dbUser, null, req) });
    } catch (error) {
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.post('/forgot-password', async (req, res) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      if (!email) return res.status(400).json({ error: 'Email is required' });

      let frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');
      if (frontendUrl && !/^https?:\/\//i.test(frontendUrl)) frontendUrl = `https://${frontendUrl}`;

      await neonAuth.requestPasswordReset({ email, redirectTo: `${frontendUrl}/auth.html?type=recovery` });
      res.json({ success: true, message: 'If a matching account exists, a reset link has been sent.' });
    } catch (error) {
      console.error('Forgot password error:', error);
      res.json({ success: true, message: 'If a matching account exists, a reset link has been sent.' });
    }
  });

  router.post('/reset-password', async (req, res) => {
    try {
      const { code, token, password } = req.body || {};
      const resetToken = typeof token === 'string' && token ? token : (typeof code === 'string' ? code : '');
      if (!resetToken || typeof password !== 'string' || !password) {
        return res.status(400).json({ error: 'Reset token and new password are required' });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }
      try {
        await neonAuth.resetPassword({ token: resetToken, newPassword: password });
      } catch (_) {
        return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });
      }
      res.json({ success: true, message: 'Password reset successfully!' });
    } catch (error) {
      return clientError(res, 500, 'Password reset failed', error);
    }
  });

  router.post('/logout', async (req, res) => {
    clearAuthCookieHeader(res);
    res.json({ success: true, message: 'Logged out successfully' });
  });

  return router;
};

module.exports.OAUTH_CODE_TTL_MS = OAUTH_CODE_TTL_MS;
module.exports.emailInUseMessage = emailInUseMessage;
