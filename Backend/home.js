const { Router } = require('./http/router');
const { clientError } = require('./errors');
const { isValidMediaType } = require('./tmdbUtils');
const { intParam, escapeLike } = require('./validation');

const MAX_PAGE = 100;

// Query values arrive as strings, or arrays when a key repeats; only a single
// string is used as a filter.
function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Metadata lives in JSON columns on `games` (the source of truth for every media
// type). These helpers keep the public response shape stable while reading JSON.
function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try { return JSON.parse(value || '[]'); } catch (_) { return []; }
  }
  return value || [];
}

// Normalize a stored JSON metadata array into [{ id, name }] for the client.
function toNamed(list) {
  return parseJsonArray(list)
    .map((item) => {
      if (item == null) return null;
      if (typeof item === 'string') return { id: null, name: item };
      return { id: item.id != null ? item.id : null, name: item.name || '' };
    })
    .filter((x) => x && x.name);
}

module.exports = (db) => {
  const router = Router();

  router.get('/games', async (req, res) => {
    try {
      const search = str(req.query.search);
      const publisher = str(req.query.publisher);
      const developer = str(req.query.developer);
      const platform = str(req.query.platform);
      const genre = str(req.query.genre);
      const media_type = str(req.query.media_type);
      const sort = str(req.query.sort) || 'rating';
      const order = str(req.query.order) || 'desc';
      const releaseYear = /^\d{4}$/.test(str(req.query.releaseYear)) ? Number(req.query.releaseYear) : null;
      const like = (v) => `%${escapeLike(v)}%`;

      const applyFilters = (q) => {
        if (search)      q = q.where('games.name', 'ilike', like(search));
        if (releaseYear) q = q.whereRaw('EXTRACT(YEAR FROM games.released) = ?', [releaseYear]);
        if (publisher)   q = q.whereRaw(`games.publishers::text ILIKE ?`, [like(publisher)]);
        if (developer)   q = q.whereRaw(`games.developers::text ILIKE ?`, [like(developer)]);
        if (platform)    q = q.whereRaw(`games.platforms::text ILIKE ?`, [like(platform)]);
        if (genre)       q = q.whereRaw(`games.genres::text ILIKE ?`, [like(genre)]);
        if (media_type && isValidMediaType(media_type)) q = q.where('games.media_type', media_type);
        return q;
      };

      let query = applyFilters(
        db('games').select(
          'games.id',
          'games.game_id',
          'games.igdb_id',
          'games.tmdb_id',
          'games.media_type',
          'games.name',
          'games.background_image',
          'games.rating',
          'games.description',
          db.raw("TO_CHAR(games.released, 'YYYY') as release_year"),
          'games.released',
          'games.genres',
          'games.platforms',
          'games.publishers',
          'games.developers'
        )
      );

      const sortOrder = order.toLowerCase() === 'asc' ? 'asc' : 'desc';
      switch (sort) {
        case 'name':       query = query.orderBy('games.name', sortOrder); break;
        case 'release':    query = query.orderBy('games.released', sortOrder); break;
        case 'created_at': query = query.orderBy('games.created_at', sortOrder); break;
        case 'id':         query = query.orderBy('games.id', sortOrder); break;
        case 'rating':
        default:
          query = query.orderBy('games.rating', sortOrder);
          if (sortOrder === 'desc') query = query.orderBy('games.name', 'asc');
          break;
      }

      // Always paged: this route is public, and limit=0 used to return the
      // whole catalog in one response.
      const parsedLimit  = intParam(req.query.limit, { min: 1, max: MAX_PAGE, fallback: 20 });
      const parsedOffset = intParam(req.query.offset, { min: 0, max: 1e6, fallback: 0 });
      query = query.limit(parsedLimit).offset(parsedOffset);

      const countQuery = applyFilters(db('games')).count('games.id as total');

      const [games, totalResult] = await Promise.all([query, countQuery.first()]);
      const total = parseInt(totalResult?.total || 0);

      games.forEach((game) => {
        game.media_type = game.media_type || 'game';
        game.genres     = toNamed(game.genres);
        game.platforms  = toNamed(game.platforms);
        game.publishers = toNamed(game.publishers);
        game.developers = toNamed(game.developers);
      });

      res.json({
        games,
        total,
        hasMore: (parsedOffset + parsedLimit) < total
      });
    } catch (error) {
      console.error('Games API Error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  router.get('/games/:id', async (req, res) => {
    try {
      if (!/^\d{1,18}$/.test(String(req.params.id))) return res.status(404).json({ error: 'Game not found' });
      const game = await db('games')
        .where({ id: req.params.id })
        .select(
          'id', 'game_id', 'name', 'description', 'background_image',
          'rating', 'metacritic_score', 'playtime', 'igdb_id', 'tmdb_id', 'media_type',
          'provider', 'provider_id', 'episode_count',
          'genres', 'platforms', 'publishers', 'developers',
          db.raw("TO_CHAR(released, 'YYYY-MM-DD') as released")
        )
        .first();

      if (!game) return res.status(404).json({ error: 'Game not found' });

      game.media_type = game.media_type || 'game';
      game.genres     = toNamed(game.genres);
      game.publishers = toNamed(game.publishers);
      game.developers = toNamed(game.developers);
      game.platforms  = toNamed(game.platforms);

      res.json(game);
    } catch (error) {
      console.error('Game Details API Error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  return router;
};
