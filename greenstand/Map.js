const log = require("loglevel");
const SQLCase2 = require("./sqls/SQLCase2");
const SQLCase2Wallet = require("./sqls/SQLCase2Wallet");
const SQLCase2Timeline = require("./sqls/SQLCase2Timeline");
const SQLCase1 = require("./sqls/SQLCase1");
const SQLCase1WithZoomTarget = require("./sqls/SQLCase1WithZoomTarget");
const SQLCase1Timeline = require("./sqls/SQLCase1Timeline");
const SQLCase3Timeline = require("./sqls/SQLCase3Timeline");
const SQLCase3 = require("./sqls/SQLCase3");
const SQLCase4 = require("./sqls/SQLCase4");
const SQLZoomTargetCase1V2 = require("./sqls/SQLZoomTargetCase1V2");


class Map{
  /**
   * @param {any} pool the pg pool
   * @param {{ organizationTrees?: { get: (mapName: string) => Promise<{ treeIds: number[], key: string } | null> } }} [options]
   *   organizationTrees: the source of the tree ids of an organization map
   *   (./organizationTrees.js); with no source, the queries of an
   *   organization map find the trees themselves
   */
  constructor(pool, options = {}){
    this.pool = pool;
    this.organizationTrees = options.organizationTrees;
  }

  async init(settings){
    console.debug("init map with settings:", settings);
    this.treeid = settings.treeid;
    this.zoomLevel = parseInt(settings.zoom_level);
    this.userid = settings.userid;
    this.clusterRadius = settings.clusterRadius;
    this.mapName = settings.map_name;
    this.bounds = settings.bounds;
    this.wallet = settings.wallet;
    this.flavor = settings.flavor;
    this.token = settings.token;
    this.treeIds = [];
    this.timeline = settings.timeline;
    if(this.treeid){
      /*
       * Single tree map mode
       */
      this.sql = new SQLCase2();
      this.sql.addTreeFilter(this.treeid);

    }else if(this.capture_id){
      this.sql = new SQLCase2();
      this.sql.addUUIDFilter(this.capture_id);
    }else if(this.userid){
      /*
       * User map mode
       */
      //count the trees amount first
      const result = await this.pool.query({
        text: "select count(*) as count from trees where planter_id = $1",
        values: [this.userid],
      });
      const treeCount = result.rows[0].count;
      parseInt(treeCount);
      log.warn("count by userId %d, get %s", this.userid, treeCount);
      if(this.zoomLevel > 15){
        this.sql = new SQLCase2();
        this.sql.setBounds(this.bounds);
        this.sql.addFilterByUserId(this.userid);
      }else{
        if(treeCount > 2000){
          this.sql = new SQLCase1WithZoomTarget();
          this.sql.addFilterByUserId(this.userid);
          this.sql.setZoomLevel(this.zoomLevel);
          this.sql.setBounds(this.bounds);
        }else{
          this.sql = new SQLCase3();
          this.sql.setZoomLevel(this.zoomLevel);
          this.sql.addFilterByUserid(this.userid);
          this.sql.setBounds(this.bounds);
        }
      }
    }else if(this.wallet){
      /*
       * wallet map mode
       */
      //count the trees amount first
      const result = await this.pool.query({
        text: `
        SELECT count(wallet.token.id)
        FROM wallet."token" 
        INNER JOIN wallet.wallet ON wallet.wallet.id = wallet.token.wallet_id
        WHERE wallet.wallet.name = $1
        `,
        values: [this.wallet],
      });
      const treeCount = result.rows[0].count;
      parseInt(treeCount);
      log.warn("count by userId %d, get %s", this.userid, treeCount);
      if(this.zoomLevel > 15){
        this.sql = new SQLCase2Wallet();
        this.sql.setBounds(this.bounds);
        this.sql.addFilterByWallet(this.wallet);
      } else {
        if(treeCount > 2000){
          this.sql = new SQLCase1WithZoomTarget();
          this.sql.addFilterByWallet(this.wallet);
          this.sql.setZoomLevel(this.zoomLevel);
          this.sql.setBounds(this.bounds);
        } else {
          this.sql = new SQLCase3();
          this.sql.setZoomLevel(this.zoomLevel);
          this.sql.addFilterByWallet(this.wallet);
          this.sql.setBounds(this.bounds);
        }
      }
    } else if(this.mapName) {
      /*
       * org map mode
       */
      if(this.zoomLevel > 15){
        this.sql = new SQLCase2();
        this.sql.addFilterByMapName(this.mapName);
        this.sql.setBounds(this.bounds);
      } else if ([12, 13, 14, 15].includes(this.zoomLevel) && this.mapName != 'freetown' && this.mapName != 'ffcphase1' ) {
        this.sql = new SQLCase3();
        this.sql.setZoomLevel(this.zoomLevel);
        this.sql.addFilterByMapName(this.mapName);
        this.sql.setBounds(this.bounds);
      } else {
        this.sql = new SQLCase1WithZoomTarget();
        this.sql.addMapNameFilter(this.mapName);
        this.sql.setBounds(this.bounds);
        this.sql.setZoomLevel(this.zoomLevel);
      }
      // The cluster queries (zoom 1 to 15: the GeoJSON way of config.js)
      // read the tree ids of the organization from $1. At zoom 16 and
      // higher, Mapnik runs the query text with the tile bounds, and the
      // query keeps its filter.
      if(this.zoomLevel >= 1 && this.zoomLevel <= 15 && this.organizationTrees){
        const { sql } = this;
        const trees = await this.organizationTrees.get(this.mapName);
        if(trees && "setOrganizationTrees" in sql){
          sql.setOrganizationTrees(trees);
        }
      }

    } else if(this.timeline) {
      if(this.zoomLevel > 15){
        this.sql = new SQLCase2Timeline();
        this.sql.addTimeline(this.timeline);
        this.sql.setBounds(this.bounds);
      } else if (Map.TIMELINE_TREE_CLUSTER_ZOOM_LEVELS.includes(this.zoomLevel) ) {
        this.sql = new SQLCase3Timeline();
        this.sql.setZoomLevel(this.zoomLevel);
        this.sql.setBounds(this.bounds);
        this.sql.addTimeline(this.timeline);
      }else{
        this.sql = new SQLCase1Timeline();
        this.sql.addTimeline(this.timeline);
        this.sql.setBounds(this.bounds);
        this.sql.setZoomLevel(this.zoomLevel);
      }
    } else {
      /*
       * Normal map mode
       */
      if(this.zoomLevel > 15){
        this.sql = new SQLCase2();
        this.sql.setBounds(this.bounds);
      } else if ([12, 13, 14, 15].includes(this.zoomLevel)) {
        this.sql = new SQLCase4();
        this.sql.setBounds(this.bounds)
      } else {
        this.sql = new SQLCase1WithZoomTarget();
        this.sql.setBounds(this.bounds)
        this.sql.setZoomLevel(this.zoomLevel);
      }
    }
    return;
  }

  async getQuery(){
    return this.sql.getQuery();
  }

  /**
   * The values of the bound parameters of the query: the tree ids of an
   * organization map, or none.
   * @returns {unknown[]}
   */
  getValues(){
    const { sql } = this;
    return sql && "getValues" in sql ? sql.getValues() : [];
  }

  /**
   * The cache key of the values, or undefined when the query has none.
   * @returns {string | undefined}
   */
  getCacheKey(){
    const { sql } = this;
    return sql && "getCacheKey" in sql ? sql.getCacheKey() : undefined;
  }

  async getZoomTargetQuery(){
    if(this.sqlZoomTarget){
      return this.sqlZoomTarget.getQuery();
    }else{
      return undefined;
    }
  }

  async getPoints(){
    const query = await this.getQuery();
    console.log(query);
    const beginTime = Date.now();
    const data = await this.pool.query(query);
    console.log("get points took time:%d ms", Date.now() - beginTime);
    log.warn("get point:", data.rows.length);
    console.log(data.rows.slice(0,2))
    return data.rows;
  }

  async getZoomTargets(){
    const zoomTargetsQuery = await this.getZoomTargetQuery();
    let zoomTargets;
    if(zoomTargetsQuery){
      const beginTime = Date.now();
      const result = await this.pool.query(zoomTargetsQuery);
      console.log("get zoom target took time:%d ms", Date.now() - beginTime);
      console.log('got zoom targets data');
      zoomTargets = result.rows;
    }
    return zoomTargets;
  }
  
}

// The zoom levels where a timeline map builds its clusters from the trees
// table (SQLCase3Timeline). config.js gives these tiles the tile bounds.
Map.TIMELINE_TREE_CLUSTER_ZOOM_LEVELS = [12, 13, 14, 15];

module.exports = Map;
