/*
 * The hint that turns the query cache of pgpool off for one query.
 *
 * The tile server reaches the database through pgpool. With its query cache
 * on, pgpool builds the cache key of a query from its text and its bound
 * values, in a time that grows with the square of the size of the values, on
 * each call (also on a cache hit): for the 110,887 tree ids of a large
 * organization (../organizationTrees.js), about 1 minute of CPU. With the
 * hint, pgpool sends the query on at once.
 *
 * pgpool sees the hint only as the first text of the query: after blank space
 * or another comment, it does not.
 */
const NO_QUERY_CACHE = "/*NO QUERY CACHE*/";

module.exports = { NO_QUERY_CACHE };
