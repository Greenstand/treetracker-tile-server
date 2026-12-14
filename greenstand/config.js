const { xml, xmlTree, xmlJson, xmlJsonForTree } = require("./xml");
const { xml2, xmlTree2, xmlTree3, xmlJson2, xmlJson3, xmlJsonForTree2 } = require("./xml2");
const Map = require("./Map");
const log = require("loglevel");
const PGPool = require("./PGPool");
const { OrganizationTrees, organizationTreesSettings } = require("./organizationTrees");
const { readDatabaseSettings, withDatabaseSettings } = require("./databaseSettings");
const { readWholeNumber } = require("./renderLimit");


//bigger than this value, dispaly tree points, rather than, clusters
const ZOOM_LEVEL_THRETHOLD_OF_CLUSTER = 15;

/**
 * Reads the settings of the cache of the tile data: CACHE_SIZE, the number
 * of answers, and CACHE_EXPIRE, the time of an answer in ms. An empty or
 * missing setting gives the default of PGPool. Any other value that is not a
 * whole number of 1 or more stops the server at startup.
 * @param {Record<string, string | undefined>} environment the process environment
 * @returns {{ cacheSize: number, cacheExpire: number }}
 */
function cacheSettings(environment) {
  return {
    cacheSize: readWholeNumber(
      "CACHE_SIZE",
      environment.CACHE_SIZE,
      PGPool.DEFAULT_CACHE_SIZE,
      Number.MAX_SAFE_INTEGER,
    ),
    cacheExpire: readWholeNumber(
      "CACHE_EXPIRE",
      environment.CACHE_EXPIRE,
      PGPool.DEFAULT_CACHE_EXPIRE_MS,
      Number.MAX_SAFE_INTEGER,
    ),
  };
}


class Config {
  constructor(pool) {
    this.pool = pool;
    const pgPool = new PGPool({
      ...cacheSettings(process.env),
      pool,
    });
    this.pgPool = pgPool;
    // The database settings of the Mapnik style of zoom 16 and higher: the
    // settings of the pg pool (app.js).
    this.databaseSettings = readDatabaseSettings(process.env.DB_URL);
    // The tree ids of each organization map, for the cluster queries. A bad
    // setting stops the server at startup.
    this.organizationTrees = new OrganizationTrees(pool, organizationTreesSettings(process.env));
  }

  async getXMLString(options) {
    const {
      zoomLevel,
      userid,
      wallet,
      timeline,
      map_name,
      bounds,
      icon,
    } = options;
    const zoomLevelInt = parseInt(zoomLevel);
    const useGeoJson = (
      //just tree level don't use geojson, cuz it's possible the tree points
      //are too many, making the geojson too big
      zoomLevelInt >= 1 && zoomLevelInt <= ZOOM_LEVEL_THRETHOLD_OF_CLUSTER
    ) ? true : false;

    function checkUseBounds() {
      if (zoomLevelInt > ZOOM_LEVEL_THRETHOLD_OF_CLUSTER) {
        //mapnik would add the bounds automatically
        log.info("zoom level for trees should not use bounds anyway");
        return false;
      }
      if (map_name) {
        log.info("org map always use global data set");
        return false;
      } else if (wallet) {
        log.info("wallet map always use global data set");
        return false;
      } else if (userid) {
        log.info("userid map always use global data set");
        return false;
      } else if (timeline && Map.TIMELINE_TREE_CLUSTER_ZOOM_LEVELS.includes(zoomLevelInt)) {
        // At these zoom levels, Map.js reads the trees table for a timeline
        // map (SQLCase3Timeline), so the query uses the tile bounds.
        log.info("timeline map with clusters from the trees use bounds");
        return true;
      } else if (zoomLevelInt > parseInt(process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET)) {
        log.info(`zoom level > ${process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET} use bounds`);
        return true;
      } else {
        log.info("use global data set");
        return false;
      }
    }

    const useBounds = checkUseBounds();
    const map = new Map(this.pool, { organizationTrees: this.organizationTrees });
    await map.init({
      zoom_level: zoomLevelInt,
      userid,
      wallet,
      timeline,
      map_name,
      bounds: useBounds ? bounds : undefined,//json mode do not need bounds
    });
    const sql = await map.getQuery();
    // the tree ids of an organization map, or none
    const values = map.getValues();
    const cacheKey = map.getCacheKey();
    log.info("sql:", sql);

    let result;

    //icon: 
    //  o|undefined    : the old organge icon
    //  ptk-b            : the green one designed by patrick
    //  ptk-s          : the green small one
    function getXML(options) {
      let result;
      const { icon, json, tree } = options;
      switch (json) {
        case true:
          switch (tree) {
            case true:
              switch (icon) {
                case 'ptk-b':
                  result = xmlJsonForTree2;
                  break;
                case 'o':
                default:
                  result = xmlJsonForTree;
              }
              break;
            case false:
              switch (icon) {
                case 'ptk-b':
                  result = xmlJson2;
                  break;
                case 'ptk-s':
                  result = xmlJson3;
                  break;
                case 'o':
                default:
                  result = xmlJson;
              }
              break;
            default:
              throw new Error('wrong tree value:' + tree);
          }
          break;
        case false:
          switch (tree) {
            case true:
              switch (icon) {
                case 'ptk-b':
                  result = xmlTree2;
                  break;
                case 'ptk-s':
                  result = xmlTree3;
                  break;
                case 'o':
                default:
                  result = xmlTree;
              }
              break;
            case false:
              switch (icon) {
                case 'ptk-b':
                  result = xml2;
                  break;
                case 'o':
                default:
                  result = xml;
              }
              break;
            default:
              throw new Error('wrong tree value:' + tree);
          }
          break;
        default:
          throw Error('wrong json value: ' + json);
      }
      // log.info(icon, json, tree, ':resolve xml:', result);
      return result;
    }

    //handle geojson case
    if (useGeoJson) {
      log.info("handle geojson...");
      const xmlJsonTemplate = zoomLevelInt > 15 ?
        getXML({ icon, json: true, tree: true })
        :
        getXML({ icon, json: true, tree: false });

      // Cache the geojson only. The cache key is the sql and the key of its
      // values, and they do not depend on the icon, so apply the icon
      // template for each request.
      const geojson = await this.pgPool.getQuery(sql, (dbResult) => {
        log.debug("result:", dbResult);
        const points = dbResult.rows.map(row => {
          const coord = JSON.parse(row.latlon).coordinates;
          const count = parseInt(row.count);
          const { count_text, id, latlon, type, zoom_to } = row;
          return `{"type":"Feature","geometry":{"type":"Point","coordinates": [${coord.join(",")}]},"properties":{"count":${count}, "count_text": "${count_text}", "id": ${id}, "latlon": ${latlon}, "type": "${type}", "zoom_to": ${zoom_to}}}`;
        });
        const json = points.length > 0 ?
          `{"type":"FeatureCollection","features":[${points.join(",")}]}`
          :
          `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":
  {"type":"Point","coordinates": [85,0]},"properties":{"count":1, "count_text": "1", "id": 99999, "latlon": {"type":"Point","coordinates":[85,0]}, "type": "cluster", "zoom_to": null}}]}`;
        log.debug("json:", json);
        return json;
      }, { values, key: cacheKey });
      // A function, so that "$" in the data is not a replacement pattern
      result = xmlJsonTemplate.replace("json_data", () => geojson);
      log.info("xml length:", result.length);
      if (result.length > 1024 * 1024 * 5) {
        log.warn("the geojons is kind of too big!");
        throw new Error("The data is too big");
      }
      log.debug("xml:", result);
    } else {
      const xmlTemplate = zoomLevelInt > 15 ?
        getXML({ icon, json: false, tree: true })
        :
        getXML({ icon, json: false, tree: false });
      if (values.length > 0) {
        throw new Error("A query with bound values cannot go into the Mapnik style");
      }
      if (String(sql).includes("]]>")) {
        throw new Error("The SQL contains the end of a CDATA section, so it cannot go into the Mapnik style");
      }
      // The SQL first: a database setting can have the text of its placeholder.
      const xmlStringWithSql = xmlTemplate.replace(
        "select * from trees",
        () => sql,
      );
      result = withDatabaseSettings(xmlStringWithSql, this.databaseSettings);
    }
    return result;
  }


}

module.exports = {
  Config,
};
