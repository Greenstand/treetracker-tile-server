/*
 * The render path with the real native Mapnik module: a tile request goes
 * through app.js, Config puts the rows of the database into the Mapnik style,
 * and Mapnik draws the PNG tile and the UTF grid. Only the PostgreSQL pool is
 * a stub. The test needs the built module in lib/binding (the Docker image).
 */
const http = require('http');
const request = require('supertest');
const mapnik = require('../lib/mapnik');

// One cluster of 10 trees at longitude 40, latitude 10. At zoom 2 it is in
// the tile x 2, y 1. The longitude and the latitude are different, so a swap
// of the 2 moves the cluster.
const CLUSTER = { id: 4242, lon: 40, lat: 10, z: 2, x: 2, y: 1 };

jest.mock('pg', () => {
  const actual = jest.requireActual('pg');
  class Pool {
    async query() {
      return {
        rows: [
          {
            latlon: '{"type":"Point","coordinates":[40,10]}',
            count: '10',
            count_text: '10',
            id: 4242,
            type: 'cluster',
            zoom_to: null,
          },
        ],
      };
    }
  }
  return { ...actual, Pool };
});

/**
 * The pixel of a longitude and latitude in a 256 pixel tile (Web Mercator).
 * @param {{ lon: number, lat: number, z: number, x: number, y: number }} point
 */
function pixelOf({ lon, lat, z, x, y }) {
  const n = 2 ** z;
  const latRad = (lat * Math.PI) / 180;
  const worldX = ((lon + 180) / 360) * n;
  const worldY = ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n;
  return {
    px: Math.floor((worldX - x) * 256),
    py: Math.floor((worldY - y) * 256),
  };
}

/**
 * The feature of a UTF grid cell (the UTFGrid 1.2 encoding).
 * @param {{ grid: string[], keys: string[], data: Record<string, object> }} utf
 * @param {number} col
 * @param {number} row
 */
function featureAt(utf, col, row) {
  let code = utf.grid[row].charCodeAt(col);
  if (code >= 93) code -= 1;
  if (code >= 35) code -= 1;
  code -= 32;
  const key = utf.keys[code];
  return key === '' ? undefined : utf.data[key];
}

/**
 * Collects the body of a binary answer.
 * @param {import("http").IncomingMessage} res
 * @param {(error: Error | null, body: Buffer) => void} callback
 */
function binary(res, callback) {
  /** @type {Buffer[]} */
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

describe('a tile rendered by Mapnik', () => {
  /** @type {import("http").Server} */
  let server;

  beforeAll(() => {
    process.env.DB_URL =
      'postgresql://tile:made-up@db.example.org:5432/treetracker';
    process.env.MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET = '6';
    process.env.MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET = '6';
    jest.isolateModules(() => {
      server = http.createServer(require('./app'));
    });
  });

  it.each([
    ['the old icons', ''],
    ['the new icons', '/new'],
  ])('draws the cluster into the PNG tile, with %s', async (_label, prefix) => {
    const res = await request(server)
      .get(`${prefix}/${CLUSTER.z}/${CLUSTER.x}/${CLUSTER.y}.png`)
      .buffer(true)
      .parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/image\/png/);
    const image = mapnik.Image.fromBytesSync(res.body);
    expect([image.width(), image.height()]).toEqual([256, 256]);
    const { px, py } = pixelOf(CLUSTER);
    expect(image.getPixel(px, py, { get_color: true }).a).toBeGreaterThan(0);
    expect(image.getPixel(255, 0, { get_color: true }).a).toBe(0);
  });

  it('gives the cluster in the UTF grid cell of its position, and no feature far from it', async () => {
    const res = await request(server).get(
      `/${CLUSTER.z}/${CLUSTER.x}/${CLUSTER.y}.grid.json`,
    );
    expect(res.status).toBe(200);
    const utf = res.body;
    // The grid has 1 cell for each 4 x 4 pixels.
    expect(utf.grid).toHaveLength(64);
    const { px, py } = pixelOf(CLUSTER);
    const feature = featureAt(utf, Math.floor(px / 4), Math.floor(py / 4));
    expect(feature).toMatchObject({
      id: CLUSTER.id,
      count: 10,
      type: 'cluster',
    });
    expect(featureAt(utf, 63, 0)).toBeUndefined();
  });
});
