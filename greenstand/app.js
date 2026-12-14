const express = require("express");
const mapnik = require("../lib/mapnik");
const path = require("path");
const log = require("loglevel");
const cors = require("cors");
const { Pool} = require('pg');
const {Config} = require("./config");
const { connectionLabel } = require("./connectionLabel");
const { readDatabaseSettings } = require("./databaseSettings");
const { redactor, installLogRedaction } = require("./logRedaction");
const { checkTileRequest } = require("./tileRequest");
const {
  createRenderLimit,
  ClientClosedError,
  RenderWaitLimitError,
} = require("./renderLimit");

// The directives that TILE_CACHE_CONTROL accepts.
const ALLOWED_CACHE_DIRECTIVES = [
  "max-age",
  "s-maxage",
  "stale-while-revalidate",
  "stale-if-error",
];

// The settings of the database address, as pg reads them. An address that is
// not of the plain form postgresql://user:password@host:port/database, or
// that pg reads in another way, stops the server at startup
// (databaseSettings.js). From here on, each log line has no copy of the
// address or the password, and no user of a login error.
const connectionString = process.env.DB_URL;
const databaseSettings = readDatabaseSettings(connectionString);
installLogRedaction(log, redactor(databaseSettings, connectionString));

/**
 * Reads the TILE_CACHE_CONTROL setting. An empty or missing setting gives no
 * header. A valid value is a comma-separated list of the allowed directives.
 * Each directive has a whole number of seconds and occurs at most once. Any
 * other value stops the server at startup. Node refuses a value with a control
 * character on each answer. Browser and CDN caches ignore a directive that
 * they do not know or cannot read.
 * @param {string | undefined} value
 * @returns {string | undefined} the header value, or undefined for no header
 */
function readTileCacheControl(value) {
  if (value === undefined || value === "") return undefined;
  const names = value
    .split(",")
    .map((directive) => /^ *([a-z-]+)=\d+ *$/.exec(directive)?.[1]);
  const valid =
    names.every((name) => name !== undefined && ALLOWED_CACHE_DIRECTIVES.includes(name)) &&
    new Set(names).size === names.length;
  if (!valid) {
    throw new Error(
      `TILE_CACHE_CONTROL is not valid: ${JSON.stringify(value)}. Use a comma-separated list ` +
        `of ${ALLOWED_CACHE_DIRECTIVES.join(", ")}, each with a whole number of seconds and ` +
        "each at most once, or leave it empty for no header.",
    );
  }
  return value;
}

// The server reads the settings once, at startup.
const tileCacheControl = readTileCacheControl(process.env.TILE_CACHE_CONTROL);
const renderLimit = createRenderLimit(process.env);

/**
 * Gives the headers of a tile answer. Only an answer with a tile gets
 * Cache-Control, because a cache can keep an error answer for the full cache
 * time.
 * @param {string} contentType
 * @returns {Record<string, string>}
 */
function tileHeaders(contentType) {
  return tileCacheControl === undefined
    ? { "Content-Type": contentType }
    : { "Content-Type": contentType, "Cache-Control": tileCacheControl };
}

/**
 * The parts of an Express response that the error answers use.
 * @typedef {{
 *   removeHeader(name: string): void,
 *   set(name: string, value: string): unknown,
 *   status(code: number): { json(body: object): void },
 * }} ErrorResponse
 */

/**
 * Removes the tile headers from an error answer, because a handler can fail
 * after it set them.
 * @param {ErrorResponse} res
 */
function removeTileHeaders(res) {
  res.removeHeader("Cache-Control");
  res.removeHeader("Content-Type");
}

/**
 * Answers 500 with no error detail and no tile headers.
 * @param {ErrorResponse} res the Express response
 */
function sendTileError(res) {
  removeTileHeaders(res);
  res.status(500).json({ message: "Internal Server Error" });
}

/**
 * Answers 503 to a request that the render limit refused, with no tile
 * headers. Retry-After asks the client to try again after 10 seconds.
 * @param {ErrorResponse} res
 */
function sendTileBusy(res) {
  removeTileHeaders(res);
  res.set("Retry-After", "10");
  res.status(503).json({ message: "Service Unavailable" });
}

/**
 * Answers a tile request that failed. A request whose client closed before
 * its map work gets no answer. For both render limit errors, the render limit
 * wrote an info line.
 * @param {ErrorResponse} res
 * @param {unknown} e
 */
function handleTileError(res, e) {
  if (e instanceof ClientClosedError) return;
  if (e instanceof RenderWaitLimitError) {
    sendTileBusy(res);
    return;
  }
  log.error("got error in handler:", e);
  sendTileError(res);
}


const max = process.env.PG_POOL_SIZE && parseInt(process.env.PG_POOL_SIZE) || 10;
log.info("pool settings:db:%s; pool size: %d", connectionLabel(connectionString), max);
const pool = new Pool({ 
  connectionString,
  max,
});

const config = new Config(pool);


//font
mapnik.register_default_fonts();
mapnik.register_default_input_plugins();
log.info("fonts:", mapnik.fonts());
const mapInstance = new mapnik.Map(256, 256);
mapInstance.registerFonts(path.join(__dirname, '../test/data/map-a/'), {recurse:true});
log.info("font instance:", mapInstance.fonts());
mapnik.Logger.setSeverity(mapnik.Logger.DEBUG);
log.info("log level of mapnik:", mapnik.Logger.getSeverity());
const mercator = require('./sphericalmercator')

const app = express();
app.use(cors());

//viewer
const viewer = path.join(__dirname, './examples/viewer');
//app.get('/viewer', function(req, res) {
//    res.sendFile(path.join(viewer, 'index.html'));
//});
app.use('/viewer', express.static(viewer));
const images = path.join(__dirname, './examples/viewer/images');
app.use('/viewer/images', express.static(images));


/**
 * The coordinates and the query values of a tile request (checkTileRequest).
 * @typedef {{ x: number, y: number, z: number, params: object }} Tile
 */

/**
 * Gives the tile with the new icons (the /new/ routes).
 * @param {Tile} tile
 * @returns {Tile}
 */
function withNewIcons(tile) {
  return { ...tile, params: { ...tile.params, newIcons: true } };
}

/**
 * Gets the map XML of a tile, with the tile data from the tile cache or the
 * database.
 * @param {Tile} tile
 * @returns {Promise<string>}
 */
async function getMapXml({ x, y, z, params }) {
  const bboxDb = mercator.xyz_to_envelope_db_buffer(x, y, z, false, 100);
  const bounds = bboxDb.join(",");
  log.debug("bounds:", bounds);
  return config.getXMLString({ // this is the main configuration
    ...params,
    zoomLevel: z,
    bounds,
  });
}

/**
 * Loads the map XML of a tile into a new Mapnik map, and sets the extent of
 * the tile.
 * @param {any} tileMap a new Mapnik map
 * @param {Tile} tile
 * @param {string} configurationString the map XML
 * @returns {Promise<void>}
 */
async function loadTileMap(tileMap, { x, y, z }, configurationString) {
  tileMap.registerFonts(path.join(__dirname, '../test/data/map-a/'), {recurse:true});
  await new Promise((resolve, reject) => {
    tileMap.fromString(configurationString, {
      strict: true,
      base: __dirname,
    }, function(err) {
      if (err) {
        log.error("e when fromString:", err);
        reject(err);
        return;
      }
      resolve(undefined);
    });
  });
  log.debug("map:", tileMap);
  log.debug("x,y,z:", x,y,z);
  // bbox for x,y,z
  const bbox = mercator.xyz_to_envelope(x, y, z, false);
  log.debug("bbox:", bbox);
  tileMap.extent = bbox;
  log.debug("map extent:", tileMap.extent);
  log.debug("map.scale:", tileMap.scale());
  log.debug("map.scaleDenominator:", tileMap.scaleDenominator());
}

/**
 * Renders a map into a PNG tile.
 * @param {any} map
 * @returns {Promise<Buffer>}
 */
function renderPng(map) {
  const im = new mapnik.Image(256, 256);
  return new Promise((resolve, reject) => {
    map.render(im, function(renderError, image) {
      if (renderError) {
        reject(renderError);
        return;
      }
      image.encode('png', function(encodeError, encoded) {
        if (encodeError) {
          reject(encodeError);
          return;
        }
        resolve(encoded);
      });
    });
  });
}

/**
 * Renders a map into the UTF grid of a tile. At zoom 9 and less, the grid
 * also has the zoom_to field.
 * @param {any} map
 * @param {number} z
 * @returns {Promise<object>}
 */
function renderGrid(map, z) {
  const grid = new mapnik.Grid(256, 256);
  const fields = ["id", "latlon", "count", "type"];
  if (z <= 9) {
    fields.push("zoom_to");
  }
  return new Promise((resolve, reject) => {
    map.render(grid, { layer: "l1", fields }, function(renderError, renderedGrid) {
      if (renderError) {
        reject(renderError);
        return;
      }
      log.debug("grid:", renderedGrid);
      // Mapnik calls this function later, outside the promise executor, so
      // an error of the encode must reject the promise here.
      let encoded;
      try {
        encoded = renderedGrid.encodeSync({ resolution: 4, features: true });
      } catch (encodeError) {
        reject(encodeError);
        return;
      }
      resolve(encoded);
    });
  });
}

/**
 * Gets the map XML of a tile, then builds the map and gives it to render,
 * under the render limit. The data fetch holds no place. The map is cleared
 * when render ends, also on an error, before its place goes to the next
 * request: Mapnik keeps the native memory of a map until V8 collects the map
 * object, which can be much later.
 * @template T
 * @param {import("http").ServerResponse} res the response of the tile request
 * @param {Tile} tile
 * @param {string} kind the tile kind in the log lines
 * @param {(map: any) => Promise<T>} render renders and encodes the map
 * @returns {Promise<T>}
 */
async function renderTileMap(res, tile, kind, render) {
  const begin = Date.now();
  const { x, y, z } = tile;
  const configurationString = await getMapXml(tile);
  return renderLimit.run(res, begin, async () => {
    const tileMap = new mapnik.Map(256, 256);
    try {
      await loadTileMap(tileMap, tile, configurationString);
      // From the request start: the data, the wait for a place, and the build.
      log.info("Build map took:", Date.now() - begin, x,y,z, kind);
      const begin2 = Date.now();
      const output = await render(tileMap);
      log.info("Render map took:", Date.now() - begin2, x,y,z, kind);
      return output;
    } finally {
      tileMap.clear();
    }
  });
}

app.get("/:z/:x/:y.png", checkTileRequest, async (req, res) => {
  try {
    const png = await renderTileMap(res, req.tile, ".png", renderPng);
    res.set(tileHeaders("image/png"));
    res.end(png);
  } catch (e) {
    handleTileError(res, e);
  }
});

app.get("/:z/:x/:y.grid.json", checkTileRequest, async (req, res) => {
  try {
    const json = await renderTileMap(res, req.tile, ".grid", (map) => renderGrid(map, req.tile.z));
    res.set(tileHeaders("application/json"));
    res.json(json);
  } catch (e) {
    handleTileError(res, e);
  }
});

app.get("/new/:z/:x/:y.png", checkTileRequest, async (req, res) => {
  try {
    const png = await renderTileMap(res, withNewIcons(req.tile), ".png", renderPng);
    res.set(tileHeaders("image/png"));
    res.end(png);
  } catch (e) {
    handleTileError(res, e);
  }
});

app.get("/new/:z/:x/:y.grid.json", checkTileRequest, async (req, res) => {
  try {
    const tile = withNewIcons(req.tile);
    const json = await renderTileMap(res, tile, ".grid", (map) => renderGrid(map, tile.z));
    res.set(tileHeaders("application/json"));
    res.json(json);
  } catch (e) {
    handleTileError(res, e);
  }
});

app.use("*", (_, res) => {
  var pjson = require('../package.json');
  res.status(200).send(`Welcome to Greenstand tile server, version:${pjson.version}`);
});

module.exports = app;
