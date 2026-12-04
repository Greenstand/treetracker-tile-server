const express = require("express");
const mapnik = require("../lib/mapnik");
const path = require("path");
const log = require("loglevel");
const cors = require("cors");
const { Pool} = require('pg');
const {Config} = require("./config");
const { checkTileRequest } = require("./tileRequest");

// The directives that TILE_CACHE_CONTROL accepts.
const ALLOWED_CACHE_DIRECTIVES = [
  "max-age",
  "s-maxage",
  "stale-while-revalidate",
  "stale-if-error",
];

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

// The server reads the setting once, at startup.
const tileCacheControl = readTileCacheControl(process.env.TILE_CACHE_CONTROL);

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
 * Answers 500 with no error detail. It first removes the tile headers,
 * because a handler can fail after it set them.
 * @param {{
 *   removeHeader(name: string): void,
 *   status(code: number): { json(body: object): void },
 * }} res the Express response
 */
function sendTileError(res) {
  res.removeHeader("Cache-Control");
  res.removeHeader("Content-Type");
  res.status(500).json({ message: "Internal Server Error" });
}


const connectionString = process.env.DB_URL;
const max = process.env.PG_POOL_SIZE && parseInt(process.env.PG_POOL_SIZE) || 10;
log.info("pool settings:db:%s; pool size: %d", connectionString, max);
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


async function buildMapInstance(x, y, z, params){
  const map = await new Promise(async (res, rej) => {
    const mapInstance = new mapnik.Map(256, 256);
    mapInstance.registerFonts(path.join(__dirname, '../test/data/map-a/'), {recurse:true});

    const bboxDb = mercator.xyz_to_envelope_db_buffer(//x, y, z, false);
      parseInt(x),
      parseInt(y),
      parseInt(z), 
      false,
      100,
    );
    const bounds = bboxDb.join(",");
    log.debug("bounds:", bounds);
    const configurationString = await config.getXMLString({ // this is the main configuration
      ...params,
      zoomLevel: z,
      bounds,
    });

    mapInstance.fromString(configurationString, {
      strict: true,
      base: __dirname,
    },function(err,_map) {
      if(err){
        log.error("e when fromString:", err);
        return rej(err);
      }
      //      if (options.bufferSize) {
      //        obj.bufferSize = options.bufferSize;
      //      }
      res(_map);
    });
  });
  log.debug("map:", map);
  log.debug("x,y,z:", x,y,z);
  // bbox for x,y,z
  const bbox = mercator.xyz_to_envelope(//x, y, z, false);
    parseInt(x),
    parseInt(y),
    parseInt(z), false);
  log.debug("bbox:", bbox);
  //map.zoomAll();
  map.extent = bbox;
  log.debug("map:", map);
  log.debug("map extent:", map.extent);
  log.debug("map.zoomAll:", map.zoomAll);
  log.debug("map.zoomToBox:", map.zoomToBox);
  log.debug("map.load:", map.load);
  log.debug("map.scale:", map.scale());
  log.debug("map.scaleDenominator:", map.scaleDenominator());
  return map;
}

app.get("/:z/:x/:y.png", checkTileRequest, async (req, res) => {
try{
  const {x,y,z,params} = req.tile;
  const begin = Date.now();
  const map = await buildMapInstance(x, y, z, params);
  log.info("Build map took:", Date.now() - begin, x,y,z,".png");
  const begin2 = Date.now();
  const im = new mapnik.Image(256, 256);
  const buffer = await new Promise((res, rej) => {
    map.render(im, function(err, im) {
      if(err) return rej(err);
      im.encode('png', function(err,buffer) {
        if(err) return rej(err);
        res(buffer);
      });
    });
  });
  log.info("Render map took:", Date.now() - begin2, x,y,z,".png");
  res.set(tileHeaders("image/png"));
  res.end(buffer);
}catch(e){
  log.error("got error in handler:", e);
  sendTileError(res);
}
});

app.get("/:z/:x/:y.grid.json", checkTileRequest, async (req, res) => {
try{
  const {x,y,z,params} = req.tile;
  const begin = Date.now();
  const map = await buildMapInstance(x, y, z, params);
  log.info("Build map took:", Date.now() - begin, x,y,z,".grid");
  const begin2 = Date.now();
  var grid = new mapnik.Grid(256, 256);
  const fields = ["id", "latlon", "count", "type"];
  if(parseInt(z) <= 9){
    fields.push("zoom_to");
  }
  const json = await new Promise((res, rej) => {
    map.render(
      grid, {
        layer:"l1", 
        fields,
      }, function(err, grid) {
      if (err) return rej(err);
      log.debug("grid:",grid);
      const json = grid.encodeSync({resolution: 4, features: true});
      res(json);
    });
  });
  log.info("Render map took:", Date.now() - begin2, x,y,z,".grid");
  res.set(tileHeaders("application/json"));
  res.json(json);
}catch(e){
  log.error("got error in handler:", e);
  sendTileError(res);
}
});

app.get("/new/:z/:x/:y.png", checkTileRequest, async (req, res) => {
  try{
    const {x,y,z,params} = req.tile;
    const begin = Date.now();
    const map = await buildMapInstance(x, y, z, {...params, newIcons: true});
    log.info("Build map took:", Date.now() - begin, x,y,z,".png");
    const begin2 = Date.now();
    const im = new mapnik.Image(256, 256);
    const buffer = await new Promise((res, rej) => {
      map.render(im, function(err, im) {
        if(err) return rej(err);
        im.encode('png', function(err,buffer) {
          if(err) return rej(err);
          res(buffer);
        });
      });
    });
    log.info("Render map took:", Date.now() - begin2, x,y,z,".png");
    res.set(tileHeaders("image/png"));
    res.end(buffer);
  }catch(e){
    log.error("got error in handler:", e);
    sendTileError(res);
  }
  });
  
  app.get("/new/:z/:x/:y.grid.json", checkTileRequest, async (req, res) => {
  try{
    const {x,y,z,params} = req.tile;
    const begin = Date.now();
    const map = await buildMapInstance(x, y, z, {...params, newIcons: true});
    log.info("Build map took:", Date.now() - begin, x,y,z,".grid");
    const begin2 = Date.now();
    var grid = new mapnik.Grid(256, 256);
    const fields = ["id", "latlon", "count", "type"];
    if(parseInt(z) <= 9){
      fields.push("zoom_to");
    }
    const json = await new Promise((res, rej) => {
      map.render(
        grid, {
          layer:"l1", 
          fields,
        }, function(err, grid) {
        if (err) return rej(err);
        log.debug("grid:",grid);
        const json = grid.encodeSync({resolution: 4, features: true});
        res(json);
      });
    });
    log.info("Render map took:", Date.now() - begin2, x,y,z,".grid");
    res.set(tileHeaders("application/json"));
    res.json(json);
  }catch(e){
    log.error("got error in handler:", e);
    sendTileError(res);
  }
  });

app.use("*", (_, res) => {
  var pjson = require('../package.json');
  res.status(200).send(`Welcome to Greenstand tile server, version:${pjson.version}`);
});

module.exports = app;
