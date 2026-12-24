/** Shared frontend helpers: escaping, auth token, API, a11y modals/cards */
(function (global) {
  // ── Site config ────────────────────────────────────────────────────
  // To enable Google Analytics 4, put your measurement ID here (e.g. 'G-ABC123').
  // Leave empty to disable analytics entirely. Honors Do Not Track.
  global.MGL_GA_ID = global.MGL_GA_ID || '';
  // Sentry error tracking. This is the frontend DSN, which is public by design
  // (it ships to every browser). Set to '' to disable.
  global.MGL_SENTRY_DSN = global.MGL_SENTRY_DSN ||
    'https://a031d4f07ac27ac8fd0107e89d564f9a@o4511927699439616.ingest.de.sentry.io/4512013714128976';
  // The frontend is hosted on Vercel and talks to the API on Cloudflare Workers
  // cross-origin. Resolution order:
  //   1. window.MGL_API_BASE, if you set it explicitly (escape hatch).
  //   2. localhost → same-origin `/api` (`npm run dev:worker` serves both).
  //   3. anything else (Vercel domain, custom domain) → the Worker.
  var API_ORIGIN = 'https://medialistory-api.gr33nops.workers.dev';
  function resolveApiBase() {
    if (typeof global.MGL_API_BASE === 'string' && global.MGL_API_BASE) {
      return global.MGL_API_BASE.replace(/\/$/, '');
    }
    var host = (location.hostname || '').toLowerCase();
    var isLocal = host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]';
    if (isLocal) return '/api';
    return API_ORIGIN + '/api';
  }
  var API_BASE = resolveApiBase();
  var modalState = null;

  // ── Analytics (opt-in) ─────────────────────────────────────────────
  // No-op until a Google Analytics 4 measurement ID is provided, either via
  // `window.MGL_GA_ID = 'G-XXXXXXXXXX'` before this script, or a
  // <meta name="ga-id" content="G-XXXXXXXXXX"> tag. Honors Do Not Track.
  function initAnalytics() {
    var id = global.MGL_GA_ID;
    if (!id) {
      var m = document.querySelector('meta[name="ga-id"]');
      if (m) id = m.getAttribute('content');
    }
    if (!id || !/^G-[A-Z0-9]+$/i.test(id)) return; // not configured
    if (navigator.doNotTrack === '1' || global.doNotTrack === '1') return;
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
    document.head.appendChild(s);
    global.dataLayer = global.dataLayer || [];
    function gtag() { global.dataLayer.push(arguments); }
    global.gtag = gtag;
    gtag('js', new Date());
    gtag('config', id, { anonymize_ip: true });
  }

  // ── Theme (dark default, opt-in light) ────────────────────────────────
  // The saved theme is applied to <html data-theme> by a tiny inline script in
  // each page's <head> (before paint, so no flash). These helpers drive the
  // nav toggle and keep localStorage in sync.
  var SUN_SVG = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON_SVG = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

  function currentTheme() {
    try { return localStorage.getItem('theme') === 'light' ? 'light' : 'dark'; }
    catch (e) { return 'dark'; }
  }
  function paintThemeBtn(btn, theme) {
    // Show the icon for the mode you'd switch TO.
    btn.innerHTML = theme === 'light' ? MOON_SVG : SUN_SVG;
    btn.setAttribute('title', theme === 'light' ? 'Switch to dark' : 'Switch to light');
  }
  function applyTheme(theme) {
    var root = document.documentElement;
    if (theme === 'light') root.setAttribute('data-theme', 'light');
    else root.removeAttribute('data-theme');
    try { localStorage.setItem('theme', theme); } catch (e) {}
    var btn = document.getElementById('navThemeBtn');
    if (btn) paintThemeBtn(btn, theme);
  }

  // ── Sentry error tracking (opt-in) ─────────────────────────────────────
  // No-op until a DSN is configured (global.MGL_SENTRY_DSN or a
  // <meta name="sentry-dsn">). Uses Sentry's Loader Script so we never pin an
  // SDK version, buffers errors from the moment it loads, and scrubs anything
  // sensitive before an event leaves the browser.
  function initSentry() {
    var dsn = global.MGL_SENTRY_DSN;
    if (!dsn) {
      var m = document.querySelector('meta[name="sentry-dsn"]');
      if (m) dsn = m.getAttribute('content');
    }
    if (!dsn || !/^https:\/\/[^@\s]+@[^/\s]+\/\d+/.test(dsn)) return; // not configured / malformed
    var publicKey, ingestHost;
    try {
      publicKey = dsn.split('//')[1].split('@')[0];
      ingestHost = dsn.split('@')[1].split('/')[0];
    } catch (_) { return; }
    if (!publicKey) return;

    // Region-aware loader host (e.g. an ...ingest.de.sentry.io DSN loads from
    // js-de.sentry-cdn.com, not the US default).
    var regionMatch = /\.ingest\.([a-z0-9-]+)\.sentry\.io$/i.exec(ingestHost || '');
    var region = regionMatch ? regionMatch[1] : '';
    var cdnHost = (region && region !== 'us') ? ('js-' + region + '.sentry-cdn.com') : 'js.sentry-cdn.com';

    var isLocal = /^(localhost$|127\.|0\.0\.0\.0$|\[?::1)/.test(location.hostname);

    // Configure BEFORE the SDK loads; the loader calls sentryOnLoad instead of
    // auto-init, so this init is the single source of truth.
    global.sentryOnLoad = function () {
      var S = global.Sentry;
      if (!S || typeof S.init !== 'function') return;
      var user = (typeof getStoredUser === 'function') ? getStoredUser() : null;
      // No Session Replay: even in error-only mode it records every DOM change
      // for the whole visit, which costs main-thread time on every page.
      var integrations = [];
      try { if (S.browserTracingIntegration) integrations.push(S.browserTracingIntegration()); } catch (_) {}
      S.init({
        dsn: dsn,
        environment: isLocal ? 'development' : 'production',
        release: 'medialistory@' + (document.documentElement.getAttribute('data-build') || 'web'),
        sendDefaultPii: false,
        integrations: integrations,
        tracesSampleRate: isLocal ? 0 : 0.1,
        tracePropagationTargets: [location.origin, /\/api\//],
        // Must be explicit 0: the loader otherwise fills in the project's
        // dashboard defaults and turns replay recording back on.
        replaysSessionSampleRate: 0,
        replaysOnErrorSampleRate: 0,
        // Benign / expected noise we never want to page on.
        ignoreErrors: [
          'ResizeObserver loop', 'Non-Error promise rejection captured',
          'AbortError', 'The operation was aborted', 'The user aborted a request',
          'Load failed', 'NetworkError when attempting to fetch resource',
          'Failed to fetch'
        ],
        denyUrls: [/googletagmanager\.com/i, /google-analytics\.com/i, /translate\.goog/i, /extensions?\//i, /^chrome-extension:\/\//i],
        beforeSend: function (event, hint) {
          try {
            var err = hint && hint.originalException;
            var msg = (err && err.message) || event.message || '';
            // Guest-mode 401s and auth-check failures are expected, not bugs.
            if (/\b401\b|Unauthorized/i.test(msg)) return null;
            // Never let a session token or email leave the browser.
            if (event.request && event.request.headers) {
              delete event.request.headers.Authorization;
              delete event.request.headers.authorization;
              delete event.request.headers.Cookie;
            }
            var serialized = JSON.stringify(event);
            if (/authToken|Bearer\s|mgl_token/.test(serialized)) return null;
          } catch (_) {}
          return event;
        }
      });
      var pageTag = (document.body && document.body.getAttribute('data-page')) || location.pathname;
      S.setTag('page', pageTag);
      if (user && user.id) S.setUser({ id: String(user.id) }); // id only - no email/PII
      // Report anything that went wrong before the SDK arrived.
      global.removeEventListener('error', queueEarly);
      global.removeEventListener('unhandledrejection', queueEarly);
      early.splice(0).forEach(function (e) {
        try {
          var err = e.type === 'unhandledrejection' ? e.reason : (e.error || e.message);
          if (err instanceof Error) S.captureException(err);
          else if (err) S.captureMessage(String(err), 'error');
        } catch (_) {}
      });
    };

    // Errors from page start are kept here until the SDK loads.
    var early = [];
    function queueEarly(e) { if (early.length < 20) early.push(e); }
    global.addEventListener('error', queueEarly);
    global.addEventListener('unhandledrejection', queueEarly);

    // The SDK is ~100 KB and the project's loader settings make it download
    // at once, so the loader itself is only added after the page has loaded
    // and the browser is idle: it never competes with the page's own scripts,
    // data and images. Errors before then are queued above.
    function inject() {
      var s = document.createElement('script');
      s.async = true;
      s.crossOrigin = 'anonymous';
      s.src = 'https://' + cdnHost + '/' + encodeURIComponent(publicKey) + '.min.js';
      document.head.appendChild(s);
    }
    function whenIdle() {
      if ('requestIdleCallback' in global) global.requestIdleCallback(inject, { timeout: 4000 });
      else setTimeout(inject, 1500);
    }
    if (document.readyState === 'complete') whenIdle();
    else global.addEventListener('load', whenIdle, { once: true });
  }

  function apiIsCrossOrigin() {
    if (!API_BASE || API_BASE.charAt(0) === '/') return false;
    try {
      return new URL(API_BASE, location.href).origin !== location.origin;
    } catch (_) {
      return false;
    }
  }

  var pendingApiCalls = 0;      // in-flight apiFetch requests, drives the top bar
  var apiResponseCache = new Map();

  function esc(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getToken() {
    return localStorage.getItem('authToken') || '';
  }

  /**
   * Restore session from Bearer JWT and/or httpOnly cookie.
   * Always send Authorization when localStorage has a token: the API is on
   * another site, so its SameSite=Lax cookie is not sent with these requests,
   * and a cookie-only restore would wipe valid sessions on every nav click.
   */
  async function ensureSession() {
    var had = getToken();
    // A full page navigation creates a new JS context, but it should not force a
    // second auth request seconds after the previous page already verified the
    // same token. API routes still validate every request server-side; this is
    // only a short client-side shortcut for the duplicate bootstrap check.
    try {
      var verifiedAt = Number(localStorage.getItem('mgl:sessionVerifiedAt') || 0);
      var storedUser = getStoredUser();
      if (had && storedUser && verifiedAt && Date.now() - verifiedAt < 60 * 1000) {
        return { token: had, user: storedUser };
      }
    } catch (_) {}
    try {
      var headers = {};
      if (had) headers.Authorization = 'Bearer ' + had;
      var res = await fetch(API_BASE + '/auth/session', {
        credentials: apiIsCrossOrigin() ? 'include' : 'same-origin',
        cache: 'no-store',
        headers: headers
      });
      if (res.ok) {
        var data = await res.json();
        if (data.token) localStorage.setItem('authToken', data.token);
        if (data.user) localStorage.setItem('currentUser', JSON.stringify(data.user));
        localStorage.setItem('lastActivity', Date.now().toString());
        localStorage.setItem('mgl:sessionVerifiedAt', Date.now().toString());
        return data;
      }
      // Only clear when the server rejected credentials we actually sent.
      // Keep localStorage on network/5xx so a flaky API does not log users out.
      if ((res.status === 401 || res.status === 403) && had) {
        clearSession();
        return null;
      }
      return had ? { token: had, user: getStoredUser() } : null;
    } catch (_) {
      return had ? { token: had, user: getStoredUser() } : null;
    }
  }

  function getStoredUser() {
    try {
      return JSON.parse(localStorage.getItem('currentUser') || 'null');
    } catch (_) {
      return null;
    }
  }

  /** Shared level curve for profile + userProfile. */
  function calculateLevel(gamesPlayed) {
    var played = Number(gamesPlayed) || 0;
    if (played <= 0) return 1;
    var level = 1;
    var gamesForNextLevel = 5;
    var totalGamesNeeded = 0;
    var increment = 5;
    while (totalGamesNeeded + gamesForNextLevel <= played) {
      totalGamesNeeded += gamesForNextLevel;
      level++;
      gamesForNextLevel += Math.floor(increment);
      increment += 0.5;
    }
    return level;
  }

  function authHeaders(extra) {
    var headers = Object.assign({}, extra || {});
    var token = getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    return headers;
  }

  function apiFetch(path, options) {
    var supplied = options || {};
    var cacheMs = Math.max(0, Number(supplied.mglCacheMs) || 0);
    var opts = Object.assign({}, supplied);
    delete opts.mglCacheMs;
    opts.headers = authHeaders(opts.headers || {});
    // Cross-origin API (the Worker) needs include; same-origin keeps cookies simple.
    opts.credentials = opts.credentials || (apiIsCrossOrigin() ? 'include' : 'same-origin');
    opts.cache = opts.cache || 'no-store';
    var method = String(opts.method || 'GET').toUpperCase();
    var cacheKey = cacheMs ? [method, path, typeof opts.body === 'string' ? opts.body : ''].join('|') : '';
    if (cacheKey) {
      var cached = apiResponseCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return Promise.resolve(cached.response.clone());
      }
      if (cached) apiResponseCache.delete(cacheKey);
    }
    pendingApiCalls++;
    // Every data call drives the top bar, so there is always a visible sign
    // that something is loading, not only on full page navigations.
    if (pendingApiCalls === 1) startTopProgress();
    var settled = false;
    function fin() {
      if (settled) return;
      settled = true;
      pendingApiCalls = Math.max(0, pendingApiCalls - 1);
      if (pendingApiCalls === 0) {
        finishTopProgress();
      }
    }
    return fetch(API_BASE + path, opts).then(function (res) {
      if (cacheKey && res && res.ok && typeof res.clone === 'function') {
        apiResponseCache.set(cacheKey, { response: res.clone(), expiresAt: Date.now() + cacheMs });
      }
      fin();
      return res;
    }, function (err) {
      fin();
      throw err;
    });
  }

  function clearSession() {
    localStorage.removeItem('authToken');
    localStorage.removeItem('currentUser');
    localStorage.removeItem('refreshToken');
    localStorage.removeItem('lastActivity');
    localStorage.removeItem('mgl:sessionVerifiedAt');
  }

  function getDensity() {
    return localStorage.getItem('uiDensity') === 'compact' ? 'compact' : 'comfortable';
  }

  function applyDensity(density) {
    var mode = density === 'compact' ? 'compact' : 'comfortable';
    localStorage.setItem('uiDensity', mode);
    document.documentElement.setAttribute('data-density', mode);
    return mode;
  }

  function initDensity() {
    applyDensity(getDensity());
  }

  function notify(message, type) {
    if (typeof toast === 'function') toast(message, type || 'info');
    else if (typeof global.toast === 'function') global.toast(message, type || 'info');
    else window.alert(message);
  }

  function ensureConfirmModal() {
    if (document.getElementById('mglConfirmModal')) return;
    var wrap = document.createElement('div');
    wrap.id = 'mglConfirmModal';
    wrap.className = 'modal mgl-confirm-modal';
    wrap.hidden = true;
    wrap.innerHTML =
      '<div class="modal-content mgl-confirm-dialog" role="document">' +
        '<h3 id="mglConfirmTitle">Confirm</h3>' +
        '<p id="mglConfirmMessage" class="mgl-confirm-message"></p>' +
        '<div class="modal-actions mgl-confirm-actions">' +
          '<button type="button" class="btn btn-secondary" id="mglConfirmCancel">Cancel</button>' +
          '<button type="button" class="btn btn-primary" id="mglConfirmOk">Confirm</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    bindModal('mglConfirmModal', null);
  }

  /**
   * In-app confirm. options: { title, message, confirmLabel, cancelLabel, danger }
   * Resolves true/false.
   */
  function confirmAction(options) {
    var opts = options || {};
    return new Promise(function (resolve) {
      ensureConfirmModal();
      var titleEl = document.getElementById('mglConfirmTitle');
      var msgEl = document.getElementById('mglConfirmMessage');
      var okBtn = document.getElementById('mglConfirmOk');
      var cancelBtn = document.getElementById('mglConfirmCancel');
      if (titleEl) titleEl.textContent = opts.title || 'Confirm';
      if (msgEl) msgEl.textContent = opts.message || 'Are you sure?';
      if (okBtn) {
        okBtn.textContent = opts.confirmLabel || 'Confirm';
        okBtn.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
      }
      if (cancelBtn) cancelBtn.textContent = opts.cancelLabel || 'Cancel';

      var settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        closeModal('mglConfirmModal');
        resolve(!!value);
      }
      function onOk() { finish(true); }
      function onCancel() { finish(false); }

      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      openModal('mglConfirmModal', {
        titleId: 'mglConfirmTitle',
        focusSelector: '#mglConfirmCancel',
        onClose: function () { finish(false); }
      });
    });
  }

  function announce(message, politeness) {
    var el = document.getElementById('a11yAnnouncer');
    if (!el) {
      el = document.createElement('div');
      el.id = 'a11yAnnouncer';
      el.className = 'sr-only';
      el.setAttribute('aria-live', politeness || 'polite');
      el.setAttribute('aria-atomic', 'true');
      document.body.appendChild(el);
    }
    el.textContent = '';
    setTimeout(function () { el.textContent = message || ''; }, 50);
  }

  function getFocusable(root) {
    if (!root) return [];
    return Array.prototype.slice.call(
      root.querySelectorAll(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(function (el) {
      return !el.hasAttribute('disabled') && el.offsetParent !== null;
    });
  }

  function onModalKeydown(e) {
    if (!modalState) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal(modalState.id);
      return;
    }
    if (e.key !== 'Tab') return;
    var focusable = getFocusable(modalState.dialog);
    if (!focusable.length) {
      e.preventDefault();
      return;
    }
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function openModal(id, options) {
    var opts = options || {};
    var overlay = document.getElementById(id);
    if (!overlay) return;
    var dialog = overlay.querySelector('.modal-content, .update-modal-content, .remove-modal-content, .cl-modal-box, .cl-game-modal-box') || overlay;
    var titleId = opts.titleId || (dialog.querySelector('[id$="Title"], h2, h3') || {}).id;

    if (modalState && modalState.id !== id) closeModal(modalState.id);

    overlay.hidden = false;
    overlay.style.display = 'flex';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    if (titleId) overlay.setAttribute('aria-labelledby', titleId);

    if (dialog !== overlay) dialog.setAttribute('role', 'document');

    modalState = {
      id: id,
      overlay: overlay,
      dialog: dialog,
      previousFocus: document.activeElement,
      onClose: typeof opts.onClose === 'function' ? opts.onClose : null
    };

    document.addEventListener('keydown', onModalKeydown);

    var focusable = getFocusable(dialog);
    var initial = opts.focusSelector
      ? dialog.querySelector(opts.focusSelector)
      : (focusable[0] || dialog);
    if (initial && initial.focus) {
      setTimeout(function () { initial.focus(); }, 0);
    }
  }

  function closeModal(id) {
    var targetId = id || (modalState && modalState.id);
    if (!targetId) return;
    var overlay = document.getElementById(targetId);
    if (overlay) {
      overlay.style.display = 'none';
      overlay.hidden = true;
      overlay.removeAttribute('aria-modal');
    }
    document.removeEventListener('keydown', onModalKeydown);
    var prev = modalState && modalState.previousFocus;
    var onClose = modalState && modalState.id === targetId ? modalState.onClose : null;
    if (modalState && modalState.id === targetId) modalState = null;
    if (typeof onClose === 'function') {
      try { onClose(); } catch (_) {}
    }
    if (prev && prev.focus) {
      try { prev.focus(); } catch (_) {}
    }
  }

  function bindModal(id, closeBtnId) {
    var overlay = document.getElementById(id);
    if (!overlay) return;
    overlay.hidden = overlay.style.display === 'none' || !overlay.style.display;
    if (closeBtnId) {
      var btn = document.getElementById(closeBtnId);
      if (btn) {
        btn.setAttribute('type', btn.tagName === 'BUTTON' ? 'button' : undefined);
        btn.setAttribute('aria-label', 'Close dialog');
        btn.addEventListener('click', function () { closeModal(id); });
      }
    }
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeModal(id);
    });
  }

  /** Make .game-card elements keyboard-activatable (Enter/Space). */
  function bindActivatableCards(root, selector, onActivate) {
    var el = root || document;
    el.addEventListener('click', function (e) {
      var card = e.target.closest(selector);
      if (!card || e.target.closest('button, a, input, select, textarea, .btn')) return;
      onActivate(card, e);
    });
    el.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var card = e.target.closest(selector);
      if (!card || e.target !== card) return;
      e.preventDefault();
      onActivate(card, e);
    });
  }

  function cardAttrs(label) {
    return 'role="button" tabindex="0" aria-label="' + esc(label || 'Open details') + '"';
  }

  function currentPageName() {
    var name = (location.pathname.split('/').pop() || 'dashboard.html').split('?')[0];
    if (!name || name === 'index.html') return 'dashboard.html';
    return name;
  }

  function safeNextUrl(fallback, nextOverride) {
    var next = (typeof nextOverride === 'string' && nextOverride)
      ? nextOverride
      : (new URLSearchParams(location.search).get('next') || '');
    if (!/^[a-zA-Z0-9._-]+\.html$/.test(next)) return fallback || 'dashboard.html';
    if (/^(auth|terms|privacy|404|index)\.html$/i.test(next)) return fallback || 'dashboard.html';
    return next;
  }

  function authUrlWithNext() {
    var page = currentPageName();
    if (!page || page === 'auth.html') return 'auth.html';
    return 'auth.html?next=' + encodeURIComponent(page);
  }

  function requireAuth() {
    if (getToken()) return true;
    location.href = authUrlWithNext();
    return false;
  }

  async function requireAuthAsync() {
    await ensureSession();
    if (getToken()) return true;
    location.href = authUrlWithNext();
    return false;
  }

  function redirectAfterLogin(fallback, nextOverride) {
    var page = safeNextUrl(fallback || 'dashboard.html', nextOverride);
    // Always stay on the current origin (never follow a stale localhost Site URL).
    try {
      location.assign(new URL(page, location.origin).href);
    } catch (_) {
      location.href = page;
    }
  }

  function logoutToAuth() {
    var finish = function () {
      clearSession();
      location.href = 'auth.html';
    };
    apiFetch('/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }).then(finish).catch(finish);
  }

  /** Canonical page logout - clears cookie + storage. */
  function logout() {
    logoutToAuth();
  }

  var TOAST_ICON = {
    success: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.5 2.5L16 9.5"/></svg>',
    error:   '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/></svg>',
    info:    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r="0.25" fill="currentColor" stroke-width="1.5"/></svg>'
  };
  function toast(message, type) {
    var kind = type || 'info';
    var host = document.getElementById('toastHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'toastHost';
      host.className = 'toast-host';
      host.setAttribute('aria-live', 'polite');
      document.body.appendChild(host);
    }
    var el = document.createElement('div');
    el.className = 'toast toast-' + kind;
    el.innerHTML = '<span class="toast-icon">' + (TOAST_ICON[kind] || TOAST_ICON.info) + '</span>' +
      '<span class="toast-text"></span>';
    el.querySelector('.toast-text').textContent = String(message || '');
    host.appendChild(el);
    setTimeout(function () {
      el.classList.add('toast-out');
      setTimeout(function () { el.remove(); }, 250);
    }, 3200);
    if (typeof announce === 'function') announce(message);
  }

  function describeApiError(response, data, fallback) {
    var status = response && response.status;
    var msg = (data && (data.error || data.message)) || fallback || 'Something went wrong';
    if (status === 401) return 'Please sign in again.';
    if (status === 403) return msg || 'You do not have permission to do that.';
    if (status === 429) return 'Too many requests - wait a moment and try again.';
    if (status === 503) return 'Database unavailable. Try again shortly.';
    if (status >= 500) return 'Server error. If this continues, check /ready.';
    return msg;
  }

  // One consistent status vocabulary across every media type (no "watch" vs
  // "play" split), so the same status reads the same everywhere.
  var STATUS_KEYS = ['playing', 'completed', 'plan_to_play', 'on_hold', 'dropped'];
  var STATUS_LABEL_MAP = { playing: 'In progress', completed: 'Completed', plan_to_play: 'Planned', on_hold: 'On hold', dropped: 'Dropped' };

  function mediaTypeLabel(mediaType, plural) {
    var map = { game: 'Game', movie: 'Movie', series: 'Show', anime: 'Anime' };
    var base = map[mediaType] || 'Game';
    if (!plural) return base;
    if (mediaType === 'anime') return base; // uncountable
    return base + 's';
  }

  function statusLabel(status) {
    return STATUS_LABEL_MAP[status] || status || '';
  }

  function statusOptions(mediaType, selected) {
    return STATUS_KEYS.map(function (key) {
      var sel = key === selected ? ' selected' : '';
      return '<option value="' + key + '"' + sel + '>' + STATUS_LABEL_MAP[key] + '</option>';
    }).join('');
  }

  // Wire a score field: +/- steppers, a "clear" (No Score), and - importantly -
  // reject letters so only 1–10 or empty can be entered (type=number still lets
  // e/+/-/. through, hence the guards). Pass element ids (or the input node).
  function bindScoreInput(input, upId, downId, clearId) {
    input = (typeof input === 'string') ? document.getElementById(input) : input;
    if (!input) return;
    var up = upId && document.getElementById(upId);
    var down = downId && document.getElementById(downId);
    var clear = clearId && document.getElementById(clearId);
    function cur() { var n = parseInt(input.value, 10); return Number.isNaN(n) ? null : n; }
    function set(v) { input.value = (v == null) ? '' : String(Math.min(10, Math.max(1, v))); }
    if (up) up.onclick = function () { var n = cur(); set(n == null ? 1 : n + 1); };
    if (down) down.onclick = function () { var n = cur(); set(n == null ? 1 : n - 1); };
    if (clear) clear.onclick = function () { input.value = ''; };
    if (input.dataset.scoreBound) return; // don't stack listeners on a reused input
    input.dataset.scoreBound = '1';
    input.addEventListener('keydown', function (e) {
      if (['e', 'E', '+', '-', '.', ','].indexOf(e.key) !== -1) e.preventDefault();
    });
    input.addEventListener('input', function () {
      var v = String(input.value).replace(/[^0-9]/g, '');
      input.value = v ? String(Math.min(10, Math.max(1, parseInt(v, 10)))) : '';
    });
  }

  // ── Score meter (0–10, a draggable bar like a volume slider) ────────────
  // One thumb you drag or tap-to-jump, rather than eleven small tap targets -
  // the old dot row read as a cramped cluster on a phone. Keeps the same
  // hidden <input> so existing submit code reads `.value` unchanged; empty
  // value = "No score", 0 = a real "Trash" rating at the far left. Used by
  // the title page, quick-add and the library update dialogs so scoring
  // feels the same app-wide.
  var SCORE_WORDS = ['Trash', 'Awful', 'Bad', 'Rough', 'Meh', 'Mid', 'Decent', 'Solid', 'Fire', 'Elite', 'Peak'];

  function scoreMeterHTML(id, value) {
    var v = (value === 0 || (value != null && value !== '')) ? Number(value) : null;
    if (v != null) v = Math.min(10, Math.max(0, Math.round(v)));
    var pct = (v == null ? 0 : v * 10);
    // Positioned at the exact percentage each value sits at (i*10%), not laid
    // out with flex space-between - that spaced 9 ticks across 8 gaps, which
    // put them at 0/12.5/25...100% instead of on the 10 points the thumb
    // actually stops at.
    var ticks = '';
    for (var i = 1; i < 10; i++) ticks += '<span class="score-slider-tick" style="left:' + (i * 10) + '%"></span>';
    return '<div class="score-meter' + (v == null ? ' is-empty' : '') + '" data-score-meter="' + id + '">' +
        '<div class="score-meter-head">' +
          '<span class="score-meter-value">' + (v == null ? '–' : v) + '</span>' +
          '<span class="score-meter-word">' + (v == null ? 'No score' : SCORE_WORDS[v]) + '</span>' +
          '<button type="button" class="score-meter-clear"' + (v == null ? ' hidden' : '') + '>Clear</button>' +
        '</div>' +
        '<div class="score-slider" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="10"' +
          ' aria-valuenow="' + (v == null ? 0 : v) + '" aria-valuetext="' + (v == null ? 'No score selected' : v + ' out of 10') + '" aria-label="Score, 0 to 10">' +
          '<div class="score-slider-track">' +
            '<span class="score-slider-fill" style="width:' + pct + '%"></span>' +
            '<span class="score-slider-ticks" aria-hidden="true">' + ticks + '</span>' +
            '<span class="score-slider-thumb" style="left:' + pct + '%"></span>' +
          '</div>' +
        '</div>' +
        '<div class="score-meter-scale"><span>0 · Trash</span><span>10 · Peak</span></div>' +
        '<input type="hidden" id="' + id + '"' + (v == null ? '' : ' value="' + v + '"') + '>' +
      '</div>';
  }

  function bindScoreMeter(id) {
    var input = document.getElementById(id);
    if (!input) return;
    var meter = input.closest('.score-meter') || document.querySelector('[data-score-meter="' + id + '"]');
    if (!meter) return;
    var slider = meter.querySelector('.score-slider');
    var track  = meter.querySelector('.score-slider-track');

    function render(v) {
      v = (v === 0 || (v != null && v !== '')) ? Number(v) : null;
      input.value = (v == null) ? '' : String(v);
      meter.classList.toggle('is-empty', v == null);
      meter.querySelector('.score-meter-value').textContent = (v == null) ? '–' : v;
      meter.querySelector('.score-meter-word').textContent = (v == null) ? 'No score' : SCORE_WORDS[v];
      var clr = meter.querySelector('.score-meter-clear'); if (clr) clr.hidden = (v == null);
      var pct = (v == null ? 0 : v * 10);
      meter.querySelector('.score-slider-fill').style.width = pct + '%';
      meter.querySelector('.score-slider-thumb').style.left = pct + '%';
      slider.setAttribute('aria-valuenow', v == null ? 0 : v);
      slider.setAttribute('aria-valuetext', v == null ? 'No score selected' : v + ' out of 10');
    }
    meter._renderScore = render;
    if (meter.dataset.bound) return; // fresh markup each open, but guard reuse
    meter.dataset.bound = '1';

    function valueFromClientX(clientX) {
      var rect = track.getBoundingClientRect();
      var pct = rect.width ? (clientX - rect.left) / rect.width : 0;
      return Math.round(Math.min(1, Math.max(0, pct)) * 10);
    }

    var dragging = false;
    slider.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      dragging = true;
      slider.classList.add('dragging');
      slider.focus();
      try { slider.setPointerCapture(e.pointerId); } catch (_) {}
      render(valueFromClientX(e.clientX));
      e.preventDefault();
    });
    slider.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      render(valueFromClientX(e.clientX));
    });
    function endDrag(e) {
      if (!dragging) return;
      dragging = false;
      slider.classList.remove('dragging');
      try { slider.releasePointerCapture(e.pointerId); } catch (_) {}
    }
    slider.addEventListener('pointerup', endDrag);
    slider.addEventListener('pointercancel', endDrag);

    var clr = meter.querySelector('.score-meter-clear');
    if (clr) clr.addEventListener('click', function () { render(null); });

    slider.addEventListener('keydown', function (e) {
      var cur = input.value === '' ? null : Number(input.value);
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); render(cur == null ? 0 : Math.max(0, cur - 1)); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); render(cur == null ? 0 : Math.min(10, cur + 1)); }
      else if (e.key === 'Home') { e.preventDefault(); render(0); }
      else if (e.key === 'End') { e.preventDefault(); render(10); }
    });
  }

  function mountAppNav() {
    var el = document.getElementById('appNav');
    if (!el) return;

    var active = el.getAttribute('data-active') || '';
    var brand = el.getAttribute('data-brand') || 'MediaListory';
    var user = getStoredUser();

    var isGuest = !getToken();
    el.setAttribute('data-auth', isGuest ? 'guest' : 'signed-in');
    var SEARCH_SVG = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>';

    // Category tabs (one connected group; only the active one is filled).
    function tab(href, key, label, cat) {
      return '<a href="' + href + '" class="nav-tab' + (active === key ? ' active' : '') +
        '" data-cat="' + cat + '"' + (active === key ? ' aria-current="page"' : '') + '>' + label + '</a>';
    }
    // Neutral user-area links (My Library / Following).
    function ulink(href, key, label) {
      return '<a href="' + href + '" class="nav-link' + (active === key ? ' active' : '') + '"' +
        (active === key ? ' aria-current="page"' : '') + '>' + label + '</a>';
    }

    var primary =
      tab('movies.html', 'movies', 'Movies', 'movies') +
      tab('series.html', 'series', 'Shows', 'series') +
      tab('anime.html',  'anime',  'Anime',  'anime') +
      tab('home.html',   'games',  'Games',  'games');

    var PEOPLE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
    // People (Find & follow) lives as its own nav icon between Search and Theme.
    var peopleBtn = isGuest ? '' :
      '<a href="friends.html" class="nav-icon-btn' + (active === 'friends' ? ' active' : '') + '" id="navPeopleBtn" aria-label="Find and follow people" title="People">' + PEOPLE_SVG + '</a>';

    var utils =
      '<button type="button" class="nav-icon-btn" id="navSearchBtn" aria-label="Search everything" title="Search (press /)">' + SEARCH_SVG + '<span class="nav-search-text" aria-hidden="true">Search everything</span></button>' +
      peopleBtn +
      '<button type="button" class="nav-icon-btn" id="navThemeBtn" aria-label="Toggle light or dark theme"></button>';

    var userArea;
    if (isGuest) {
      userArea = '<a href="auth.html" class="nav-cta' + (active === 'auth' ? ' active' : '') + '">Sign in</a>';
    } else {
      var inMenu = (active === 'list' || active === 'profile' || active === 'moderator' || active === 'admin');
      var nameStr = (user && (user.display_name || user.username)) || 'You';
      var initials = nameStr.trim().slice(0, 2).toUpperCase() || 'U';
      var avaInner = (user && user.avatar_url)
        ? '<img src="' + esc(user.avatar_url) + '" alt="" onerror="this.remove()">'
        : esc(initials);

      var menuItems =
        '<div class="nav-menu-name" aria-hidden="true">' + esc(nameStr) + '</div>' +
        '<a role="menuitem" href="library.html" class="nav-menu-item' + (active === 'list' ? ' active' : '') + '">My Library</a>' +
        '<a role="menuitem" href="profile.html" class="nav-menu-item' + (active === 'profile' ? ' active' : '') + '">My profile</a>';
      menuItems += '<button type="button" role="menuitem" class="nav-menu-item nav-menu-danger" id="navLogoutBtn">Log out</button>';

      userArea =
        '<div class="nav-menu">' +
          '<button type="button" class="nav-menu-trigger nav-menu-trigger-ava' + (inMenu ? ' active' : '') + '" id="navProfileBtn" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu">' +
            '<span class="nav-ava" aria-hidden="true">' + avaInner + '</span>' +
            '<svg class="nav-caret" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>' +
          '</button>' +
          '<div class="nav-menu-pop" id="navProfileMenu" role="menu">' + menuItems + '</div>' +
        '</div>';
    }

    el.innerHTML =
      '<a class="nav-brand" href="dashboard.html"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="brand-text">' + esc(brand) + '</span></a>' +
      '<nav class="nav-primary" aria-label="Categories">' + primary + '</nav>' +
      '<div class="nav-right">' + utils + userArea + '</div>' +
      '<button type="button" class="nav-toggle" id="navToggle" aria-expanded="false" aria-controls="appNav" aria-label="Open menu">' +
        '<span class="nav-toggle-bar" aria-hidden="true"></span>' +
        '<span class="nav-toggle-bar" aria-hidden="true"></span>' +
        '<span class="nav-toggle-bar" aria-hidden="true"></span>' +
      '</button>';

    var logoutBtn = document.getElementById('navLogoutBtn');
    if (logoutBtn) logoutBtn.addEventListener('click', logoutToAuth);

    var searchBtn = document.getElementById('navSearchBtn');
    if (searchBtn) {
      searchBtn.addEventListener('click', function () {
        if (typeof global.__openGlobalSearch === 'function') global.__openGlobalSearch();
      });
    }

    var themeBtn = document.getElementById('navThemeBtn');
    if (themeBtn) {
      paintThemeBtn(themeBtn, currentTheme());
      themeBtn.addEventListener('click', function () {
        applyTheme(currentTheme() === 'light' ? 'dark' : 'light');
      });
    }

    // Profile dropdown (desktop). On mobile the menu shows inline in the drawer.
    var profileBtn = document.getElementById('navProfileBtn');
    var profileMenu = document.getElementById('navProfileMenu');
    if (profileBtn && profileMenu) {
      var menuWrap = profileBtn.parentNode;
      var closeMenu = function () { menuWrap.classList.remove('open'); profileBtn.setAttribute('aria-expanded', 'false'); };
      profileBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var open = menuWrap.classList.toggle('open');
        profileBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      document.addEventListener('click', function (e) { if (!menuWrap.contains(e.target)) closeMenu(); });
      menuWrap.addEventListener('keydown', function (e) {
        var items = Array.from(profileMenu.querySelectorAll('[role="menuitem"]'));
        if (e.key === 'Escape') { closeMenu(); profileBtn.focus(); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          menuWrap.classList.add('open');
          profileBtn.setAttribute('aria-expanded', 'true');
          var index = items.indexOf(document.activeElement);
          var next = index < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1)
            : (index + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
          if (items[next]) items[next].focus();
        }
      });
      menuWrap.addEventListener('focusout', function (e) { if (!menuWrap.contains(e.relatedTarget)) closeMenu(); });
    }

    // Mobile drawer toggle (hamburger opens category tabs + user links).
    var toggle = document.getElementById('navToggle');
    if (toggle) {
      var mobileNav = typeof global.matchMedia === 'function' ? global.matchMedia('(max-width: 600px)') : null;
      var primaryNav = el.querySelector('.nav-primary');
      function syncDrawerAccess(open) {
        var collapsedMobile = !!(mobileNav && mobileNav.matches && !open);
        if (!primaryNav) return;
        if (collapsedMobile) primaryNav.setAttribute('inert', '');
        else primaryNav.removeAttribute('inert');
        primaryNav.setAttribute('aria-hidden', collapsedMobile ? 'true' : 'false');
      }
      syncDrawerAccess(false);
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && el.classList.contains('is-open')) { toggle.click(); toggle.focus(); }
      });
      toggle.addEventListener('click', function () {
        var open = el.classList.toggle('is-open');
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
        document.body.classList.toggle('nav-drawer-open', open);
        syncDrawerAccess(open);
      });
      el.querySelectorAll('.nav-tab, .nav-link, .nav-menu-item, .nav-cta').forEach(function (node) {
        node.addEventListener('click', function () {
          el.classList.remove('is-open');
          toggle.setAttribute('aria-expanded', 'false');
          toggle.setAttribute('aria-label', 'Open menu');
          document.body.classList.remove('nav-drawer-open');
          syncDrawerAccess(false);
        });
      });
      if (mobileNav && typeof mobileNav.addEventListener === 'function') {
        mobileNav.addEventListener('change', function (event) {
          if (!event.matches) {
            el.classList.remove('is-open');
            toggle.setAttribute('aria-expanded', 'false');
            toggle.setAttribute('aria-label', 'Open menu');
            document.body.classList.remove('nav-drawer-open');
          }
          syncDrawerAccess(el.classList.contains('is-open'));
        });
      }
    }
  }

  // ── Shared page header (title + subtitle; color comes from page theming) ─
  // Driven by the nav element's data-page-title / data-page-sub / data-active.
  function mountPageHeader() {
    var el = document.getElementById('appNav');
    if (!el) return;
    var title = el.getAttribute('data-page-title');
    if (!title) return;
    var sub = el.getAttribute('data-page-sub') || '';
    var active = el.getAttribute('data-active') || '';
    if (document.body) document.body.setAttribute('data-page', active);
    // Avoid a duplicate H1: the visible header becomes the page's single H1.
    var main = document.getElementById('main-content') || document.body;
    var srH1 = main.querySelector('h1.sr-only');
    if (srH1) srH1.parentNode.removeChild(srH1);
    var header = document.createElement('header');
    header.className = 'page-header';
    header.setAttribute('data-cat', active);
    header.innerHTML =
      '<div class="page-header-main">' +
        '<h1 class="page-header-title">' + esc(title) + '</h1>' +
        (sub ? '<p class="page-header-sub">' + esc(sub) + '</p>' : '') +
      '</div>';
    el.parentNode.insertBefore(header, el.nextSibling);
    // A page's own main control (its search, or its section tabs) stands in the
    // header beside the title instead of on a separate toolbar row below it.
    var tools = document.querySelector('[data-masthead]');
    if (tools) header.appendChild(tools);
  }

  // ── Global search: a keyboard-driven overlay that searches all four media
  // types at once and deep-links into the matching title's detail. ──────────
  function mountGlobalSearch() {
    if (document.getElementById('globalSearch')) return;
    var PAGE_FOR = { movie: 'movies.html', series: 'series.html', anime: 'anime.html', game: 'home.html' };
    var GROUPS = [
      { cat: 'movie',  label: 'Movies', ep: '/tmdb/movies' },
      { cat: 'series', label: 'Shows',  ep: '/tmdb/series' },
      { cat: 'anime',  label: 'Anime',  ep: '/kitsu/anime' },
      { cat: 'game',   label: 'Games',  ep: '/igdb/games' }
    ];
    var overlay = document.createElement('div');
    overlay.id = 'globalSearch';
    overlay.className = 'gsearch';
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="gsearch-box" role="dialog" aria-modal="true" aria-label="Search">' +
        '<div class="gsearch-bar">' +
          '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>' +
          '<input id="gsearchInput" type="search" role="combobox" aria-expanded="true" aria-autocomplete="list" enterkeyhint="search" placeholder="Search all media…" autocomplete="off" aria-label="Search all media" aria-controls="gsearchResults">' +
          '<button type="button" class="gsearch-esc" id="gsearchClose" aria-label="Close search" title="Close search (Esc)">Close</button>' +
        '</div>' +
        '<p id="gsearchStatus" class="gsearch-status" role="status" aria-live="polite"></p>' +
        '<div id="gsearchResults" class="gsearch-results" role="listbox" aria-label="Search results"></div>' +
      '</div>';
    document.body.appendChild(overlay);

    var input = overlay.querySelector('#gsearchInput');
    var resultsEl = overlay.querySelector('#gsearchResults');
    var timer = null, activeIndex = -1, seq = 0;
    var returnFocus = null;
    var searchStatus = overlay.querySelector('#gsearchStatus');

    function open() {
      returnFocus = document.activeElement;
      overlay.hidden = false;
      document.body.classList.add('gsearch-open');
      searchStatus.textContent = 'Find a movie, series, anime or game. Type at least 2 characters.';
      input.focus();
    }
    function close() {
      ++seq; clearTimeout(timer);
      overlay.hidden = true;
      document.body.classList.remove('gsearch-open');
      input.value = ''; resultsEl.innerHTML = ''; activeIndex = -1;
      input.removeAttribute('aria-activedescendant');
      if (returnFocus && returnFocus.isConnected) returnFocus.focus();
    }
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key !== 'Tab') return;
      var focusable = getFocusable(overlay);
      var first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });

    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    overlay.querySelector('#gsearchClose').addEventListener('click', close);

    function normalize(cat, arr) {
      if (!Array.isArray(arr)) return [];
      if (cat === 'game') {
        return arr.map(function (g) {
          var cover = (g.cover && g.cover.url) ? ('https:' + String(g.cover.url).replace('t_thumb', 't_cover_big')) : (g.background_image || null);
          return { id: 'igdb_' + g.id, media_type: 'game', name: g.name, background_image: cover, released: g.first_release_date ? new Date(g.first_release_date * 1000).toISOString() : null };
        }).filter(function (x) { return x.name; });
      }
      return arr.map(function (m) { return { id: m.id, media_type: m.media_type || cat, name: m.name, background_image: m.background_image, released: m.released }; })
                .filter(function (x) { return x.name; });
    }

    async function doSearch(q) {
      var mine = ++seq;
      if (q.length < 2) { resultsEl.innerHTML = ''; searchStatus.textContent = 'Type at least 2 characters to search.'; return; }
      resultsEl.innerHTML = '';
      searchStatus.textContent = 'Searching…';
      var res = await Promise.all(GROUPS.map(function (g) {
        return apiFetch(g.ep, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ search: q, limit: 6 }) })
          .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      }));
      if (mine !== seq) return; // a newer query superseded this one
      var html = '', idx = 0;
      GROUPS.forEach(function (g, i) {
        var items = normalize(g.cat, res[i]).slice(0, 6);
        if (!items.length) return;
        var single = g.label === 'Movies' ? 'Movie' : g.label === 'Shows' ? 'Show' : g.label === 'Games' ? 'Game' : 'Anime';
        html += '<div class="gsearch-group"><div class="gsearch-group-h">' + esc(g.label) + '</div>';
        items.forEach(function (it) {
          var year = it.released ? (' · ' + new Date(it.released).getFullYear()) : '';
          html += '<a class="gsearch-item" id="gsearch-option-' + idx + '" data-idx="' + (idx++) + '" role="option" aria-selected="false" href="title.html?ref=' + encodeURIComponent(it.id) + '">' +
            '<img src="' + esc(it.background_image || '/img/no-image.svg') + '" alt="" loading="lazy" onerror="this.src=\'/img/no-image.svg\'">' +
            '<span class="gsearch-item-txt"><span class="gsearch-item-name">' + esc(it.name) + '</span>' +
            '<span class="gsearch-item-meta">' + single + esc(year) + '</span></span>' +
          '</a>';
        });
        html += '</div>';
      });
      resultsEl.innerHTML = html;
      var failed = GROUPS.filter(function (_, i) { return res[i] === null; }).map(function (g) { return g.label; });
      searchStatus.textContent = (idx ? idx + ' matches for “' + q + '”.' : failed.length === GROUPS.length ? 'Search is temporarily unavailable.' : 'No matches for “' + q + '”. Try another title.') +
        (failed.length ? ' Could not search ' + failed.join(', ') + '. Try again shortly.' : '');
      activeIndex = -1;
    }

    function highlight(items) {
      items.forEach(function (el, i) { el.classList.toggle('active', i === activeIndex); el.setAttribute('aria-selected', String(i === activeIndex)); });
      if (items[activeIndex]) input.setAttribute('aria-activedescendant', items[activeIndex].id);
      if (items[activeIndex]) items[activeIndex].scrollIntoView({ block: 'nearest' });
    }

    input.addEventListener('input', function () {
      clearTimeout(timer);
      ++seq;
      activeIndex = -1;
      input.removeAttribute('aria-activedescendant');
      resultsEl.innerHTML = '';
      var q = input.value.trim();
      timer = setTimeout(function () { doSearch(q); }, 300);
    });
    input.addEventListener('keydown', function (e) {
      var items = resultsEl.querySelectorAll('.gsearch-item');
      if (e.key === 'ArrowDown') { e.preventDefault(); activeIndex = Math.min(activeIndex + 1, items.length - 1); highlight(items); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); activeIndex = Math.max(activeIndex - 1, 0); highlight(items); }
      else if (e.key === 'Enter') { var t = items[activeIndex] || items[0]; if (t) window.location.href = t.getAttribute('href'); }
    });
    document.addEventListener('keydown', function (e) {
      if (!overlay.hidden) return;
      var typing = /^(input|textarea|select)$/i.test((e.target && e.target.tagName) || '') || (e.target && e.target.isContentEditable);
      if ((e.key === '/' && !typing) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); open(); }
    });

    global.__openGlobalSearch = open;
  }

  // ── Shared footer ───────────────────────────────────────────────────────
  // One canonical footer for every app page (pages used to bake their own, and
  // they had drifted - some credited only IGDB, the dashboard had none at all).
  function mountAppFooter() {
    if (!document.getElementById('appNav')) return; // main app pages only
    // Drop any page-baked footer so exactly one, consistent footer shows.
    document.querySelectorAll('.site-footer').forEach(function (f) { f.remove(); });
    var host = document.getElementById('main-content') || document.body;
    var f = document.createElement('footer');
    f.className = 'site-footer';
    f.innerHTML =
      '<div class="footer-inner">' +
        '<div class="footer-brand">' +
          '<div class="brand-name"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>MediaListory</div>' +
          '<p>Track the movies, shows, anime, and games you love, discover what to enjoy next, and share your library with friends.</p>' +
        '</div>' +
        '<div class="footer-col"><h4>Browse</h4><ul>' +
          '<li><a href="movies.html">Movies</a></li>' +
          '<li><a href="series.html">Shows</a></li>' +
          '<li><a href="anime.html">Anime</a></li>' +
          '<li><a href="home.html">Games</a></li>' +
        '</ul></div>' +
        '<div class="footer-col"><h4>Your space</h4><ul>' +
          '<li><a href="library.html">My Library</a></li>' +
          '<li><a href="profile.html">Profile</a></li>' +
        '</ul></div>' +
        '<div class="footer-col"><h4>Data &amp; Credits</h4><ul>' +
          '<li><a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer">TMDB</a></li>' +
          '<li><a href="https://kitsu.io" target="_blank" rel="noopener noreferrer">Kitsu</a></li>' +
          '<li><a href="https://www.igdb.com" target="_blank" rel="noopener noreferrer">IGDB</a></li>' +
        '</ul></div>' +
      '</div>' +
      '<div class="footer-igdb"><div class="footer-igdb-text">' +
        'Movie &amp; show data from <a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer">TMDB</a> ' +
        '(this product uses the TMDB API but is not endorsed or certified by TMDB); anime from ' +
        '<a href="https://kitsu.io" target="_blank" rel="noopener noreferrer">Kitsu</a>; games from ' +
        '<a href="https://www.igdb.com" target="_blank" rel="noopener noreferrer">IGDB</a>, a Twitch service. ' +
        'All titles, images, and metadata are the property of their respective owners.' +
      '</div></div>' +
      '<div class="footer-bottom">' +
        '<span>© 2026 MediaListory. All rights reserved.</span>' +
        '<div class="footer-bottom-links">' +
          '<a href="about.html">About</a>' +
          '<a href="privacy.html">Privacy Policy</a>' +
          '<a href="terms.html">Terms of Service</a>' +
          '<a href="https://github.com/Gr33nOps" target="_blank" rel="noopener noreferrer">GitHub</a>' +
          '<a href="https://ko-fi.com/zain021xd" target="_blank" rel="noopener noreferrer">Support</a>' +
        '</div>' +
      '</div>';
    host.appendChild(f);
  }

  // ── Spines: titles standing on a shelf ───────────────────────────────────
  // Each title becomes a case seen side-on, coloured by category. Size comes
  // from a hash of the name, so a title always has the same spine. A score is a
  // sticker at the foot of the spine.
  //
  // Inside a [data-tray] shelf, choosing a spine takes the case out and opens it
  // directly below that row, with the cover, your progress and what you can do
  // next. Everywhere else a spine is an ordinary link.
  //
  // Item: { ref, name, img, media, score, status, progress, episodes, note,
  // year, actions } where actions is ready-made button markup from the page.
  var shelfItems = {};
  function mediaOf(ref) {
    ref = String(ref || '');
    return /^igdb_/.test(ref) ? 'game' : /^tmdb_series_/.test(ref) ? 'series' : /^kitsu_/.test(ref) ? 'anime' : /^tmdb_movie_/.test(ref) ? 'movie' : '';
  }
  function hasScore(it) { return it.score != null && it.score !== ''; }
  function spineHtml(it) {
    var name = String(it.name || 'Untitled'), h = 7;
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    var cover = it.img && !/no-image/.test(it.img) ? spineCover(it.img) : '';
    var size = cover ? (name.length > 30 ? 'xs' : name.length > 9 ? 's' : 'l') : name.length > 26 ? 's' : name.length > 14 ? 'm' : 'l';
    var width = cover ? 76 + (h % 4) * 4 : (size === 'l' ? 48 : 40) + (h % 4) * 5;
    var media = it.media || mediaOf(it.ref);
    var label = name + (MEDIA_WORD[media] ? ', ' + MEDIA_WORD[media] : '') + (hasScore(it) ? ', scored ' + it.score : '');
    shelfItems[it.ref] = it;
    return '<a class="spine' + (cover ? ' has-cover' : '') + '" aria-label="' + esc(label) + '" data-media="' + esc(media) + '" data-size="' + size + '" data-v="' + ((h >>> 4) % 3) + '" data-ref="' + esc(it.ref) + '"' +
      ' style="--w:' + width + 'px;--h:' + (cover ? 82 + ((h >>> 7) % 6) * 3 : 72 + ((h >>> 7) % 6) * 4) + '%"' +
      ' href="title.html?ref=' + encodeURIComponent(it.ref) + '">' +
      (cover ? '<img class="spine-art" src="' + esc(cover) + '" alt="" loading="lazy" decoding="async" draggable="false" onerror="this.parentNode.classList.remove(\'has-cover\');this.remove()">' : '') +
      '<span class="spine-text"><span>' + esc(cover ? spineName(name) : name) + '</span></span>' +
      (hasScore(it) ? '<span class="spine-score">' + esc(it.score) + '</span>' : '') + '</a>';
  }
  // Spines are under 90px wide, so TMDB's smaller poster is plenty.
  function spineCover(url) { return String(url).replace(/(image\.tmdb\.org\/t\/p\/)w\d+\//, '$1w185/'); }
  // Cuts a long name after a whole word; the preview shows it in full.
  function shortName(name, max) {
    if (name.length <= max) return name;
    var cut = name.slice(0, max - 1), space = cut.lastIndexOf(' ');
    return (space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s:,.-]+$/, '') + '…';
  }
  // What a spine says when the name is too long for it. In a series the start
  // is what every title shares, so the part after the colon is the one to keep.
  // "Part 2" alone says nothing, so that keeps the words leading up to it.
  function spineName(name) {
    var max = 42;
    if (name.length <= max) return name;
    var colon = name.lastIndexOf(': ');
    if (colon < 0) return shortName(name, max);
    var tail = name.slice(colon + 2);
    if (tail.length > 5 && !/^(part|chapter|season|episode|vol|volume|act|book)\b/i.test(tail)) return shortName(tail, max);
    var words = name.split(' ');
    while (words.length > 1 && words.join(' ').length > max - 8) words.shift();
    return '…' + words.join(' ');
  }
  function spinesHtml(items) { return items.map(spineHtml).join(''); }
  // The same spines over as many shelves as they need. Each peg draws its own
  // stretch of shelf, so the rows can wrap at any width.
  function spineWallHtml(items) {
    return '<div class="spine-wall" data-tray>' + items.map(function (it) { return '<span class="peg">' + spineHtml(it) + '</span>'; }).join('') + '</div>';
  }

  // A whole library, one stretch of shelving per status.
  var SHELF_ORDER = ['playing', 'plan_to_play', 'completed', 'on_hold', 'dropped'];
  function shelfGroupsHtml(items) {
    return SHELF_ORDER.map(function (status) {
      var here = items.filter(function (it) { return it.status === status; });
      return here.length ? '<section class="shelf-group"><h2 class="shelf-group-title">' + esc(statusLabel(status)) +
        ' <span class="bay-count">' + here.length + '</span></h2>' + spineWallHtml(here) + '</section>' : '';
    }).join('');
  }

  var MEDIA_WORD = { movie: 'Movie', series: 'Show', anime: 'Anime', game: 'Game' };
  function trayHtml(it) {
    var media = it.media || mediaOf(it.ref);
    var facts = [MEDIA_WORD[media], it.year, it.status ? statusLabel(it.status) : ''].filter(Boolean);
    var progress = '';
    if (it.episodes) {
      var at = Math.min(it.progress || 0, it.episodes);
      progress = '<div class="tray-progress"><span class="tray-bar"><span style="width:' + Math.round(at / it.episodes * 100) + '%"></span></span>Episode ' + at + ' of ' + esc(it.episodes) + '</div>';
    }
    return '<img class="tray-cover" src="' + esc(it.img || '/img/no-image.svg') + '" alt="" onerror="this.src=\'/img/no-image.svg\'">' +
      '<div class="tray-body"><h3 class="tray-name">' + esc(it.name || 'Untitled') + '</h3>' +
        '<ul class="tray-facts">' + facts.map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('') +
          (hasScore(it) ? '<li class="tray-score">' + esc(it.score) + '/10 ' + esc(global.scoreWord(it.score)) + '</li>' : '') + '</ul>' +
        progress + (it.note ? '<p class="tray-note">' + esc(it.note) + '</p>' : '') +
        '<div class="tray-actions"><a class="btn tray-open" href="title.html?ref=' + encodeURIComponent(it.ref) + '">Open title</a>' + (it.actions || '') +
          '<button type="button" class="btn tray-close">Put it back</button></div>' + (it.extra || '') +
      '</div>';
  }
  var openSpine = null, tray = null;
  function closeTray(returnFocus) {
    var was = openSpine;
    if (was) { was.classList.remove('is-out'); was.setAttribute('aria-expanded', 'false'); }
    if (tray) tray.remove();
    openSpine = tray = null;
    if (returnFocus && was && was.isConnected) was.focus({ preventScroll: true });
  }
  function placeTray() {
    if (!openSpine || !tray) return;
    if (!openSpine.isConnected) { closeTray(); return; }
    var wall = openSpine.closest('.spine-wall');
    if (!wall) { var row = openSpine.closest('.spine-row'); (row.closest('.scroller') || row).after(tray); return; }
    // Below the last case standing on the same shelf. Measured without the tray,
    // which would otherwise push the following shelves out of line.
    tray.remove();
    var peg = openSpine.closest('.peg'), last = peg;
    while (last.nextElementSibling && last.nextElementSibling.offsetTop === peg.offsetTop) last = last.nextElementSibling;
    last.after(tray);
  }
  function openTray(spine) {
    var it = spine && shelfItems[spine.dataset.ref];
    if (!it) return false;
    closeTray();
    hidePeek();
    openSpine = spine;
    tray = document.createElement('section');
    tray.className = 'tray';
    tray.id = 'shelfTray';
    tray.dataset.media = it.media || mediaOf(it.ref);
    tray.setAttribute('aria-label', it.name || 'Title');
    tray.innerHTML = trayHtml(it);
    spine.classList.add('is-out');
    spine.setAttribute('aria-expanded', 'true');
    spine.setAttribute('aria-controls', 'shelfTray');
    placeTray();
    var box = tray.getBoundingClientRect();
    if (box.bottom > global.innerHeight - 80) tray.scrollIntoView({ block: 'nearest', behavior: prefersStill() ? 'auto' : 'smooth' });
    return true;
  }
  // Pointing at a spine, or tabbing to it, holds its cover up beside the shelf.
  // Purely visual: the link's own label already says the same things.
  var peek = null, peekTimer = 0;
  function dropPeek() { if (peek) { peek.remove(); peek = null; } }
  function hidePeek() { clearTimeout(peekTimer); dropPeek(); }
  // Waits for a pause, so running along the shelf never covers the next case
  // and a shelf that scrolls to the focused one has settled.
  function peekSoon(spine) { hidePeek(); peekTimer = setTimeout(function () { showPeek(spine); }, 260); }
  function showPeek(spine) {
    hidePeek();
    var it = shelfItems[spine.dataset.ref];
    if (!it || spine === openSpine || !spine.isConnected) return;
    var media = it.media || mediaOf(it.ref);
    var facts = [MEDIA_WORD[media], it.status ? statusLabel(it.status) : it.year, hasScore(it) ? it.score + '/10' : ''].filter(Boolean);
    peek = document.createElement('div');
    peek.className = 'peek';
    peek.dataset.media = media;
    peek.setAttribute('aria-hidden', 'true');
    peek.innerHTML = '<img src="' + esc(it.img || '/img/no-image.svg') + '" alt="" onerror="this.src=\'/img/no-image.svg\'">' +
      '<strong>' + esc(it.name || 'Untitled') + '</strong><span>' + esc(facts.join(', ')) + '</span>';
    document.body.appendChild(peek);
    var at = spine.getBoundingClientRect();
    if (at.bottom < 0 || at.top > global.innerHeight) { hidePeek(); return; }
    var w = peek.offsetWidth, high = peek.offsetHeight, gap = 12;
    var left = at.right + gap + w < global.innerWidth ? at.right + gap : at.left - gap - w;
    peek.style.left = Math.max(8, left) + 'px';
    peek.style.top = Math.max(8, Math.min(at.top, global.innerHeight - high - 8)) + 'px';
  }
  function prefersStill() { return !global.matchMedia || global.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  // Runs a finger along the shelf and stops on one case.
  function pickFrom(root) {
    var all = Array.from(root.querySelectorAll('.spine[data-ref]'));
    if (!all.length) return Promise.resolve(false);
    var goal = Math.floor(Math.random() * all.length);
    closeTray();
    var row = all[goal].closest('.spine-row');
    function centre(s) { if (row) row.scrollLeft = s.offsetLeft - (row.clientWidth - s.offsetWidth) / 2; }
    root.scrollIntoView({ block: 'center', behavior: prefersStill() ? 'auto' : 'smooth' });
    if (prefersStill() || all.length === 1) { centre(all[goal]); openTray(all[goal]); return Promise.resolve(true); }
    var steps = Math.min(16, all.length * 2), n = steps;
    return new Promise(function (done) {
      (function hop() {
        all.forEach(function (s) { s.classList.remove('is-out'); });
        var at = (goal - n % all.length + all.length) % all.length;
        centre(all[at]);
        if (n === 0) { openTray(all[goal]); done(true); return; }
        all[at].classList.add('is-out');
        n--;
        setTimeout(hop, 60 + Math.pow(1 - n / steps, 2) * 190);
      })();
    });
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target : null;
      if (!t) return;
      if (t.closest('.tray-close')) { closeTray(true); return; }
      var spine = t.closest('[data-tray] .spine');
      // A modified click still opens the title in a new tab, like any link.
      if (!spine || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (spine === openSpine) { e.preventDefault(); closeTray(); return; }
      if (openTray(spine)) e.preventDefault();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && tray && (tray.contains(document.activeElement) || document.activeElement === openSpine)) closeTray(true);
    });
    if (global.matchMedia && global.matchMedia('(hover: hover)').matches) {
      document.addEventListener('mouseover', function (e) {
        var spine = e.target.closest && e.target.closest('.spine[data-ref]');
        if (!spine) hidePeek();
        else if (!spine.contains(e.relatedTarget)) peekSoon(spine);
      });
      document.addEventListener('mouseleave', hidePeek);
      document.addEventListener('focusin', function (e) {
        if (e.target.matches('.spine[data-ref]:focus-visible')) peekSoon(e.target); else hidePeek();
      });
      global.addEventListener('scroll', function () {
        dropPeek();
        // Tabbing can scroll the shelf; show the preview once it stops.
        var at = document.activeElement;
        if (at && at.matches('.spine[data-ref]:focus-visible')) peekSoon(at);
      }, { passive: true, capture: true });
    }
    var trayTimer = 0;
    global.addEventListener('resize', function () { clearTimeout(trayTimer); trayTimer = setTimeout(placeTray, 120); });
  }
  global.mediaOf = mediaOf;
  global.spineName = spineName;
  global.spinesHtml = spinesHtml;
  global.spineWallHtml = spineWallHtml;
  global.shelfGroupsHtml = shelfGroupsHtml;
  global.MGLShelf = { open: openTray, close: closeTray, pick: pickFrom, isOpen: function (ref) { return !!openSpine && openSpine.dataset.ref === String(ref); } };

  // Turn a horizontal overflow row into a clean scroller: hide the scrollbar,
  // wrap it with edge fades + prev/next arrows. Idempotent; call after render.
  function enhanceScrollers(root) {
    var scope = root || document;
    scope.querySelectorAll('.dash-scroller, .face-row, .spine-row, .pf-top, .detail-cast, .detail-similar, .detail-shots, .detail-series, .person-gallery, .people-strip').forEach(function (sc) {
      if (sc.parentNode && sc.parentNode.classList.contains('scroller')) return;
      var wrap = document.createElement('div');
      wrap.className = 'scroller';
      sc.parentNode.insertBefore(wrap, sc);
      wrap.appendChild(sc);
      var mk = function (dir) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'scroller-arrow scroller-arrow-' + dir;
        b.setAttribute('aria-label', dir === 'left' ? 'Scroll left' : 'Scroll right');
        b.innerHTML = dir === 'left' ? '‹' : '›';
        b.addEventListener('click', function () {
          sc.scrollBy({ left: (dir === 'left' ? -1 : 1) * sc.clientWidth * 0.8, behavior: 'smooth' });
        });
        return b;
      };
      wrap.appendChild(mk('left'));
      wrap.appendChild(mk('right'));
      var update = function () {
        var max = sc.scrollWidth - sc.clientWidth;
        wrap.classList.toggle('no-scroll', max <= 4);
        wrap.classList.toggle('at-start', sc.scrollLeft <= 2);
        wrap.classList.toggle('at-end', sc.scrollLeft >= max - 2);
      };
      sc.addEventListener('scroll', update, { passive: true });
      window.addEventListener('resize', update);
      // Images load late and change scrollWidth; recheck shortly after.
      setTimeout(update, 60); setTimeout(update, 600);
      update();
    });
  }
  global.enhanceScrollers = enhanceScrollers;

  /* ── Secondary sources on a detail view ───────────────────────────────────
     Price, MyAnimeList score, opening/ending themes and episode dates come
     from smaller APIs that sit outside the IGDB/TMDB/Kitsu core. They are
     fetched only after the detail view has already rendered, so a slow or
     missing source costs nothing: the block simply never appears.

     One helper serves both detail views (games in home.js, everything else in
     media-browse.js) so the two stay in step. */

  function enrichNum(n) {
    return typeof n === 'number' && isFinite(n) ? n.toLocaleString() : '';
  }

  // "Fri 18 Sep" for something upcoming, "18 Sep 2025" once it has aired.
  function enrichDate(iso, upcoming) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, upcoming
      ? { weekday: 'short', day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // "S02E10" - or nothing at all for specials and TV movies, which carry a
  // season but no episode number.
  function enrichEpisodeCode(ep) {
    if (!ep || ep.season == null || ep.number == null) return '';
    var pad = function (v) { return (v < 10 ? '0' : '') + v; };
    return 'S' + pad(ep.season) + 'E' + pad(ep.number);
  }

  function enrichEpisodeLine(label, ep, upcoming) {
    if (!ep) return '';
    var code = enrichEpisodeCode(ep);
    var when = enrichDate(ep.airdate, upcoming);
    var title = ep.name ? '“' + esc(ep.name) + '”' : '';
    var bits = [code, title].filter(Boolean).join(' ');
    if (!bits && !when) return '';
    return '<p class="detail-ep">' +
      '<span class="detail-ep-label">' + esc(label) + '</span>' +
      '<span class="detail-ep-body">' + bits +
        (when ? '<span class="detail-ep-when">' + esc(when) + '</span>' : '') +
      '</span></p>';
  }

  function enrichSource(text, href) {
    var inner = href
      ? '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(text) + ' ↗</a>'
      : esc(text);
    return '<p class="detail-src">' + inner + '</p>';
  }

  function enrichDealHtml(deal) {
    if (!deal || !deal.price) return '';
    // Currency is stated outright: CheapShark quotes US dollars regardless of
    // where the visitor is, and an unlabelled "$9.99" would imply otherwise.
    var price = '$' + esc(deal.price) + ' USD' + (deal.store ? ' at ' + esc(deal.store) : '');
    var head = deal.url
      ? '<a class="detail-deal-price" href="' + esc(deal.url) + '" target="_blank" rel="noopener noreferrer">' + price + ' ↗</a>'
      : '<span class="detail-deal-price">' + price + '</span>';
    var was = (deal.retail && deal.percentOff > 0)
      ? '<span class="detail-deal-was">was $' + esc(deal.retail) + ' · ' + esc(String(deal.percentOff)) + '% off</span>'
      : '';
    return '<div class="detail-section">' +
      '<h3 class="detail-h">Best price today</h3>' +
      '<p class="detail-deal">' + head + was + '</p>' +
      enrichSource('Prices from CheapShark', 'https://www.cheapshark.com/') +
      '</div>';
  }

  function enrichMalHtml(mal) {
    if (!mal || mal.score == null) return '';
    var rows = '';
    var votes = enrichNum(mal.scoredBy);
    rows += '<div class="detail-prov-row"><span class="detail-prov-label">Score</span>' +
      '<span class="detail-prov-value"><strong>' + esc(mal.score.toFixed(2)) + '</strong><span class="dr-sub">/10</span>' +
      (votes ? ' <span class="detail-prov-note">from ' + esc(votes) + ' members</span>' : '') +
      '</span></div>';
    if (mal.rank) {
      rows += '<div class="detail-prov-row"><span class="detail-prov-label">Rank</span>' +
        '<span class="detail-prov-value">#' + esc(String(mal.rank)) + '</span></div>';
    }
    if (mal.studios && mal.studios.length) {
      rows += '<div class="detail-prov-row"><span class="detail-prov-label">Studio</span>' +
        '<span class="detail-prov-value">' + esc(mal.studios.join(', ')) + '</span></div>';
    }
    if (mal.broadcast) {
      rows += '<div class="detail-prov-row"><span class="detail-prov-label">Airs</span>' +
        '<span class="detail-prov-value">' + esc(mal.broadcast) + '</span></div>';
    }
    return '<div class="detail-section">' +
      '<h3 class="detail-h">On MyAnimeList</h3>' +
      '<div class="detail-providers">' + rows + '</div>' +
      enrichSource('View on MyAnimeList', mal.url) +
      '</div>';
  }

  function enrichThemesHtml(themes) {
    if (!themes || !themes.length) return '';
    // An ordered list, because openings and endings genuinely come in order.
    var items = themes.map(function (t) {
      return '<li class="detail-theme">' +
        '<span class="detail-theme-label">' + esc(t.label) + '</span>' +
        '<span class="detail-theme-title">' + esc(t.title) + '</span>' +
        (t.artists ? '<span class="detail-theme-artist">' + esc(t.artists) + '</span>' : '') +
        '</li>';
    }).join('');
    return '<div class="detail-section">' +
      '<h3 class="detail-h">Openings and endings</h3>' +
      '<ol class="detail-themes">' + items + '</ol>' +
      enrichSource('Themes from AnimeThemes', 'https://animethemes.moe/') +
      '</div>';
  }

  function enrichEpisodesHtml(eps) {
    if (!eps) return '';
    var body = enrichEpisodeLine('Next', eps.next, true) +
               enrichEpisodeLine('Last aired', eps.previous, false);
    if (!body) return '';
    // Only say a show has finished when TVmaze is sure of it.
    var note = (!eps.next && eps.status === 'Ended')
      ? '<p class="detail-ep-note">This show has finished airing.</p>' : '';
    return '<div class="detail-section">' +
      '<h3 class="detail-h">Episodes</h3>' + body + note +
      enrichSource('Episode dates from TVmaze', eps.url) +
      '</div>';
  }

  /**
   * Fetch the secondary sources for one title and append whatever came back.
   * Returns a cancel function - call it when the detail view closes so a slow
   * response cannot write into a modal the visitor has already left.
   */
  function mountEnrichment(container, kind, id) {
    var cancelled = false;
    if (!container || !kind || !id) return function () {};

    apiFetch('/enrich/' + kind + '/' + encodeURIComponent(id))
      .then(function (r) { return r && r.ok ? r.json() : null; })
      .then(function (data) {
        if (cancelled || !data || !container.isConnected) return;

        var html = kind === 'game'
          ? enrichDealHtml(data.deal)
          : kind === 'anime'
            ? enrichMalHtml(data.mal) + enrichThemesHtml(data.themes)
            : enrichEpisodesHtml(data.episodes);
        if (!html) return; // Nothing to say, so nothing is added.

        // Straight after the library panel: saving is what you came to do, so a
        // long list of themes must never push it down the page.
        var anchorEl = container.querySelector('.title-top') || container.querySelector('.add-to-list');
        if (anchorEl && anchorEl.parentNode) {
          // nosemgrep: typescript.react.security.audit.react-unsanitized-method.react-unsanitized-method -- html is built only from esc()-escaped values above
          anchorEl.insertAdjacentHTML('afterend', html);
        } else {
          // nosemgrep: typescript.react.security.audit.react-unsanitized-method.react-unsanitized-method -- html is built only from esc()-escaped values above
          container.insertAdjacentHTML('beforeend', html);
        }
      })
      .catch(function () { /* Secondary data only - the page is already usable. */ });

    return function () { cancelled = true; };
  }

  global.mountEnrichment = mountEnrichment;

  // ── Loading skeletons ─────────────────────────────────────────────────────
  // Shared placeholders so every data view (browse, collection, profiles) shows
  // the same shimmer while it loads, not just the search grids.
  function skeletonCards(n) {
    var one = '<div class="skeleton-card"><div class="skeleton skel-poster"></div>' +
      '<div class="skel-info"><div class="skeleton skel-line w80"></div><div class="skeleton skel-line w50"></div></div></div>';
    return new Array(Math.max(1, n || 10)).fill(one).join('');
  }
  function skeletonRows(n) {
    var one = '<div class="skel-row"><div class="skeleton skel-row-img"></div>' +
      '<div class="skel-row-body"><div class="skeleton skel-line w50"></div><div class="skeleton skel-line w80"></div></div>' +
      '<div class="skeleton skel-row-badge"></div></div>';
    return new Array(Math.max(1, n || 6)).fill(one).join('');
  }
  function showSkeleton(target, kind, n) {
    var el = typeof target === 'string' ? document.getElementById(target) : target;
    if (!el) return;
    el.innerHTML = (kind === 'rows') ? skeletonRows(n) : skeletonCards(n);
  }
  global.skeletonCards = skeletonCards;
  global.skeletonRows = skeletonRows;
  global.showSkeleton = showSkeleton;

  // ── Top navigation progress bar ───────────────────────────────────────────
  // Gives every page-to-page navigation immediate feedback, and completes when
  // the incoming page finishes loading.
  var progressBar = null, progressTimer = null;
  function ensureProgressBar() {
    if (progressBar) return progressBar;
    progressBar = document.createElement('div');
    progressBar.className = 'top-progress';
    document.body.appendChild(progressBar);
    return progressBar;
  }
  function startTopProgress() {
    var bar = ensureProgressBar();
    clearTimeout(progressTimer);
    bar.classList.remove('done');
    bar.style.transition = 'none';
    bar.style.width = '0%';
    bar.style.opacity = '1';
    // force reflow so the width reset applies before we animate
    void bar.offsetWidth;
    bar.style.transition = 'width 8s cubic-bezier(0.1, 0.7, 0.1, 1), opacity 0.3s';
    bar.style.width = '90%';
  }
  function finishTopProgress() {
    if (!progressBar) return;
    var bar = progressBar;
    bar.style.transition = 'width 0.25s ease, opacity 0.4s ease 0.2s';
    bar.style.width = '100%';
    bar.style.opacity = '0';
    progressTimer = setTimeout(function () { bar.style.width = '0%'; }, 600);
  }
  function mountTopProgress() {
    if (typeof document === 'undefined' || !document.body) return;
    ensureProgressBar();
    if (document.readyState === 'complete') { /* already loaded, no bar */ }
    else { startTopProgress(); window.addEventListener('load', finishTopProgress); }
    // Immediate feedback when leaving for another internal page.
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (a.target === '_blank' || a.hasAttribute('download') || href[0] === '#' ||
          /^(mailto:|tel:|javascript:)/i.test(href)) return;
      if (a.origin && a.origin !== location.origin) return;
      startTopProgress();
    }, true);
    // Pages can now come back instantly from the back/forward cache. If the
    // user signed in or out on another page since this one was rendered, its
    // content is for the wrong account, so load it fresh instead.
    function accountKey() {
      var u = getStoredUser();
      return getToken() ? 'user:' + ((u && u.id) || '') : 'guest';
    }
    var accountAtRender = accountKey();
    window.addEventListener('pageshow', function (e) {
      if (!e.persisted) return;
      finishTopProgress();
      if (accountKey() !== accountAtRender) location.reload();
    });
  }
  global.startTopProgress = startTopProgress;
  global.finishTopProgress = finishTopProgress;

  // ── Reduced motion: hold animated avatars on their first frame ────────────
  // An animated GIF inside an <img> cannot be paused from CSS, and avatars show
  // up in followers lists and search results where a grid of looping pictures is
  // exactly the motion someone with the preference set has asked not to see.
  // Frame one is painted to a canvas and swapped in, so the picture still shows,
  // it just holds still. Only uploaded (same-origin data:) GIFs are touched;
  // a remote one would taint the canvas and is left alone.
  function freezeAnimatedAvatars() {
    if (typeof document === 'undefined' || !document.body || !global.matchMedia) return;
    if (!global.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    function freeze(img) {
      if (!img || img.getAttribute('data-still') === '1') return;
      var src = img.getAttribute('src') || '';
      // Uploaded avatars now come from their own cacheable URL rather than as a
      // data URI, so the animated ones are flagged with t=gif rather than being
      // recognisable from the source itself.
      var inline = src.slice(0, 15).toLowerCase() === 'data:image/gif;';
      var hosted = src.indexOf('/avatar?') !== -1 && src.indexOf('t=gif') !== -1;
      if (!inline && !hosted) return;
      img.setAttribute('data-still', '1');

      function paintFrom(source) {
        try {
          var c = document.createElement('canvas');
          c.width = source.naturalWidth || 128;
          c.height = source.naturalHeight || 128;
          c.getContext('2d').drawImage(source, 0, 0);
          img.src = c.toDataURL('image/png');
        } catch (_) { /* tainted or not decodable: leave it animating */ }
      }

      if (inline) {
        if (img.complete && img.naturalWidth) paintFrom(img);
        else img.addEventListener('load', function () { paintFrom(img); }, { once: true });
        return;
      }
      // A hosted avatar is cross-origin, so it has to be re-fetched with CORS
      // before a canvas will let us read it back. The route sends
      // Access-Control-Allow-Origin for exactly this.
      var probe = new Image();
      probe.crossOrigin = 'anonymous';
      probe.onload = function () { paintFrom(probe); };
      probe.src = src;
    }

    function scan(node) {
      if (!node || node.nodeType !== 1) return;
      if (node.tagName === 'IMG') freeze(node);
      if (!node.querySelectorAll) return;
      var imgs = node.querySelectorAll('img');
      for (var i = 0; i < imgs.length; i++) freeze(imgs[i]);
    }

    scan(document.body);
    // Avatars arrive with async renders, so catch the ones that land later too.
    try {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var added = muts[i].addedNodes;
          for (var j = 0; j < added.length; j++) scan(added[j]);
        }
      }).observe(document.body, { childList: true, subtree: true });
    } catch (_) {}
  }
  global.freezeAnimatedAvatars = freezeAnimatedAvatars;

  if (typeof document !== 'undefined') {
    initSentry(); // set up as early as possible so init-time errors are caught
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        initDensity();
        mountTopProgress();
        mountAppNav();
        mountPageHeader();
        mountGlobalSearch();
        mountAppFooter();
        freezeAnimatedAvatars();
        initAnalytics();
      });
    } else {
      initDensity();
      mountTopProgress();
      mountAppNav();
      mountPageHeader();
      mountGlobalSearch();
      mountAppFooter();
      freezeAnimatedAvatars();
      initAnalytics();
    }
  }

  global.esc = esc;
  global.API_BASE = API_BASE;
  global.getToken = getToken;
  global.ensureSession = ensureSession;
  global.getStoredUser = getStoredUser;
  global.calculateLevel = calculateLevel;
  global.authHeaders = authHeaders;
  global.apiFetch = apiFetch;
  global.clearSession = clearSession;
  global.announce = announce;
  global.openModal = openModal;
  global.closeModal = closeModal;
  global.bindModal = bindModal;
  global.bindActivatableCards = bindActivatableCards;
  global.cardAttrs = cardAttrs;
  global.safeNextUrl = safeNextUrl;
  global.authUrlWithNext = authUrlWithNext;
  global.requireAuth = requireAuth;
  global.requireAuthAsync = requireAuthAsync;
  global.redirectAfterLogin = redirectAfterLogin;
  global.logoutToAuth = logoutToAuth;
  global.logout = logout;
  global.mountAppNav = mountAppNav;
  global.toast = toast;
  global.describeApiError = describeApiError;
  global.notify = notify;
  global.confirmAction = confirmAction;
  global.getDensity = getDensity;
  global.applyDensity = applyDensity;
  global.initDensity = initDensity;
  global.mediaTypeLabel = mediaTypeLabel;
  global.statusLabel = statusLabel;
  global.statusOptions = statusOptions;
  // Shared button-loading state: spinner + text swap while an action is in
  // flight, restored exactly afterwards. One helper so every Save/Add/Delete
  // button in the app gets the same feedback instead of each screen inventing
  // its own "disable and rewrite textContent" pattern.
  function setBtnLoading(btn, loading, label) {
    if (!btn) return;
    if (loading) {
      if (btn.dataset.idleHtml == null) btn.dataset.idleHtml = btn.innerHTML;
      btn.disabled = true;
      btn.classList.add('is-loading');
      btn.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span><span>' + (label || 'Working…') + '</span>';
    } else {
      btn.disabled = false;
      btn.classList.remove('is-loading');
      if (btn.dataset.idleHtml != null) { btn.innerHTML = btn.dataset.idleHtml; delete btn.dataset.idleHtml; }
    }
  }
  global.setBtnLoading = setBtnLoading;

  global.bindScoreInput = bindScoreInput;
  global.scoreMeterHTML = scoreMeterHTML;
  global.bindScoreMeter = bindScoreMeter;
  // n -> "Fire" (0 = Trash .. 10 = Peak), or '' for no score. Shared with every
  // badge that shows a saved score, so the same vocabulary reads everywhere.
  global.scoreWord = function (n) {
    if (n == null || n === '') return '';
    var i = Math.round(Number(n));
    return (i >= 0 && i <= 10) ? SCORE_WORDS[i] : '';
  };
  // The number + word badge shown on collection rows (coll-score-badge). One
  // place for the markup so every list renders a saved score the same way.
  global.scoreBadgeHTML = function (score) {
    if (score == null || score === '') return '<div class="coll-score-badge is-empty">–</div>';
    var word = global.scoreWord(score);
    return '<div class="coll-score-badge"><span class="csb-num">' + score + '</span>' +
      (word ? '<span class="csb-word">' + word + '</span>' : '') + '</div>';
  };
  global.MEDIA_STATUS_KEYS = STATUS_KEYS;
})(typeof window !== 'undefined' ? window : globalThis);



/* ── When a search overrules the sort and filters ────────────────────────────
   Searching does not mean the same thing at every provider. TMDB's search
   endpoint takes a query and nothing else, so a search throws away the sort and
   every filter. IGDB's search brings its own relevance order and refuses an
   explicit sort, but keeps filters. Kitsu keeps both, except that "popularity"
   during a search is really relevance.

   None of that is guessable from the browser, and hardcoding it here would
   drift the first time a provider changed, so the server says what it honoured
   and this reflects it. The controls stay put and stay readable - they are
   disabled, not hidden, because a control that vanishes reads as a bug - and a
   line underneath says why, with the one action that gives them back. */

function sortSearchResults(items, sortKey, sortOrder) {
    if (!Array.isArray(items)) return [];
    var direction = sortOrder === 'asc' ? 1 : -1;
    var key = sortKey === 'coming' ? 'release' : sortKey;
    if (sortKey === 'coming') direction = 1;

    function value(item) {
        if (key === 'name') return String((item && item.name) || '');
        if (key === 'release') {
            var rawDate = item && (item.released || item.release_date || item.first_air_date);
            if (!rawDate && item && item.first_release_date) return Number(item.first_release_date) * 1000;
            var timestamp = rawDate ? new Date(rawDate).getTime() : NaN;
            return Number.isFinite(timestamp) ? timestamp : null;
        }
        if (key === 'rating') {
            var rating = item && (item.rating != null ? item.rating : item.metacritic_score);
            return Number.isFinite(Number(rating)) ? Number(rating) : null;
        }
        var popularity = item && (item.popularity != null ? item.popularity :
            item.rating_count != null ? item.rating_count : item.total_rating_count);
        return Number.isFinite(Number(popularity)) ? Number(popularity) : null;
    }

    return items.slice().sort(function (a, b) {
        var av = value(a), bv = value(b);
        if (key === 'name') return direction * av.localeCompare(bv, undefined, { sensitivity: 'base' });
        if (av == null && bv == null) return String(a.name || '').localeCompare(String(b.name || ''));
        if (av == null) return 1;
        if (bv == null) return -1;
        return av === bv ? String(a.name || '').localeCompare(String(b.name || '')) : direction * (av - bv);
    });
}

function applyQueryStateNotice(state) {
    var notice = document.getElementById('queryStateNotice');
    if (!notice) {
        var host = document.querySelector('.search-container');
        if (!host) return;
        notice = document.createElement('p');
        notice.id = 'queryStateNotice';
        notice.className = 'query-state-notice';
        notice.hidden = true;
        host.appendChild(notice);
    }

    var sortEl = document.getElementById('sortBy');
    var filterBtn = document.getElementById('filterBtn');
    var sortState = (state && state.sortState) || 'applied';
    var filtersOff = state && state.filtersApplied === false;

    /* Disabled only when nothing the control offers would work. When it is just
       this choice that does not apply, the select stays usable - otherwise
       picking the sort that would have worked becomes impossible. */
    var sortDead = sortState === 'unavailable';
    if (sortEl) {
        sortEl.disabled = sortDead;
        sortEl.classList.toggle('is-locked', sortState !== 'applied');
        if (sortDead) sortEl.title = 'Search results come back in best-match order. Clear the search to sort.';
        else if (sortState === 'ignored') sortEl.title = 'Best match orders these results. Another sort will still apply.';
        else sortEl.removeAttribute('title');
    }
    if (filterBtn) {
        filterBtn.disabled = !!filtersOff;
        filterBtn.classList.toggle('is-locked', !!filtersOff);
        if (filtersOff) filterBtn.title = 'This search cannot be filtered. Clear it to use filters.';
        else filterBtn.removeAttribute('title');
    }

    // Touch users cannot hover a disabled control to learn why it is locked.
    // Keep the explanation visible until the search is cleared.
    notice.hidden = !(sortDead || filtersOff);
    notice.textContent = filtersOff
      ? (sortDead ? 'Search uses best match. Clear your search to use filters and sorting.' : 'Search filters are unavailable. Sorting still applies.')
      : sortDead ? 'Search results are ordered by best match. Clear your search to sort.' : '';
    var filterPanel = document.getElementById('filterSection');
    if (filtersOff && filterPanel) filterPanel.classList.add('hidden');
    var filterTokens = document.querySelector('.browse-tokens');
    if (filterTokens) filterTokens.hidden = !!filtersOff;
}

/* Reads the two headers the list endpoints set. Absent headers mean the caller
   is talking to something that does not report state, so nothing is claimed. */
function queryStateFrom(response) {
    var sort = response.headers.get('X-Sort-State');
    var filters = response.headers.get('X-Filters-Applied');
    if (sort === null && filters === null) return null;
    return { sortState: sort || 'applied', filtersApplied: filters !== '0' };
}

/* ── What is already in the library ──────────────────────────────────────────
   Browse and search pages ask this to show that a title is already tracked, so
   nobody adds the same thing three times wondering whether it took. Loaded once
   per page from a small refs-only endpoint and kept up to date in memory as the
   user adds or edits, rather than re-fetched after every change. */
var __libraryIndex = null;

async function loadLibraryIndex(force) {
    if (__libraryIndex && !force) return __libraryIndex;
    if (typeof isGuest === 'function' && isGuest()) { __libraryIndex = {}; return __libraryIndex; }
    try {
        var r = await apiFetch('/user/games/refs');
        if (!r.ok) { __libraryIndex = {}; return __libraryIndex; }
        var rows = await r.json();
        var map = {};
        (Array.isArray(rows) ? rows : []).forEach(function (x) { if (x && x.ref) map[x.ref] = x; });
        __libraryIndex = map;
    } catch (e) {
        // No index just means no badges; browsing must still work.
        __libraryIndex = {};
    }
    return __libraryIndex;
}

function libraryEntry(ref) {
    return (__libraryIndex && ref) ? (__libraryIndex[ref] || null) : null;
}

function setLibraryEntry(ref, entry) {
    if (!__libraryIndex) __libraryIndex = {};
    if (entry) __libraryIndex[ref] = Object.assign({}, __libraryIndex[ref] || {}, entry, { ref: ref });
    else delete __libraryIndex[ref];
}

/* Ownership on a browse card is shown by the quick-add control turning into a
   tick, so the separate score chip in the corner was saying the same thing
   twice and cluttering the artwork. Kept as a no-op so existing callers and the
   refresh below stay valid. */
function ownedBadgeHtml(ref) {
    return '';
}

/* Update one card in place after an add or edit, so the badge appears without
   reloading the grid and losing the user's place. */
function refreshOwnedBadge(ref) {
    var cards = document.querySelectorAll('.game-card[data-game-id="' + (window.CSS && CSS.escape ? CSS.escape(ref) : ref) + '"]');
    for (var i = 0; i < cards.length; i++) {
        var wrap = cards[i].querySelector('.game-image-wrapper');
        if (!wrap) continue;
        var existing = wrap.querySelector('.card-owned');
        if (existing) existing.remove();
        var html = ownedBadgeHtml(ref);
        // nosemgrep: typescript.react.security.audit.react-unsanitized-method.react-unsanitized-method -- built from esc()-escaped values in ownedBadgeHtml
        if (html) wrap.insertAdjacentHTML('beforeend', html);
    }
}

/* ── Forgiving text matching ─────────────────────────────────────────────────
   Used for searching your own collection, where an exact substring match is a
   bad deal: it fails on a typo, on words out of order, and on any punctuation
   the title happens to spell differently. "dark knight the", "darkknight" and
   "dark knght" should all find The Dark Knight. */

function normalizeText(value) {
    return String(value == null ? '' : value)
        .toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')  // strip accents
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/* Edit distance, but stop as soon as it exceeds `max` - the answer past that
   point is "not close", and computing how far is wasted work. */
function withinEditDistance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return false;
    var prev = [], curr = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
        curr[0] = i;
        var best = curr[0];
        for (j = 1; j <= b.length; j++) {
            curr[j] = Math.min(
                prev[j] + 1,
                curr[j - 1] + 1,
                prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
            );
            if (curr[j] < best) best = curr[j];
        }
        if (best > max) return false;
        prev = curr.slice();
    }
    return prev[b.length] <= max;
}

function tokenMatches(token, word) {
    if (word.indexOf(token) === 0 || token.indexOf(word) === 0) return true;
    if (word.indexOf(token) !== -1) return true;
    // Only allow a typo once a word is long enough for one to be unambiguous.
    if (token.length < 4) return false;
    return withinEditDistance(word, token, token.length >= 7 ? 2 : 1);
}

/* True when `query` is a plausible way of asking for `text`. */
function fuzzyMatches(text, query) {
    var q = normalizeText(query);
    if (!q) return true;
    var t = normalizeText(text);
    if (!t) return false;
    if (t.indexOf(q) !== -1) return true;
    // Ignoring spaces catches "darkknight" and "star wars" written as one word.
    if (t.replace(/ /g, '').indexOf(q.replace(/ /g, '')) !== -1) return true;

    var words = t.split(' ');
    return q.split(' ').every(function (token) {
        return words.some(function (word) { return tokenMatches(token, word); });
    });
}
