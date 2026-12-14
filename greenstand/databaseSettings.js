/*
 * The settings of the database address DB_URL. The pg pool reads DB_URL with
 * the parser of pg (pg-connection-string), and the Mapnik style of zoom 16
 * and higher takes the host, the port, the user, the password and the
 * database name that the same parser reads. So both connect with the same 5
 * settings. Mapnik takes no other parameter of the address.
 */
const { parse } = require('pg-connection-string');
const { plainAddress } = require('./connectionLabel');

/**
 * The settings of a database address: host, port, user, password, database
 * and the parameters of the address, as pg reads them.
 * @typedef {{ host?: unknown, port?: unknown, user?: unknown, password?: unknown, database?: unknown }} DatabaseSettings
 */

/**
 * A setting that the Mapnik style takes: the name of the Mapnik parameter,
 * the placeholder value of the templates of xml.js and xml2.js, and the
 * function that reads the value from the settings.
 * @typedef {{ name: string, placeholder: string, read: (settings: DatabaseSettings) => unknown }} MapnikParameter
 */

/** @type {MapnikParameter[]} */
const MAPNIK_PARAMETERS = [
  { name: 'user', placeholder: 'postgres', read: (settings) => settings.user },
  {
    name: 'host',
    placeholder: '172.17.0.2',
    read: (settings) => settings.host,
  },
  { name: 'port', placeholder: '5432', read: (settings) => settings.port },
  {
    name: 'password',
    placeholder: 'greenstand',
    read: (settings) => settings.password,
  },
  {
    name: 'dbname',
    placeholder: 'treetracker_dev',
    read: (settings) => settings.database,
  },
];

// The XML entities of the characters that XML text cannot hold as they are.
// The XML loader of Mapnik decodes them.
const XML_ENTITIES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
]);

/**
 * Tells if a character is a control character: U+0000 to U+001F, or U+007F
 * to U+009F. util.inspect of Node 14 escapes each of them.
 * @param {string} character
 * @returns {boolean}
 */
function isControlCharacter(character) {
  const code = character.charCodeAt(0);
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

/**
 * Reads the database address. With no address (not set or empty), the
 * settings are empty: pg and libpq then take their PG* environment settings
 * and defaults (without PGHOST, pg connects to localhost by TCP and libpq by
 * its Unix socket). These stop the server at startup, with a text that has
 * no part of the address:
 * - an address that is not of the plain form of plainAddress (for example a
 *   "/" in the password that is not escaped, a typing error in
 *   "postgresql://", no port, or a port above 65535): pg can then read a part
 *   of the user or the password as another setting, or a part of the
 *   address as the database name;
 * - a user or a password that pg reads in another way (pg cannot read a ":"
 *   in the user, also not as %3A);
 * - a user of more than 63 bytes, or with a control character;
 * - a NUL character in the password.
 * The password is not an enumerable field of the settings, as in pg, so a
 * log of the settings does not show it.
 * @param {string | undefined} address the database address (DB_URL)
 * @returns {DatabaseSettings}
 */
function readDatabaseSettings(address) {
  if (address === undefined || address === '') return {};
  const plain = plainAddress(address);
  if (plain === null) {
    throw new Error(
      'DB_URL is not of the form postgresql://user:password@host:port/database, with ' +
        'an optional "?" and parameters but no host parameter. Escape each special ' +
        'character of the user and the password, for example "/" as %2F and "@" as %40.',
    );
  }
  /** @type {DatabaseSettings} */
  const settings = parse(address);
  if (settings.user !== plain.user || settings.password !== plain.password) {
    throw new Error(
      'pg reads another user or password from DB_URL. The user cannot have a ":", ' +
        'also not as %3A.',
    );
  }
  // PostgreSQL cuts a longer user name to 63 bytes, also in the text of a
  // login error, where the log then cannot hide it.
  if (Buffer.byteLength(plain.user) > 63) {
    throw new Error(
      'DB_URL has a user of more than 63 bytes. PostgreSQL cuts a user name ' +
        'to 63 bytes.',
    );
  }
  // util.inspect writes a control character in another form, so the log
  // could not hide such a user in a field of an error (logRedaction.js).
  if ([...plain.user].some(isControlCharacter)) {
    throw new Error(
      'DB_URL has a control character in the user. The log cannot hide such a ' +
        'user in each form.',
    );
  }
  if ([...plain.password].some((character) => character.charCodeAt(0) === 0)) {
    throw new Error(
      'DB_URL has a NUL character in the password. A database connection ' +
        'cannot take it.',
    );
  }
  Object.defineProperty(settings, 'password', { enumerable: false });
  return settings;
}

/**
 * A value in the quoted form of a libpq connection string. Mapnik joins its
 * parameters into such a string with no quotes, so a value with a space, a
 * quote or a backslash needs this form.
 * @param {string} value
 * @returns {string}
 */
function libpqValue(value) {
  return `'${value.replace(/[\\']/g, (character) => `\\${character}`)}'`;
}

/**
 * A text in the form of XML text.
 * @param {string} text
 * @returns {string}
 */
function xmlText(text) {
  return text.replace(
    /[&<>]/g,
    (character) => XML_ENTITIES.get(character) ?? character,
  );
}

/**
 * The text of a Mapnik parameter of the database: the value in the quoted
 * form of libpq, as XML text.
 * @param {string} name the name of the Mapnik parameter
 * @param {string} value
 * @returns {string}
 */
function mapnikParameter(name, value) {
  return `<Parameter name="${name}">${xmlText(libpqValue(value))}</Parameter>`;
}

/**
 * Puts the database settings into a Mapnik style: each of the 5 placeholder
 * parameters of the templates (user, host, port, password, dbname) gets the
 * value of the settings, or goes when the settings have no value for it.
 * The style must have each placeholder exactly 1 time.
 * @param {string} style a template of xml.js or xml2.js
 * @param {DatabaseSettings} settings
 * @returns {string}
 */
function withDatabaseSettings(style, settings) {
  return MAPNIK_PARAMETERS.reduce((result, { name, placeholder, read }) => {
    const parts = result.split(
      `<Parameter name="${name}"><![CDATA[${placeholder}]]></Parameter>`,
    );
    if (parts.length !== 2) {
      throw new Error(
        `The Mapnik style does not have the ${name} parameter exactly 1 time.`,
      );
    }
    const value = read(settings);
    return parts.join(
      typeof value === 'string' && value !== ''
        ? mapnikParameter(name, value)
        : '',
    );
  }, style);
}

module.exports = {
  readDatabaseSettings,
  withDatabaseSettings,
  libpqValue,
  xmlText,
};
