const Map = require("./Map");
const { Config } = require("./config");
const SQLCase1 = require("./sqls/SQLCase1");
const SQLCase1Timeline = require("./sqls/SQLCase1Timeline");
const SQLCase1WithZoomTarget = require("./sqls/SQLCase1WithZoomTarget");
const SQLCase2 = require("./sqls/SQLCase2");
const SQLCase2Timeline = require("./sqls/SQLCase2Timeline");
const SQLCase2Wallet = require("./sqls/SQLCase2Wallet");
const SQLCase3 = require("./sqls/SQLCase3");
const SQLCase3Timeline = require("./sqls/SQLCase3Timeline");
const SQLCase4 = require("./sqls/SQLCase4");

// The SQL builders are untyped JavaScript classes, so the tests type a
// builder as any.
/** @typedef {any} SqlBuilder */
/** @typedef {new () => SqlBuilder} SqlBuilderClass */
/** @typedef {(s: SqlBuilder) => void} Setup */
/** @typedef {{ text: string, values: unknown[] }} PoolQuery */

/**
 * A pool that records each query and answers with one count row.
 * @param {number} [count]
 */
function recordingPool(count = 0) {
  /** @type {PoolQuery[]} */
  const queries = [];
  return {
    queries,
    query: async (/** @type {PoolQuery} */ query) => {
      queries.push(query);
      return { rows: [{ count: String(count) }] };
    },
  };
}

describe("SQL values in the builders", () => {

  beforeEach(() => {
    process.env.DB_URL = "postgresql://tile:tile@localhost:5432/treetracker";
    process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET = "6";
    process.env.MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET = "6";
  });

  it("Map sends the user id of the count query as a bound parameter", async () => {
    const pool = recordingPool(10);
    await new Map(pool).init({ zoom_level: 10, userid: "12" });
    expect(pool.queries[0]).toEqual({
      text: "select count(*) as count from trees where planter_id = $1",
      values: ["12"],
    });
  });

  it("Map sends the wallet name of the count query as a bound parameter", async () => {
    const pool = recordingPool(10);
    await new Map(pool).init({ zoom_level: 10, wallet: "greenstand.org@test-1" });
    expect(pool.queries[0].text).toMatch(/wallet\.wallet\.name = \$1/);
    expect(pool.queries[0].text).not.toMatch(/greenstand\.org/);
    expect(pool.queries[0].values).toEqual(["greenstand.org@test-1"]);
  });

  it("a builder writes a map name as an escaped literal", async () => {
    const map = new Map(recordingPool());
    await map.init({ zoom_level: 16, map_name: "Children's Fund" });
    expect(await map.getQuery()).toContain("map_name = 'Children''s Fund'");
  });

  it("a builder writes a wallet name as an escaped literal", async () => {
    const map = new Map(recordingPool(10));
    await map.init({ zoom_level: 13, wallet: "Children's Fund" });
    expect(await map.getQuery()).toContain("wallet.wallet.name = 'Children''s Fund'");
  });

  it("a builder refuses a user id that is not an integer", async () => {
    const map = new Map(recordingPool(10));
    await map.init({ zoom_level: 16, userid: "12a" });
    await expect(map.getQuery()).rejects.toThrow(/integer/);
  });

  it("a timeline builder writes the dates as literals", () => {
    const sql = new SQLCase2Timeline();
    sql.addTimeline("2018-02-01_2022-02-19");
    expect(sql.getFilter()).toContain("trees.time_created > '2018-02-01' AND trees.time_created < '2022-02-19'");
  });

  it("Config puts the escaped literal into the Mapnik style", async () => {
    const config = new Config(recordingPool());
    const xml = await config.getXMLString({ zoomLevel: "16", map_name: "Children's Fund", icon: "ptk-b" });
    expect(xml).toContain("map_name = 'Children''s Fund'");
  });

  it("Config refuses SQL that would end the CDATA section of the style", async () => {
    const config = new Config(recordingPool());
    await expect(config.getXMLString({ zoomLevel: "16", map_name: "a]]>b" })).rejects.toThrow(/CDATA/);
  });

  describe("each live builder writes its values through the helpers", () => {
    const name = "Children's Fund";
    const quoted = "'Children''s Fund'";
    const bounds = "-13.5,8.25,-13.25,8.5";
    const envelopeText = "ST_MakeEnvelope(-13.5,8.25,-13.25,8.5, 4326)";
    const timeline = "2018-02-01_2022-02-19";
    const dates = "trees.time_created > '2018-02-01' AND trees.time_created < '2022-02-19'";

    /**
     * @param {SqlBuilderClass} Builder
     * @param {Setup} setup
     * @param {string} [part]
     * @returns {unknown}
     */
    function build(Builder, setup, part = "getQuery") {
      const sql = new Builder();
      setup(sql);
      return sql[part]();
    }

    /** @type {Array<[string, SqlBuilderClass, Setup, string]>} */
    const writes = [
      ["SQLCase1 user", SQLCase1, (s) => { s.addFilterByUserId("12"); s.setZoomLevel(10); }, "planter_id = 12 "],
      ["SQLCase1 wallet", SQLCase1, (s) => { s.addFilterByWallet(name); s.setZoomLevel(10); }, `wallet.wallet.name = ${quoted}`],
      ["SQLCase1 map name", SQLCase1, (s) => { s.addMapNameFilter(name); s.setZoomLevel(10); }, `map_name = ${quoted}`],
      ["SQLCase1 bounds", SQLCase1, (s) => { s.setBounds(bounds); s.setZoomLevel(10); }, envelopeText],
      ["SQLCase1Timeline", SQLCase1Timeline, (s) => { s.addTimeline(timeline); s.setZoomLevel(10); }, dates],
      ["SQLCase1WithZoomTarget wallet", SQLCase1WithZoomTarget, (s) => { s.addFilterByWallet(name); s.setZoomLevel(10); s.setBounds(bounds); }, `wallet.wallet.name = ${quoted}`],
      ["SQLCase2 tree", SQLCase2, (s) => s.addTreeFilter("7"), "trees.id = 7 "],
      ["SQLCase2 capture", SQLCase2, (s) => s.addUUIDFilter("c0ffee"), "trees.uuid = 'c0ffee'"],
      ["SQLCase2 user", SQLCase2, (s) => s.addFilterByUserId("12"), "trees.planter_id = 12 "],
      ["SQLCase2 wallet", SQLCase2, (s) => s.addFilterByWallet(name), `wallet.wallet.name = ${quoted}`],
      ["SQLCase2 flavor", SQLCase2, (s) => s.addFilterByFlavor(name), `tree_attributes.value = ${quoted}`],
      ["SQLCase2 token", SQLCase2, (s) => s.addFilterByToken(name), `certificates.token = ${quoted}`],
      ["SQLCase2 map name", SQLCase2, (s) => s.addFilterByMapName(name), `map_name = ${quoted}`],
      ["SQLCase2 bounds", SQLCase2, (s) => s.setBounds(bounds), envelopeText],
      ["SQLCase2Wallet", SQLCase2Wallet, (s) => s.addFilterByWallet(name), `w.name = ${quoted}`],
      ["SQLCase3 user", SQLCase3, (s) => { s.addFilterByUserid("12"); s.setZoomLevel(13); }, "trees.planter_id = 12 "],
      ["SQLCase3 wallet", SQLCase3, (s) => { s.addFilterByWallet(name); s.setZoomLevel(13); }, `wallet.wallet.name = ${quoted}`],
      ["SQLCase3 flavor", SQLCase3, (s) => { s.addFilterByFlavor(name); s.setZoomLevel(13); }, `tree_attributes.value = ${quoted}`],
      ["SQLCase3 token", SQLCase3, (s) => { s.addFilterByToken(name); s.setZoomLevel(13); }, `certificates.token = ${quoted}`],
      ["SQLCase3 map name", SQLCase3, (s) => { s.addFilterByMapName(name); s.setZoomLevel(13); }, `map_name = ${quoted}`],
      ["SQLCase3 bounds", SQLCase3, (s) => { s.setBounds(bounds); s.setZoomLevel(13); }, envelopeText],
      ["SQLCase3Timeline", SQLCase3Timeline, (s) => { s.addTimeline(timeline); s.setZoomLevel(13); }, dates],
      ["SQLCase4 bounds", SQLCase4, (s) => s.setBounds(bounds), envelopeText],
    ];
    it.each(writes)("%s", async (_label, Builder, setup, expected) => {
      expect(await build(Builder, setup)).toContain(expected);
    });

    it("SQLCase2Timeline writes the dates and the bounds", () => {
      /** @type {Setup} */
      const setup = (s) => { s.addTimeline(timeline); s.setBounds(bounds); };
      expect(build(SQLCase2Timeline, setup, "getFilter")).toContain(dates);
      expect(build(SQLCase2Timeline, setup, "getBoundingBoxQuery")).toContain(envelopeText);
    });

    /** @type {Array<[string, SqlBuilderClass, Setup, RegExp]>} */
    const refusals = [
      ["SQLCase1", SQLCase1, (s) => { s.addFilterByUserId("12a"); s.setZoomLevel(10); }, /integer/],
      ["SQLCase3", SQLCase3, (s) => { s.addFilterByUserid("12a"); s.setZoomLevel(13); }, /integer/],
      ["SQLCase4", SQLCase4, (s) => s.setBounds("1,2,3"), /envelope/],
    ];
    it.each(refusals)("%s refuses a value of the wrong form", async (_label, Builder, setup, error) => {
      await expect(async () => build(Builder, setup)).rejects.toThrow(error);
    });

    it.each([
      ["SQLCase1Timeline", SQLCase1Timeline],
      ["SQLCase2Timeline", SQLCase2Timeline],
      ["SQLCase3Timeline", SQLCase3Timeline],
    ])("%s refuses a timeline with extra text", (_label, Builder) => {
      expect(() => new Builder().addTimeline(`${timeline}x`)).toThrow(/Wrong timeline/);
    });
  });

  it("Config writes the rows of the pool into the GeoJSON style as they are", async () => {
    const row = { latlon: '{"type":"Point","coordinates":[-13.2,8.5]}', count: "3", count_text: "3$&", id: 7, type: "cluster", zoom_to: null };
    const pool = { query: async () => ({ rows: [row] }) };
    const xml = await new Config(pool).getXMLString({ zoomLevel: "10", map_name: "freetown" });
    expect(xml).toContain('"count_text": "3$&"');
    expect(xml).toContain('"id": 7');
  });
});

describe("the tree ids of an organization map, as one bound array", () => {
  const trees = { treeIds: [4, 9], key: "2:abc" };
  const withTrees = "WITH org_tree_id AS (SELECT unnest($1::int[]) AS id)";

  beforeEach(() => {
    process.env.DB_URL = "postgresql://tile:tile@localhost:5432/treetracker";
    process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET = "15";
    process.env.MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET = "6";
  });

  /** @type {Array<[string, SqlBuilderClass, Setup, number]>} */
  const builders = [
    ["SQLCase1 at zoom 7", SQLCase1, (s) => { s.addMapNameFilter("testorg"); s.setZoomLevel(7); }, 1],
    ["SQLCase1WithZoomTarget at zoom 2", SQLCase1WithZoomTarget, (s) => { s.addMapNameFilter("testorg"); s.setZoomLevel(2); }, 3],
    ["SQLCase1WithZoomTarget at zoom 6", SQLCase1WithZoomTarget, (s) => { s.addMapNameFilter("testorg"); s.setZoomLevel(6); }, 3],
    ["SQLCase3 at zoom 12", SQLCase3, (s) => { s.addFilterByMapName("testorg"); s.setZoomLevel(12); }, 1],
  ];

  it.each(builders)("%s reads org_tree_id from $1, with no walk of the entities", (_label, Builder, setup, joins) => {
    const sql = new Builder();
    setup(sql);
    sql.setOrganizationTrees(trees);
    const text = sql.getQuery();
    expect(text).toContain(withTrees);
    expect(text).not.toMatch(/organization_children|LIMIT 20|testorg|WITH RECURSIVE/);
    expect(text.match(/JOIN org_tree_id ON org_tree_id\.id = /g)).toHaveLength(joins);
    expect(text.match(/\$1/g)).toHaveLength(1);
    expect(sql.getValues()).toEqual([[4, 9]]);
    expect(sql.getCacheKey()).toBe("2:abc");
  });

  it.each(builders)("%s keeps its text with no tree ids", (_label, Builder, setup) => {
    const sql = new Builder();
    setup(sql);
    const text = sql.getQuery();
    expect(text).toMatch(/WITH RECURSIVE organization_children/);
    expect(text).toContain("LIMIT 20");
    expect(text).toContain("map_name = 'testorg'");
    expect(sql.getValues()).toEqual([]);
    expect(sql.getCacheKey()).toBeUndefined();
  });

  it.each([
    ["SQLCase1 user", SQLCase1, (s) => { s.addFilterByUserId("12"); s.setZoomLevel(7); }],
    ["SQLCase3 wallet", SQLCase3, (s) => { s.addFilterByWallet("w"); s.setZoomLevel(12); }],
  ])("%s ignores tree ids, because it has no map name", (_label, Builder, setup) => {
    const sql = new Builder();
    setup(sql);
    sql.setOrganizationTrees(trees);
    expect(sql.getQuery()).not.toMatch(/org_tree_id|\$1/);
    expect(sql.getValues()).toEqual([]);
    expect(sql.getCacheKey()).toBeUndefined();
  });

  /**
   * A stub of OrganizationTrees that gives one answer.
   * @param {{ treeIds: number[], key: string } | null} answer
   */
  function organizationTrees(answer) {
    return { get: jest.fn().mockResolvedValue(answer) };
  }

  it.each([
    [2, /sql case1 \*\//],
    [6, /sql case1 \*\//],
    [7, /sql case1 tile/],
    [11, /sql case1 tile/],
    [12, /case3 tile/],
    [15, /case3 tile/],
  ])("Map at zoom %d gives the tree ids of the map name to the query", async (zoom, tag) => {
    const source = organizationTrees(trees);
    const map = new Map(recordingPool(), { organizationTrees: source });
    await map.init({ zoom_level: zoom, map_name: "testorg" });
    const text = await map.getQuery();
    expect(source.get).toHaveBeenCalledWith("testorg");
    expect(text).toMatch(tag);
    expect(text).toContain(withTrees);
    expect(map.getValues()).toEqual([[4, 9]]);
    expect(map.getCacheKey()).toBe("2:abc");
  });

  it("Map gives the tree ids to freetown at zoom 12, which keeps the query of zoom 11 and lower", async () => {
    const source = organizationTrees(trees);
    const map = new Map(recordingPool(), { organizationTrees: source });
    await map.init({ zoom_level: 12, map_name: "freetown" });
    const text = await map.getQuery();
    expect(text).toMatch(/sql case1 tile/);
    expect(text).toContain(withTrees);
  });

  // The radius of each zoom level, and the side of a cell: radius * 0.7071.
  it.each([
    [12, "0.02", "0.014142"],
    [13, "0.008", "0.0056568"],
    [14, "0.005", "0.0035355"],
    [15, "0.004", "0.0028284"],
  ])("Map at zoom %d clusters cells of the trees of an organization, not each tree", async (zoom, radius, side) => {
    const map = new Map(recordingPool(), { organizationTrees: organizationTrees(trees) });
    await map.init({ zoom_level: zoom, map_name: "testorg" });
    const text = await map.getQuery();
    expect(text).toContain(`floor(ST_X(trees.estimated_geometric_location) / ${side})`);
    expect(text).toContain(`floor(ST_Y(trees.estimated_geometric_location) / ${side})`);
    expect(text).toContain(`ST_ClusterWithinWin(cell, ${radius}) OVER ()`);
    // A tree with no location is in no cell (a cell of them has no center).
    expect(text).toContain("AND NOT ST_IsEmpty(trees.estimated_geometric_location)");
    expect(text).not.toMatch(/St_clusterwithin\(estimated_geometric_location/i);
    expect(text.match(/\$1/g)).toHaveLength(1);
    expect(map.getValues()).toEqual([[4, 9]]);
  });

  it.each([
    ["a user map", { userid: "12" }],
    ["a wallet map", { wallet: "w" }],
    ["an organization with too many trees", { map_name: "testorg" }],
  ])("Map at zoom 13 keeps ST_ClusterWithin over each tree for %s", async (_label, filter) => {
    const map = new Map(recordingPool(10), { organizationTrees: organizationTrees(null) });
    await map.init({ zoom_level: 13, ...filter });
    const text = await map.getQuery();
    expect(text).toMatch(/case3 tile/);
    expect(text).toContain("St_clusterwithin(estimated_geometric_location, 0.008)");
    expect(text).not.toMatch(/ST_ClusterWithinWin|floor\(/);
    expect(map.getValues()).toEqual([]);
  });

  it("Map keeps the query text when the organization has too many trees", async () => {
    const source = organizationTrees(null);
    const map = new Map(recordingPool(), { organizationTrees: source });
    await map.init({ zoom_level: 6, map_name: "testorg" });
    expect(await map.getQuery()).toMatch(/WITH RECURSIVE organization_children/);
    expect(map.getValues()).toEqual([]);
    expect(map.getCacheKey()).toBeUndefined();
  });

  it("Map does not read the tree ids at zoom 16 and higher, where Mapnik runs the query", async () => {
    const source = organizationTrees(trees);
    const map = new Map(recordingPool(), { organizationTrees: source });
    await map.init({ zoom_level: 16, map_name: "testorg" });
    expect(source.get).not.toHaveBeenCalled();
    expect(await map.getQuery()).toContain("map_name = 'testorg'");
    expect(map.getValues()).toEqual([]);
  });

  it("Map does not read the tree ids at zoom 0, where Config puts the query into the Mapnik style", async () => {
    const source = organizationTrees(trees);
    const map = new Map(recordingPool(), { organizationTrees: source });
    await map.init({ zoom_level: 0, map_name: "testorg" });
    expect(source.get).not.toHaveBeenCalled();
    expect(map.getValues()).toEqual([]);
  });

  it("Map without a source of tree ids keeps the query text", async () => {
    const map = new Map(recordingPool());
    await map.init({ zoom_level: 6, map_name: "testorg" });
    expect(await map.getQuery()).toMatch(/WITH RECURSIVE organization_children/);
    expect(map.getValues()).toEqual([]);
  });

  it("Map gives no values for the other filters", async () => {
    const map = new Map(recordingPool(10), { organizationTrees: organizationTrees(trees) });
    await map.init({ zoom_level: 13, wallet: "w" });
    expect(map.getValues()).toEqual([]);
    expect(map.getCacheKey()).toBeUndefined();
  });

  it("Config refuses bound values in the Mapnik style", async () => {
    const config = new Config(recordingPool());
    const getValues = jest.spyOn(Map.prototype, "getValues").mockReturnValue([[1]]);
    try {
      await expect(config.getXMLString({ zoomLevel: "16", map_name: "testorg" })).rejects.toThrow(/bound values/);
    } finally {
      getValues.mockRestore();
    }
  });
});
