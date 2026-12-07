/*
 * The HTTP behaviour of the tile routes. Only the 2 system boundaries are
 * stubs: the native Mapnik module and the PostgreSQL pool.
 */
const request = require("supertest");

const SECRET = "secret detail from the database or Mapnik";

// The switches of the Mapnik stub. mapFails: each map fails to build.
// badOutput: each rendered tile is a value that the response cannot send.
const mockMapnik = { mapFails: true, badOutput: false };

jest.mock(
  "../lib/mapnik",
  () => {
    class Map {
      registerFonts() {}
      fonts() {
        return [];
      }
      /**
       * @param {string} _xml
       * @param {object} _options
       * @param {(error: Error | null, map?: Map) => void} callback
       */
      fromString(_xml, _options, callback) {
        if (mockMapnik.mapFails) {
          callback(new Error(SECRET));
        } else {
          callback(null, this);
        }
      }
      scale() {
        return 1;
      }
      scaleDenominator() {
        return 1;
      }
      /**
       * Renders into an Image (png routes) or a Grid (grid routes, with
       * render options before the callback).
       * @param {Image | Grid} target
       * @param {object | ((error: Error | null, target: Image | Grid) => void)} optionsOrCallback
       * @param {(error: Error | null, target: Image | Grid) => void} [callback]
       */
      render(target, optionsOrCallback, callback) {
        const done = typeof optionsOrCallback === "function" ? optionsOrCallback : callback;
        if (done) done(null, target);
      }
    }
    class Image {
      /**
       * @param {string} _format
       * @param {(error: Error | null, buffer: Buffer) => void} callback
       */
      encode(_format, callback) {
        // badOutput: a number, which the response cannot send.
        /** @type {unknown} */
        const output = mockMapnik.badOutput ? 1 : Buffer.from("png");
        callback(null, /** @type {Buffer} */ (output));
      }
    }
    class Grid {
      encodeSync() {
        return { grid: [], keys: [], data: mockMapnik.badOutput ? { id: BigInt(1) } : {} };
      }
    }
    class Projection {
      /**
       * @param {number[]} bbox
       * @returns {number[]}
       */
      forward(bbox) {
        return bbox;
      }
    }
    return {
      Map,
      Image,
      Grid,
      Projection,
      register_default_fonts() {},
      register_default_input_plugins() {},
      fonts: () => [],
      Logger: { DEBUG: 0, setSeverity() {}, getSeverity: () => 0 },
    };
  },
  { virtual: true },
);

// The SQL text of each query that reaches the pool stub.
/** @type {string[]} */
const mockQueries = [];

jest.mock("pg", () => {
  const actual = jest.requireActual("pg");
  class Pool {
    /**
     * @param {string | { text: string }} query
     * @returns {Promise<{ rows: never[] }>}
     */
    async query(query) {
      mockQueries.push(typeof query === "string" ? query : query.text);
      return { rows: [] };
    }
  }
  return { ...actual, Pool };
});

/**
 * Loads a new copy of the app module with the given TILE_CACHE_CONTROL value
 * (undefined: the setting is not set).
 * @param {string | undefined} cacheControl
 * @returns {import("http").RequestListener}
 */
function loadApp(cacheControl) {
  const saved = process.env.TILE_CACHE_CONTROL;
  if (cacheControl === undefined) {
    delete process.env.TILE_CACHE_CONTROL;
  } else {
    process.env.TILE_CACHE_CONTROL = cacheControl;
  }
  try {
    /** @type {import("http").RequestListener | undefined} */
    let app;
    jest.isolateModules(() => {
      app = require("./app");
    });
    if (!app) throw new Error("the app did not load");
    return app;
  } finally {
    if (saved === undefined) {
      delete process.env.TILE_CACHE_CONTROL;
    } else {
      process.env.TILE_CACHE_CONTROL = saved;
    }
  }
}

const routes = [
  "/10/512/511.png",
  "/10/512/511.grid.json",
  "/new/10/512/511.png",
  "/new/10/512/511.grid.json",
];

// A valid value with all 4 allowed directives.
const CACHE_CONTROL =
  "max-age=3600, s-maxage=82800, stale-while-revalidate=604800, stale-if-error=604800";

describe("tile routes", () => {
  beforeEach(() => {
    mockMapnik.mapFails = true;
    mockMapnik.badOutput = false;
  });

  it.each(routes)("%s answers 500 with no error detail when the map fails", async (route) => {
    const response = await request(loadApp(undefined)).get(`${route}?icon=ptk-b`);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ message: "Internal Server Error" });
    expect(response.text).not.toContain(SECRET);
  });
});

describe("the Cache-Control header", () => {
  beforeEach(() => {
    mockMapnik.mapFails = false;
    mockMapnik.badOutput = false;
  });

  it.each(routes)("%s sends the TILE_CACHE_CONTROL value with a tile", async (route) => {
    const response = await request(loadApp(CACHE_CONTROL)).get(`${route}?icon=ptk-b`);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe(CACHE_CONTROL);
  });

  // A cache can keep an error answer for the full cache time.
  it.each(routes)("%s answers 500 with no Cache-Control when the map fails", async (route) => {
    mockMapnik.mapFails = true;
    const response = await request(loadApp(CACHE_CONTROL)).get(`${route}?icon=ptk-b`);
    expect(response.status).toBe(500);
    expect(response.headers).not.toHaveProperty("cache-control");
  });

  it.each(routes)(
    "%s answers 500 with no tile headers when the tile cannot be sent",
    async (route) => {
      mockMapnik.badOutput = true;
      const response = await request(loadApp(CACHE_CONTROL)).get(`${route}?icon=ptk-b`);
      expect(response.status).toBe(500);
      expect(response.headers).not.toHaveProperty("cache-control");
      expect(response.headers["content-type"]).toMatch(/^application\/json/);
      expect(response.body).toEqual({ message: "Internal Server Error" });
    },
  );

  it.each(routes)("%s answers 400 with no Cache-Control to a bad query value", async (route) => {
    const response = await request(loadApp(CACHE_CONTROL)).get(`${route}?userid=abc`);
    expect(response.status).toBe(400);
    expect(response.headers).not.toHaveProperty("cache-control");
  });

  it("sends the welcome text with no Cache-Control", async () => {
    const response = await request(loadApp(CACHE_CONTROL)).get("/");
    expect(response.status).toBe(200);
    expect(response.text).toContain("Welcome to Greenstand tile server");
    expect(response.headers).not.toHaveProperty("cache-control");
  });

  it.each([
    ["a unit", "max-age=1h"],
    ["a semicolon", "max-age=3600; s-maxage=82800"],
    ["a line break", "max-age=3600\n"],
    ["a directive twice", "max-age=3600, max-age=60"],
    ["a directive with no seconds", "max-age"],
    ["a misspelled directive", "max-age=3600, stale-while-revalidat=604800"],
    ["a directive that the setting does not support", "public, max-age=3600"],
  ])("stops the server at startup when TILE_CACHE_CONTROL has %s", (_case, cacheControl) => {
    expect(() => loadApp(cacheControl)).toThrow(/^TILE_CACHE_CONTROL is not valid/);
  });

  describe.each([
    ["not set", undefined],
    ["empty", ""],
  ])("when TILE_CACHE_CONTROL is %s", (_case, cacheControl) => {
    it.each(routes)("%s sends a tile with no Cache-Control", async (route) => {
      const response = await request(loadApp(cacheControl)).get(`${route}?icon=ptk-b`);
      expect(response.status).toBe(200);
      expect(response.headers).not.toHaveProperty("cache-control");
    });
  });
});

describe("the tile bounds in the SQL of a tile", () => {
  const TIMELINE_QUERY = "timeline=2015-01-01_2026-12-06";
  const savedGlobalDataset = process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET;

  afterAll(() => {
    if (savedGlobalDataset === undefined) {
      delete process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET;
    } else {
      process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET = savedGlobalDataset;
    }
  });

  beforeEach(() => {
    mockMapnik.mapFails = false;
    mockMapnik.badOutput = false;
  });

  /**
   * The tile at zoom level z that touches latitude 0, longitude 0 from the
   * north-east.
   * @param {number} z
   * @returns {{ x: number, y: number }}
   */
  function tileNextToOrigin(z) {
    const x = 2 ** (z - 1);
    return { x, y: x - 1 };
  }

  /**
   * Requests a tile and returns the SQL text that reached the pool.
   * @param {string} path
   * @returns {Promise<string>}
   */
  async function tileSql(path) {
    mockQueries.length = 0;
    const response = await request(loadApp(undefined)).get(path);
    expect(response.status).toBe(200);
    expect(mockQueries).not.toHaveLength(0);
    return mockQueries.join("\n");
  }

  describe.each([
    ["prod", "15"],
    ["dev", "6"],
  ])("with the %s value of MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET", (_name, value) => {
    beforeAll(() => {
      process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET = value;
    });

    // The envelope of each tile in the SQL of the development server, which
    // gives these tiles the tile bounds.
    describe.each([
      [12, "-0.034332275390625,-0.034332273336096036,0.122222900390625,0.12222280769468602"],
      [13, "-0.0171661376953125,-0.017166137438499224,0.0611114501953125,0.06111143860831213"],
      [14, "-0.00858306884765625,-0.008583068815556809,0.03055572509765625,0.030555723649283564"],
      [15, "-0.004291534423828125,-0.004291534419819984,0.015277862548828125,0.015277862367785104"],
    ])("a Timeline tile at zoom %i", (z, envelope) => {
      const { x, y } = tileNextToOrigin(z);
      it.each([".png", ".grid.json"])("%s has the tile bounds in its SQL", async (suffix) => {
        const sql = await tileSql(`/${z}/${x}/${y}${suffix}?${TIMELINE_QUERY}`);
        expect(sql).toContain(`ST_MakeEnvelope(${envelope}, 4326)`);
      });
    });
  });

  // These tiles keep 1 database query for all tiles of a zoom level.
  describe("with the prod value of MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET", () => {
    beforeAll(() => {
      process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET = "15";
    });

    it.each([
      ["a Timeline tile at zoom 11", 11, `?${TIMELINE_QUERY}`],
      ["a tile with no timeline at zoom 12", 12, ""],
      ["a tile with no timeline at zoom 13", 13, ""],
      ["a tile with no timeline at zoom 14", 14, ""],
      ["a tile with no timeline at zoom 15", 15, ""],
    ])("%s has the same SQL as the next tile", async (_case, z, query) => {
      const { x, y } = tileNextToOrigin(z);
      const sql = await tileSql(`/${z}/${x}/${y}.png${query}`);
      const nextSql = await tileSql(`/${z}/${x - 1}/${y}.png${query}`);
      expect(nextSql).toBe(sql);
    });
  });
});
