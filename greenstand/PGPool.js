const log = require("loglevel");
const LRU = require("lru-cache");
const { NO_QUERY_CACHE } = require("./sqls/noQueryCache");

/**
 * Gets the error or the result of a query.
 * @callback FetchCallback
 * @param {Error | null} err
 * @param {any} result
 * @returns {void}
 */

class PGPool{

  /** The size of the LRU cache when the options give none. */
  static get DEFAULT_CACHE_SIZE(){
    return 10000;
  }

  /** The time of an answer in the cache, in ms, when the options give none. */
  static get DEFAULT_CACHE_EXPIRE_MS(){
    return 1000 * 60 * 4;
  }

  /*
   * Options:
   *  cacheSize: the size of the LRU cache
   *  cacheExpire: the time to expire
   *  pool: the pg pool that runs the queries
   */
  constructor(options){
    this.options = {
      ...{ cacheSize: PGPool.DEFAULT_CACHE_SIZE, cacheExpire: PGPool.DEFAULT_CACHE_EXPIRE_MS, },
      ...options, };
    // Only the cache settings: the pool holds the database address with its
    // password.
    log.warn("set the pg pool by: cacheSize %d, cacheExpire %d", this.options.cacheSize, this.options.cacheExpire);
    this.cache = new LRU({
      max: this.options.cacheSize,
      maxAge: this.options.cacheExpire,
    });
    this.pool = this.options.pool;
    /**
     * sql -> the callbacks that wait for the query of that sql, while
     * the query is in flight. The entry is deleted when the query ends,
     * so that no sql stays in memory outside the LRU cache.
     * @type {Map<string, FetchCallback[]>}
     */
    this.inFlight = new Map();
  }

  /**
   * The number of sql queries that run now.
   * @returns {number}
   */
  get inFlightCount(){
    return this.inFlight.size;
  }

  /*
   * Runs the query of sql, or waits for it when it is in flight already,
   * so that the requests for the same sql share one database query.
   * sql is the key of the cache and of the queries in flight; query is the
   * text and the values that go to the database (the default: sql with no
   * values).
   */
  /**
   * @param {string} sql
   * @param {((result: any) => any) | undefined} handleResult
   * @param {FetchCallback} callback
   * @param {{ text: string, values: unknown[] }} [query]
   */
  fetch(sql, handleResult, callback, query = { text: sql, values: [] }){
    log.warn("fetch");
    const callbacks = this.inFlight.get(sql);
    if(callbacks){
      log.warn("is fetching, queue");
      callbacks.push(callback);
      return;
    }
    this.inFlight.set(sql, [callback]);
    const begin = Date.now();
    // A pool can also throw before it gives a promise: the catch below then
    // gets that error too, so the in-flight entry never stays.
    new Promise(resolve => {
      resolve(this.pool.query({
        text: query.text,
        values: query.values,
      }));
    }).then(result => {
      log.warn("get from db:%d, took time:%d", result.rows.length, Date.now() - begin);
      const resultHandled = handleResult? handleResult(result):result;
      this.cache.set(sql,resultHandled);
      this.settleInFlight(sql, null, resultHandled);
      log.warn("fetch finished");
    }).catch(e => {
      log.error("get error when query db:", e);
      this.settleInFlight(sql, e, null);
    });
  }

  /**
   * Settles the requests that wait for the query of sql: deletes the
   * in-flight entry, then gives the error or the result to each callback.
   * @param {string} sql
   * @param {Error | null} err
   * @param {any} result
   */
  settleInFlight(sql, err, result){
    const callbacks = this.inFlight.get(sql);
    if(!callbacks){
      // settled already: a throw after the requests got the result
      // also reaches the catch in fetch
      return;
    }
    this.inFlight.delete(sql);
    callbacks.forEach(cb => cb(err, result));
  }

  /*
   * handleResult turns the db result into the value to cache.
   * The cache key is the sql, and for a query with bound values also the
   * key of the values (bound.key), so that value must depend on these only.
   * bound.values: the values of $1, $2 and so on; a query with values needs
   * bound.key, because 2 queries with the same text can have other values.
   * A query with values goes to the database with the pgpool hint
   * NO_QUERY_CACHE as its first text (./sqls/noQueryCache.js); the cache of
   * this class keeps it under the sql and the key, as before.
   */
  /**
   * @param {any} sql the SQL text (Map.getQuery has a loose type)
   * @param {(result: any) => any} [handleResult]
   * @param {{ values?: unknown[], key?: string }} [bound]
   * @returns {Promise<any>}
   */
  getQuery(sql, handleResult, bound = {}){
    log.info("get query");
    const values = bound.values || [];
    if(values.length > 0 && bound.key === undefined){
      return Promise.reject(new Error("A query with bound values needs a cache key"));
    }
    const cacheKey = bound.key === undefined ? sql : `${sql}\u0000${bound.key}`;
    const text = values.length > 0 ? `${NO_QUERY_CACHE}${sql}` : sql;
    return new Promise((res, rej) => {
      const value = this.cache.get(cacheKey);
      if(value){
        log.warn("cache bingo!");
        res(value);
      }else{
        this.fetch(cacheKey, handleResult, (err, result)=>{
          log.warn("fetch callback");
          if(err) return rej(err);
          res(result);
        }, { text, values });
      }
    });
  }

  hasCached(sql){
    const value = this.cache.get(sql);
    if(value){
      return true;
    }else{
      return false;
    }
  }
}

module.exports = PGPool;
