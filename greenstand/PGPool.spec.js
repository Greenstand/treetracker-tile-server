const PGPool = require("./PGPool");
const log = require("loglevel");

/**
 * A fake query of the pg pool: the sql "fails" gets a database error,
 * and each other sql gets one row with its own text.
 * @param {number} delay the time of each query, in ms
 */
function fakeQuery(delay){
  return jest.fn(async ({ text }) => {
    await new Promise(res => { setTimeout(res, delay); });
    if(text === "fails"){
      throw new Error("database error");
    }
    return { rows: [{ value: text }] };
  });
}


describe("PGPool", () => {

  it("test cache size and expire", async () => {
    const query = jest.fn()
      .mockResolvedValue({
        rows: [],
      });
    const pgPool = new PGPool({
      cacheSize: 1,
      cacheExpire: 1000,
      pool: { query },
    });
    const sql1 = "fake_sql1";
    const sql2 = "fake_sql2";
    const sql3 = "fake_sql3";
    let result = await pgPool.getQuery(sql1);
    expect(result).toBeDefined();
    result = await pgPool.getQuery(sql2);
    expect(result).toBeDefined();
    expect(pgPool.hasCached(sql1)).toBe(false);//has been squeezed out
    expect(pgPool.hasCached(sql2)).toBe(true);
    expect(pgPool.hasCached(sql3)).toBe(false);

    //jest.advanceTimersByTime(20000);
    await new Promise((res,_rej) => {
      setTimeout(() => res(), 2000);
    });
    //expired
    expect(pgPool.hasCached(sql2)).toBe(false);

  });

  it("gives each sql its own result", async () => {
    const query1 = jest.fn();
    const query2 = jest.fn();
    const result1 = jest.fn();
    const query = jest.fn(async (q) => {
      await new Promise(res => { setTimeout(res, 1000); });
      if(q.text === "fake_sql1"){
        log.warn("sql1");
        query1();
        return {
          rows: [{value:"fake_result1"}],
        };
      }else if(q.text === "fake_sql2"){
        log.warn("sql2");
        query2();
        return {
          rows: [{value:"fake_result2"}],
        };
      }else{
        throw new Error("not support");
      }
    });
    const pgPool = new PGPool({
      cacheSize: 2,
      cacheExpire: 1000,
      pool: { query },
    });
    const sql1 = "fake_sql1";
    const sql2 = "fake_sql2";
    const first = pgPool.getQuery(sql1)
      .then(result => {
        log.warn("sql1 result");
        result1();
        expect(query1).toHaveBeenCalled();
        expect(result.rows).toMatchObject([{
          value: "fake_result1",
        }]);
      });
    //delay a while
    const second = new Promise(res => { setTimeout(res, 50); })
      .then(() => pgPool.getQuery(sql2))
      .then(result => {
        expect(result1).toHaveBeenCalled();
        expect(query2).toHaveBeenCalled();
        expect(result.rows).toMatchObject([{
          value: "fake_result2",
        }]);
      });
    await Promise.all([first, second]);
  });

  it("keeps no entry for a query after the query ends, with a result or with an error", async () => {
    const pgPool = new PGPool({ pool: { query: fakeQuery(0) } });
    const works = pgPool.getQuery("works");
    const fails = pgPool.getQuery("fails");
    const badResult = pgPool.getQuery("bad result", () => {
      throw new Error("bad result");
    });
    const countWhileRunning = pgPool.inFlightCount;
    await Promise.all([
      expect(works).resolves.toEqual({ rows: [{ value: "works" }] }),
      expect(fails).rejects.toThrow("database error"),
      expect(badResult).rejects.toThrow("bad result"),
    ]);
    expect(countWhileRunning).toBe(3);
    expect(pgPool.inFlightCount).toBe(0);
  });

  it("shares one database query between the requests for the same sql while it runs", async () => {
    const query = fakeQuery(10);
    const pgPool = new PGPool({ pool: { query } });
    const results = await Promise.allSettled([
      pgPool.getQuery("works"),
      pgPool.getQuery("works"),
      pgPool.getQuery("works"),
      pgPool.getQuery("fails"),
      pgPool.getQuery("fails"),
      pgPool.getQuery("fails"),
    ]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(results.map(r => (r.status === "fulfilled" ? r.value : r.reason.message))).toEqual([
      { rows: [{ value: "works" }] },
      { rows: [{ value: "works" }] },
      { rows: [{ value: "works" }] },
      "database error",
      "database error",
      "database error",
    ]);
  });

  it("runs the query again for a request that comes after an error", async () => {
    const query = jest.fn()
      .mockRejectedValueOnce(new Error("database error"))
      .mockResolvedValueOnce({ rows: [] });
    const pgPool = new PGPool({ pool: { query } });
    await expect(pgPool.getQuery("sql")).rejects.toThrow("database error");
    await expect(pgPool.getQuery("sql")).resolves.toEqual({ rows: [] });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("gives an error that the pool throws before the query starts to the request, and keeps no entry", async () => {
    const query = jest.fn(() => {
      throw new Error("the pool cannot start the query");
    });
    const pgPool = new PGPool({ pool: { query } });
    await expect(pgPool.getQuery("sql")).rejects.toThrow("the pool cannot start the query");
    expect(pgPool.inFlightCount).toBe(0);
    // A later request for the same sql runs the query again, and does not
    // wait for the first one.
    await expect(pgPool.getQuery("sql")).rejects.toThrow("the pool cannot start the query");
    expect(query).toHaveBeenCalledTimes(2);
    expect(pgPool.inFlightCount).toBe(0);
    // 2 requests at the same time share the query, and each gets the error.
    const both = await Promise.allSettled([pgPool.getQuery("sql"), pgPool.getQuery("sql")]);
    expect(both.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(query).toHaveBeenCalledTimes(3);
    expect(pgPool.inFlightCount).toBe(0);
  });

});

describe("PGPool with bound values", () => {

  /**
   * A fake query that answers with the first bound value.
   * @param {number} delay the time of each query, in ms
   */
  function valueQuery(delay){
    return jest.fn(async ({ values }) => {
      await new Promise(res => { setTimeout(res, delay); });
      return { rows: [{ value: values[0] }] };
    });
  }

  it("sends the values with the sql, and keeps the result under the sql and the key", async () => {
    const query = valueQuery(0);
    const pgPool = new PGPool({ pool: { query } });
    const first = await pgPool.getQuery("q $1", undefined, { values: ["a"], key: "ka" });
    const again = await pgPool.getQuery("q $1", undefined, { values: ["a"], key: "ka" });
    const other = await pgPool.getQuery("q $1", undefined, { values: ["b"], key: "kb" });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toEqual({ text: "/*NO QUERY CACHE*/q $1", values: ["a"] });
    expect(query.mock.calls[1][0]).toEqual({ text: "/*NO QUERY CACHE*/q $1", values: ["b"] });
    expect(first).toEqual({ rows: [{ value: "a" }] });
    expect(again).toBe(first);
    expect(other).toEqual({ rows: [{ value: "b" }] });
    expect(pgPool.hasCached("q $1")).toBe(false);
  });

  it("shares one query in flight only for the same sql and key", async () => {
    const query = valueQuery(10);
    const pgPool = new PGPool({ pool: { query } });
    const results = await Promise.all([
      pgPool.getQuery("q $1", undefined, { values: ["a"], key: "ka" }),
      pgPool.getQuery("q $1", undefined, { values: ["a"], key: "ka" }),
      pgPool.getQuery("q $1", undefined, { values: ["b"], key: "kb" }),
    ]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(results.map(r => r.rows[0].value)).toEqual(["a", "a", "b"]);
  });

  it("keeps a query with a key apart from the same sql with no key", async () => {
    const query = jest.fn(async ({ values }) => ({ rows: [{ count: values.length }] }));
    const pgPool = new PGPool({ pool: { query } });
    const plain = await pgPool.getQuery("q");
    const keyed = await pgPool.getQuery("q", undefined, { values: [1], key: "k" });
    expect(query).toHaveBeenCalledTimes(2);
    expect(plain).toEqual({ rows: [{ count: 0 }] });
    expect(keyed).toEqual({ rows: [{ count: 1 }] });
  });

  // pgpool builds the key of its query cache from the bound values, in a
  // time that grows with the square of their size (110,887 tree ids: about 1
  // minute). The hint must be the first text of the query: after blank space
  // or another comment, pgpool does not see it.
  it("sends a query with bound values with the pgpool hint /*NO QUERY CACHE*/ as its first text", async () => {
    const query = valueQuery(0);
    const pgPool = new PGPool({ pool: { query } });
    const sql = "\n        /* sql case1 */\n        WITH org_tree_id AS (SELECT unnest($1::int[]) AS id) SELECT 1";
    await pgPool.getQuery(sql, undefined, { values: [[4, 9]], key: "2:abc" });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toEqual({ text: `/*NO QUERY CACHE*/${sql}`, values: [[4, 9]] });
  });

  it("sends a query with no bound values as it is, so that pgpool can cache it", async () => {
    const query = valueQuery(0);
    const pgPool = new PGPool({ pool: { query } });
    await pgPool.getQuery("\n  /* sql case1 */ SELECT 1");
    await pgPool.getQuery("\n  /* case3 */ SELECT 2", undefined, { values: [] });
    expect(query.mock.calls.map(([q]) => q.text)).toEqual(["\n  /* sql case1 */ SELECT 1", "\n  /* case3 */ SELECT 2"]);
  });

  it("keeps the result under the sql without the hint, so that the hint does not change the cache", async () => {
    const query = valueQuery(0);
    const pgPool = new PGPool({ pool: { query } });
    const first = await pgPool.getQuery("q $1", undefined, { values: ["a"], key: "ka" });
    expect(pgPool.hasCached("q $1\u0000ka")).toBe(true);
    expect(pgPool.hasCached("/*NO QUERY CACHE*/q $1\u0000ka")).toBe(false);
    expect(await pgPool.getQuery("q $1", undefined, { values: ["a"], key: "ka" })).toBe(first);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("refuses bound values with no key, and runs no query", async () => {
    const query = valueQuery(0);
    const pgPool = new PGPool({ pool: { query } });
    await expect(pgPool.getQuery("q $1", undefined, { values: ["a"] })).rejects.toThrow(/key/);
    expect(query).not.toHaveBeenCalled();
  });

});
