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
