/* Home: the front of the shop.

   Signed in, the first thing you meet is your own bookcase: what you're in the
   middle of faces out, what you've planned and what you've finished stand
   spine-out beside each other. It all comes from ONE bulk fetch (/api/user/games).
   Below it: what friends took off the shelf, the charts (one per category, never
   merged, because they are different kinds of thing), and what's out next by date.
   Signed out, the bookcase holds what is popular right now. */
(function () {
  var API = (typeof API_BASE === 'string' && API_BASE) ? API_BASE : '/api';
  // Every data call goes through apiFetch so it drives the top progress bar
  // and carries the session. Falls back to plain fetch only if common.js
  // somehow missed.
  var api = (typeof apiFetch === 'function')
    ? apiFetch
    : function (path, opts) { return fetch(API + path, opts); };
  var token = (typeof getToken === 'function') ? getToken() : '';
  var isGuest = !token;
  var user = (typeof getStoredUser === 'function') ? getStoredUser() : null;

  var PAGE_FOR = { movie: 'movies.html', series: 'series.html', anime: 'anime.html', game: 'home.html' };
  var LABEL_PLURAL = { movie: 'Movies', series: 'Shows', anime: 'Anime', game: 'Games' };
  var CAT_ORDER = ['movie', 'series', 'anime', 'game'];

  function esc(s) {
    if (typeof window.esc === 'function') return window.esc(s);
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // ── Hero ─────────────────────────────────────────────────────────────────
  function catCountsHtml(byCat) {
    return '<div class="dash-hero-counts">' + CAT_ORDER.map(function (cat) {
      return '<a class="cat-stat" data-cat="' + cat + '" href="library.html?media=' + cat + '" title="View your ' + esc(LABEL_PLURAL[cat]) + '">' +
        '<span class="cs-num">' + (byCat[cat] || 0) + '</span><span class="cs-label">' + LABEL_PLURAL[cat] + '</span></a>';
    }).join('') + '</div>';
  }

  function guestCategoriesHtml() {
    var hrefs = { movie: 'movies.html', series: 'series.html', anime: 'anime.html', game: 'home.html' };
    return '<nav class="dash-hero-counts dash-guest-categories" aria-label="Browse by category">' + CAT_ORDER.map(function (cat) {
      return '<a class="cat-stat" data-cat="' + cat + '" href="' + hrefs[cat] + '"><span class="cs-label">' + LABEL_PLURAL[cat] + '</span></a>';
    }).join('') + '</nav>';
  }

  // ── The bookcase ─────────────────────────────────────────────────────────
  function toSpine(g) {
    var mt = g.media_type || 'game';
    var episodic = (mt === 'series' || mt === 'anime') && g.episode_count;
    return {
      ref: g.media_ref, name: g.name, img: g.background_image, media: mt, score: g.score, status: g.status,
      progress: g.progress, episodes: episodic ? g.episode_count : 0, note: g.notes,
      actions: g.status === 'plan_to_play'
        ? '<button type="button" class="btn dash-start" data-id="' + esc(g.game_id) + '">Start it now</button>' : ''
    };
  }
  function byRecent(a, b) { return new Date(b.updated_at || 0) - new Date(a.updated_at || 0); }
  function withStatus(status) { return libCache.filter(function (g) { return g.status === status; }).sort(byRecent); }

  // One compartment of the bookcase: a label, then a row of cases.
  function bayHtml(id, title, count, inner, extra) {
    return '<section class="bay" id="' + id + '" data-tray><div class="bay-head"><h2 class="bay-title">' + esc(title) + '</h2>' +
      (count ? '<span class="bay-count">' + count + '</span>' : '') + (extra || '') + '</div>' + inner + '</section>';
  }
  function spineRow(items, slot) {
    var draw = typeof window.spinesHtml === 'function' ? window.spinesHtml : null;
    return draw ? '<div class="spine-row">' + draw(items) + (slot || '') + '</div>' : '';
  }
  function slotHtml(href, text) { return '<a class="spine-slot" href="' + href + '"><span>' + esc(text) + '</span></a>'; }

  // A case facing out, with its price tag on the shelf edge below it.
  function faceHtml(g) {
    var mt = g.media_type || 'game';
    var href = 'title.html?ref=' + encodeURIComponent(g.media_ref);
    var episodic = (mt === 'series' || mt === 'anime') && g.episode_count;
    var at = g.progress || 0;
    var where = episodic ? 'Ep. ' + at + ' of ' + esc(g.episode_count) : (mt === 'game' ? 'Playing' : 'Watching');
    return '<div class="face" data-media="' + mt + '">' +
      '<a class="face-cover" href="' + href + '" tabindex="-1" aria-hidden="true"><img src="' + esc(g.background_image || '/img/no-image.svg') + '" alt="" loading="lazy" onerror="this.src=\'/img/no-image.svg\'">' +
        (episodic ? '<span class="face-bar"><span style="width:' + Math.min(100, Math.round(at / g.episode_count * 100)) + '%"></span></span>' : '') + '</a>' +
      '<div class="face-tag"><a class="face-name" href="' + href + '">' + esc(g.name) + '</a><span class="face-where">' + where + '</span>' +
        (episodic && at < g.episode_count
          ? '<button type="button" class="face-plus dash-plus" data-id="' + esc(g.game_id) + '" aria-label="Mark one more episode of ' + esc(g.name) + ' watched" title="Watched one more">+1</button>' : '') +
      '</div></div>';
  }

  function renderBookcase() {
    var host = document.getElementById('dashShelf');
    if (!host) return;
    var now = withStatus('playing'), next = withStatus('plan_to_play'), done = withStatus('completed');
    if (!libCache.length) { return; }
    host.innerHTML =
      (now.length ? bayHtml('bayNow', 'In progress', now.length, '<div class="face-row">' + now.slice(0, 16).map(faceHtml).join('') + '</div>') : '') +
      '<div class="bay-pair">' +
        bayHtml('bayNext', 'Up next', next.length, spineRow(next.slice(0, 40).map(toSpine), next.length > 40 ? slotHtml('library.html?status=plan_to_play', 'See all ' + next.length) : slotHtml('movies.html', 'Add a title'))) +
        bayHtml('bayDone', 'Finished', done.length, spineRow(done.slice(0, 40).map(toSpine), done.length > 40 ? slotHtml('library.html?status=completed', 'See all ' + done.length) : done.length ? '' : slotHtml('library.html', 'Nothing yet'))) +
      '</div>';
    var pick = document.getElementById('dashPick');
    if (pick) pick.hidden = next.length < 2;
    if (typeof window.enhanceScrollers === 'function') window.enhanceScrollers(host);
  }
  function guestShelf(items) {
    var host = document.getElementById('dashShelf');
    if (!host) return;
    host.innerHTML = bayHtml('bayGuest', 'Popular right now', 0, spineRow(items, slotHtml('auth.html', 'Yours next')));
    if (typeof window.enhanceScrollers === 'function') window.enhanceScrollers(host);
  }

  function renderHero(weekCount, byCat) {
    var el = document.getElementById('dashHero');
    if (!el) return;
    if (isGuest) {
      el.innerHTML = '<div class="dash-hero-inner">' +
        '<h2 class="dash-hero-title">Everything you’ve watched and played, on one shelf</h2>' +
        '<p class="dash-hero-sub">Track movies, shows, anime, and games. Rate them, keep your place in a series, and see what your friends are into.</p>' +
        guestCategoriesHtml() +
        '<div class="dash-hero-cta">' +
          '<a class="btn btn-primary" href="auth.html">Create a free account</a>' +
          '<a class="btn btn-secondary" href="movies.html">Browse without an account</a>' +
        '</div>' +
      '</div><div class="bookcase" id="dashShelf"><div class="bay"></div></div>';
      return;
    }
    var name = (user && (user.display_name || user.username)) || 'back';
    var total = byCat ? (byCat.movie + byCat.series + byCat.anime + byCat.game) : 0;
    var canPick = withStatus('plan_to_play').length > 1;
    var sub;
    if (weekCount > 0) {
      sub = 'You’ve finished ' + weekCount + (weekCount === 1 ? ' title' : ' titles') + ' this week.' + (canPick ? ' Can’t choose what’s next? Let the shelf decide.' : ' Pick up where you left off, or find something new below.');
    } else if (!total) {
      sub = 'Your library is empty. Search for something you’ve watched or played to start tracking it.';
    } else {
      sub = 'Pick up where you left off, or ' + (canPick ? 'let the shelf choose for you.' : 'find something new below.');
    }
    el.innerHTML = '<div class="dash-hero-inner">' +
      '<h2 class="dash-hero-title">Welcome back, ' + esc(name) + '</h2>' +
      '<p class="dash-hero-sub">' + esc(sub) + '</p>' +
      (total ? catCountsHtml(byCat) : '') +
      '<div class="dash-hero-cta"><button type="button" class="btn btn-primary" id="dashPick" hidden>Pick something for me</button>' +
        '<a class="btn btn-secondary" href="library.html">Open my library</a></div>' +
    '</div>' + (libCache.length ? '<div class="bookcase" id="dashShelf"></div>' : '');
    renderBookcase();
  }
  // Small public seam for the real DOM renderer used by unit tests.
  window.renderDashboardHeroForTest = renderHero;

  var libCache = [];

  // Refreshes the bookcase after a change without losing your place in a row.
  function refreshBookcase() {
    var row = document.querySelector('#bayNow .face-row'), left = row ? row.scrollLeft : 0;
    if (window.MGLShelf) window.MGLShelf.close();
    renderBookcase();
    row = document.querySelector('#bayNow .face-row');
    if (row) row.scrollLeft = left;
  }

  document.addEventListener('click', function (e) {
    if (!e.target.closest('#dashPick') || !window.MGLShelf) return;
    var btn = e.target.closest('#dashPick');
    btn.disabled = true;
    window.MGLShelf.pick(document.getElementById('bayNext')).then(function () { btn.disabled = false; });
  });

  document.addEventListener('click', async function (e) {
    var btn = e.target.closest('.dash-start');
    if (!btn) return;
    var g = libCache.find(function (x) { return String(x.game_id) === btn.dataset.id; });
    if (!g) return;
    btn.disabled = true;
    try {
      var r = await api('/user/games/' + encodeURIComponent(g.game_id), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'playing', score: g.score == null ? null : g.score })
      });
      if (!r.ok) throw new Error('not saved');
      g.status = 'playing'; g.updated_at = new Date().toISOString();
      refreshBookcase();
      if (typeof toast === 'function') toast('“' + g.name + '” moved to In progress.', 'success');
    } catch (_) {
      btn.disabled = false;
      if (typeof toast === 'function') toast('Could not move that. Please try again.', 'error');
    }
  });

  document.addEventListener('click', async function (e) {
    var btn = e.target.closest('.dash-plus');
    if (!btn) return;
    e.preventDefault();
    var id = btn.dataset.id;
    var g = libCache.find(function (x) { return String(x.game_id) === String(id); });
    if (!g) return;
    var next = (g.progress || 0) + 1;
    var status = g.status;
    if (next >= g.episode_count && status === 'playing') status = 'completed';
    btn.disabled = true;
    try {
      var r = await api('/user/games/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: status, score: g.score == null ? null : g.score, progress: next })
      });
      if (r.ok) {
        g.progress = next; g.status = status; g.updated_at = new Date().toISOString();
        refreshBookcase();
        var again = document.querySelector('.dash-plus[data-id="' + id + '"]');
        if (again) again.focus({ preventScroll: true });
        if (typeof toast === 'function') toast(next >= g.episode_count ? '“' + g.name + '” completed!' : 'Marked episode ' + next, 'success');
      } else {
        btn.disabled = false;
        if (typeof toast === 'function') toast('Could not update progress.', 'error');
      }
    } catch (_) { btn.disabled = false; }
  });

  // ── Library counts (feeds the hero pills) ────────────────────────────────
  function computeCatCounts() {
    var byCat = { movie: 0, series: 0, anime: 0, game: 0 };
    libCache.forEach(function (g) {
      var mt = g.media_type || 'game';
      if (byCat[mt] != null) byCat[mt]++;
    });
    return byCat;
  }

  function completedThisWeek() {
    var weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return libCache.filter(function (g) {
      return g.status === 'completed' && g.updated_at && new Date(g.updated_at).getTime() >= weekAgo;
    }).length;
  }

  // ── Friends' picks: covers with a handwritten-card style note on them ────
  function pickLine(a) {
    if (a.score != null) return 'rated it ' + esc(a.score) + '/10';
    if (a.status === 'completed') return 'finished it';
    if (a.status === 'playing') {
      var episodic = a.media.media_type === 'series' || a.media.media_type === 'anime';
      if (episodic && a.progress) return 'is on episode ' + esc(a.progress);
      return a.media.media_type === 'game' ? 'is playing it' : 'is watching it';
    }
    return 'saved it for later';
  }
  function avatarOf(u, size) {
    return u.avatar_url || ('https://ui-avatars.com/api/?name=' + encodeURIComponent(u.display_name || u.username) + '&size=' + size + '&background=55426a&color=fff&bold=true');
  }

  function timeAgo(iso) {
    var diff = Date.now() - new Date(iso).getTime();
    var mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    var days = Math.floor(hrs / 24);
    if (days < 7) return days + 'd ago';
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  async function loadSocial() {
    var host = document.getElementById('dashSocial');
    if (!host) return;
    var results = await Promise.all([
      api('/discover/similar?limit=6').then(function (r) { return r.ok ? r.json() : { users: [] }; }).catch(function () { return { users: [] }; }),
      api('/following/activity?limit=10').then(function (r) { return r.ok ? r.json() : { activity: [] }; }).catch(function () { return { activity: [] }; })
    ]);
    var people = results[0].users || [];
    var activity = results[1].activity || [];
    if (!people.length && !activity.length) { host.innerHTML = ''; return; }

    var picksHtml = activity.length
      ? '<div class="picks"><h2 class="dash-row-title">Friends’ picks</h2><div class="dash-scroller pick-row">' + activity.map(function (a) {
          var name = a.user.display_name || a.user.username;
          var href = a.media.media_ref ? 'title.html?ref=' + encodeURIComponent(a.media.media_ref) : (PAGE_FOR[a.media.media_type] || 'home.html');
          return '<a class="dash-card pick" data-media="' + esc(a.media.media_type || 'game') + '" href="' + href + '">' +
            '<span class="dash-card-poster"><img src="' + esc(a.media.background_image || '/img/no-image.svg') + '" alt="" loading="lazy" onerror="this.src=\'/img/no-image.svg\'">' +
              '<span class="talker"><img src="' + esc(avatarOf(a.user, 64)) + '" alt=""><span><strong>' + esc(name) + '</strong> ' + pickLine(a) + '</span></span></span>' +
            '<span class="dash-card-name">' + esc(a.media.name) + '<span class="dash-card-sub">' + timeAgo(a.updated_at) + '</span></span></a>';
        }).join('') + '</div></div>'
      : '';
    var peopleHtml = people.length
      ? '<div class="taste"><h2 class="dash-row-title">Same taste as you</h2><ul class="taste-list">' + people.slice(0, 5).map(function (u) {
          var name = u.display_name || u.username, pct = Number(u.similarity.percent) || 0;
          return '<li><a href="userProfile.html?userId=' + encodeURIComponent(u.id) + '"><img src="' + esc(avatarOf(u, 96)) + '" alt="" loading="lazy">' +
            '<span class="taste-name">' + esc(name) + '</span><span class="taste-pct">' + pct + '% match</span></a></li>';
        }).join('') + '</ul></div>'
      : '';
    host.innerHTML = '<section class="dash-row friends-floor">' + picksHtml + peopleHtml + '</section>';
    if (typeof window.enhanceScrollers === 'function') window.enhanceScrollers(host);
  }

  // ── Charts and release calendar ──────────────────────────────────────────
  var SOURCES = [
    { cat: 'movie',  endpoint: '/tmdb/movies' },
    { cat: 'series', endpoint: '/tmdb/series' },
    { cat: 'anime',  endpoint: '/kitsu/anime' },
    { cat: 'game',   endpoint: '/igdb/games' }
  ];
  function normalizeList(cat, arr) {
    if (!Array.isArray(arr)) return [];
    if (cat === 'game') {
      return arr.map(function (g) {
        var cover = (g.cover && g.cover.url) ? ('https:' + String(g.cover.url).replace('t_thumb', 't_cover_big')) : (g.background_image || null);
        return { id: 'igdb_' + g.id, name: g.name, background_image: cover, rating: g.total_rating ? Number((g.total_rating / 20).toFixed(1)) : null,
          released: g.first_release_date ? new Date(g.first_release_date * 1000).toISOString() : (g.released || null) };
      }).filter(function (x) { return x.name && x.background_image; });
    }
    return arr.map(function (m) {
      return { id: m.id, name: m.name, background_image: m.background_image, rating: m.rating, released: m.released };
    }).filter(function (x) { return x.name && x.background_image; });
  }

  // Round-robin across categories, so a mixed shelf really is mixed.
  function interleave(lists) {
    var out = [];
    var max = Math.max.apply(null, lists.map(function (l) { return l.length; }).concat([0]));
    for (var i = 0; i < max; i++) lists.forEach(function (l) { if (l[i]) out.push(l[i]); });
    return out;
  }

  function fetchLists(extra) {
    return Promise.all(SOURCES.map(function (s) {
      return api(s.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ limit: 20 }, extra)) })
        .then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; });
    })).then(function (results) {
      var lists = {};
      SOURCES.forEach(function (s, i) { lists[s.cat] = normalizeList(s.cat, results[i]); });
      return lists;
    });
  }

  // Four wall charts, one per aisle. The order is the catalogue's own
  // popularity ranking, which is why these rows are numbered.
  function chartHtml(cat, items) {
    if (!items.length) return '';
    return '<section class="chart" data-media="' + cat + '"><h3 class="chart-head"><a href="' + PAGE_FOR[cat] + '">' + LABEL_PLURAL[cat] + '</a></h3><ol>' +
      items.slice(0, 5).map(function (it, i) {
        return '<li><a href="title.html?ref=' + encodeURIComponent(it.id) + '"><span class="chart-rank" aria-hidden="true">' + (i + 1) + '</span>' +
          '<img src="' + esc(it.background_image) + '" alt="" loading="lazy" onerror="this.src=\'/img/no-image.svg\'">' +
          '<span class="chart-text"><span class="chart-name">' + esc(it.name) + '</span>' +
            (it.rating ? '<span class="chart-rating">★ ' + esc(Number(it.rating).toFixed(1)) + ' out of 5</span>' : '') + '</span></a></li>';
      }).join('') + '</ol></section>';
  }

  function loadTrending() {
    var host = document.getElementById('dashTrending');
    if (!host) return;
    host.innerHTML = '<section class="dash-row"><h2 class="dash-row-title">Trending now</h2><div class="charts">' +
      CAT_ORDER.map(function (c) { return '<div class="chart chart-wait skeleton" data-media="' + c + '"></div>'; }).join('') + '</div></section>';
    fetchLists({ sort: 'popularity' }).then(function (lists) {
      var html = CAT_ORDER.map(function (c) { return chartHtml(c, lists[c]); }).join('');
      if (!html) { host.innerHTML = ''; return; }
      host.querySelector('.charts').innerHTML = html;
      if (isGuest) guestShelf(interleave(CAT_ORDER.map(function (c) { return lists[c].slice(0, 8); })).map(function (it) {
        return { ref: it.id, name: it.name, img: it.background_image, year: it.released ? String(it.released).slice(0, 4) : '' };
      }));
    });
  }

  // What's out next, in the order it arrives.
  function loadUpcoming() {
    var host = document.getElementById('dashUpcoming');
    if (!host) return;
    fetchLists({ comingSoon: true }).then(function (lists) {
      var today = new Date().toISOString().slice(0, 10);
      var items = interleave(CAT_ORDER.map(function (c) { return lists[c]; }))
        .filter(function (it) { return it.released && String(it.released).slice(0, 10) >= today; })
        .slice(0, 24)
        .sort(function (a, b) { return String(a.released) < String(b.released) ? -1 : 1; });
      if (!items.length) { host.innerHTML = ''; return; }
      var thisYear = today.slice(0, 4);
      host.innerHTML = '<section class="dash-row"><h2 class="dash-row-title">Coming soon</h2><div class="dash-scroller release-row">' + items.map(function (it) {
        // Release dates are calendar days, so they are read as UTC to stay put.
        var on = new Date(String(it.released).slice(0, 10) + 'T00:00:00Z');
        var month = on.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }), year = String(on.getUTCFullYear());
        return '<a class="dash-card release" data-media="' + window.mediaOf(it.id) + '" href="title.html?ref=' + encodeURIComponent(it.id) + '">' +
          '<span class="release-date"><span class="release-day">' + on.getUTCDate() + '</span><span>' + month + (year !== thisYear ? ' ' + year : '') + '</span></span>' +
          '<span class="dash-card-poster"><img src="' + esc(it.background_image) + '" alt="" loading="lazy" onerror="this.src=\'/img/no-image.svg\'"></span>' +
          '<span class="dash-card-name">' + esc(it.name) + '</span></a>';
      }).join('') + '</div></section>';
      if (typeof window.enhanceScrollers === 'function') window.enhanceScrollers(host);
    });
  }

  // ── Boot ─────────────────────────────────────────────────────────────────
  async function loadLibraryAndRenderPersonalSections() {
    try {
      var r = await api('/user/games');
      if (!r.ok) { renderHero(0, null); return; }
      var d = await r.json();
      libCache = d.games || [];
      renderHero(completedThisWeek(), computeCatCounts());
    } catch (_) {
      renderHero(0, null);
    }
    // Lower-priority sections load after the personal ones have painted.
    loadSocial();
    loadTrending();
    loadUpcoming();
  }

  if (isGuest) {
    renderHero(0, null);
    loadTrending();
    loadUpcoming();
  } else {
    loadLibraryAndRenderPersonalSections();
  }
})();
