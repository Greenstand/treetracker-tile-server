const {
  OrganizationTrees,
  organizationTreesSettings,
} = require('./organizationTrees');

/*
 * The tree ids of an organization map: read one time for each map name,
 * kept for a fixed time, and given to the tile queries of zoom 15 and lower
 * as one bound array.
 */

/** @typedef {{ text: string, values: unknown[] }} PoolQuery */

/**
 * A pool that answers the 2 queries of a read: the entity walk, then the
 * tree ids.
 * @param {{ organizations?: number, planterIds?: number[], treeIds?: number[] }} [data]
 */
function organizationPool(data = {}) {
  const { organizations = 1, planterIds = [11, 12], treeIds = [3, 1, 2] } =
    data;
  return jest.fn(async (/** @type {PoolQuery} */ query) => {
    if (query.text.includes('organization trees: planters')) {
      return {
        rows: [{ organizations, planter_ids: planterIds }],
      };
    }
    if (query.text.includes('organization trees: trees')) {
      return { rows: treeIds.map((id) => ({ id })) };
    }
    throw new Error(`unexpected query: ${query.text}`);
  });
}

/**
 * Gets the map names one after the other.
 * @param {InstanceType<typeof OrganizationTrees>} trees
 * @param {string[]} mapNames
 */
function getEach(trees, mapNames) {
  return mapNames.reduce(
    (previous, mapName) => previous.then(() => trees.get(mapName)),
    /** @type {Promise<unknown>} */ (Promise.resolve()),
  );
}

const SETTINGS = { maximumTrees: 5, cacheMs: 60000 };

describe('OrganizationTrees', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('takes the planters of the organization with the rule of the old query, then their trees and the trees of the planting organization', async () => {
    const query = organizationPool();
    const trees = new OrganizationTrees({ query }, SETTINGS);

    await trees.get("Children's Fund");

    expect(query).toHaveBeenCalledTimes(2);
    const [walk, read] = query.mock.calls.map(([q]) => q);
    expect(walk.values).toEqual(["Children's Fund"]);
    expect(walk.text).toMatch(/WITH RECURSIVE organization_children/);
    // the same entities as the old query: its first 20 rows of the walk
    expect(walk.text).toContain(
      'JOIN (SELECT id AS entity_id FROM organization_children LIMIT 20) org',
    );
    expect(walk.text).toMatch(/SELECT DISTINCT planter\.id/);
    expect(walk.text).not.toMatch(/Children/);
    // the planter ids, the map name, and the maximum + 1 (more trees than
    // the maximum: too many trees)
    expect(read.values).toEqual([[11, 12], "Children's Fund", 6]);
    expect(read.text).toMatch(/trees\.planter_id = planter_ids\.id/);
    expect(read.text).toContain(
      'trees.planting_organization_id = (SELECT id FROM entity WHERE map_name = $2)',
    );
    // a tree of both parts comes from the first part only, so that the
    // limit counts each tree one time
    expect(read.text).toContain(
      'AND (trees.planter_id IS NULL OR NOT trees.planter_id = ANY($1::int[]))',
    );
    expect(read.text).toMatch(/LIMIT \$3/);
  });

  it('starts each of the 2 reads with the pgpool hint /*NO QUERY CACHE*/', async () => {
    const query = organizationPool();
    const trees = new OrganizationTrees({ query }, SETTINGS);

    await trees.get('testorg');

    const texts = query.mock.calls.map(([q]) => q.text);
    expect(texts).toHaveLength(2);
    // the first text of each query: pgpool does not see the hint after
    // blank space or another comment
    texts.forEach((text) => expect(text.startsWith('/*NO QUERY CACHE*/')).toBe(true));
  });

  it('gives the tree ids sorted and once each, and a key of the ids', async () => {
    const trees = new OrganizationTrees(
      { query: organizationPool({ treeIds: [3, 1, 2, 3] }) },
      SETTINGS,
    );

    const result = await trees.get('testorg');

    expect(result).not.toBeNull();
    expect(result && result.treeIds).toEqual([1, 2, 3]);
    expect(result && result.key).toMatch(/^3:[0-9a-f]{40}$/);
  });

  it('gives the same key for the same ids and another key for other ids', async () => {
    const first = await new OrganizationTrees(
      { query: organizationPool({ treeIds: [2, 1] }) },
      SETTINGS,
    ).get('a');
    const same = await new OrganizationTrees(
      { query: organizationPool({ treeIds: [1, 2] }) },
      SETTINGS,
    ).get('b');
    const other = await new OrganizationTrees(
      { query: organizationPool({ treeIds: [1, 3] }) },
      SETTINGS,
    ).get('a');

    expect(first && first.key).toBe(same && same.key);
    expect(first && first.key).not.toBe(other && other.key);
  });

  it('gives an empty set for a map name with no organization, and keeps no answer for it', async () => {
    const query = organizationPool({
      organizations: 0,
      planterIds: [],
      treeIds: [],
    });
    const trees = new OrganizationTrees({ query }, SETTINGS);

    const result = await trees.get('nobody');
    expect(result && result.treeIds).toEqual([]);
    expect(query.mock.calls[1][0].values).toEqual([[], 'nobody', 6]);

    // a map name that a client made up does not take a place in the cache
    await trees.get('nobody');
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('keeps the empty set of an organization with no trees', async () => {
    const query = organizationPool({ planterIds: [], treeIds: [] });
    const trees = new OrganizationTrees({ query }, SETTINGS);

    expect(await trees.get('new')).toEqual({ treeIds: [], key: expect.any(String) });
    await trees.get('new');
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('gives null when the read finds more rows than the maximum', async () => {
    const trees = new OrganizationTrees(
      { query: organizationPool({ treeIds: [1, 2, 3, 4, 5, 6] }) },
      SETTINGS,
    );

    expect(await trees.get('large')).toBeNull();
  });

  it('gives the set at exactly the maximum', async () => {
    const trees = new OrganizationTrees(
      { query: organizationPool({ treeIds: [1, 2, 3, 4, 5] }) },
      SETTINGS,
    );

    const result = await trees.get('full');
    expect(result && result.treeIds).toHaveLength(5);
  });

  it('keeps a set for the cache time, then reads it again', async () => {
    jest.useFakeTimers('modern');
    const query = organizationPool();
    const trees = new OrganizationTrees({ query }, SETTINGS);

    await trees.get('testorg');
    jest.setSystemTime(Date.now() + SETTINGS.cacheMs - 1);
    await trees.get('testorg');
    expect(query).toHaveBeenCalledTimes(2);

    jest.setSystemTime(Date.now() + 2);
    await trees.get('testorg');
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('keeps the answer "too many trees" too', async () => {
    const query = organizationPool({ treeIds: [1, 2, 3, 4, 5, 6] });
    const trees = new OrganizationTrees({ query }, SETTINGS);

    expect(await trees.get('large')).toBeNull();
    expect(await trees.get('large')).toBeNull();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('keeps each map name apart', async () => {
    const query = organizationPool();
    const trees = new OrganizationTrees({ query }, SETTINGS);

    await trees.get('a');
    await trees.get('b');

    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[2][0].values).toEqual(['b']);
  });

  it('shares 1 read between the requests that come while it runs', async () => {
    const query = organizationPool();
    const trees = new OrganizationTrees({ query }, SETTINGS);

    const results = await Promise.all([
      trees.get('testorg'),
      trees.get('testorg'),
      trees.get('testorg'),
    ]);

    expect(query).toHaveBeenCalledTimes(2);
    expect(results[1]).toBe(results[0]);
    expect(results[2]).toBe(results[0]);
  });

  it('gives a database error to each waiting request, and keeps nothing', async () => {
    const query = organizationPool();
    query.mockRejectedValueOnce(new Error('database error'));
    const trees = new OrganizationTrees({ query }, SETTINGS);

    const both = [trees.get('testorg'), trees.get('testorg')];
    await expect(both[0]).rejects.toThrow('database error');
    await expect(both[1]).rejects.toThrow('database error');

    const result = await trees.get('testorg');
    expect(result && result.treeIds).toEqual([1, 2, 3]);
  });

  it('keeps at most 10 sets of the maximum size, and drops the oldest', async () => {
    const query = organizationPool({ treeIds: [1, 2] });
    const trees = new OrganizationTrees(
      { query },
      { maximumTrees: 2, cacheMs: 60000 },
    );

    await getEach(
      trees,
      Array.from({ length: 10 }, (_, i) => `org${i}`),
    );
    await trees.get('org0');
    expect(query).toHaveBeenCalledTimes(20);

    await trees.get('org10');
    await trees.get('org1');
    expect(query).toHaveBeenCalledTimes(24);
  });

  it('counts a set with no trees too, so that many organizations with no trees do not stay', async () => {
    const query = organizationPool({ planterIds: [], treeIds: [] });
    const trees = new OrganizationTrees(
      { query },
      { maximumTrees: 2, cacheMs: 60000 },
    );

    await getEach(
      trees,
      Array.from({ length: 11 }, (_, i) => `empty${i}`),
    );
    await trees.get('empty0');
    expect(query).toHaveBeenCalledTimes(24);
  });
});

describe('organizationTreesSettings', () => {
  it('gives the defaults for empty or missing settings', () => {
    expect(organizationTreesSettings({})).toEqual({
      maximumTrees: 200000,
      cacheMs: 600000,
    });
    expect(
      organizationTreesSettings({
        MAXIMUM_ORGANIZATION_TREES: '',
        ORGANIZATION_TREES_CACHE_MS: '',
      }),
    ).toEqual({ maximumTrees: 200000, cacheMs: 600000 });
  });

  it('reads whole numbers', () => {
    expect(
      organizationTreesSettings({
        MAXIMUM_ORGANIZATION_TREES: '1000',
        ORGANIZATION_TREES_CACHE_MS: '1',
      }),
    ).toEqual({ maximumTrees: 1000, cacheMs: 1 });
  });

  it.each([
    ['MAXIMUM_ORGANIZATION_TREES', '0'],
    ['MAXIMUM_ORGANIZATION_TREES', '-1'],
    ['MAXIMUM_ORGANIZATION_TREES', '1.5'],
    ['MAXIMUM_ORGANIZATION_TREES', 'off'],
    ['ORGANIZATION_TREES_CACHE_MS', '0'],
    ['ORGANIZATION_TREES_CACHE_MS', '2147483648'],
  ])('stops at %s=%s with an error that names the setting', (name, value) => {
    expect(() => organizationTreesSettings({ [name]: value })).toThrow(name);
  });
});
