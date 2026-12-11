const { Config } = require('./config');

/*
 * Config.getXMLString() makes the Mapnik style of a tile. At zoom 15 and
 * lower it runs the SQL of Map.js and puts the rows into the style as GeoJSON.
 * At zoom 16 and higher it puts the SQL text into the style, and Mapnik runs
 * it with the tile bounds.
 */

/**
 * A pool that records each SQL text and answers like the database: a count
 * row for the count queries, the planters and trees of an organization, and
 * one cluster row for a tile query.
 * @param {number} count the tree count of a user or a wallet
 */
function fakePool(count) {
  /** @type {string[]} */
  const texts = [];
  return {
    texts,
    query: async (/** @type {{ text: string }} */ { text }) => {
      texts.push(text);
      if (/count\(/i.test(text) && !/St_clusterwithin|case\d/i.test(text)) {
        return { rows: [{ count: String(count) }] };
      }
      if (text.includes('organization trees: planters')) {
        return { rows: [{ organizations: 1, planter_ids: [11] }] };
      }
      if (text.includes('organization trees: trees')) {
        return { rows: [{ id: 1 }, { id: 2 }] };
      }
      return {
        rows: [
          {
            latlon: '{"type":"Point","coordinates":[-13.2,8.4]}',
            count: '10',
            count_text: '10',
            id: 4242,
            type: 'cluster',
            zoom_to: null,
          },
        ],
      };
    },
  };
}

const BOUNDS = '-13.24,8.39,-13.09,8.44';

describe('Config.getXMLString', () => {
  beforeEach(() => {
    process.env.DB_URL =
      'postgresql://tile:made-up@db.example.org:5432/treetracker';
    process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET = '6';
    process.env.MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET = '6';
    process.env.CACHE_SIZE = '100';
    process.env.CACHE_EXPIRE = '60';
  });

  // [label, options, tree count, the SQL that runs for the tile]
  const geojsonCases = [
    ['the whole map at zoom 2', { zoomLevel: 2 }, 0, /case1/],
    [
      'the whole map at zoom 12',
      { zoomLevel: 12, bounds: BOUNDS },
      0,
      /case4 tile/,
    ],
    [
      'a user with 10 trees at zoom 2',
      { zoomLevel: 2, userid: 1 },
      10,
      /case3.*AND trees\.planter_id = 1\b/s,
    ],
    [
      'a user with 5000 trees at zoom 2',
      { zoomLevel: 2, userid: 1 },
      5000,
      /case1.*AND planter_id = 1\b/s,
    ],
    [
      'a wallet with 10 trees at zoom 2',
      { zoomLevel: 2, wallet: 'fortest' },
      10,
      /case3.*AND wallet\.wallet\.name = 'fortest'/s,
    ],
    [
      'a wallet with 5000 trees at zoom 2',
      { zoomLevel: 2, wallet: 'fortest' },
      5000,
      /case1.*AND wallet\.wallet\.name = 'fortest'/s,
    ],
    ['freetown at zoom 2', { zoomLevel: 2, map_name: 'freetown' }, 0, /case1/],
    [
      'freetown at zoom 12',
      { zoomLevel: 12, map_name: 'freetown' },
      0,
      /case1/,
    ],
    [
      'an organization at zoom 12',
      { zoomLevel: 12, map_name: 'Haiti' },
      0,
      /case3/,
    ],
    [
      'a timeline at zoom 12',
      { zoomLevel: 12, timeline: '2015-01-01_2015-12-31', bounds: BOUNDS },
      0,
      /case3.*'2015-01-01'.*'2015-12-31'/s,
    ],
  ];

  it.each(geojsonCases)(
    '%s: runs the SQL and puts its rows into the style',
    async (_label, options, count, sql) => {
      const pool = fakePool(count);
      const xml = await new Config(pool).getXMLString(options);
      const tileQueries = pool.texts.filter(
        (text) =>
          !/organization trees:|^\s*select count|count\(wallet/i.test(text),
      );
      expect(tileQueries).toHaveLength(1);
      expect(tileQueries[0]).toMatch(sql);
      expect(xml).toContain('"id": 4242');
      expect(xml).toContain('<Parameter name="type">geojson</Parameter>');
      expect(xml).not.toContain('json_data');
    },
  );

  // [label, options, the SQL in the style]
  const sqlCases = [
    [
      'the whole map at zoom 16',
      { zoomLevel: 16, bounds: BOUNDS },
      /case2 tile/,
    ],
    [
      'freetown at zoom 16',
      { zoomLevel: 16, map_name: 'freetown', bounds: BOUNDS },
      /case2 tile.*map_name = 'freetown'/s,
    ],
    [
      'a user at zoom 16',
      { zoomLevel: 16, userid: 1, bounds: BOUNDS },
      /case2 tile.*AND trees\.planter_id = 1\b/s,
    ],
    [
      'a wallet at zoom 16',
      { zoomLevel: 16, wallet: 'fortest', bounds: BOUNDS },
      /case2 wallet tile.*WHERE w\.name = 'fortest'/s,
    ],
    [
      'a timeline at zoom 16',
      { zoomLevel: 16, timeline: '2015-01-01_2015-12-31', bounds: BOUNDS },
      /case2 tile.*estimated_geometric_location.*'2015-01-01'.*'2015-12-31'/s,
    ],
  ];

  it.each(sqlCases)(
    '%s: puts the SQL text into the style',
    async (_label, options, sql) => {
      const pool = fakePool(10);
      const xml = await new Config(pool).getXMLString(options);
      const table = xml.match(
        /<Parameter name="table"><!\[CDATA\[\((.*?)\) as cdbq\]\]><\/Parameter>/s,
      );
      expect(table).not.toBeNull();
      expect(table[1]).toMatch(sql);
      expect(xml).not.toContain('[object Object]');
      expect(xml).toContain('<![CDATA[made-up]]>');
    },
  );
});
