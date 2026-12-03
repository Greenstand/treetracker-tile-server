// sphericalmercator.js loads the native Mapnik module, but its bounds
// function does not use it.
jest.mock('../lib/mapnik', () => ({ Projection: jest.fn() }), {
  virtual: true,
});
const { Config } = require('./config');
const mercator = require('./sphericalmercator');

/*
 * Regression test: the tiles of 1 organization map at 1 cluster zoom
 * level (15 and lower) must share 1 database query.
 *
 * At these zoom levels, the server puts the query rows into the Mapnik
 * style (the geojson path), and Mapnik draws only the part of the data
 * that is in the tile. So the SQL query does not need the tile bounds.
 * PGPool merges the requests with the same SQL text into 1 database
 * query, and it caches the result. When the tile bounds are in the SQL
 * text, each tile has a different SQL text, so each tile runs its own
 * database query.
 */

// 1 row in the shape that the cluster SQL query returns
const ROWS = [
  {
    latlon: '{"type":"Point","coordinates":[-13.2,8.4]}',
    count: '10',
    count_text: '10',
    id: 1,
    type: 'cluster',
    zoom_to: null,
  },
];

/**
 * The options that app.js gives to getXMLString for the tile x, y.
 * @param {string} mapName the organization map name
 * @param {number} zoomLevel the zoom level of the tile
 * @param {number} x the tile column
 * @param {number} y the tile row
 */
function xmlOptions(mapName, zoomLevel, x, y) {
  return {
    zoomLevel,
    map_name: mapName,
    icon: 'ptk-b',
    bounds: mercator
      .xyz_to_envelope_db_buffer(x, y, zoomLevel, false, 100)
      .join(','),
  };
}

/**
 * The options for 2 tiles side by side, on each side of longitude 0.
 * @param {string} mapName the organization map name
 * @param {number} zoomLevel the zoom level of the tiles
 */
function twoTiles(mapName, zoomLevel) {
  const middle = 2 ** (zoomLevel - 1);
  const tiles = [
    xmlOptions(mapName, zoomLevel, middle - 1, middle),
    xmlOptions(mapName, zoomLevel, middle, middle),
  ];
  // The test needs 2 different tile bounds.
  expect(tiles[0].bounds).not.toEqual(tiles[1].bounds);
  return tiles;
}

// Each case takes a different SQL path in Map.js: zoom 2 (zoom targets,
// with a special point query), zoom 4 (zoom targets), zoom 9 (no zoom
// targets), zoom 12 and 15 (the 2 ends of the SQLCase3 range), and
// freetown at zoom 12 (it keeps the builder of zoom 11 and lower).
/** @type {Array<[string, number]>} */
const CASES = [
  ['testorg', 2],
  ['testorg', 4],
  ['testorg', 9],
  ['testorg', 12],
  ['testorg', 15],
  ['freetown', 12],
];

describe('getXMLString, 2 tiles of 1 organization map at 1 zoom level', () => {
  /** @type {jest.Mock} */
  let query;
  /** @type {InstanceType<typeof Config>} */
  let config;

  beforeEach(() => {
    // Config reads these when it makes its PGPool. 60 s is the value on
    // dev and prod, so the cache entry does not expire during a test.
    process.env.CACHE_SIZE = '100';
    process.env.CACHE_EXPIRE = '60000';
    // the value on dev and prod
    process.env.MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET = '6';
    // the pg pool: each call is 1 database query
    query = jest.fn().mockResolvedValue({ rows: ROWS });
    config = new Config({ query });
  });

  it.each(CASES)(
    '%s at zoom level %d, one tile after the other: 1 database query',
    async (mapName, zoomLevel) => {
      const [first, second] = twoTiles(mapName, zoomLevel);

      await config.getXMLString(first);
      await config.getXMLString(second);

      expect(query).toHaveBeenCalledTimes(1);
    },
  );

  it.each(CASES)(
    '%s at zoom level %d, both tiles at the same time: 1 database query',
    async (mapName, zoomLevel) => {
      const [first, second] = twoTiles(mapName, zoomLevel);
      const getQuery = jest.spyOn(config.pgPool, 'getQuery');
      // The database query does not end until the test ends it.
      /** @type {() => void} */
      let endQuery = () => {};
      query.mockReturnValue(
        new Promise((resolve) => {
          endQuery = () => resolve({ rows: ROWS });
        }),
      );

      const responses = Promise.all([
        config.getXMLString(first),
        config.getXMLString(second),
      ]);
      // Let both requests reach PGPool while the query runs, so the
      // second request cannot get a cache hit. It must wait on the query
      // of the first request.
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      expect(getQuery).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenCalledTimes(1);
      endQuery();

      await responses;
      expect(query).toHaveBeenCalledTimes(1);
    },
  );
});
