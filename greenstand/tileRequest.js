/*
 * Checks of a tile request. The tile routes run them before they build a map,
 * and answer 400 when a value has the wrong form.
 */

/** @typedef {"userid" | "wallet" | "map_name" | "timeline" | "icon"} TileQueryKey */
/** @typedef {Partial<Record<TileQueryKey, string>>} TileQuery */
/** @typedef {{ z: number, x: number, y: number }} TileCoordinates */

class TileRequestError extends Error {}

// A wallet name or a map name. treetracker-wallet-api accepts any trimmed name
// for the wallets of a batch, so the check allows spaces and punctuation; the
// SQL builders write names as escaped literals. The check refuses control
// characters, "!" (Mapnik replaces !name! tokens in the SQL of a style), and
// "]" (the style holds the SQL in a CDATA section).
const NAME = /^[^\u0000-\u001f\u007f!\]]{1,254}$/;

// The largest value of a PostgreSQL integer column, such as trees.planter_id.
const MAX_INTEGER = 2147483647;

/**
 * @param {RegExp} pattern
 * @returns {(value: string) => boolean}
 */
const matches = (pattern) => (value) => pattern.test(value);

/**
 * True when YYYY-MM-DD is a date in the calendar, from year 1. PostgreSQL
 * refuses other dates, such as month 13, February 30, or year 0.
 * @param {string} text
 * @returns {boolean}
 */
function isCalendarDate(text) {
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return year >= 1
    && date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

/**
 * The query keys that the tile server uses, and the check of each value.
 * @type {Record<TileQueryKey, (value: string) => boolean>}
 */
const QUERY_CHECKS = {
  userid: (value) => /^\d{1,10}$/.test(value) && Number(value) <= MAX_INTEGER,
  wallet: matches(NAME),
  map_name: matches(NAME),
  timeline: (value) => /^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(value)
    && value.split("_").every(isCalendarDate),
  icon: matches(/^[A-Za-z0-9_-]{1,20}$/),
};

const QUERY_KEYS = /** @type {TileQueryKey[]} */ (Object.keys(QUERY_CHECKS));

// The zoom levels of the tiles. The server has no tile at zoom 0: the SQL
// builders need a zoom level of 1 or more, and the web map asks for zoom 2
// and higher.
const MIN_ZOOM = 1;
const MAX_ZOOM = 22;

/**
 * Returns the checked values. Other keys are dropped: the tile server sets the
 * zoom level and the bounds itself.
 * @param {Record<string, unknown>} query
 * @returns {TileQuery}
 */
function checkTileQuery(query) {
  /** @type {TileQuery} */
  const checked = {};
  for (const key of QUERY_KEYS) {
    const value = query[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !QUERY_CHECKS[key](value)) {
      throw new TileRequestError(`bad value for ${key}`);
    }
    checked[key] = value;
  }
  return checked;
}

/**
 * Returns z, x, and y as integers on the tile grid.
 * @param {{ z: string, x: string, y: string }} coordinates
 * @returns {TileCoordinates}
 */
function checkTileCoordinates({ z, x, y }) {
  const [zoom, column, row] = [z, x, y].map((value) => (/^\d{1,8}$/.test(value) ? Number(value) : NaN));
  const size = 2 ** zoom;
  if (!(zoom >= MIN_ZOOM && zoom <= MAX_ZOOM) || !(column < size) || !(row < size)) {
    throw new TileRequestError("bad tile coordinates");
  }
  return { z: zoom, x: column, y: row };
}

/**
 * Express middleware: puts the checked request into req.tile, or answers 400.
 * @param {{
 *   params: { z: string, x: string, y: string },
 *   query: Record<string, unknown>,
 *   tile?: TileCoordinates & { params: TileQuery },
 * }} req
 * @param {{ status(code: number): { json(body: unknown): unknown } }} res
 * @param {() => void} next
 * @returns {void}
 */
function checkTileRequest(req, res, next) {
  try {
    req.tile = { ...checkTileCoordinates(req.params), params: checkTileQuery(req.query) };
  } catch (e) {
    if (e instanceof TileRequestError) {
      res.status(400).json({ message: e.message });
      return;
    }
    throw e;
  }
  next();
}

module.exports = { checkTileQuery, checkTileCoordinates, checkTileRequest, TileRequestError };
