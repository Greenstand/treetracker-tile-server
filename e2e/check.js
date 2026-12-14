// The probes of the end-to-end checks (e2e/run.sh). It runs in the image of
// the tile server, next to the running server, and requests real tiles from
// it over HTTP: the server runs each SQL statement of the tile against the
// seeded database (e2e/seed.sql), and Mapnik renders the answer.
//
// Each probe is one map mode at one zoom level. For each expected point, it
// requests the PNG and the UTF grid of the tile with that point, and checks
// what a user sees there: an icon (the PNG is not transparent at the point)
// and the feature of the grid (its id or its count), or nothing.
//
// Usage: node e2e/check.js <server address, for example http://127.0.0.1:3000>
//   [--login-fails]
// With --login-fails, it checks only that the tiles of zoom 2 and 16 answer
// 500, for a server whose database login fails.
// The exit code is 0 when all checks pass, else 1.
const http = require('http');
const path = require('path');

const mapnik = require(path.join(__dirname, '../lib/mapnik'));

// The time limit of one tile request.
const REQUEST_TIMEOUT_MS = 60000;

// The places of e2e/seed.sql (the centroids of their regions).
const A = { lon: 40.0025, lat: 10 };
const B = { lon: -59.997, lat: -10 };
const C = { lon: 100.0005, lat: 30 };
const D = { lon: 10.0015, lat: 50 };
const E = { lon: 140.022, lat: -30.022 };

// Trees of e2e/seed.sql.
const tree = {
  1: { lon: 40.0, lat: 10 },
  3: { lon: 40.002, lat: 10 },
  4: { lon: 40.003, lat: 10 },
  5: { lon: 40.004, lat: 10 },
  6: { lon: 40.005, lat: 10 },
  11: { lon: -60.0, lat: -10 },
  31: { lon: 10.0, lat: 50 },
  32: { lon: 10.001, lat: 50 },
  33: { lon: 10.002, lat: 50 },
  34: { lon: 10.003, lat: 50 },
  1001: { lon: 140.0, lat: -30 },
};

const TIMELINE_2015 = '2015-01-01_2016-01-01';

/**
 * An expected point: the feature that the grid has there (its id, its count,
 * and, at zoom 6 and less, a zoom target), or nothing.
 * @typedef {{ lon: number, lat: number, id?: number, count?: number, zoomTo?: boolean, nothing?: boolean }} Expected
 */

/**
 * A probe: a map mode (the query of the tile address, and the /new/ routes
 * when newIcons is set) at one zoom level, and the expected points.
 * @typedef {{ name: string, z: number, query: Record<string, string>, newIcons?: boolean, expect: Expected[] }} Probe
 */

/** @type {Probe[]} */
const PROBES = [
  // The map with no filter: the regions (zoom 2 to 11, a zoom target at
  // zoom 6 and less), the clusters table (zoom 12 to 15), the trees.
  {
    name: 'all trees, zoom 2 (regions, zoom target)',
    z: 2,
    query: {},
    expect: [
      { ...A, count: 5, zoomTo: true },
      { ...D, count: 4, zoomTo: true },
    ],
  },
  {
    name: 'all trees, zoom 9 (regions)',
    z: 9,
    query: {},
    expect: [{ ...A, count: 5 }],
  },
  {
    name: 'all trees, zoom 13 (clusters table)',
    z: 13,
    query: {},
    expect: [{ ...A, count: 5 }],
  },
  {
    name: 'all trees, zoom 16 (trees; tree 5 is not active)',
    z: 16,
    query: {},
    expect: [
      { ...tree[1], id: 1 },
      { ...tree[5], nothing: true },
      { ...tree[6], id: 6 },
    ],
  },
  // An organization map with the tree ids of the organization ($1): its
  // planters, the planters of its child organization, and its planting
  // organization trees.
  {
    name: 'organization (ids), zoom 2 (regions, zoom target)',
    z: 2,
    query: { map_name: 'orga' },
    expect: [
      { ...A, count: 4, zoomTo: true },
      { ...D, nothing: true },
    ],
  },
  {
    name: 'organization (ids), zoom 12 (cells)',
    z: 12,
    query: { map_name: 'orga' },
    expect: [{ lon: 40.0015, lat: 10, count: 4 }],
  },
  {
    name: 'organization, zoom 16 (trees)',
    z: 16,
    query: { map_name: 'orga' },
    expect: [
      { ...tree[1], id: 1 },
      { ...tree[3], id: 3 },
      { ...tree[4], id: 4 },
      { ...tree[6], nothing: true },
    ],
  },
  // An organization with more trees than MAXIMUM_ORGANIZATION_TREES: the
  // queries find the trees themselves (the text form).
  {
    name: 'organization (text), zoom 2 (regions, zoom target)',
    z: 2,
    query: { map_name: 'orgbig' },
    expect: [{ ...B, count: 7, zoomTo: true }],
  },
  {
    name: 'organization (text), zoom 12 (clusters of the trees)',
    z: 12,
    query: { map_name: 'orgbig' },
    expect: [{ ...B, count: 7 }],
  },
  {
    name: 'organization (text), zoom 16 (trees)',
    z: 16,
    query: { map_name: 'orgbig' },
    expect: [{ ...tree[11], id: 11 }],
  },
  {
    name: 'organization freetown, zoom 13 (regions)',
    z: 13,
    query: { map_name: 'freetown' },
    expect: [{ ...C, count: 2 }],
  },
  // A planter with 2000 trees or less: clusters of the trees.
  {
    name: 'planter (small), zoom 2 (clusters of the trees)',
    z: 2,
    query: { userid: '9' },
    expect: [
      { lon: 10.001, lat: 50, count: 3 },
      { ...A, nothing: true },
    ],
  },
  {
    name: 'planter (small), zoom 14 (clusters of the trees)',
    z: 14,
    query: { userid: '9' },
    expect: [{ lon: 10.001, lat: 50, count: 3 }],
  },
  {
    name: 'planter, zoom 16 (trees)',
    z: 16,
    query: { userid: '9' },
    expect: [
      { ...tree[31], id: 31 },
      { ...tree[34], nothing: true },
    ],
  },
  // A planter with more than 2000 trees: the regions.
  {
    name: 'planter (large), zoom 5 (regions, zoom target)',
    z: 5,
    query: { userid: '50' },
    expect: [{ ...E, count: 2001, zoomTo: true }],
  },
  {
    name: 'planter (large), zoom 16 (trees)',
    z: 16,
    query: { userid: '50' },
    expect: [{ ...tree[1001], id: 1001 }],
  },
  // A wallet with 2000 trees or less: clusters of the trees. Tree 31 has an
  // upper case uuid.
  {
    name: 'wallet (small), zoom 3 (clusters of the trees)',
    z: 3,
    query: { wallet: 'walleta' },
    expect: [{ lon: 10.0005, lat: 50, count: 2 }],
  },
  {
    name: 'wallet, zoom 16 (trees)',
    z: 16,
    query: { wallet: 'walleta' },
    expect: [
      { ...tree[31], id: 31 },
      { ...tree[32], id: 32 },
      { ...tree[33], nothing: true },
    ],
  },
  // A wallet with more than 2000 trees: the regions.
  {
    name: 'wallet (large), zoom 4 (regions, zoom target)',
    z: 4,
    query: { wallet: 'walletbig' },
    expect: [{ ...E, count: 2001, zoomTo: true }],
  },
  {
    name: 'wallet (large), zoom 16 (trees)',
    z: 16,
    query: { wallet: 'walletbig' },
    expect: [{ ...tree[1001], id: 1001 }],
  },
  // A timeline map: only the trees of 2015 (trees 1 and 31).
  {
    name: 'timeline, zoom 6 (regions)',
    z: 6,
    query: { timeline: TIMELINE_2015 },
    expect: [
      { ...A, count: 1 },
      { ...D, count: 1 },
    ],
  },
  {
    name: 'timeline, zoom 13 (clusters of the trees in the tile)',
    z: 13,
    query: { timeline: TIMELINE_2015 },
    expect: [{ ...tree[31], count: 1 }],
  },
  {
    name: 'timeline, zoom 16 (trees)',
    z: 16,
    query: { timeline: TIMELINE_2015 },
    expect: [
      { ...tree[31], id: 31 },
      { ...tree[32], nothing: true },
    ],
  },
  // The routes of the new icons.
  {
    name: 'new icons, zoom 2',
    z: 2,
    query: { icon: 'ptk-b' },
    newIcons: true,
    expect: [{ ...A, count: 5 }],
  },
  {
    name: 'new icons, zoom 16',
    z: 16,
    query: { icon: 'ptk-s' },
    newIcons: true,
    expect: [{ ...tree[1], id: 1 }],
  },
];

/**
 * The tile and the pixel in it of a point at a zoom level (Web Mercator).
 * @param {number} z
 * @param {{ lon: number, lat: number }} point
 * @returns {{ x: number, y: number, px: number, py: number }}
 */
function tileOf(z, { lon, lat }) {
  const n = 2 ** z;
  const worldX = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const worldY = ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n;
  const x = Math.floor(worldX);
  const y = Math.floor(worldY);
  return {
    x,
    y,
    px: Math.floor((worldX - x) * 256),
    py: Math.floor((worldY - y) * 256),
  };
}

/**
 * The feature of a pixel in a UTF grid (UTFGrid 1.2, resolution 4), or null.
 * @param {{ grid: string[], keys: string[], data?: Record<string, Record<string, unknown>> }} utf
 * @param {number} px
 * @param {number} py
 * @returns {Record<string, unknown> | null}
 */
function featureAt(utf, px, py) {
  // Maps, not an index into the arrays: the image runs Node.js 14 (no
  // Array.prototype.at).
  const line = new Map(utf.grid.map((text, i) => [i, text])).get(
    Math.floor(py / 4),
  );
  if (line === undefined) return null;
  let code = line.charCodeAt(Math.floor(px / 4));
  if (code >= 93) code -= 1;
  if (code >= 35) code -= 1;
  code -= 32;
  const key = new Map(utf.keys.map((k, i) => [i, k])).get(code);
  if (!key || !utf.data) return null;
  return new Map(Object.entries(utf.data)).get(key) || null;
}

/**
 * Gets an address, and gives the status and the body.
 * @param {string} address
 * @returns {Promise<{ status: number, body: Buffer }>}
 */
function get(address) {
  return new Promise((resolve, reject) => {
    const request = http.get(
      address,
      { timeout: REQUEST_TIMEOUT_MS },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks) }),
        );
        res.on('error', reject);
      },
    );
    request.on('timeout', () =>
      request.destroy(new Error(`no answer in ${REQUEST_TIMEOUT_MS} ms`)),
    );
    request.on('error', reject);
  });
}

/**
 * The address of a tile of a probe, without the file ending.
 * @param {string} server
 * @param {Probe} probe
 * @param {{ x: number, y: number }} tile
 * @param {string} ending ".png" or ".grid.json"
 * @returns {string}
 */
function tileAddress(server, probe, { x, y }, ending) {
  const route = probe.newIcons ? '/new' : '';
  const query = new URLSearchParams(probe.query).toString();
  const search = query ? '?' + query : '';
  return `${server}${route}/${probe.z}/${x}/${y}${ending}${search}`;
}

/**
 * The problems of one expected point in a PNG and a grid, or none.
 * @param {Expected} expected
 * @param {number} alpha the alpha of the PNG at the point
 * @param {Record<string, unknown> | null} feature the grid feature at the point
 * @returns {string[]}
 */
function problemsOf(expected, alpha, feature) {
  const problems = [];
  if (expected.nothing) {
    if (alpha !== 0) problems.push(`the PNG has an icon (alpha ${alpha})`);
    if (feature) problems.push(`the grid has ${JSON.stringify(feature)}`);
    return problems;
  }
  if (alpha === 0) problems.push('the PNG has no icon (alpha 0)');
  if (!feature) {
    problems.push('the grid has no feature');
    return problems;
  }
  if (expected.id !== undefined && feature.id !== expected.id) {
    problems.push(
      `the grid id is ${JSON.stringify(feature.id)}, expected ${expected.id}`,
    );
  }
  if (expected.count !== undefined && feature.count !== expected.count) {
    problems.push(
      `the grid count is ${JSON.stringify(feature.count)}, expected ${
        expected.count
      }`,
    );
  }
  if (expected.zoomTo && !feature.zoom_to) {
    problems.push('the grid feature has no zoom target');
  }
  return problems;
}

/**
 * Runs one probe: one PNG and one grid request for each expected point.
 * @param {string} server
 * @param {Probe} probe
 * @returns {Promise<string[]>} the problems, or none
 */
async function runProbe(server, probe) {
  const problems = [];
  for (const expected of probe.expect) {
    const tile = tileOf(probe.z, expected);
    const where = `${probe.z}/${tile.x}/${tile.y} pixel ${tile.px},${tile.py}`;
    const png = await get(tileAddress(server, probe, tile, '.png'));
    const grid = await get(tileAddress(server, probe, tile, '.grid.json'));
    if (png.status !== 200 || grid.status !== 200) {
      problems.push(
        `${where}: HTTP ${png.status} for the PNG, ${grid.status} for the grid`,
      );
      continue;
    }
    const image = mapnik.Image.fromBytesSync(png.body);
    const alpha = image.getPixel(tile.px, tile.py, { get_color: true }).a;
    const feature = featureAt(
      JSON.parse(grid.body.toString('utf8')),
      tile.px,
      tile.py,
    );
    for (const problem of problemsOf(expected, alpha, feature)) {
      problems.push(`${where}: ${problem}`);
    }
  }
  return problems;
}

// The tiles of --login-fails: the trees of zoom 2 (the server reads them)
// and of zoom 16 (Mapnik reads them with its own connection).
/** @type {Probe[]} */
const LOGIN_PROBES = [
  { name: 'all trees, zoom 2', z: 2, query: {}, expect: [{ ...A }] },
  { name: 'all trees, zoom 16', z: 16, query: {}, expect: [{ ...tree[1] }] },
];

/**
 * Checks that each tile of LOGIN_PROBES, PNG and grid, answers 500: the
 * database refuses the login of the server.
 * @param {string} server
 * @returns {Promise<number>} the exit code
 */
async function checkLoginFails(server) {
  const requests = LOGIN_PROBES.flatMap((probe) => {
    const tile = tileOf(probe.z, probe.expect[0]);
    return ['.png', '.grid.json'].map((ending) => ({
      name: `${probe.name} ${ending}`,
      address: tileAddress(server, probe, tile, ending),
    }));
  });
  const answers = await Promise.all(
    requests.map(async ({ name, address }) => ({
      name,
      status: (await get(address)).status,
    })),
  );
  let failed = 0;
  for (const { name, status } of answers) {
    const ok = status === 500;
    if (!ok) failed += 1;
    process.stdout.write(
      `${ok ? 'ok  ' : 'FAIL'} ${name}: HTTP ${status}, expected 500\n`,
    );
  }
  return failed === 0 ? 0 : 1;
}

/**
 * Runs the checks of the arguments.
 * @returns {Promise<number>} the exit code
 */
async function main() {
  const args = process.argv.slice(2);
  const loginFails = args.length === 2 && args[1] === '--login-fails';
  if (
    args.length < 1 ||
    args.length > 2 ||
    (args.length === 2 && !loginFails)
  ) {
    process.stderr.write(
      'usage: node e2e/check.js <server address> [--login-fails]\n',
    );
    return 2;
  }
  const [server] = args;
  if (loginFails) return checkLoginFails(server);
  let failed = 0;
  for (const probe of PROBES) {
    const begin = Date.now();
    let problems;
    try {
      problems = await runProbe(server, probe);
    } catch (error) {
      problems = [
        `error: ${error instanceof Error ? error.message : String(error)}`,
      ];
    }
    const seconds = ((Date.now() - begin) / 1000).toFixed(1);
    if (problems.length === 0) {
      process.stdout.write(`ok   ${probe.name} (${seconds} s)\n`);
    } else {
      failed += 1;
      process.stdout.write(`FAIL ${probe.name} (${seconds} s)\n`);
      for (const problem of problems)
        process.stdout.write(`       ${problem}\n`);
    }
  }
  process.stdout.write(
    `${PROBES.length - failed} of ${PROBES.length} probes passed\n`,
  );
  return failed === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    const text =
      error instanceof Error ? error.stack ?? error.message : String(error);
    process.stderr.write(`e2e/check.js: ${text}\n`);
    process.exitCode = 1;
  });
