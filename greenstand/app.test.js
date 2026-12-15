/*
 * The HTTP behaviour of the tile routes. Only the 2 system boundaries are
 * stubs: the native Mapnik module and the PostgreSQL pool.
 */
const http = require("http");
const util = require("util");
const request = require("supertest");

const SECRET = "secret detail from the database or Mapnik";

// The switches and the records of the Mapnik stub. mapFails: each map fails
// to build, with the error text mapError. renderFails: each render fails.
// encodeFails: each png and grid encode fails. badOutput: each rendered tile
// is a value that the response cannot send. holdRenders: each render waits
// until the test releases it.
const mockMapnik = {
  mapFails: true,
  mapError: SECRET,
  renderFails: false,
  encodeFails: false,
  badOutput: false,
  holdRenders: false,
  /** @type {Array<() => void>} the renders that wait for the test */
  heldRenders: [],
  /** the maps built (the calls of fromString) */
  built: 0,
  /** @type {string | undefined} the Mapnik style of the last map built */
  lastStyle: undefined,
  /** @type {Array<"build" | "clear">} the builds and the clear calls, in order */
  events: [],
  /** @type {string[] | undefined} the fields of the last grid render */
  gridFields: undefined,
  /** @type {Array<() => void>} called after each change of the records */
  listeners: [],
};

/** Tells the waiting conditions of `until` that the Mapnik records changed. */
function mockChanged() {
  for (const listener of [...mockMapnik.listeners]) listener();
}

jest.mock(
  "../lib/mapnik",
  () => {
    class Map {
      registerFonts() {}
      fonts() {
        return [];
      }
      /**
       * @param {string} xml
       * @param {object} _options
       * @param {(error: Error | null, map?: Map) => void} callback
       */
      fromString(xml, _options, callback) {
        mockMapnik.built += 1;
        mockMapnik.lastStyle = xml;
        mockMapnik.events.push("build");
        mockChanged();
        if (mockMapnik.mapFails) {
          callback(new Error(mockMapnik.mapError));
        } else {
          callback(null, this);
        }
      }
      clear() {
        mockMapnik.events.push("clear");
        mockChanged();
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
        if (typeof optionsOrCallback === "object") {
          mockMapnik.gridFields = /** @type {{ fields: string[] }} */ (optionsOrCallback).fields;
        }
        const finish = () => {
          if (!done) return;
          if (mockMapnik.renderFails) {
            done(new Error(SECRET), target);
          } else {
            done(null, target);
          }
        };
        if (mockMapnik.holdRenders) {
          mockMapnik.heldRenders.push(finish);
          mockChanged();
        } else {
          finish();
        }
      }
    }
    class Image {
      /**
       * @param {string} _format
       * @param {(error: Error | null, buffer: Buffer) => void} callback
       */
      encode(_format, callback) {
        if (mockMapnik.encodeFails) {
          callback(new Error(SECRET), Buffer.from(""));
          return;
        }
        // badOutput: a number, which the response cannot send.
        /** @type {unknown} */
        const output = mockMapnik.badOutput ? 1 : Buffer.from("png");
        callback(null, /** @type {Buffer} */ (output));
      }
    }
    class Grid {
      encodeSync() {
        if (mockMapnik.encodeFails) throw new Error(SECRET);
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

// The switches and the records of the pool stub. holdQueries: each query
// waits until the test releases it. queryFails: each query fails, with the
// error text queryError.
const mockPg = {
  holdQueries: false,
  queryFails: false,
  queryError: SECRET,
  /** @type {Array<() => void>} the queries that wait for the test */
  heldQueries: [],
  /** @type {object | undefined} the settings of the last pool */
  poolOptions: undefined,
};

jest.mock("pg", () => {
  const actual = jest.requireActual("pg");
  class Pool {
    /**
     * Keeps its settings, as the real pool does.
     * @param {object} [options]
     */
    constructor(options) {
      this.options = { ...options };
      mockPg.poolOptions = options;
    }

    /**
     * @param {string | { text: string }} query
     * @returns {Promise<{ rows: never[] }>}
     */
    async query(query) {
      mockQueries.push(typeof query === "string" ? query : query.text);
      if (mockPg.holdQueries) {
        await new Promise((resolve) => {
          mockPg.heldQueries.push(() => resolve(undefined));
          mockChanged();
        });
      }
      if (mockPg.queryFails) throw new Error(mockPg.queryError);
      return { rows: [] };
    }
  }
  return { ...actual, Pool };
});

/**
 * The settings of the app that the tests set (undefined: not set).
 * @typedef {object} Settings
 * @property {string} [TILE_CACHE_CONTROL]
 * @property {string} [MAXIMUM_CONCURRENT_RENDERS]
 * @property {string} [MAXIMUM_RENDER_WAIT_MS]
 */

/**
 * Sets the settings of the app in the environment, and returns the values
 * that were there before.
 * @param {Settings} settings
 * @returns {Settings}
 */
function setEnvironment(settings) {
  const saved = {
    TILE_CACHE_CONTROL: process.env.TILE_CACHE_CONTROL,
    MAXIMUM_CONCURRENT_RENDERS: process.env.MAXIMUM_CONCURRENT_RENDERS,
    MAXIMUM_RENDER_WAIT_MS: process.env.MAXIMUM_RENDER_WAIT_MS,
  };
  if (settings.TILE_CACHE_CONTROL === undefined) {
    delete process.env.TILE_CACHE_CONTROL;
  } else {
    process.env.TILE_CACHE_CONTROL = settings.TILE_CACHE_CONTROL;
  }
  if (settings.MAXIMUM_CONCURRENT_RENDERS === undefined) {
    delete process.env.MAXIMUM_CONCURRENT_RENDERS;
  } else {
    process.env.MAXIMUM_CONCURRENT_RENDERS = settings.MAXIMUM_CONCURRENT_RENDERS;
  }
  if (settings.MAXIMUM_RENDER_WAIT_MS === undefined) {
    delete process.env.MAXIMUM_RENDER_WAIT_MS;
  } else {
    process.env.MAXIMUM_RENDER_WAIT_MS = settings.MAXIMUM_RENDER_WAIT_MS;
  }
  return saved;
}

/**
 * Loads a new copy of the app module with the given TILE_CACHE_CONTROL value
 * and render limit settings (undefined: the setting is not set).
 * @param {string | undefined} cacheControl
 * @param {Omit<Settings, "TILE_CACHE_CONTROL">} [settings]
 * @param {"trace" | "debug" | "info" | "warn" | "error"} [logLevel] the level
 *   of the new copy of loglevel (undefined: its default level)
 * @returns {import("http").RequestListener}
 */
function loadApp(cacheControl, settings = {}, logLevel = undefined) {
  const saved = setEnvironment({ ...settings, TILE_CACHE_CONTROL: cacheControl });
  try {
    /** @type {import("http").RequestListener | undefined} */
    let app;
    jest.isolateModules(() => {
      // The new copy of loglevel writes to the console methods of this
      // moment, also to the console stubs of a test.
      if (logLevel !== undefined) require("loglevel").setLevel(logLevel, false);
      app = require("./app");
    });
    if (!app) throw new Error("the app did not load");
    return app;
  } finally {
    setEnvironment(saved);
  }
}

/**
 * @typedef {object} Answer
 * @property {number | undefined} status
 * @property {import("http").IncomingHttpHeaders} headers
 * @property {string} text
 */

/**
 * @typedef {object} Client
 * @property {Promise<Answer>} answer the answer of the server
 * @property {() => void} close closes the connection before the answer
 */

/**
 * @typedef {object} Server
 * @property {(path: string) => Client} get sends a GET request
 * @property {() => Promise<void>} close stops the server and its connections,
 *   and waits until each client has its answer or its error
 */

/**
 * Starts a local server for the app. Each request gets its own connection,
 * so a test can close one client and keep the others.
 * @param {import("http").RequestListener} app
 * @returns {Promise<Server>}
 */
async function startServer(app) {
  const server = http.createServer(app);
  /** @type {Set<import("net").Socket>} */
  const sockets = new Set();
  /** @type {Promise<unknown>[]} */
  const settled = [];
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the server has no port");
  return {
    get(path) {
      const clientRequest = http.get({ host: "127.0.0.1", port: address.port, path, agent: false });
      /** @type {Promise<Answer>} */
      const answer = new Promise((resolve, reject) => {
        clientRequest.on("response", (response) => {
          /** @type {Buffer[]} */
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode,
              headers: response.headers,
              text: Buffer.concat(chunks).toString(),
            }),
          );
        });
        clientRequest.on("error", reject);
      });
      // A client that the test closes has no answer. The test awaits only
      // the answers that it expects.
      settled.push(answer.catch(() => undefined));
      return { answer, close: () => clientRequest.destroy() };
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => {
        server.close(() => resolve(undefined));
      });
      await Promise.all(settled);
    },
  };
}

/**
 * Resolves when the condition holds. It checks the condition now and after
 * each change of the Mapnik and pool stub records.
 * @param {() => boolean} condition
 * @returns {Promise<void>}
 */
function until(condition) {
  return new Promise((resolve) => {
    const check = () => {
      if (!condition()) return;
      mockMapnik.listeners.splice(mockMapnik.listeners.indexOf(check), 1);
      resolve();
    };
    mockMapnik.listeners.push(check);
    check();
  });
}

// The real timer function, also when a test uses fake timers.
const realSetTimeout = setTimeout;

/**
 * Gives the requests in flight time to reach their map work. A request that
 * is free to build its map does it in less time. With a correct limit a test
 * passes with any time; a short time can only hide a defect.
 * @returns {Promise<void>}
 */
function settle() {
  return new Promise((resolve) => {
    realSetTimeout(resolve, 100);
  });
}

/** Lets all held queries end. */
function releaseQueries() {
  for (const finish of mockPg.heldQueries.splice(0)) finish();
}

/** Ends the hold: the held renders end, and later renders do not wait. */
function releaseAllRenders() {
  mockMapnik.holdRenders = false;
  while (mockMapnik.heldRenders.length > 0) releaseRender();
}

/** Lets the oldest held render end. */
function releaseRender() {
  const finish = mockMapnik.heldRenders.shift();
  if (!finish) throw new Error("no render waits");
  finish();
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

// Each test starts with the first values of the stub switches. A describe
// sets the switches that it needs in its own beforeEach, which runs after
// this one.
beforeEach(() => {
  mockMapnik.mapFails = true;
  mockMapnik.mapError = SECRET;
  mockMapnik.renderFails = false;
  mockMapnik.encodeFails = false;
  mockMapnik.badOutput = false;
  mockMapnik.holdRenders = false;
  mockMapnik.lastStyle = undefined;
  mockPg.holdQueries = false;
  mockPg.queryFails = false;
  mockPg.queryError = SECRET;
  mockPg.poolOptions = undefined;
});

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

describe("a tile at zoom 0", () => {
  it.each(["/0/0/0.png", "/0/0/0.grid.json", "/new/0/0/0.png", "/new/0/0/0.grid.json"])(
    "%s answers 400, with no database query and no map",
    async (route) => {
      const app = loadApp(undefined);
      const queriesBefore = mockQueries.length;
      const builtBefore = mockMapnik.built;
      const response = await request(app).get(route);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ message: "bad tile coordinates" });
      expect(mockQueries.length).toBe(queriesBefore);
      expect(mockMapnik.built).toBe(builtBefore);
    },
  );
});

describe("a tile data error", () => {
  beforeEach(() => {
    mockMapnik.mapFails = false;
    mockMapnik.badOutput = false;
    mockMapnik.built = 0;
    mockPg.queryFails = true;
  });

  afterEach(() => {
    mockPg.queryFails = false;
  });

  it.each(routes)("%s answers 500 with no error detail and builds no map", async (route) => {
    const response = await request(loadApp(undefined)).get(`${route}?icon=ptk-b`);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ message: "Internal Server Error" });
    expect(response.text).not.toContain(SECRET);
    expect(mockMapnik.built).toBe(0);
  });
});

describe("the fields of a grid tile", () => {
  beforeEach(() => {
    mockMapnik.mapFails = false;
    mockMapnik.badOutput = false;
    mockMapnik.gridFields = undefined;
  });

  it.each([
    ["/9/256/255.grid.json", ["id", "latlon", "count", "type", "zoom_to"]],
    ["/new/9/256/255.grid.json", ["id", "latlon", "count", "type", "zoom_to"]],
    ["/10/512/511.grid.json", ["id", "latlon", "count", "type"]],
    ["/new/10/512/511.grid.json", ["id", "latlon", "count", "type"]],
  ])("%s asks Mapnik for %p", async (route, fields) => {
    const response = await request(loadApp(undefined)).get(`${route}?icon=ptk-b`);
    expect(response.status).toBe(200);
    expect(mockMapnik.gridFields).toEqual(fields);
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

describe("the render limit", () => {
  /** @type {Server[]} */
  const servers = [];

  beforeEach(() => {
    mockMapnik.mapFails = false;
    mockMapnik.renderFails = false;
    mockMapnik.encodeFails = false;
    mockMapnik.badOutput = false;
    mockMapnik.holdRenders = true;
    mockMapnik.heldRenders.length = 0;
    mockMapnik.built = 0;
    mockMapnik.events.length = 0;
    mockQueries.length = 0;
    mockPg.holdQueries = false;
    mockPg.heldQueries.length = 0;
  });

  afterEach(async () => {
    jest.useRealTimers();
    mockPg.holdQueries = false;
    releaseQueries();
    releaseAllRenders();
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  /**
   * Starts a local server for a new copy of the app with these settings and
   * a TILE_CACHE_CONTROL value.
   * @param {Omit<Settings, "TILE_CACHE_CONTROL">} settings
   * @returns {Promise<Server>}
   */
  async function serve(settings) {
    const server = await startServer(loadApp(CACHE_CONTROL, settings));
    servers.push(server);
    return server;
  }

  it("builds at most MAXIMUM_CONCURRENT_RENDERS maps at once for the 4 tile routes", async () => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "3" });
    const answers = routes.map((route) => server.get(`${route}?icon=ptk-b`).answer);
    await until(() => mockMapnik.built === 3);
    await settle();
    expect(mockMapnik.built).toBe(3);

    releaseAllRenders();
    const statuses = (await Promise.all(answers)).map((answer) => answer.status);
    expect(statuses).toEqual([200, 200, 200, 200]);
  });

  it("builds the map of a waiting request when a render ends", async () => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "3" });
    const answers = routes.map((route) => server.get(`${route}?icon=ptk-b`).answer);
    await until(() => mockMapnik.built === 3);
    await settle();

    releaseRender();
    await until(() => mockMapnik.built === 4);
    // The 2 other renders still run.
    expect(mockMapnik.heldRenders).toHaveLength(2);

    releaseAllRenders();
    const statuses = (await Promise.all(answers)).map((answer) => answer.status);
    expect(statuses).toEqual([200, 200, 200, 200]);
  });

  it.each(routes)("%s clears each map before the next request builds its map", async (route) => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1" });
    const first = server.get(`${route}?icon=ptk-b`).answer;
    await until(() => mockMapnik.heldRenders.length === 1);
    const second = server.get(`${route}?icon=ptk-b`).answer;
    await settle();

    releaseRender();
    await until(() => mockMapnik.heldRenders.length === 1);
    releaseRender();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(mockMapnik.events).toEqual(["build", "clear", "build", "clear"]);
  });

  it("gets the data of a waiting request while the maps of other requests render", async () => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1" });
    const first = server.get("/10/512/511.png?icon=ptk-b").answer;
    await until(() => mockMapnik.heldRenders.length === 1);
    const queriesOfFirst = mockQueries.length;
    const second = server.get("/11/1024/1023.png?icon=ptk-b").answer;
    await settle();
    expect(mockQueries.length).toBeGreaterThan(queriesOfFirst);
    expect(mockMapnik.built).toBe(1);

    releaseAllRenders();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
  });

  it("builds no map for a waiting request whose client closes", async () => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1" });
    const first = server.get("/10/512/511.png?icon=ptk-b").answer;
    await until(() => mockMapnik.heldRenders.length === 1);
    const closing = server.get("/11/1024/1023.png?icon=ptk-b");
    await settle();
    closing.close();
    await settle();

    releaseAllRenders();
    expect((await first).status).toBe(200);
    const next = server.get("/12/2048/2047.png?icon=ptk-b").answer;
    expect((await next).status).toBe(200);
    expect(mockMapnik.built).toBe(2);
  });

  it("builds no map for a request whose client closes while it gets its data", async () => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1" });
    mockPg.holdQueries = true;
    const closing = server.get("/10/512/511.png?icon=ptk-b");
    await until(() => mockPg.heldQueries.length > 0);
    closing.close();
    await settle();
    mockPg.holdQueries = false;
    releaseQueries();
    await settle();
    expect(mockMapnik.built).toBe(0);

    mockMapnik.holdRenders = false;
    const next = server.get("/11/1024/1023.png?icon=ptk-b").answer;
    expect((await next).status).toBe(200);
    expect(mockMapnik.built).toBe(1);
  });

  it("keeps the place of a render whose client closes until the render ends", async () => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1" });
    const closing = server.get("/10/512/511.png?icon=ptk-b");
    await until(() => mockMapnik.heldRenders.length === 1);
    closing.close();
    await settle();
    const next = server.get("/11/1024/1023.png?icon=ptk-b").answer;
    await settle();
    expect(mockMapnik.built).toBe(1);

    releaseAllRenders();
    expect((await next).status).toBe(200);
    expect(mockMapnik.events).toEqual(["build", "clear", "build", "clear"]);
  });

  it.each(routes)("%s answers 503 with no map when the wait limit ends", async (route) => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1", MAXIMUM_RENDER_WAIT_MS: "1000" });
    jest.useFakeTimers("modern");
    const first = server.get(`${route}?icon=ptk-b`).answer;
    await until(() => mockMapnik.heldRenders.length === 1);
    const refused = server.get(`${route}?icon=ptk-b`).answer;
    await settle();
    jest.advanceTimersByTime(1000);

    const answer = await refused;
    expect(answer.status).toBe(503);
    expect(answer.headers["retry-after"]).toBe("10");
    expect(answer.headers).not.toHaveProperty("cache-control");
    expect(JSON.parse(answer.text)).toEqual({ message: "Service Unavailable" });
    expect(mockMapnik.built).toBe(1);

    releaseAllRenders();
    expect((await first).status).toBe(200);
  });

  it("never refuses a request that finds a free place, also after a slow data fetch", async () => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1", MAXIMUM_RENDER_WAIT_MS: "1000" });
    jest.useFakeTimers("modern");
    mockMapnik.holdRenders = false;
    mockPg.holdQueries = true;
    const slow = server.get("/10/512/511.png?icon=ptk-b").answer;
    await until(() => mockPg.heldQueries.length > 0);
    jest.advanceTimersByTime(5000);
    mockPg.holdQueries = false;
    releaseQueries();

    expect((await slow).status).toBe(200);
    expect(mockMapnik.built).toBe(1);
  });

  describe.each([
    ["not set", undefined],
    ["empty", ""],
  ])("when the settings are %s", (_case, value) => {
    it("builds at most 4 maps at once", async () => {
      const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: value });
      const answers = [...routes, "/11/1024/1023.png"].map(
        (route) => server.get(`${route}?icon=ptk-b`).answer,
      );
      await until(() => mockMapnik.built === 4);
      await settle();
      expect(mockMapnik.built).toBe(4);

      releaseAllRenders();
      const statuses = (await Promise.all(answers)).map((answer) => answer.status);
      expect(statuses).toEqual([200, 200, 200, 200, 200]);
    });

    it("answers 503 when a request waited 20000 ms", async () => {
      const server = await serve({
        MAXIMUM_CONCURRENT_RENDERS: "1",
        MAXIMUM_RENDER_WAIT_MS: value,
      });
      jest.useFakeTimers("modern");
      const first = server.get("/10/512/511.png?icon=ptk-b").answer;
      await until(() => mockMapnik.heldRenders.length === 1);
      let answered = false;
      const refused = server.get("/11/1024/1023.png?icon=ptk-b").answer;
      refused
        .finally(() => {
          answered = true;
        })
        .catch(() => undefined);
      await settle();
      jest.advanceTimersByTime(19999);
      await settle();
      expect(answered).toBe(false);
      jest.advanceTimersByTime(1);
      expect((await refused).status).toBe(503);

      releaseAllRenders();
      expect((await first).status).toBe(200);
    });
  });

  describe.each([
    [
      "MAXIMUM_CONCURRENT_RENDERS",
      (/** @type {string} */ value) => ({ MAXIMUM_CONCURRENT_RENDERS: value }),
      /^MAXIMUM_CONCURRENT_RENDERS is not valid/,
    ],
    [
      "MAXIMUM_RENDER_WAIT_MS",
      (/** @type {string} */ value) => ({ MAXIMUM_RENDER_WAIT_MS: value }),
      /^MAXIMUM_RENDER_WAIT_MS is not valid/,
    ],
  ])("%s", (_name, settingsOf, message) => {
    it.each([
      ["0", "0"],
      ["a negative number", "-1"],
      ["a fraction", "1.5"],
      ["a word", "abc"],
      ["a number and a word", "4abc"],
    ])("stops the server at startup when it is %s", (_case, value) => {
      expect(() => loadApp(undefined, settingsOf(value))).toThrow(message);
    });
  });

  // Node fires a timer with a longer time at once.
  it("stops the server at startup when MAXIMUM_RENDER_WAIT_MS is above 2147483647", () => {
    expect(() => loadApp(undefined, { MAXIMUM_RENDER_WAIT_MS: "2147483648" })).toThrow(
      /^MAXIMUM_RENDER_WAIT_MS is not valid/,
    );
  });

  it("answers 503 at once when the data took longer than the wait limit and no place is free", async () => {
    const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1", MAXIMUM_RENDER_WAIT_MS: "1000" });
    jest.useFakeTimers("modern");
    const first = server.get("/10/512/511.png?icon=ptk-b").answer;
    await until(() => mockMapnik.heldRenders.length === 1);
    mockPg.holdQueries = true;
    const refused = server.get("/11/1024/1023.png?icon=ptk-b").answer;
    await until(() => mockPg.heldQueries.length > 0);
    jest.advanceTimersByTime(5000);
    mockPg.holdQueries = false;
    releaseQueries();

    expect((await refused).status).toBe(503);
    expect(mockMapnik.built).toBe(1);
    releaseAllRenders();
    expect((await first).status).toBe(200);
  });

  // Mapnik calls the render callback later, outside the promise of the handler.
  it.each(["/10/512/511.grid.json", "/new/10/512/511.grid.json"])(
    "%s clears the map and frees its place when the grid encode fails",
    async (route) => {
      mockMapnik.encodeFails = true;
      const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1" });
      const answers = [server.get(`${route}?icon=ptk-b`), server.get(`${route}?icon=ptk-b`)];
      await until(() => mockMapnik.heldRenders.length === 1);
      releaseRender();
      await until(() => mockMapnik.heldRenders.length === 1);
      releaseRender();

      const statuses = (await Promise.all(answers.map((client) => client.answer))).map(
        (answer) => answer.status,
      );
      expect(statuses).toEqual([500, 500]);
      expect(mockMapnik.events).toEqual(["build", "clear", "build", "clear"]);
    },
  );

  describe.each([
    ["the map fails to build", "mapFails", routes],
    ["the render fails", "renderFails", routes],
    ["the png encode fails", "encodeFails", ["/10/512/511.png", "/new/10/512/511.png"]],
  ])("when %s", (_case, failure, failureRoutes) => {
    it.each(failureRoutes)("%s clears the map and frees its place", async (route) => {
      mockMapnik.holdRenders = false;
      if (failure === "mapFails") mockMapnik.mapFails = true;
      if (failure === "renderFails") mockMapnik.renderFails = true;
      if (failure === "encodeFails") mockMapnik.encodeFails = true;
      const server = await serve({ MAXIMUM_CONCURRENT_RENDERS: "1" });
      const answers = [server.get(`${route}?icon=ptk-b`), server.get(`${route}?icon=ptk-b`)];
      const statuses = (await Promise.all(answers.map((client) => client.answer))).map(
        (answer) => answer.status,
      );
      expect(statuses).toEqual([500, 500]);
      expect(mockMapnik.events).toEqual(["build", "clear", "build", "clear"]);
    });
  });
});

describe("the log", () => {
  const USER = "not-a-real-user";
  const PASSWORD = "not-a-real-password";
  const ADDRESS = `postgresql://${USER}:${PASSWORD}@db.example.org:25060/treetracker`;
  /** @type {Array<"log" | "info" | "warn" | "error" | "debug" | "trace">} */
  const consoleMethods = ["log", "info", "warn", "error", "debug", "trace"];
  /** @type {string | undefined} */
  let savedUrl;
  /** @type {jest.SpyInstance[]} */
  let spies = [];

  beforeEach(() => {
    savedUrl = process.env.DB_URL;
    process.env.DB_URL = ADDRESS;
    spies = consoleMethods.map((method) => jest.spyOn(console, method).mockImplementation(() => {}));
  });

  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    if (savedUrl === undefined) {
      delete process.env.DB_URL;
    } else {
      process.env.DB_URL = savedUrl;
    }
  });

  /**
   * The log lines so far, as the console writes them.
   * @returns {string[]}
   */
  function logLines() {
    return spies.flatMap((spy) => spy.mock.calls.map((args) => util.format(...args)));
  }

  it("names the database by its host, port and name at the start", () => {
    loadApp(undefined, {}, "trace");
    expect(logLines()).toContainEqual(
      expect.stringMatching(/^pool settings:db:db\.example\.org:25060\/treetracker; pool size: \d+$/),
    );
  });

  it("does not contain the password or the user of the database at the start", () => {
    loadApp(undefined, {}, "trace");
    const lines = logLines();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toContain(PASSWORD);
      expect(line).not.toContain(USER);
    }
  });

  /**
   * The text of an answer: a JSON or text body, or the bytes of a tile.
   * @param {import("supertest").Response} response
   * @returns {string}
   */
  function answerText(response) {
    return typeof response.text === "string" ? response.text : Buffer.from(response.body).toString("latin1");
  }

  // At zoom 16 and higher, the Mapnik style has the database settings, with
  // the password: Mapnik reads the trees itself.
  describe.each([
    ["the tile is drawn", null, 200],
    ["the map fails to build", "mapFails", 500],
    ["the render fails", "renderFails", 500],
    ["the encode fails", "encodeFails", 500],
    ["the tile cannot be sent", "badOutput", 500],
  ])("when %s", (_case, failure, status) => {
    const tiles = [
      "/16/32768/32768.png",
      "/new/16/32768/32768.png",
      "/16/32768/32768.grid.json",
      "/new/16/32768/32768.grid.json",
    ];

    beforeEach(() => {
      mockMapnik.mapFails = failure === "mapFails";
      mockMapnik.renderFails = failure === "renderFails";
      mockMapnik.encodeFails = failure === "encodeFails";
      mockMapnik.badOutput = failure === "badOutput";
    });

    // The error text of real Mapnik for a failed connection names the
    // database user (not the password); the stubs here give no such text, so
    // the user is checked only in the lines of the app.
    it.each(tiles)("%s has no password or user of the database in the log or the answer", async (tile) => {
      const app = loadApp(undefined, {}, "trace");
      // Only the lines of the tile request, not the start lines.
      for (const spy of spies) spy.mockClear();
      const response = await request(app).get(`${tile}?icon=ptk-b`);
      expect(response.status).toBe(status);
      expect(mockMapnik.lastStyle).toContain(PASSWORD);
      expect(logLines().length).toBeGreaterThan(0);
      for (const text of [answerText(response), ...logLines()]) {
        expect(text).not.toContain(PASSWORD);
        expect(text).not.toContain(USER);
      }
    });
  });

  it("gives the pool only the address and the pool size, so that no parameter of DB_URL is an option of the pool", () => {
    process.env.DB_URL = `${ADDRESS}?log=1&idleTimeoutMillis=1`;
    loadApp(undefined);
    expect(Object.keys(mockPg.poolOptions ?? {}).sort()).toEqual(["connectionString", "max"]);
    expect(mockPg.poolOptions).toHaveProperty("connectionString", process.env.DB_URL);
  });

  it("stops at the start with a fixed text, and logs nothing, when DB_URL is not of the plain form", () => {
    process.env.DB_URL = `postgresql://${USER}:made/up@db.example.org:25060/treetracker`;
    expect(() => loadApp(undefined, {}, "trace")).toThrow(
      new Error(
        "DB_URL is not of the form postgresql://user:password@host:port/database, with " +
          'an optional "?" and parameters but no host parameter. Escape each special ' +
          'character of the user and the password, for example "/" as %2F and "@" as %40.',
      ),
    );
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  // The texts of PostgreSQL for a failed login, with the user in the place of
  // "%s".
  describe.each([
    ["a failed password login", 'password authentication failed for user "%s"'],
    ["a login with no pg_hba.conf entry", 'no pg_hba.conf entry for host "10.0.0.1", user "%s", database "treetracker", SSL off'],
    ["a role that does not exist", 'role "%s" does not exist'],
  ])("when the database refuses %s", (_case, text) => {
    it("the log of the tile data names no user of the database", async () => {
      mockPg.queryFails = true;
      mockPg.queryError = text.replace("%s", USER);
      const app = loadApp(undefined, {}, "trace");
      for (const spy of spies) spy.mockClear();
      const response = await request(app).get("/10/512/511.png");
      expect(response.status).toBe(500);
      const lines = logLines();
      expect(lines).toContainEqual(expect.stringContaining(text.replace("%s", "***")));
      for (const line of lines) expect(line).not.toContain(USER);
    });

    it("the log of a map of zoom 16 names no user of the database", async () => {
      // The form of the error of real Mapnik for a failed connection.
      mockMapnik.mapError =
        `Postgis Plugin: FATAL:  ${text.replace("%s", USER)}\n` +
        `Connection string: 'host='db.example.org' port='25060' dbname='treetracker' user='${USER}' ` +
        "connect_timeout=180 fallback_application_name=mapnik'\n";
      const app = loadApp(undefined, {}, "trace");
      for (const spy of spies) spy.mockClear();
      const response = await request(app).get("/16/32768/32768.png");
      expect(response.status).toBe(500);
      const lines = logLines();
      expect(lines).toContainEqual(expect.stringContaining(text.replace("%s", "***")));
      expect(lines).toContainEqual(expect.stringContaining("dbname='treetracker' user=*** connect_timeout=180"));
      for (const line of lines) expect(line).not.toContain(USER);
    });
  });

  it("hides the address and the password in an error text of the database", async () => {
    mockPg.queryFails = true;
    mockPg.queryError = `the address ${ADDRESS}, the password ${PASSWORD}`;
    const app = loadApp(undefined, {}, "trace");
    for (const spy of spies) spy.mockClear();
    const response = await request(app).get("/10/512/511.png");
    expect(response.status).toBe(500);
    const lines = logLines();
    expect(lines).toContainEqual(expect.stringContaining("the address ***, the password ***"));
    for (const line of lines) {
      expect(line).not.toContain(PASSWORD);
      expect(line).not.toContain(USER);
    }
  });
});
