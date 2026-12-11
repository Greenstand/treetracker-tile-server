/*
 * Case3, to filter and count all stuff via trees table directly, it would be slow if the data set is huge
 */
const { literal, integer, envelope } = require("../sqlValues");
const { WITH_ORGANIZATION_TREES } = require("./organizationTreesWith");

class SQLCase3 {

  constructor() {
    this.isFilteringByUserId = false;
    this.userId = undefined;
  }


  setZoomLevel(zoomLevel) {
    this.zoomLevel = zoomLevel;
  }

  getZoomLevel() {
    return this.zoomLevel;
  }

  getClusterRadius() {
    //calculate cluster radius by zoom level
    parseInt(this.zoomLevel)
    switch (this.zoomLevel) {
      case 1:
        return 10;
      case 2:
        return 8;
      case 3:
        return 6;
      case 4:
        return 4;
      case 5:
        return 0.8;
      case 6:
        return 0.75;
      case 7:
        return 0.3;
      case 8:
        return 0.099;
      case 9:
        return 0.095;
      case 10:
        return 0.05;
      case 11:
        return 0.03;
      case 12:
        return 0.02;
      case 13:
        return 0.008;
      case 14:
        return 0.005;
      case 15:
        return 0.004;
      case 16:
        return 0.003;
      case 17:
      case 18:
      case 19:
        return 0.0;
      default:
        return 0;
    }
  }

  addFilterByUserid(userid) {
    this.userid = userid;
  }

  addFilterByWallet(wallet) {
    this.wallet = wallet;
  }

  addFilterByFlavor(flavor) {
    this.flavor = flavor;
  }

  addFilterByToken(token) {
    this.token = token;
  }

  addFilterByMapName(mapName) {
    this.mapName = mapName;
  }

  /**
   * Gives the tree ids of the organization of the map name, so that the
   * query reads them from $1 (../organizationTrees.js).
   * @param {{ treeIds: number[], key: string }} trees
   */
  setOrganizationTrees(trees) {
    this.organizationTrees = trees;
  }

  /**
   * The tree ids that the query reads from $1: only a query of a map name
   * has them.
   * @returns {{ treeIds: number[], key: string } | undefined}
   */
  usedOrganizationTrees() {
    return this.mapName ? this.organizationTrees : undefined;
  }

  /**
   * Tells if the query reads the tree ids of the organization from $1.
   * @returns {boolean}
   */
  usesOrganizationTrees() {
    return this.usedOrganizationTrees() !== undefined;
  }

  /**
   * The values of the bound parameters of the query.
   * @returns {number[][]}
   */
  getValues() {
    const trees = this.usedOrganizationTrees();
    return trees ? [trees.treeIds] : [];
  }

  /**
   * The cache key of the values, or undefined when the query has none.
   * @returns {string | undefined}
   */
  getCacheKey() {
    const trees = this.usedOrganizationTrees();
    return trees ? trees.key : undefined;
  }

  getFilter() {
    let result = "";
    if (this.userid) {
      result += 'AND trees.planter_id = ' + integer(this.userid) + ' ';
    }
    if (this.wallet) {
      result += "AND wallet.wallet.name = " + literal(this.wallet);
    }
    return result;
  }

  getWith() {
    if (this.usesOrganizationTrees()) {
      return WITH_ORGANIZATION_TREES;
    }
    let withClause = `WITH placeholder AS (SELECT 1)`;
    if (this.mapName) {
      //replace the withClause 
      withClause = `
        WITH RECURSIVE organization_children AS (
           SELECT entity.id, entity_relationship.parent_id, 1 as depth, entity_relationship.type, entity_relationship.role
           FROM entity
           LEFT JOIN entity_relationship ON entity_relationship.child_id = entity.id 
           WHERE entity.id IN (SELECT id FROM entity WHERE map_name = ${literal(this.mapName)})
          UNION
           SELECT next_child.id, entity_relationship.parent_id, depth + 1, entity_relationship.type, entity_relationship.role
           FROM entity next_child
           JOIN entity_relationship ON entity_relationship.child_id = next_child.id 
           JOIN organization_children c ON entity_relationship.parent_id = c.id
          )
            ,org_tree_id AS (
              SELECT id FROM (
                SELECT trees.id as id from trees
                  WHERE 
                    planter_id IN (
                      SELECT id FROM planter
                      JOIN (
                        SELECT id AS entity_id FROM organization_children LIMIT 20
                      ) org ON planter.organization_id = org.entity_id
                    )
                UNION
                  select id from trees where planting_organization_id = (
                  select id from entity where map_name = ${literal(this.mapName)}
                  )
                ) ids
            )
     	`;
    }
    return withClause;
  }

  getJoin() {
    let result = "";
    if (this.wallet) {
      result += 'INNER JOIN wallet.token ON wallet.token.capture_id::text = lower(trees.uuid) \n';
      result += 'INNER JOIN wallet.wallet ON wallet.wallet.id = wallet.token.wallet_id \n';
    }
    if (this.flavor) {
      result += "INNER JOIN tree_attributes ON tree_attributes.tree_id = trees.id";
    }
    if (this.token) {
      result += "INNER JOIN certificates ON trees.certificate_id = certificates.id AND certificates.token = " + literal(this.token);
    }
    if (this.mapName) {
      result += "INNER JOIN org_tree_id ON org_tree_id.id = trees.id";
    }
    return result;
  }

  getJoinCriteria() {
    let result = "";
    if (this.flavor) {
      result += "AND tree_attributes.key = 'app_flavor' AND tree_attributes.value = " + literal(this.flavor);
    }
    return result;
  }

  setBounds(bounds) {
    this.bounds = bounds;
  }

  getBoundingBoxQuery() {
    let result = "";
    if (this.bounds) {
      result += 'AND trees.estimated_geometric_location && ST_MakeEnvelope(' + envelope(this.bounds) + ', 4326) ';
    }
    return result;
  }

  getQuery() {
    console.log('Calculating clusters directly');
    const query = `
        /* case3 tile */
        ${this.getWith()}
        SELECT 'cluster'                                           AS type,
        0 AS id,
        'case3 tile' AS log,
        NULL AS zoom_to,
        St_asgeojson(St_centroid(clustered_locations))                 latlon,
        St_centroid(clustered_locations) estimated_geometric_location,
        St_numgeometries(clustered_locations)                          count,
        CASE WHEN St_numgeometries(clustered_locations) > 1000 
        THEN  (St_numgeometries(clustered_locations) / 1000) || 'K'
        ELSE St_numgeometries(clustered_locations) || ''
        END AS count_text
        FROM   (
        SELECT Unnest(St_clusterwithin(estimated_geometric_location, ${this.getClusterRadius()})) clustered_locations
        FROM   trees 
        ${this.getJoin()}
        WHERE  active = true 
        ${this.getBoundingBoxQuery()} 
        ${this.getFilter()} 
        ${this.getJoinCriteria()}  
        ) clusters`;
    return query;
  }
}

module.exports = SQLCase3;
