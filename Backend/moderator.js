const { Router } = require('./http/router');
const avatars = require('./avatars');
const { syncUserFlags } = require('./userRoles');
const { clientError } = require('./errors');
const { intParam, escapeLike } = require('./validation');

module.exports = (db, verifyToken, verifyModerator, logModeratorActivity) => {
  const router = Router();

  router.get('/stats', verifyToken, verifyModerator, async (req, res) => {
    try {
      const [totalUsers, totalModerators, bannedUsers] = await Promise.all([
        db('users').count('id as count').first(),
        db('users').where('is_moderator', true).count('id as count').first(),
        db('users').where('is_banned', true).count('id as count').first()
      ]);

      res.json({
        totalUsers:      parseInt(totalUsers?.count      || 0),
        totalModerators: parseInt(totalModerators?.count || 0),
        bannedUsers:     parseInt(bannedUsers?.count     || 0)
      });
    } catch (error) {
      console.error('Get stats error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.get('/users', verifyToken, verifyModerator, async (req, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const limit = intParam(req.query.limit, { min: 1, max: 200, fallback: 100 });
      const offset = intParam(req.query.offset, { min: 0, max: 1e6, fallback: 0 });

      const applySearch = (q) => (search ? q.where(function () {
        const term = `%${escapeLike(search)}%`;
        this.where('username',     'ilike', term)
            .orWhere('email',        'ilike', term)
            .orWhere('display_name', 'ilike', term);
      }) : q);

      const query = applySearch(db('users').select(
        'id', 'username', 'email', 'display_name', ...avatars.columns(db, 'users'),
        'created_at', 'is_moderator', 'is_admin', 'is_banned', 'banned_at', 'ban_reason'
      ));

      // Avatar data URIs are served from their own cacheable URL; see avatars.js.
      const users = avatars.decorateAll(req, await query
        .orderBy('created_at', 'desc')
        .limit(limit)
        .offset(offset));

      // The total matches the search, so paging counts the same rows it shows.
      const countResult = await applySearch(db('users')).count('id as total').first();

      res.json({ users, total: parseInt(countResult?.total || 0) });
    } catch (error) {
      console.error('Get users error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  router.put('/users/:id/ban', verifyToken, verifyModerator, async (req, res) => {
    try {
      const userId = req.params.id;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';

      if (userId === req.userId) {
        return res.status(400).json({ error: 'Cannot ban yourself' });
      }

      const user = await db('users').where({ id: userId }).first();
      if (!user)          return res.status(404).json({ error: 'User not found' });
      if (user.is_banned) return res.status(400).json({ error: 'User is already banned' });
      if (user.is_moderator || user.is_admin) {
        return res.status(403).json({ error: 'Cannot ban moderators or admins' });
      }

      await syncUserFlags(db, userId, {
        is_banned:  true,
        banned_at:  new Date().toISOString(),
        banned_by:  req.userId,
        ban_reason: reason || null
      });

      try {
        await db('ban_history').insert({
          user_id:    userId,
          banned_by:  req.userId,
          ban_reason: reason || null
        });
      } catch (_) {}

      await logModeratorActivity(req.userId, 'ban_user', 'user', userId, reason || 'No reason provided');

      res.json({ message: 'User banned successfully' });
    } catch (error) {
      console.error('Ban user error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  router.put('/users/:id/unban', verifyToken, verifyModerator, async (req, res) => {
    try {
      const userId = req.params.id;

      const user = await db('users').where({ id: userId }).first();
      if (!user)           return res.status(404).json({ error: 'User not found' });
      if (!user.is_banned) return res.status(400).json({ error: 'User is not banned' });

      await syncUserFlags(db, userId, {
        is_banned:  false,
        banned_at:  null,
        banned_by:  null,
        ban_reason: null
      });

      try {
        await db('ban_history')
          .where({ user_id: userId })
          .whereNull('unbanned_at')
          .update({ unbanned_at: db.fn.now(), unbanned_by: req.userId });
      } catch (_) {}

      await logModeratorActivity(req.userId, 'unban_user', 'user', userId, `Unbanned ${user.username}`);

      res.json({ message: 'User unbanned successfully' });
    } catch (error) {
      console.error('Unban user error:', error);
      return clientError(res, 400, 'Request failed', error);
    }
  });

  router.get('/activity', verifyToken, verifyModerator, async (req, res) => {
    try {
      const { action_type } = req.query;
      const limit = intParam(req.query.limit, { min: 1, max: 200, fallback: 50 });
      const offset = intParam(req.query.offset, { min: 0, max: 1e6, fallback: 0 });

      /* target_id is text holding either a user UUID or a game id. Casting it
         (target_id::uuid / ::bigint) fails the whole query on the first row of
         the other kind, because Postgres does not promise to test target_type
         first. Comparing as text never throws. */
      let query = db('moderator_activity')
        .leftJoin('users as moderator', 'moderator_activity.moderator_id', 'moderator.id')
        .leftJoin('users as target_user', function () {
          this.on(db.raw("moderator_activity.target_id = target_user.id::text"))
              .andOn(db.raw("moderator_activity.target_type = 'user'"));
        })
        .leftJoin('games as target_game', function () {
          this.on(db.raw("moderator_activity.target_id = target_game.id::text"))
              .andOn(db.raw("moderator_activity.target_type = 'game'"));
        })
        .select(
          'moderator_activity.*',
          'moderator.username as moderator_username',
          db.raw("CASE WHEN moderator_activity.target_type = 'user' THEN target_user.username END as target_username"),
          db.raw("CASE WHEN moderator_activity.target_type = 'game' THEN target_game.name END as target_name")
        );

      if (typeof action_type === 'string' && action_type) {
        query = query.where('moderator_activity.action_type', action_type);
      }

      const activities = await query
        .orderBy('moderator_activity.created_at', 'desc')
        .limit(limit)
        .offset(offset);

      res.json({ activities });
    } catch (error) {
      console.error('Get activity error:', error);
      return clientError(res, 500, 'Server error', error);
    }
  });

  return router;
};
