const Map = require('./Map');
const SQLCase1Timeline = require('./sqls/SQLCase1Timeline');
const SQLCase1WithZoomTarget = require('./sqls/SQLCase1WithZoomTarget');
const SQLCase2 = require('./sqls/SQLCase2');
const SQLCase2Timeline = require('./sqls/SQLCase2Timeline');
const SQLCase2Wallet = require('./sqls/SQLCase2Wallet');
const SQLCase3 = require('./sqls/SQLCase3');
const SQLCase3Timeline = require('./sqls/SQLCase3Timeline');
const SQLCase4 = require('./sqls/SQLCase4');

/*
 * Map.init() chooses the SQL builder of a tile from the map mode (a tree, a
 * user, a wallet, an organization map name, a timeline, or the whole map) and
 * from the zoom level. These tests check that choice, and that the SQL text of
 * the chosen builder has the filter of the map mode.
 */

/** @typedef {{ text: string, values: unknown[] }} PoolQuery */

/**
 * A pool that records each query and answers with one count row.
 * @param {number} count the tree count of the user or the wallet
 */
function countPool(count) {
  /** @type {PoolQuery[]} */
  const queries = [];
  return {
    queries,
    query: async (query) => {
      queries.push(query);
      return { rows: [{ count: String(count) }] };
    },
  };
}

const BOUNDS =
  '37.93124715513169,-3.2148087439778705,36.74472371763169,-3.494479867143523';
const ENVELOPE =
  /ST_MakeEnvelope\(37\.93124715513169,-3\.2148087439778705,36\.74472371763169,-3\.494479867143523, 4326\)/;

describe('Map', () => {
  beforeEach(() => {
    process.env.MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET = '6';
  });

  // [label, settings, tree count of the count query, builder, text of the filter]
  const cases = [
    [
      'the whole map at zoom 2',
      { zoom_level: 2 },
      0,
      SQLCase1WithZoomTarget,
      /case1/,
    ],
    [
      'the whole map at zoom 11',
      { zoom_level: 11, bounds: BOUNDS },
      0,
      SQLCase1WithZoomTarget,
      ENVELOPE,
    ],
    [
      'the whole map at zoom 12',
      { zoom_level: 12, bounds: BOUNDS },
      0,
      SQLCase4,
      ENVELOPE,
    ],
    [
      'the whole map at zoom 15',
      { zoom_level: 15, bounds: BOUNDS },
      0,
      SQLCase4,
      ENVELOPE,
    ],
    [
      'the whole map at zoom 16',
      { zoom_level: 16, bounds: BOUNDS },
      0,
      SQLCase2,
      ENVELOPE,
    ],

    [
      'a tree at zoom 10',
      { zoom_level: 10, treeid: 12 },
      0,
      SQLCase2,
      /AND trees\.id = 12\b/,
    ],

    [
      'a user with 2000 trees at zoom 9',
      { zoom_level: 9, userid: 1 },
      2000,
      SQLCase3,
      /AND trees\.planter_id = 1\b/,
    ],
    [
      'a user with 2001 trees at zoom 9',
      { zoom_level: 9, userid: 1 },
      2001,
      SQLCase1WithZoomTarget,
      /AND planter_id = 1\b/,
    ],
    [
      'a user with 2001 trees at zoom 15',
      { zoom_level: 15, userid: 1 },
      2001,
      SQLCase1WithZoomTarget,
      /AND planter_id = 1\b/,
    ],
    [
      'a user at zoom 16',
      { zoom_level: 16, userid: 1, bounds: BOUNDS },
      10,
      SQLCase2,
      /AND trees\.planter_id = 1\b/,
    ],

    [
      'a wallet with 2000 trees at zoom 10',
      { zoom_level: 10, wallet: 'fortest' },
      2000,
      SQLCase3,
      /AND wallet\.wallet\.name = 'fortest'/,
    ],
    [
      'a wallet with 2001 trees at zoom 10',
      { zoom_level: 10, wallet: 'fortest' },
      2001,
      SQLCase1WithZoomTarget,
      /AND wallet\.wallet\.name = 'fortest'/,
    ],
    [
      'a wallet at zoom 16',
      { zoom_level: 16, wallet: 'fortest', bounds: BOUNDS },
      10,
      SQLCase2Wallet,
      /WHERE w\.name = 'fortest'/,
    ],

    [
      'an organization at zoom 3',
      { zoom_level: 3, map_name: 'someorg' },
      0,
      SQLCase1WithZoomTarget,
      /map_name = 'someorg'/,
    ],
    [
      'an organization at zoom 11',
      { zoom_level: 11, map_name: 'someorg' },
      0,
      SQLCase1WithZoomTarget,
      /map_name = 'someorg'/,
    ],
    [
      'an organization at zoom 12',
      { zoom_level: 12, map_name: 'someorg' },
      0,
      SQLCase3,
      /map_name = 'someorg'/,
    ],
    [
      'an organization at zoom 15',
      { zoom_level: 15, map_name: 'someorg' },
      0,
      SQLCase3,
      /map_name = 'someorg'/,
    ],
    [
      'freetown at zoom 14',
      { zoom_level: 14, map_name: 'freetown' },
      0,
      SQLCase1WithZoomTarget,
      /map_name = 'freetown'/,
    ],
    [
      'ffcphase1 at zoom 14',
      { zoom_level: 14, map_name: 'ffcphase1' },
      0,
      SQLCase1WithZoomTarget,
      /map_name = 'ffcphase1'/,
    ],
    [
      'an organization at zoom 16',
      { zoom_level: 16, map_name: 'someorg', bounds: BOUNDS },
      0,
      SQLCase2,
      /map_name = 'someorg'/,
    ],

    [
      'a timeline at zoom 11',
      { zoom_level: 11, timeline: '2015-01-01_2015-12-31' },
      0,
      SQLCase1Timeline,
      /'2015-01-01'.*'2015-12-31'/s,
    ],
    [
      'a timeline at zoom 12',
      { zoom_level: 12, timeline: '2015-01-01_2015-12-31', bounds: BOUNDS },
      0,
      SQLCase3Timeline,
      /'2015-01-01'.*'2015-12-31'/s,
    ],
    [
      'a timeline at zoom 15',
      { zoom_level: 15, timeline: '2015-01-01_2015-12-31', bounds: BOUNDS },
      0,
      SQLCase3Timeline,
      /'2015-01-01'.*'2015-12-31'/s,
    ],
    [
      'a timeline at zoom 16',
      { zoom_level: 16, timeline: '2015-01-01_2015-12-31', bounds: BOUNDS },
      0,
      SQLCase2Timeline,
      /'2015-01-01'.*'2015-12-31'/s,
    ],
  ];

  it.each(cases)(
    '%s uses the right builder and filter',
    async (_label, settings, count, Builder, filter) => {
      const pool = countPool(count);
      const map = new Map(pool);
      await map.init(settings);
      expect(map.sql).toBeInstanceOf(Builder);
      expect(await map.getQuery()).toMatch(filter);
    },
  );

  it.each([
    [
      'a user',
      { zoom_level: 9, userid: 7 },
      /from trees where planter_id = \$1/,
      [7],
    ],
    [
      'a wallet',
      { zoom_level: 9, wallet: 'fortest' },
      /WHERE wallet\.wallet\.name = \$1/,
      ['fortest'],
    ],
  ])(
    '%s map counts the trees first, with a bound value',
    async (_label, settings, text, values) => {
      const pool = countPool(10);
      await new Map(pool).init(settings);
      expect(pool.queries).toHaveLength(1);
      expect(pool.queries[0].text).toMatch(text);
      expect(pool.queries[0].values).toEqual(values);
    },
  );

  it.each([
    ['the whole map', { zoom_level: 9 }],
    ['a tree', { zoom_level: 9, treeid: 1 }],
    ['an organization', { zoom_level: 9, map_name: 'someorg' }],
    ['a timeline', { zoom_level: 9, timeline: '2015-01-01_2015-12-31' }],
  ])('%s map sends no query at init', async (_label, settings) => {
    const pool = countPool(10);
    await new Map(pool).init(settings);
    expect(pool.queries).toHaveLength(0);
  });

  it('the query has the bounds only when the request gives them', async () => {
    const map = new Map(countPool(0));
    await map.init({ zoom_level: 11 });
    expect(await map.getQuery()).not.toMatch(/ST_MakeEnvelope/);
  });
});
