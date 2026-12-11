/*
 * The tree ids of an organization map.
 *
 * The cluster queries of an organization map (zoom 15 and lower) need the
 * trees of the organization: the trees of the planters of the organization
 * and of its sub-organizations, and the trees with the organization as the
 * planting organization. When the query finds these trees itself, with a
 * recursive walk of the entities inside the query, PostgreSQL cannot know
 * how many trees it will find. It plans for about 1 million trees for each
 * organization, and it reads a whole zoom level of active_tree_region, or
 * the whole trees table, for each query.
 *
 * So this module reads the tree ids first, in 2 small queries, and the
 * cluster queries get them as one bound array. PostgreSQL then plans with
 * the real number of trees, and it looks each tree up in an index.
 *
 * The reads take the same trees as the old query text, also its rule of the
 * first 20 rows of the walk (LIMIT 20), so that the tiles do not change.
 *
 * The ids of each map name are kept for a fixed time, so that all tiles of
 * all zoom levels of one map share one read. An organization with more
 * trees than the maximum gets null: its queries keep their text. A map name
 * with no organization is not kept, so that made-up map names do not push
 * the sets of the organizations out of the cache.
 */
const crypto = require("crypto");
const LRU = require("lru-cache");
const log = require("loglevel");
const { readWholeNumber } = require("./renderLimit");
const { NO_QUERY_CACHE } = require("./sqls/noQueryCache");

// The defaults of MAXIMUM_ORGANIZATION_TREES and ORGANIZATION_TREES_CACHE_MS.
const DEFAULT_MAXIMUM_TREES = 200000;
const DEFAULT_CACHE_MS = 600000;
// The longest time of a Node timer; lru-cache compares the age with it.
const MAXIMUM_CACHE_MS = 2147483647;
// The cache keeps at most this many sets of the maximum size.
const KEPT_SETS = 10;
// Each kept entry also counts as this many ids, so that many map names with
// few or no trees cannot fill the memory.
const ENTRY_COST = 1000;

// The number of entities with the map name, and the ids of the planters of
// the organization: the walk and the planters of the old query text
// (SQLCase1.getWith), with its LIMIT 20. DISTINCT: an entity can be in the
// walk 2 times. Both reads have bound values, so they start with the pgpool
// hint NO_QUERY_CACHE (./sqls/noQueryCache.js); that also keeps pgpool from
// giving an old set after the kept time of this module.
const PLANTERS_SQL = `${NO_QUERY_CACHE}
/* organization trees: planters */
WITH RECURSIVE organization_children AS (
   SELECT entity.id, entity_relationship.parent_id, 1 as depth, entity_relationship.type, entity_relationship.role
   FROM entity
   LEFT JOIN entity_relationship ON entity_relationship.child_id = entity.id
   WHERE entity.id IN (SELECT id FROM entity WHERE map_name = $1)
  UNION
   SELECT next_child.id, entity_relationship.parent_id, depth + 1, entity_relationship.type, entity_relationship.role
   FROM entity next_child
   JOIN entity_relationship ON entity_relationship.child_id = next_child.id
   JOIN organization_children c ON entity_relationship.parent_id = c.id
)
SELECT
  (SELECT count(*) FROM entity WHERE entity.map_name = $1)::int AS organizations,
  ARRAY(
    SELECT DISTINCT planter.id FROM planter
    JOIN (SELECT id AS entity_id FROM organization_children LIMIT 20) org
      ON planter.organization_id = org.entity_id
  ) AS planter_ids`;

// The tree ids of the planters ($1) and of the planting organization of the
// map name ($2), at most $3 rows. OFFSET 0 keeps each planter one probe of
// the planter_id index, so that LIMIT stops the read early for a very large
// organization. A tree of a planter of $1 comes from the first part only, so
// each tree comes one time, and the limit counts trees.
const TREES_SQL = `${NO_QUERY_CACHE}
/* organization trees: trees */
SELECT planter_trees.id
FROM unnest($1::int[]) AS planter_ids(id)
CROSS JOIN LATERAL (
  SELECT trees.id FROM trees WHERE trees.planter_id = planter_ids.id OFFSET 0
) planter_trees
UNION ALL
SELECT trees.id FROM trees
WHERE trees.planting_organization_id = (SELECT id FROM entity WHERE map_name = $2)
  AND (trees.planter_id IS NULL OR NOT trees.planter_id = ANY($1::int[]))
LIMIT $3`;

/**
 * The tree ids of one organization, and a key of these ids.
 * @typedef {{ treeIds: number[], key: string }} OrganizationTreeSet
 */

/**
 * A kept answer: a set, or null for too many trees.
 * @typedef {{ trees: OrganizationTreeSet | null }} KeptAnswer
 */

/**
 * The answer of a read, and if the cache may keep it.
 * @typedef {{ trees: OrganizationTreeSet | null, keep: boolean }} ReadAnswer
 */

/**
 * @typedef {{ maximumTrees: number, cacheMs: number }} OrganizationTreesSettings
 */

/**
 * Reads the settings of the tree ids. An empty or missing setting gives the
 * default; any other value that is not a whole number of 1 or more stops
 * the server at startup.
 * @param {Record<string, string | undefined>} environment the process environment
 * @returns {OrganizationTreesSettings}
 */
function organizationTreesSettings(environment) {
  return {
    maximumTrees: readWholeNumber(
      "MAXIMUM_ORGANIZATION_TREES",
      environment.MAXIMUM_ORGANIZATION_TREES,
      DEFAULT_MAXIMUM_TREES,
      Infinity,
    ),
    cacheMs: readWholeNumber(
      "ORGANIZATION_TREES_CACHE_MS",
      environment.ORGANIZATION_TREES_CACHE_MS,
      DEFAULT_CACHE_MS,
      MAXIMUM_CACHE_MS,
    ),
  };
}

/**
 * The key of a sorted list of tree ids: the number of ids and a hash of
 * them. The same ids give the same key.
 * @param {number[]} treeIds
 * @returns {string}
 */
function keyOf(treeIds) {
  const hash = crypto.createHash("sha1").update(treeIds.join(",")).digest("hex");
  return `${treeIds.length}:${hash}`;
}

class OrganizationTrees {
  /**
   * @param {{ query: (query: { text: string, values: unknown[] }) => Promise<{ rows: any[] }> }} pool
   * @param {OrganizationTreesSettings} settings
   */
  constructor(pool, { maximumTrees, cacheMs }) {
    this.pool = pool;
    this.maximumTrees = maximumTrees;
    /** @type {LRU<string, KeptAnswer>} */
    this.cache = new LRU({
      max: KEPT_SETS * (maximumTrees + ENTRY_COST),
      length: (/** @type {KeptAnswer} */ kept) =>
        (kept.trees ? kept.trees.treeIds.length : 0) + ENTRY_COST,
      maxAge: cacheMs,
    });
    /**
     * map name -> the read in flight, so that the requests that come while
     * it runs share it
     * @type {Map<string, Promise<OrganizationTreeSet | null>>}
     */
    this.inFlight = new Map();
  }

  /**
   * Gives the tree ids of a map name, or null when the organization has
   * more trees than the maximum.
   * @param {string} mapName
   * @returns {Promise<OrganizationTreeSet | null>}
   */
  get(mapName) {
    const kept = this.cache.get(mapName);
    if (kept) {
      return Promise.resolve(kept.trees);
    }
    const running = this.inFlight.get(mapName);
    if (running) {
      return running;
    }
    const read = this.read(mapName).then(
      ({ trees, keep }) => {
        this.inFlight.delete(mapName);
        if (keep) {
          this.cache.set(mapName, { trees });
        }
        return trees;
      },
      (error) => {
        this.inFlight.delete(mapName);
        throw error;
      },
    );
    this.inFlight.set(mapName, read);
    return read;
  }

  /**
   * Reads the tree ids of a map name from the database.
   * @param {string} mapName
   * @returns {Promise<ReadAnswer>}
   */
  async read(mapName) {
    const begin = Date.now();
    const planters = await this.pool.query({
      text: PLANTERS_SQL,
      values: [mapName],
    });
    const [row] = planters.rows;
    const organizations = (row && Number(row.organizations)) || 0;
    const planterIds = (row && row.planter_ids) || [];
    const trees = await this.pool.query({
      text: TREES_SQL,
      values: [planterIds, mapName, this.maximumTrees + 1],
    });
    if (trees.rows.length > this.maximumTrees) {
      log.warn(
        "organization trees: more than %d trees, so the queries keep their text; took time:%d",
        this.maximumTrees,
        Date.now() - begin,
      );
      return { trees: null, keep: true };
    }
    const treeIds = Array.from(
      new Set(trees.rows.map((/** @type {{ id: number }} */ r) => r.id)),
    ).sort((a, b) => a - b);
    log.warn(
      "organization trees: %d trees of %d planters; took time:%d",
      treeIds.length,
      planterIds.length,
      Date.now() - begin,
    );
    return { trees: { treeIds, key: keyOf(treeIds) }, keep: organizations > 0 };
  }
}

module.exports = {
  OrganizationTrees,
  organizationTreesSettings,
  DEFAULT_MAXIMUM_TREES,
  DEFAULT_CACHE_MS,
};
