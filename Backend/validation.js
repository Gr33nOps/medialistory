/* Input checks shared by the write routes.

   The library, custom lists and seasons all store the same status vocabulary
   and the same 1..10 score, so they validate them the same way here rather
   than each keeping its own copy. */

const STATUSES = ['playing', 'completed', 'plan_to_play', 'on_hold', 'dropped'];

function isStatus(value) {
  return STATUSES.includes(value);
}

/* A score is a whole number from 1 to 10, or nothing. Empty values and 0 mean
   "not rated" (MyAnimeList exports use 0 for that). Anything else outside the
   range is refused rather than clamped. Returns { ok, value }. */
function parseScore(value) {
  if (value === undefined || value === null || value === '' || value === 0 || value === '0') {
    return { ok: true, value: null };
  }
  const n = Number(value);
  if (typeof value === 'boolean' || !Number.isFinite(n) || n < 1 || n > 10) return { ok: false, value: null };
  return { ok: true, value: Math.round(n) };
}

const SCORE_ERROR = 'Score must be a whole number from 1 to 10.';
const STATUS_ERROR = 'Invalid status value';

/* Free text from a client: a string, trimmed and capped. Empty becomes null. */
function cleanText(value, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const t = String(value).trim().slice(0, max);
  return t.length ? t : null;
}

function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

/* Artwork URLs supplied with a new catalog entry. Only absolute https URLs are
   kept, so a stored value can never be a javascript: or data: URL. */
function cleanImageUrl(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > 2048) return null;
  try {
    const url = new URL(v);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch (_) {
    return null;
  }
}

/* A bounded integer from a query string, for limit/offset style parameters. */
function intParam(value, { min, max, fallback }) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// Search text for ILIKE, matched literally: % and _ in it are not wildcards.
function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (c) => `\\${c}`);
}

module.exports = {
  STATUSES,
  STATUS_ERROR,
  SCORE_ERROR,
  isStatus,
  parseScore,
  cleanText,
  isHexColor,
  cleanImageUrl,
  intParam,
  escapeLike
};
