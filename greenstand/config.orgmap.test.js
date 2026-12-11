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

/**
 * Tells if a query is one of the 2 reads of the tree ids of an
 * organization (organizationTrees.js).
 * @param {string} text the SQL text
 */
function isTreeIdRead(text) {
  return text.includes('organization trees:');
}

/**
 * Lets the promises that wait run, until check gives true (at most 50
 * turns of the event loop).
 * @param {() => boolean} check
 */
async function waitUntil(check) {
  for (let i = 0; i < 50 && !check(); i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

/**
 * The pg pool stub: the 2 reads of the tree ids of an organization, then
 * each tile query gets the answer of tileAnswer.
 * @param {Record<string, number[]>} planters the planter ids of each map name
 * @param {Record<number, number[]>} trees the tree ids of each planter
 * @param {() => Promise<{ rows: object[] }>} tileAnswer
 */
function poolStub(planters, trees, tileAnswer) {
  return jest.fn(async ({ text, values }) => {
    if (text.includes('organization trees: planters')) {
      return {
        rows: [{ organizations: 1, planter_ids: planters[values[0]] }],
      };
    }
    if (text.includes('organization trees: trees')) {
      const ids = values[0].flatMap((/** @type {number} */ p) => trees[p]);
      return { rows: ids.map((id) => ({ id })) };
    }
    return tileAnswer();
  });
}

const PLANTERS = { testorg: [11], freetown: [12], other: [13] };
const TREES = { 11: [1, 2], 12: [3], 13: [4] };

describe('getXMLString, 2 tiles of 1 organization map at 1 zoom level', () => {
  /** @type {jest.Mock} */
  let query;
  /** @type {InstanceType<typeof Config>} */
  let config;
  /** @type {() => Promise<{ rows: object[] }>} */
  let tileAnswer;

  /** The tile queries that reached the pool. */
  function tileQueries() {
    return query.mock.calls
      .map(([q]) => q)
      .filter((q) => !isTreeIdRead(q.text));
  }

  beforeEach(() => {
    // Config reads these when it makes its PGPool. 60 s is the value on
    // dev and prod, so the cache entry does not expire during a test.
    process.env.CACHE_SIZE = '100';
    process.env.CACHE_EXPIRE = '60000';
    // the value on dev and prod
    process.env.MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET = '6';
    tileAnswer = async () => ({ rows: ROWS });
    query = poolStub(PLANTERS, TREES, () => tileAnswer());
    config = new Config({ query });
  });

  it.each(CASES)(
    '%s at zoom level %d, one tile after the other: 1 database query',
    async (mapName, zoomLevel) => {
      const [first, second] = twoTiles(mapName, zoomLevel);

      await config.getXMLString(first);
      await config.getXMLString(second);

      expect(tileQueries()).toHaveLength(1);
    },
  );

  it.each(CASES)(
    '%s at zoom level %d, both tiles at the same time: 1 database query',
    async (mapName, zoomLevel) => {
      const [first, second] = twoTiles(mapName, zoomLevel);
      const getQuery = jest.spyOn(config.pgPool, 'getQuery');
      // The tile query does not end until the test ends it.
      /** @type {() => void} */
      let endQuery = () => {};
      tileAnswer = () =>
        new Promise((resolve) => {
          endQuery = () => resolve({ rows: ROWS });
        });

      const responses = Promise.all([
        config.getXMLString(first),
        config.getXMLString(second),
      ]);
      // Let both requests reach PGPool while the query runs, so the
      // second request cannot get a cache hit. It must wait on the query
      // of the first request.
      await waitUntil(() => getQuery.mock.calls.length === 2);
      expect(getQuery).toHaveBeenCalledTimes(2);
      expect(tileQueries()).toHaveLength(1);
      endQuery();

      await responses;
      expect(tileQueries()).toHaveLength(1);
    },
  );
});

describe('getXMLString, the tree ids of an organization map', () => {
  /** @type {jest.Mock} */
  let query;

  /** The tile queries that reached the pool. */
  function tileQueries() {
    return query.mock.calls
      .map(([q]) => q)
      .filter((q) => !isTreeIdRead(q.text));
  }

  beforeEach(() => {
    process.env.CACHE_SIZE = '100';
    process.env.CACHE_EXPIRE = '60000';
    process.env.MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET = '6';
    // the Mapnik style of zoom 16 reads the database settings from DB_URL
    process.env.DB_URL = 'postgresql://tile:tile@localhost:5432/treetracker';
    query = poolStub(PLANTERS, TREES, async () => ({ rows: ROWS }));
  });

  afterEach(() => {
    delete process.env.MAXIMUM_ORGANIZATION_TREES;
  });

  it('reads the tree ids 1 time for the tiles of each zoom level of 1 map', async () => {
    const config = new Config({ query });
    // one zoom level after the other
    await [2, 4, 6, 7, 9, 12, 15].reduce(
      (previous, zoomLevel) =>
        previous.then(() =>
          config.getXMLString(xmlOptions('testorg', zoomLevel, 0, 0)),
        ),
      Promise.resolve(''),
    );

    const reads = query.mock.calls.filter(([q]) => isTreeIdRead(q.text));
    expect(reads).toHaveLength(2);
    expect(tileQueries()).toHaveLength(7);
  });

  it('gives the tree ids to the tile query as 1 bound array', async () => {
    const config = new Config({ query });
    await config.getXMLString(xmlOptions('testorg', 6, 0, 0));

    const [tile] = tileQueries();
    expect(tile.text).toContain(
      'WITH org_tree_id AS (SELECT unnest($1::int[]) AS id)',
    );
    expect(tile.text).not.toContain('testorg');
    expect(tile.values).toEqual([[1, 2]]);
    // the pgpool query cache is off for a query with bound values
    expect(tile.text.startsWith('/*NO QUERY CACHE*/')).toBe(true);
  });

  it('runs 1 tile query for each set of tree ids, also with the same text', async () => {
    const config = new Config({ query });
    await config.getXMLString(xmlOptions('testorg', 6, 0, 0));
    await config.getXMLString(xmlOptions('other', 6, 0, 0));

    const tiles = tileQueries();
    expect(tiles).toHaveLength(2);
    expect(tiles[1].text).toBe(tiles[0].text);
    expect(tiles.map((q) => q.values)).toEqual([[[1, 2]], [[4]]]);
  });

  it('keeps the query text of an organization with too many trees', async () => {
    process.env.MAXIMUM_ORGANIZATION_TREES = '1';
    const config = new Config({ query });
    await config.getXMLString(xmlOptions('testorg', 6, 0, 0));

    const [tile] = tileQueries();
    expect(tile.text).toMatch(/WITH RECURSIVE organization_children/);
    expect(tile.text).toContain("map_name = 'testorg'");
    expect(tile.values).toEqual([]);
    // no bound values: pgpool may cache it, as before
    expect(tile.text).not.toContain('NO QUERY CACHE');
  });

  it('does not read the tree ids at zoom 16, where Mapnik runs the query', async () => {
    const config = new Config({ query });
    const xml = await config.getXMLString(xmlOptions('testorg', 16, 0, 0));

    expect(query).not.toHaveBeenCalled();
    expect(xml).toContain("map_name = 'testorg'");
  });
});
