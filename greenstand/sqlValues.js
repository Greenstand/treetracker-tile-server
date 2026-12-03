const { Client } = require("pg");

/*
 * Helpers that turn a value into SQL text.
 *
 * The SQL builders give their text to the pool and also to the Mapnik style,
 * where bound parameters are not available. So each value that a builder puts
 * into SQL text goes through one of these helpers.
 */

/**
 * A string as a PostgreSQL literal, with the escaping of node-postgres.
 * @param {unknown} value
 * @returns {string}
 */
function literal(value) {
  if (typeof value !== "string") {
    throw new Error(`SQL literal: expected a string, got ${typeof value}`);
  }
  return Client.prototype.escapeLiteral(value);
}

/**
 * A non-negative integer, as its text.
 * @param {unknown} value
 * @returns {string}
 */
function integer(value) {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^\d+$/.test(text)) {
    throw new Error("SQL integer: expected a non-negative integer");
  }
  return text;
}

/**
 * Four finite numbers for ST_MakeEnvelope, joined with commas.
 * @param {unknown} bounds
 * @returns {string}
 */
function envelope(bounds) {
  const parts = typeof bounds === "string" ? bounds.split(",") : [];
  const numbers = parts.map(Number);
  if (parts.length !== 4 || parts.some((part) => part.trim() === "") || !numbers.every(Number.isFinite)) {
    throw new Error("SQL envelope: expected four finite numbers");
  }
  return numbers.join(",");
}

module.exports = { literal, integer, envelope };
