/*
 * Keeps the database password and user out of the log. Each log line of
 * loglevel goes through a redactor first: it hides each copy of the database
 * address and of the password, and the user in the forms of the login errors
 * of PostgreSQL and pgpool (in double quotes) and in the connection string
 * that Mapnik repeats in its errors. The user stays in other text, because a
 * user name can also be a common word, for example the name of the database.
 */
const util = require('util');
const { libpqValue, xmlText } = require('./databaseSettings');

// The text in the place of a hidden value.
const HIDDEN = '***';

/**
 * A text and the text in its place.
 * @typedef {[string, string]} Replacement
 */

/**
 * A place of a hidden text in a line: its start, its end, and the text in its
 * place.
 * @typedef {{ start: number, end: number, shown: string }} Place
 */

/**
 * The places of each hidden text in a text, also the places that overlap.
 * @param {string} text
 * @param {Replacement[]} replacements
 * @returns {Place[]}
 */
function placesOf(text, replacements) {
  /** @type {Place[]} */
  const places = [];
  for (const [hidden, shown] of replacements) {
    let start = text.indexOf(hidden);
    while (start !== -1) {
      places.push({ start, end: start + hidden.length, shown });
      start = text.indexOf(hidden, start + 1);
    }
  }
  return places;
}

/**
 * Joins the places that overlap. A place inside another goes. Places that
 * overlap only in part become 1 place with the hidden text alone, so that no
 * part of either shows.
 * @param {Place[]} places
 * @returns {Place[]} the places in their order in the text, with no overlap
 */
function joinedPlaces(places) {
  // In the order of the start, and the longer place first at the same start.
  const sorted = [...places].sort((a, b) => a.start - b.start || b.end - a.end);
  /** @type {Place[]} */
  const joined = [];
  /** @type {Place | undefined} */
  let current;
  for (const place of sorted) {
    if (current !== undefined && place.start < current.end) {
      if (place.end > current.end) {
        current.end = place.end;
        current.shown = HIDDEN;
      }
    } else {
      current = { ...place };
      joined.push(current);
    }
  }
  return joined;
}

/**
 * The forms of a text in a string that util.inspect writes, for example in a
 * field of an error object of pg (detail) in a log line: the text as it is,
 * with each "\" escaped, and with each "\" and "'" escaped. util.inspect
 * writes a control character in another form: the startup check refuses a
 * user with one.
 * @param {string} text
 * @returns {string[]}
 */
function inspectedForms(text) {
  const backslashes = text.split('\\').join('\\\\');
  return [...new Set([text, backslashes, backslashes.split("'").join("\\'")])];
}

/**
 * The function that hides the address, the password and the user of the
 * database in a text. With no address, it changes nothing.
 * @param {import('./databaseSettings').DatabaseSettings} settings the settings of the address
 * @param {string | undefined} address the database address (DB_URL)
 * @returns {(text: string) => string}
 */
function redactor(settings, address) {
  /** @type {Replacement[]} */
  const replacements = [];
  if (typeof address === 'string' && address !== '') {
    // Also without the whitespace at its ends, which pg can ignore.
    for (const form of new Set([address, address.trim()])) {
      if (form !== '') replacements.push([form, HIDDEN]);
    }
  }
  const { password, user } = settings;
  if (typeof password === 'string' && password !== '') {
    // The forms of the Mapnik style and of libpq, then the password itself.
    replacements.push([xmlText(libpqValue(password)), HIDDEN]);
    replacements.push([libpqValue(password), HIDDEN]);
    replacements.push([password, HIDDEN]);
  }
  if (typeof user === 'string' && user !== '') {
    for (const form of inspectedForms(user)) {
      replacements.push([`"${form}"`, `"${HIDDEN}"`]);
    }
    replacements.push([`user=${libpqValue(user)}`, `user=${HIDDEN}`]);
  }
  // Each place of each hidden text, joined where they overlap, so that a
  // hidden text cannot break another (for example a password that ends with
  // the start of the quoted user).
  return (text) => {
    let result = '';
    let index = 0;
    for (const { start, end, shown } of joinedPlaces(
      placesOf(text, replacements),
    )) {
      result += text.slice(index, start) + shown;
      index = end;
    }
    return result + text.slice(index);
  };
}

/**
 * Makes each log method of the logger write its line through the redactor:
 * the line that the console writes for the same arguments, as 1 text.
 * @param {import('loglevel').Logger} log
 * @param {(text: string) => string} redact
 */
function installLogRedaction(log, redact) {
  const originalFactory = log.methodFactory;
  log.methodFactory = (methodName, logLevel, loggerName) => {
    const write = originalFactory(methodName, logLevel, loggerName);
    return (...args) => write(redact(util.format(...args)));
  };
  // loglevel makes its methods again only when the level is set.
  log.setLevel(log.getLevel(), false);
}

module.exports = { redactor, installLogRedaction };
