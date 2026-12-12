-- The seed of the end-to-end checks (e2e/run.sh). It has the tables and the
-- columns that the queries of the tile server read, and a few trees for each
-- map mode. e2e/check.js knows these trees: a change here needs the same
-- change there.
--
-- The 5 places (each far from the others, so each cluster has its own icon):
--   A (40, 10): the organization "orga": trees 1 to 4; tree 5 is not active;
--     tree 6 is in no organization. Its 5 tree ids (with tree 5) are
--     MAXIMUM_ORGANIZATION_TREES of e2e/run.sh: the ids form.
--   B (-60, -10): the organization "orgbig" (7 trees, more than
--     MAXIMUM_ORGANIZATION_TREES: the text form).
--   C (100, 30): the organization "freetown" (its own path at zoom 12 to 15).
--   D (10, 50): the planter 9 (trees 31 to 33) and the wallet "walleta"
--     (trees 31 and 32); tree 34 is of another planter.
--   E (140, -30): the planter 50 and the wallet "walletbig" (2001 trees each,
--     more than the 2000 of greenstand/Map.js).
-- The trees of a place are 0.001 degrees apart (46 pixels at zoom 16).

-- The PostGIS image already has the extension: no notice about it.
SET client_min_messages = warning;
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE entity (
  id integer PRIMARY KEY,
  map_name varchar
);

CREATE TABLE entity_relationship (
  parent_id integer NOT NULL,
  child_id integer NOT NULL,
  type varchar,
  role varchar
);

CREATE TABLE planter (
  id integer PRIMARY KEY,
  organization_id integer
);

CREATE TABLE trees (
  id integer PRIMARY KEY,
  lat numeric,
  lon numeric,
  active boolean NOT NULL,
  time_created timestamp NOT NULL,
  planter_id integer,
  planting_organization_id integer,
  uuid varchar,
  estimated_geometric_location geometry (point, 4326)
);

-- The regions of the clusters at zoom 1 to 11 (and of a filtered map at
-- zoom 12 to 15), and the region of each tree at each zoom level.
CREATE TABLE region (
  id integer PRIMARY KEY,
  geom geometry (polygon, 4326),
  centroid geometry (point, 4326),
  type_id integer
);

CREATE TABLE active_tree_region (
  id serial PRIMARY KEY,
  tree_id integer NOT NULL,
  region_id integer NOT NULL,
  zoom_level integer NOT NULL,
  centroid geometry (point, 4326),
  type_id integer
);

-- The clusters of the map with no filter at zoom 12 to 15.
CREATE TABLE clusters (
  id integer PRIMARY KEY,
  location geometry (point, 4326),
  count integer,
  zoom_level integer
);

CREATE SCHEMA wallet;

CREATE TABLE wallet.wallet (
  id uuid PRIMARY KEY,
  name varchar NOT NULL
);

CREATE TABLE wallet.token (
  id uuid PRIMARY KEY,
  wallet_id uuid NOT NULL,
  capture_id uuid NOT NULL
);

CREATE INDEX ON trees USING gist (estimated_geometric_location);
CREATE INDEX ON trees (planter_id);
CREATE INDEX ON trees (planting_organization_id);
CREATE INDEX ON active_tree_region (zoom_level);
CREATE INDEX ON active_tree_region USING gist (centroid);
CREATE INDEX ON region USING gist (geom);

-- The organizations. "orga" has the child organization 101.
INSERT INTO entity (id, map_name) VALUES
(100, 'orga'),
(101, NULL),
(200, 'orgbig'),
(300, 'freetown');

INSERT INTO entity_relationship (parent_id, child_id, type, role) VALUES
(100, 101, 'manage', 'organization');

-- The planters 8 and 9 are in no organization.
INSERT INTO planter (id, organization_id) VALUES
(1, 100),
(2, 101),
(8, NULL),
(9, NULL),
(20, 200),
(30, 300),
(50, NULL);

-- Tree 4 is in "orga" only by its planting organization. Tree 31 has an
-- upper case uuid: the wallet queries compare lower(trees.uuid).
INSERT INTO trees (
  id, lon, lat, active, time_created, planter_id, planting_organization_id, uuid
) VALUES
(1, 40.000, 10, true, '2015-06-01', 1, NULL, '00000000-0000-4000-8000-000000000001'),
(2, 40.001, 10, true, '2016-06-01', 1, NULL, '00000000-0000-4000-8000-000000000002'),
(3, 40.002, 10, true, '2017-06-01', 2, NULL, '00000000-0000-4000-8000-000000000003'),
(4, 40.003, 10, true, '2018-06-01', 8, 100, '00000000-0000-4000-8000-000000000004'),
(5, 40.004, 10, false, '2018-06-01', 1, NULL, '00000000-0000-4000-8000-000000000005'),
(6, 40.005, 10, true, '2019-06-01', 8, NULL, '00000000-0000-4000-8000-000000000006'),
(11, -60.000, -10, true, '2019-06-01', 20, NULL, '00000000-0000-4000-8000-000000000011'),
(12, -59.999, -10, true, '2019-06-01', 20, NULL, '00000000-0000-4000-8000-000000000012'),
(13, -59.998, -10, true, '2019-06-01', 20, NULL, '00000000-0000-4000-8000-000000000013'),
(14, -59.997, -10, true, '2019-06-01', 20, NULL, '00000000-0000-4000-8000-000000000014'),
(15, -59.996, -10, true, '2019-06-01', 20, NULL, '00000000-0000-4000-8000-000000000015'),
(16, -59.995, -10, true, '2019-06-01', 20, NULL, '00000000-0000-4000-8000-000000000016'),
(17, -59.994, -10, true, '2019-06-01', 20, NULL, '00000000-0000-4000-8000-000000000017'),
(21, 100.000, 30, true, '2019-06-01', 30, NULL, '00000000-0000-4000-8000-000000000021'),
(22, 100.001, 30, true, '2019-06-01', 30, NULL, '00000000-0000-4000-8000-000000000022'),
(31, 10.000, 50, true, '2015-06-01', 9, NULL, '00000000-0000-4000-8000-0000000000AB'),
(32, 10.001, 50, true, '2020-06-01', 9, NULL, '00000000-0000-4000-8000-000000000032'),
(33, 10.002, 50, true, '2022-06-01', 9, NULL, '00000000-0000-4000-8000-000000000033'),
(34, 10.003, 50, true, '2021-06-01', 8, NULL, '00000000-0000-4000-8000-000000000034');

-- The 2001 trees of the planter 50: 45 columns, from (140, -30) to the east
-- and to the south. Tree 1001 is at (140, -30).
INSERT INTO trees (
  id, lon, lat, active, time_created, planter_id, planting_organization_id, uuid
)
SELECT
  1000 + g AS id,
  140 + ((g - 1) % 45) * 0.001 AS lon,
  -30 - ((g - 1) / 45) * 0.001 AS lat,
  true AS active,
  '2019-06-01'::timestamp AS time_created,
  50 AS planter_id,
  NULL::integer AS planting_organization_id,
  '00000000-0000-4000-9000-' || lpad(g::text, 12, '0') AS uuid
FROM generate_series(1, 2001) AS g;

UPDATE trees SET estimated_geometric_location = st_setsrid(st_makepoint(lon, lat), 4326);

INSERT INTO wallet.wallet (id, name) VALUES
('10000000-0000-4000-8000-000000000001', 'walleta'),
('10000000-0000-4000-8000-000000000002', 'walletbig');

INSERT INTO wallet.token (id, wallet_id, capture_id)
SELECT
  gen_random_uuid() AS id,
  '10000000-0000-4000-8000-000000000001'::uuid AS wallet_id,
  lower(trees.uuid)::uuid AS capture_id
FROM trees WHERE trees.id IN (31, 32);

INSERT INTO wallet.token (id, wallet_id, capture_id)
SELECT
  gen_random_uuid() AS id,
  '10000000-0000-4000-8000-000000000002'::uuid AS wallet_id,
  trees.uuid::uuid AS capture_id
FROM trees WHERE trees.planter_id = 50;

-- One region for each place and zoom level, with its center as the centroid.
-- The region id is 100 * zoom level + the number of the place.
CREATE TEMP TABLE place (n integer, x float8, y float8);
INSERT INTO place (n, x, y) VALUES
(1, 40.0025, 10),
(2, -59.997, -10),
(3, 100.0005, 30),
(4, 10.0015, 50),
(5, 140.022, -30.022);

INSERT INTO region (id, geom, centroid, type_id)
SELECT
  100 * z + place.n AS id,
  st_makeenvelope(place.x - 1, place.y - 1, place.x + 1, place.y + 1, 4326) AS geom,
  st_setsrid(st_makepoint(place.x, place.y), 4326) AS centroid,
  1 AS type_id
FROM place CROSS JOIN generate_series(1, 17) AS z;

-- Each active tree is in the region of its place at each zoom level.
INSERT INTO active_tree_region (tree_id, region_id, zoom_level, centroid, type_id)
SELECT
  trees.id AS tree_id,
  region.id AS region_id,
  z AS zoom_level,
  region.centroid,
  region.type_id
FROM trees
CROSS JOIN generate_series(1, 17) AS z
INNER JOIN region
  ON
    region.id / 100 = z
    AND st_contains(region.geom, trees.estimated_geometric_location)
WHERE trees.active;

INSERT INTO clusters (id, location, count, zoom_level)
SELECT
  900 + place.n AS id,
  st_setsrid(st_makepoint(place.x, place.y), 4326) AS location,
  (
    SELECT count(*) FROM trees
    WHERE
      trees.active
      AND st_dwithin(trees.estimated_geometric_location, st_setsrid(st_makepoint(place.x, place.y), 4326), 1)
  ) AS count,
  14 AS zoom_level
FROM place;

ANALYZE;
