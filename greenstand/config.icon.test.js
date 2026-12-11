jest.mock('./Map', () => jest.fn());
const { Config } = require('./config');

// Map.js builds the SQL query. Here it is a jest mock.
const SqlBuilder = jest.requireMock('./Map');

/*
 * Regression test for #125: the tile cache must not change the XML.
 *
 * The PGPool cache key is the SQL query text only, and that text does
 * not depend on the icon. Each test sends 2 requests with different
 * icons for the same SQL query at zoom level 2. That is the geojson
 * path, the only path that uses the cache. Each response must be the
 * same XML as the response to the same request with an empty cache,
 * and the 2 requests must share 1 database query, so the fix keeps the
 * cache hit rate.
 * Before the fix, the second request got the XML of the first request,
 * with the icon template of the first request.
 */

const SQL = '/* sql case1 */ fake_sql';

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
 * A tile request at zoom level 2. With no icon, the request is like the
 * request of a pre-warm job.
 * @param {string} icon an icon value, or 'no icon'
 */
function request(icon) {
  return icon === 'no icon' ? { zoomLevel: 2 } : { zoomLevel: 2, icon };
}

describe('getXMLString, different icons for the same SQL query', () => {
  /** @type {jest.Mock} */
  let query;
  /** @type {InstanceType<typeof Config>} */
  let config;

  /**
   * The XML for each request, each with an empty cache. The 2 requests
   * must get different XML, or the test cannot show a wrong icon.
   * @param {string} first an icon value, or 'no icon'
   * @param {string} second an icon value, or 'no icon'
   */
  async function cleanXml(first, second) {
    const xml = await Promise.all(
      [first, second].map((name) =>
        new Config({
          query: jest.fn().mockResolvedValue({ rows: ROWS }),
        }).getXMLString(request(name)),
      ),
    );
    expect(xml[0]).not.toEqual(xml[1]);
    // the row is in the XML
    expect(xml[0]).toContain('"coordinates": [-13.2,8.4]');
    return xml;
  }

  beforeEach(() => {
    // Config reads these when it makes its PGPool. 60 s is the value on
    // dev and prod, so the cache entry does not expire during a test.
    process.env.CACHE_SIZE = '100';
    process.env.CACHE_EXPIRE = '60000';
    // All requests get the same SQL query, so they use the same cache key.
    SqlBuilder.mockImplementation(() => ({
      init: jest.fn(),
      getQuery: jest.fn().mockResolvedValue(SQL),
      // a query with no bound values, so the cache key is the SQL text
      getValues: jest.fn().mockReturnValue([]),
      getCacheKey: jest.fn().mockReturnValue(undefined),
    }));
    // the pg pool: each call is 1 database query
    query = jest.fn().mockResolvedValue({ rows: ROWS });
    config = new Config({ query });
  });

  it.each([
    ['no icon', 'ptk-b'],
    ['ptk-b', 'ptk-s'],
    ['ptk-s', 'ptk-b'],
  ])(
    '%s, then %s: the second request is a cache hit',
    async (first, second) => {
      const expected = await cleanXml(first, second);

      const xmlFirst = await config.getXMLString(request(first));
      const xmlSecond = await config.getXMLString(request(second));

      expect([xmlFirst, xmlSecond]).toEqual(expected);
      expect(query).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['ptk-b', 'ptk-s'],
    ['ptk-s', 'ptk-b'],
  ])('%s and %s in flight at the same time', async (first, second) => {
    const expected = await cleanXml(first, second);
    // The database query does not end until the test ends it.
    /** @type {() => void} */
    let endQuery = () => {};
    query.mockReturnValue(
      new Promise((resolve) => {
        endQuery = () => resolve({ rows: ROWS });
      }),
    );

    const responses = Promise.all([
      config.getXMLString(request(first)),
      config.getXMLString(request(second)),
    ]);
    // Let both requests reach PGPool. The second request must wait on the
    // query of the first request.
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    expect(query).toHaveBeenCalledTimes(1);
    endQuery();

    expect(await responses).toEqual(expected);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
