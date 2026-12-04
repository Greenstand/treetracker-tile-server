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

jest.mock("pg", () => {
  const actual = jest.requireActual("pg");
  class Pool {
    async query() {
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
