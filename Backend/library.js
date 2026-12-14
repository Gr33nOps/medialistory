const { Router } = require('./http/router');
const taste = require('./taste');
const { background } = require('./runtime');
const { clientError } = require('./errors');
const { parseIgdbClientId, slugify } = require('./igdbUtils');
const { parseMediaRef, externalRef, isValidMediaType, providerFor } = require('./tmdbUtils');
const { syncOverall, ensureSeasons, seedOwnSeasonFromTitle } = require('./seasons');
const {
  isStatus, parseScore, cleanText, isHexColor, cleanImageUrl, SCORE_ERROR, STATUS_ERROR
} = require('./validation');

module.exports = (db, verifyToken, checkBanned, deps = {}) => {
  const router = Router();

  // Adding, rating, or removing a title changes what Similar Taste is computed
  // from, so drop this user's cached scores once the write has actually
  // succeeded. Doing it here rather than in each handler means a new write
  // endpoint cannot forget to. Other people's cached lists are left to expire on
  // their own: one rating rarely reorders somebody else's suggestions, and the
  // TTL is short.
  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    res.on('finish', () => {
      if (res.statusCode < 400 && req.userId) taste.invalidate(req.userId);
    });
    next();
  });

  function generateSlug(name) {
    return slugify(name);
  }

  function parseJsonArray(value) {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      try { return JSON.parse(value || '[]'); } catch (_) { return []; }
    }
    return value || [];
  }

  // Optional per-item review/note: trim and cap length; empty becomes null.
  const NOTE_MAX = 2000;
  function cleanNote(value) {
    return cleanText(value, NOTE_MAX);
  }

  const LIST_DESCRIPTION_MAX = 1000;
  const CATEGORIES = ['movie', 'series', 'anime', 'game'];

  /* Status and score checks shared by every write below. Returns an error
     message, or null when both are acceptable (absent counts as acceptable). */
  function entryError(status, score) {
    if (status !== undefined && status !== null && status !== '' && !isStatus(status)) return STATUS_ERROR;
    if (!parseScore(score).ok) return SCORE_ERROR;
    return null;
  }

  // Catalog metadata arrives from the client with the first add of a title and
  // is shared by everyone afterwards, so it is coerced to the shapes the
  // columns hold rather than stored as sent.
  function finiteOrNull(value, max) {
    const n = Number(value);
    if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return null;
    return Math.min(max, Math.max(0, n));
  }
  function intOrNull(value, max) {
    const n = finiteOrNull(value, max);
    return n == null ? null : Math.round(n);
  }
  function dateOrNull(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  function jsonList(value) {
    return JSON.stringify(Array.isArray(value) ? value.slice(0, 50) : []);
  }

  // Resolve the media identity from an add/list payload. Supports games (IGDB),
  // movies/series (TMDB), and anime (Kitsu). Returns
  // { media_type, provider, external_id, ref } or null. IDs are kept separate per
  // provider + media_type so they can never collide.
  function resolveMedia(data) {
    if (!data) return null;

    // Explicit non-game media (movies/series -> TMDB, anime -> Kitsu).
    if (data.media_type && isValidMediaType(data.media_type) && data.media_type !== 'game') {
      const raw = data.provider_id != null ? data.provider_id
        : (data.tmdb_id != null ? data.tmdb_id : data.kitsu_id);
      const id = parseInt(raw, 10);
      if (id > 0) {
        return {
          media_type: data.media_type,
          provider: providerFor(data.media_type),
          external_id: id,
          ref: externalRef(data.media_type, id)
        };
      }
    }

    // Games via IGDB (default / backward compatible).
    const igdbId = parseIgdbClientId(data.igdb_id) || parseIgdbClientId(data.game_id);
    if (igdbId) {
      return { media_type: 'game', provider: 'igdb', external_id: igdbId, ref: `igdb_${igdbId}` };
    }

    // Fallback: parse a universal ref string.
    const parsed = parseMediaRef(data.game_id);
    if (parsed) {
      return {
        media_type: parsed.media_type,
        provider: providerFor(parsed.media_type),
        external_id: parsed.id,
        ref: externalRef(parsed.media_type, parsed.id)
      };
    }
    return null;
  }

  // JSON columns on `games` are the source of truth for metadata.
  // The `games` table holds every media kind, discriminated by `media_type`.
  // `game_id` (text) is the universal external ref and the upsert key.
  async function ensureMediaExists(mediaData) {
    try {
      const media = resolveMedia(mediaData);
      if (!media) {
        const err = new Error('A valid igdb_id (game) or media_type + tmdb_id (movie/series) is required');
        err.status = 400;
        throw err;
      }
      const name = cleanText(mediaData && mediaData.name, 255);
      if (!name) {
        const err = new Error('Title is required');
        err.status = 400;
        throw err;
      }

      const existing = await db('games').where({ game_id: media.ref }).first();
      if (existing) return existing.id;

      const slug = (generateSlug(name) || media.ref).slice(0, 200);
      const payload = {
        game_id:          media.ref,
        igdb_id:          media.provider === 'igdb' ? media.external_id : null,
        tmdb_id:          media.provider === 'tmdb' ? media.external_id : null,
        provider:         media.provider,
        provider_id:      String(media.external_id),
        media_type:       media.media_type,
        name,
        slug,
        description:      cleanText(mediaData.description, 10000),
        background_image: cleanImageUrl(mediaData.background_image),
        rating:           finiteOrNull(mediaData.rating, 99.99) || null,
        metacritic_score: intOrNull(mediaData.metacritic_score, 100) || null,
        released:         dateOrNull(mediaData.released),
        episode_count:    intOrNull(mediaData.number_of_episodes != null ? mediaData.number_of_episodes
                            : mediaData.episode_count, 100000),
        playtime:         intOrNull(mediaData.playtime, 1000000) || 0,
        genres:           jsonList(mediaData.genres),
        platforms:        jsonList(mediaData.platforms),
        publishers:       jsonList(mediaData.publishers),
        developers:       jsonList(mediaData.developers),
      };

      try {
        const [row] = await db('games').insert(payload).onConflict('game_id').ignore().returning('id');
        if (row) return row.id ?? row;
        const raced = await db('games').where({ game_id: media.ref }).first();
        if (!raced) throw new Error('Failed to persist media');
        return raced.id;
      } catch (insertErr) {
        const raced = await db('games').where({ game_id: media.ref }).first();
        if (raced) return raced.id;
        const [row] = await db('games').insert({
          ...payload,
          slug: `${slug}-${media.external_id}`
        }).returning('id');
        return row.id ?? row;
      }
    } catch (error) {
      console.error('Error ensuring media exists:', error);
      throw error;
    }
  }

  async function getUniqueListSlug(userId, name, excludeId = null) {
    let slug = generateSlug(name) || 'list';
    let candidate = slug;
    let counter = 1;
    while (true) {
      let query = db('custom_lists').where({ user_id: userId, slug: candidate });
      if (excludeId) query = query.whereNot({ id: excludeId });
      const existing = await query.first();
      if (!existing) return candidate;
      candidate = `${slug}-${counter++}`;
    }
  }

  /* Anime is the one category where a season is its own catalog entry, so
     "Kimetsu no Yaiba" and "Kimetsu no Yaiba: Yuukaku-hen" can both be added as
     separate titles - one show taking two slots in a Top 10 and counting as two
     shared titles in Similar Taste instead of one shared interest.

     If what someone is adding is already listed as a season of something they
     own, record it there instead. The lookup is one indexed hit on
     media_seasons.external_ref, and it finds nothing when the parent's season
     list has never been fetched, so this is a good guard rather than a
     guarantee. Titles now cache their seasons on add, which is what keeps the
     table filled in enough for it to work. */
  async function foldIntoOwnedSeason(userId, gameRowId, entry) {
    const game = await db('games').where('id', gameRowId).first('game_id', 'media_type');
    if (!game || game.media_type !== 'anime') return null;

    const slot = await db('media_seasons as ms')
      .join('user_game_lists as ugl', function () {
        this.on('ugl.game_id', '=', 'ms.game_id').andOn(db.raw('ugl.user_id = ?', [userId]));
      })
      .join('games as g', 'g.id', 'ms.game_id')
      .where('ms.external_ref', game.game_id)
      .whereNot('ms.game_id', gameRowId)
      .first('ms.game_id as parent_id', 'ms.season_number', 'g.name as parent_name', 'g.game_id as parent_ref');
    if (!slot) return null;

    /* The parent's own score is a score for the parent's own season. Move it
       there first, or deriving the overall from this new season alone would
       throw it away. */
    await seedOwnSeasonFromTitle(db, userId, slot.parent_id);

    await db('user_season_entries').insert({
      user_id: userId,
      game_id: slot.parent_id,
      season_number: slot.season_number,
      status: entry.status || null,
      score: entry.score || null,
      updated_at: db.fn.now()
    }).onConflict(['user_id', 'game_id', 'season_number']).merge(['status', 'score', 'updated_at']);

    const overall = await syncOverall(db, userId, slot.parent_id);
    return {
      parent_name: slot.parent_name,
      parent_ref: slot.parent_ref,
      season_number: slot.season_number,
      overall
    };
  }

  /* Fill in a title's season list after it is added, without making the add
     wait for it. Nothing user-facing depends on it finishing: it makes the
     seasons panel instant on first open, and it is what lets the guard above
     recognise a sibling later. */
  function cacheSeasonsInBackground(gameRowId) {
    if (typeof deps.fetchSeasons !== 'function') return;
    background((async () => {
      try {
        const game = await db('games').where('id', gameRowId)
          .first('id', 'game_id', 'name', 'media_type', 'tmdb_id', 'provider_id');
        if (!game || (game.media_type !== 'anime' && game.media_type !== 'series')) return;
        await ensureSeasons(db, game, deps.fetchSeasons);
      } catch (_) { /* a missing season list is not a failed add */ }
    })());
  }

  router.post('/games', verifyToken, checkBanned, async (req, res) => {
    try {
      const { game_id, game_data, status, score, notes, progress, progress_hours } = req.body || {};
      const invalid = entryError(status, score);
      if (invalid) return res.status(400).json({ error: invalid });
      if (!game_id && !game_data) return res.status(400).json({ error: 'game_id or game_data is required' });
      let dbGameId;

      if (game_data) {
        dbGameId = await ensureMediaExists(game_data);
      } else if (game_id && /^(igdb_|tmdb_)/.test(game_id.toString())) {
        return res.status(400).json({ error: 'Media data required for catalog items' });
      } else {
        dbGameId = game_id;
      }

      const existing = await db('user_game_lists')
        .where({ user_id: req.userId, game_id: dbGameId })
        .first();
      if (existing) return res.status(400).json({ error: 'Game already in your list', game_id: dbGameId });

      const cleanScore = parseScore(score).value;
      const folded = await foldIntoOwnedSeason(req.userId, dbGameId, { status, score: cleanScore });
      if (folded) {
        return res.status(200).json({
          message: `Saved as season ${folded.season_number} of ${folded.parent_name}, already in your library.`,
          folded_into: folded.parent_ref,
          season_number: folded.season_number,
          overall: folded.overall
        });
      }

      const episodeProgress = progress == null ? null : Math.max(0, parseInt(progress, 10) || 0);
      const hourProgress = progress_hours == null ? null : Math.max(0, Number(progress_hours) || 0);
      await db('user_game_lists').insert({
        user_id: req.userId,
        game_id: dbGameId,
        status:  status || 'plan_to_play',
        score:   cleanScore,
        notes:   cleanNote(notes),
        progress: episodeProgress,
        progress_hours: hourProgress
      });

      cacheSeasonsInBackground(dbGameId);
      res.status(201).json({ message: 'Game added successfully', game_id: dbGameId });
    } catch (error) {
      console.error('Add game error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  /* Just enough of the library to answer "do I already have this?" while
     browsing: ref, status and score, and nothing else.

     Deliberately not GET /games, which carries every title's description and
     runs to tens of kilobytes - far too much to load on a browse page for a
     question this small. Declared before the parameterised routes so /refs is
     never read as an id. */
  router.get('/games/refs', verifyToken, checkBanned, async (req, res) => {
    try {
      const rows = await db('user_game_lists as ugl')
        .join('games as g', 'g.id', 'ugl.game_id')
        .where('ugl.user_id', req.userId)
        .select('g.game_id as ref', 'ugl.game_id as id', 'ugl.status', 'ugl.score');
      res.json(rows);
    } catch (error) {
      return clientError(res, 400, 'Request failed', error);
    }
  });

  router.get('/games', verifyToken, checkBanned, async (req, res) => {
    try {
      const { status, sort = 'added_date', order = 'desc', media_type } = req.query;
      const sortOrder = String(order).toLowerCase() === 'asc' ? 'asc' : 'desc';

      let query = db('user_game_lists')
        .join('games', 'user_game_lists.game_id', 'games.id')
        .where('user_game_lists.user_id', req.userId)
        .select(
          'user_game_lists.*',
          'games.name',
          'games.background_image',
          'games.rating',
          'games.description',
          'games.released',
          'games.metacritic_score',
          'games.playtime',
          'games.media_type',
          'games.provider',
          'games.igdb_id',
          'games.tmdb_id',
          'games.episode_count',
          'games.game_id as media_ref',
          'games.genres as genres_json',
          'games.platforms as platforms_json',
          'games.publishers as publishers_json',
          'games.developers as developers_json'
        );

      if (status) query = query.where('user_game_lists.status', status);
      if (media_type && isValidMediaType(media_type)) {
        query = query.where('games.media_type', media_type);
      }

      switch (sort) {
        case 'name':   query = query.orderBy('games.name', sortOrder); break;
        case 'rating': query = query.orderBy('games.rating', sortOrder); break;
        case 'score':  query = query.orderBy('user_game_lists.score', sortOrder); break;
        default:       query = query.orderBy('user_game_lists.created_at', sortOrder); break;
      }

      const userGames = await query;
      if (userGames.length === 0) return res.json({ games: [] });

      // Metadata lives in JSON columns on `games` (source of truth for every media type).
      userGames.forEach(game => {
        game.media_type = game.media_type || 'game';
        game.genres     = parseJsonArray(game.genres_json);
        game.platforms  = parseJsonArray(game.platforms_json);
        game.publishers = parseJsonArray(game.publishers_json);
        game.developers = parseJsonArray(game.developers_json);
        delete game.genres_json;
        delete game.platforms_json;
        delete game.publishers_json;
        delete game.developers_json;
      });

      res.json({ games: userGames });
    } catch (error) {
      console.error('Get user games error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  router.put('/games/:gameId', verifyToken, checkBanned, async (req, res) => {
    try {
      const { status, score, progress, notes } = req.body || {};
      if (status !== undefined && !isStatus(status)) return res.status(400).json({ error: STATUS_ERROR });
      if (!parseScore(score).ok) return res.status(400).json({ error: SCORE_ERROR });
      const userGame = await db('user_game_lists')
        .where({ user_id: req.userId, game_id: req.params.gameId })
        .first();
      if (!userGame) return res.status(404).json({ error: 'Game not found in your list' });

      const update = {
        status:     status !== undefined ? status : userGame.status,
        score:      score  !== undefined ? parseScore(score).value : userGame.score,
        updated_at: db.fn.now()
      };
      if (notes !== undefined) update.notes = cleanNote(notes);
      // Episode/step progress (series/anime). Clamp to >= 0.
      if (progress !== undefined) {
        const p = parseInt(progress, 10);
        update.progress = Number.isNaN(p) ? null : Math.max(0, p);
      }

      await db('user_game_lists')
        .where({ user_id: req.userId, game_id: req.params.gameId })
        .update(update);

      res.json({ message: 'Game updated successfully' });
    } catch (error) {
      console.error('Update game error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  router.delete('/games/:gameId', verifyToken, checkBanned, async (req, res) => {
    try {
      const deleted = await db('user_game_lists')
        .where({ user_id: req.userId, game_id: req.params.gameId })
        .del();
      if (!deleted) return res.status(404).json({ error: 'Game not found in your list' });
      res.json({ message: 'Game removed successfully' });
    } catch (error) {
      console.error('Delete game error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  router.get('/stats', verifyToken, checkBanned, async (req, res) => {
    try {
      const stats = await db('user_game_lists')
        .where('user_id', req.userId)
        .select(
          db.raw('COUNT(*) as total_games'),
          db.raw(`COUNT(CASE WHEN status = 'completed'    THEN 1 END) as completed`),
          db.raw(`COUNT(CASE WHEN status = 'playing'      THEN 1 END) as playing`),
          db.raw(`COUNT(CASE WHEN status = 'plan_to_play' THEN 1 END) as plan_to_play`),
          db.raw(`COUNT(CASE WHEN status = 'on_hold'      THEN 1 END) as on_hold`),
          db.raw(`COUNT(CASE WHEN status = 'dropped'      THEN 1 END) as dropped`),
          db.raw('ROUND(AVG(CASE WHEN score IS NOT NULL THEN score END)::numeric, 2) as mean_score')
        )
        .first();

      res.json({
        total_games:  parseInt(stats.total_games)  || 0,
        completed:    parseInt(stats.completed)    || 0,
        playing:      parseInt(stats.playing)      || 0,
        plan_to_play: parseInt(stats.plan_to_play) || 0,
        on_hold:      parseInt(stats.on_hold)      || 0,
        dropped:      parseInt(stats.dropped)      || 0,
        mean_score:   stats.mean_score ? parseFloat(stats.mean_score) : null
      });
    } catch (error) {
      console.error('Get stats error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  router.get('/lists', verifyToken, checkBanned, async (req, res) => {
    try {
      const lists = await db('custom_lists')
        .where({ user_id: req.userId })
        .orderBy('created_at', 'desc');

      if (lists.length === 0) return res.json({ lists: [] });

      const listIds = lists.map(l => l.id);

      const [counts, covers] = await Promise.all([
        db('custom_list_games')
          .whereIn('list_id', listIds)
          .groupBy('list_id')
          .select('list_id', db.raw('COUNT(*) as game_count')),

        db('custom_list_games')
          .join('games', 'custom_list_games.game_id', 'games.id')
          .whereIn('custom_list_games.list_id', listIds)
          .whereNotNull('games.background_image')
          .orderBy('custom_list_games.position', 'asc')
          .select('custom_list_games.list_id', 'games.background_image')
      ]);

      const coversByList = {};
      covers.forEach(c => {
        if (!coversByList[c.list_id]) coversByList[c.list_id] = [];
        if (coversByList[c.list_id].length < 4) coversByList[c.list_id].push(c.background_image);
      });

      const countMap = {};
      counts.forEach(c => { countMap[c.list_id] = parseInt(c.game_count) || 0; });

      res.json({
        lists: lists.map(l => ({
          ...l,
          game_count:   countMap[l.id] || 0,
          cover_images: coversByList[l.id] || []
        }))
      });
    } catch (error) {
      console.error('Get custom lists error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.get('/lists/:listId', verifyToken, checkBanned, async (req, res) => {
    try {
      const list = await db('custom_lists').where({ id: req.params.listId }).first();
      if (!list) return res.status(404).json({ error: 'List not found' });
      if (list.user_id !== req.userId) {
        if (!list.is_public) return res.status(403).json({ error: 'This list is private' });
        // A public list still belongs to its owner's account: a private or
        // banned account's lists are not visible to people who cannot see it.
        const owner = await db('users').where({ id: list.user_id }).first('is_private', 'is_banned');
        if (!owner || owner.is_banned) return res.status(404).json({ error: 'List not found' });
        if (owner.is_private) {
          const follows = await db('user_follows')
            .where({ follower_id: req.userId, following_id: list.user_id }).first();
          if (!follows) return res.status(403).json({ error: 'This list is private' });
        }
      }

      const games = await db('custom_list_games')
        .join('games', 'custom_list_games.game_id', 'games.id')
        .where('custom_list_games.list_id', list.id)
        .orderBy('custom_list_games.position', 'asc')
        .select(
          'custom_list_games.id as list_entry_id',
          'custom_list_games.game_id',
          'custom_list_games.note',
          'custom_list_games.position',
          'custom_list_games.added_at',
          'custom_list_games.status',
          'custom_list_games.score as user_score',
          'games.name',
          'games.background_image',
          'games.rating',
          'games.released',
          'games.metacritic_score',
          'games.media_type',
          'games.igdb_id',
          'games.tmdb_id',
          'games.game_id as media_ref',
          'games.genres as genres_json',
          'games.slug as game_slug'
        );

      res.json({
        list: {
          ...list,
          games: games.map(g => {
            const genres = parseJsonArray(g.genres_json).map(x => (x && x.name) ? x.name : x).filter(Boolean);
            const item = { ...g, media_type: g.media_type || 'game', genres };
            delete item.genres_json;
            return item;
          })
        }
      });
    } catch (error) {
      console.error('Get list detail error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.post('/lists', verifyToken, checkBanned, async (req, res) => {
    try {
      const { name, description, cover_color, is_public } = req.body || {};
      if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'List name is required' });
      if (name.trim().length > 100) return res.status(400).json({ error: 'List name must be 100 characters or less' });
      if (cover_color !== undefined && cover_color !== null && !isHexColor(cover_color)) {
        return res.status(400).json({ error: 'Cover color must be a hex color like #3a7bd5' });
      }
      const category = CATEGORIES.includes(req.body.category) ? req.body.category : null;

      const countResult = await db('custom_lists')
        .where({ user_id: req.userId })
        .count('id as cnt')
        .first();
      if (parseInt(countResult.cnt) >= 50) return res.status(400).json({ error: 'You can have at most 50 custom lists' });

      const slug = await getUniqueListSlug(req.userId, name.trim());

      const [row] = await db('custom_lists').insert({
        user_id:     req.userId,
        name:        name.trim(),
        slug,
        description: cleanText(description, LIST_DESCRIPTION_MAX),
        cover_color: cover_color || '#3a7bd5',
        is_public:   is_public !== undefined ? Boolean(is_public) : true,
        category
      }).returning('id');

      const listId = row.id ?? row;
      const newList = await db('custom_lists').where({ id: listId }).first();
      res.status(201).json({ list: { ...newList, game_count: 0, cover_images: [] } });
    } catch (error) {
      console.error('Create list error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.put('/lists/:listId', verifyToken, checkBanned, async (req, res) => {
    try {
      const list = await db('custom_lists')
        .where({ id: req.params.listId, user_id: req.userId })
        .first();
      if (!list) return res.status(404).json({ error: 'List not found' });

      const { name, description, cover_color, is_public } = req.body || {};
      const updates = {};

      if (name !== undefined) {
        if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'List name cannot be empty' });
        if (name.trim().length > 100) return res.status(400).json({ error: 'List name must be 100 characters or less' });
        updates.name = name.trim();
        updates.slug = await getUniqueListSlug(req.userId, name.trim(), list.id);
      }
      if (description !== undefined) updates.description = cleanText(description, LIST_DESCRIPTION_MAX);
      if (cover_color  !== undefined) {
        if (cover_color !== null && !isHexColor(cover_color)) {
          return res.status(400).json({ error: 'Cover color must be a hex color like #3a7bd5' });
        }
        updates.cover_color = cover_color || '#3a7bd5';
      }
      if (is_public    !== undefined) updates.is_public   = Boolean(is_public);
      if (req.body.category !== undefined) updates.category = CATEGORIES.includes(req.body.category) ? req.body.category : null;
      if (!Object.keys(updates).length) return res.json({ list });
      updates.updated_at = db.fn.now();

      await db('custom_lists').where({ id: list.id }).update(updates);
      const updated = await db('custom_lists').where({ id: list.id }).first();
      res.json({ list: updated });
    } catch (error) {
      console.error('Update list error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.delete('/lists/:listId', verifyToken, checkBanned, async (req, res) => {
    try {
      const deleted = await db('custom_lists')
        .where({ id: req.params.listId, user_id: req.userId })
        .del();
      if (!deleted) return res.status(404).json({ error: 'List not found' });
      res.json({ message: 'List deleted successfully' });
    } catch (error) {
      console.error('Delete list error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.post('/lists/:listId/games', verifyToken, checkBanned, async (req, res) => {
    try {
      const list = await db('custom_lists')
        .where({ id: req.params.listId, user_id: req.userId })
        .first();
      if (!list) return res.status(404).json({ error: 'List not found' });

      const { game_id, game_data, note, status, score } = req.body || {};
      if (!game_id && !game_data) return res.status(400).json({ error: 'game_id or game_data is required' });

      const invalid = entryError(status, score);
      if (invalid) return res.status(400).json({ error: invalid });

      let dbGameId;
      if (game_data) {
        dbGameId = await ensureMediaExists(game_data);
      } else {
        dbGameId = game_id;
        const game = await db('games').where({ id: dbGameId }).first();
        if (!game) return res.status(404).json({ error: 'Game not found' });
      }

      const existing = await db('custom_list_games')
        .where({ list_id: list.id, game_id: dbGameId })
        .first();
      if (existing) return res.status(400).json({ error: 'Game already in this list' });

      const maxPos = await db('custom_list_games')
        .where({ list_id: list.id })
        .max('position as maxPos')
        .first();
      const position = (maxPos.maxPos || 0) + 1;

      // No user_id here: custom_list_games has no such column (see
      // DB/schema.postgres.sql). Ownership is the list's, checked above.
      await db('custom_list_games').insert({
        list_id:  list.id,
        game_id:  dbGameId,
        note:     cleanNote(note),
        position,
        status:   status || null,
        score:    parseScore(score).value
      });

      res.status(201).json({ message: 'Game added to list', game_id: dbGameId });
    } catch (error) {
      console.error('Add game to list error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.put('/lists/:listId/games/:gameId', verifyToken, checkBanned, async (req, res) => {
    try {
      const list = await db('custom_lists')
        .where({ id: req.params.listId, user_id: req.userId })
        .first();
      if (!list) return res.status(404).json({ error: 'List not found' });

      const { note, status, score } = req.body || {};

      const invalid = entryError(status, score);
      if (invalid) return res.status(400).json({ error: invalid });

      const updateData = {};
      if (note   !== undefined) updateData.note   = cleanNote(note);
      if (status !== undefined) updateData.status = status || null;
      if (score  !== undefined) updateData.score  = parseScore(score).value;
      if (!Object.keys(updateData).length) return res.status(400).json({ error: 'Nothing to update' });

      const updated = await db('custom_list_games')
        .where({ list_id: list.id, game_id: req.params.gameId })
        .update(updateData);

      if (!updated) return res.status(404).json({ error: 'Game not found in this list' });
      res.json({ message: 'Updated successfully' });
    } catch (error) {
      console.error('Update game in list error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.delete('/lists/:listId/games/:gameId', verifyToken, checkBanned, async (req, res) => {
    try {
      const list = await db('custom_lists')
        .where({ id: req.params.listId, user_id: req.userId })
        .first();
      if (!list) return res.status(404).json({ error: 'List not found' });

      const deleted = await db('custom_list_games')
        .where({ list_id: list.id, game_id: req.params.gameId })
        .del();
      if (!deleted) return res.status(404).json({ error: 'Game not found in this list' });
      res.json({ message: 'Game removed from list' });
    } catch (error) {
      console.error('Remove game from list error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.get('/export', verifyToken, checkBanned, async (req, res) => {
    try {
      const user = await db('users').where({ id: req.userId }).first();
      // Optional per-category export; no category = a full backup of everything.
      const cat = ['movie', 'series', 'anime', 'game'].includes(req.query.category)
        ? req.query.category : null;

      /* The MyAnimeList id comes from media_external_ids, which only exists
         once DB/migrations/add-external-id-map.sql has been applied. Without
         it the export still has to work, so it falls back to mal_id = null
         rather than failing the whole backup. */
      const collectionQuery = (withMalIds) => {
        let q = db('user_game_lists as ugl')
          .join('games', 'ugl.game_id', 'games.id')
          .where('ugl.user_id', req.userId);
        if (withMalIds) {
          q = q.leftJoin('media_external_ids as export_ids', function () {
            this.on('export_ids.media_ref', '=', 'games.game_id')
              .andOn(db.raw("export_ids.source = 'mal'"));
          });
        }
        if (cat) q = q.where('games.media_type', cat);
        return q
          .select(
            'games.game_id',
            'games.igdb_id',
            'games.tmdb_id',
            'games.media_type',
            'games.name',
            'games.provider',
            'games.provider_id',
            'games.released',
            'games.episode_count',
            withMalIds ? 'export_ids.external_id as mal_id' : db.raw('NULL as mal_id'),
            'ugl.status',
            'ugl.score',
            'ugl.notes',
            'ugl.progress',
            'ugl.progress_hours',
            'ugl.created_at',
            'ugl.updated_at'
          )
          .orderBy('ugl.created_at', 'desc');
      };
      let collection;
      try {
        collection = await collectionQuery(true);
      } catch (error) {
        if (error && error.code !== '42P01') throw error; // 42P01: undefined_table
        collection = await collectionQuery(false);
      }

      const lists = await db('custom_lists')
        .where({ user_id: req.userId })
        .orderBy('created_at', 'desc');

      const listIds = lists.map(l => l.id);
      let listGamesQ = listIds.length
        ? db('custom_list_games as clg')
            .join('games', 'clg.game_id', 'games.id')
            .whereIn('clg.list_id', listIds)
        : null;
      if (listGamesQ && cat) listGamesQ = listGamesQ.where('games.media_type', cat);
      const listGames = listGamesQ
        ? await listGamesQ
            .select(
              'clg.list_id',
              'games.game_id',
              'games.igdb_id',
              'games.tmdb_id',
              'games.media_type',
              'games.name',
              'clg.status',
              'clg.score',
              'clg.note',
              'clg.added_at'
            )
        : [];

      const gamesByList = {};
      listGames.forEach(row => {
        if (!gamesByList[row.list_id]) gamesByList[row.list_id] = [];
        gamesByList[row.list_id].push({
          game_id: row.game_id,
          igdb_id: row.igdb_id,
          tmdb_id: row.tmdb_id,
          media_type: row.media_type || 'game',
          name: row.name,
          status: row.status,
          score: row.score,
          note: row.note,
          added_at: row.added_at
        });
      });

      const fileName = cat ? `medialistory-${cat}.json` : 'medialistory-backup.json';
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.json({
        exported_at: new Date().toISOString(),
        product: 'MediaListory',
        category: cat || 'all',
        catalog_apis: ['igdb', 'tmdb'],
        user: user
          ? {
              id: user.id,
              username: user.username,
              display_name: user.display_name,
              email: user.email
            }
          : { id: req.userId },
        collection,
        custom_lists: lists.map(list => ({
          id: list.id,
          name: list.name,
          slug: list.slug,
          description: list.description,
          is_public: list.is_public,
          created_at: list.created_at,
          games: gamesByList[list.id] || []
        }))
      });
    } catch (error) {
      console.error('Export error:', error);
      return clientError(res, 500, 'Failed to export data', error);
    }
  });

  return router;
};
