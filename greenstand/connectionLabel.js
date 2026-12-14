/*
 * The one plain form of the database address, and its label for the log.
 *
 * DB_URL holds the user and the password of the database, so no log line
 * takes it. A log line takes connectionLabel(DB_URL): the host, the port and
 * the database name. plainAddress(DB_URL) gives the parts of the plain form;
 * the server starts only with an address of that form (databaseSettings.js).
 */

const net = require('net');
const { domainToASCII } = require('url');

const NOT_SHOWN = '(DB_URL not shown)';

// A character of the user or the password: printable ASCII (0x21 to 0x7e),
// but not "#", "/", "?", "@" and "\", which end the user or the password in
// one of the parsers, and not "%", which starts an escape; or an escape of 2
// hex digits. The user also has no ":".
const USER = '(?:[!-"$&-.0-9;->A-\\[\\]-~]|%[0-9A-Fa-f]{2})+';
const PASSWORD = '(?:[!-"$&-.0->A-\\[\\]-~]|%[0-9A-Fa-f]{2})*';
const HOST = '[A-Za-z0-9._-]{1,253}|\\[[0-9A-Fa-f:.]{2,45}\\]';
const PORT = '[0-9]{1,5}';
const DATABASE = '[A-Za-z0-9_$-][A-Za-z0-9_.$-]*';
// The parameters: printable ASCII but not "#", "%", "@" and "\"; or an escape.
const PARAMETERS = '(?:[!-"$&-?A-\\[\\]-~]|%[0-9A-Fa-f]{2})*';

// The one form of an address that the label shows:
// postgres[ql]://user[:password]@host:port/database[?parameters]
// In this form, the URL parser and the parser of pg find the same "@" before
// the host. The port and the database must be in the address: else pg takes
// them from the environment or from the user name.
const ADDRESS = new RegExp(
  `^postgres(?:ql)?://(${USER})(?::(${PASSWORD}))?@(${HOST}):(${PORT})/(${DATABASE})(?:\\?(${PARAMETERS}))?$`,
);

// The codes of the characters that pg (the URL parser of Node 14) ignores at
// the start and at the end of an address, for example the line break at the
// end of a value from a file: a tab, LF, a form feed, CR, U+00A0 and U+FEFF.
// pg does not ignore a space there: it reads it as a part of the address.
const IGNORED_END_CODES = new Set([0x09, 0x0a, 0x0c, 0x0d, 0xa0, 0xfeff]);

/**
 * The address without the characters that pg ignores at its ends.
 * @param {string} address
 * @returns {string}
 */
function withoutIgnoredEnds(address) {
  let start = 0;
  let end = address.length;
  while (start < end && IGNORED_END_CODES.has(address.charCodeAt(start))) {
    start += 1;
  }
  while (end > start && IGNORED_END_CODES.has(address.charCodeAt(end - 1))) {
    end -= 1;
  }
  return address.slice(start, end);
}

/**
 * Tells if each escape of a text decodes to UTF-8, as pg needs.
 * @param {string} text
 * @returns {boolean}
 */
function decodes(text) {
  try {
    decodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tells if pg uses the host as it is written: an IPv6 address in brackets, or
 * a name that is its own ASCII form (pg removes the brackets of another text,
 * and reads a name such as "xn--a" as another host).
 * @param {string} host
 * @returns {boolean}
 */
function plainHost(host) {
  if (host.startsWith('[')) {
    return net.isIPv6(host.slice(1, -1));
  }
  return domainToASCII(host) === host.toLowerCase();
}

/**
 * The parts of a database address.
 * @typedef {object} PlainAddress
 * @property {string} user the user, decoded
 * @property {string} password the password, decoded ("" when there is none)
 * @property {string} host the host, in lower case
 * @property {number} port
 * @property {string} database the database name
 */

/**
 * Gives the parts of a database address of the one plain form (see ADDRESS),
 * with the characters that pg ignores at its ends (see IGNORED_END_CODES).
 * Gives null for an address of another form, for an address that pg cannot
 * read or reads in another way (an escape that is not UTF-8, a port that is
 * not 1 to 65535, a host that is not plain), and for an address with a
 * "host" parameter, which pg takes in place of the host.
 * @param {string | undefined} address the database address (DB_URL)
 * @returns {PlainAddress | null}
 */
function plainAddress(address) {
  const parts = ADDRESS.exec(withoutIgnoredEnds(address ?? ''));
  if (!parts) {
    return null;
  }
  // ADDRESS always gives the user, the host, the port and the database. The
  // defaults are only for the type check.
  const [
    ,
    user = '',
    password = '',
    host = '',
    port = '',
    database = '',
    parameters,
  ] = parts;
  const portNumber = Number(port);
  if (
    !decodes(user) ||
    !decodes(password) ||
    !plainHost(host) ||
    portNumber < 1 ||
    portNumber > 65535 ||
    (parameters !== undefined && new URLSearchParams(parameters).has('host'))
  ) {
    return null;
  }
  return {
    user: decodeURIComponent(user),
    password: decodeURIComponent(password),
    host: host.toLowerCase(),
    port: portNumber,
    database,
  };
}

/**
 * Gives the host, the port and the database name of a database address, for
 * example "db.example.org:5432/treetracker", with no user, password or
 * parameter. Gives a fixed text, and no part of the value, for an address
 * that is not of the plain form (see plainAddress).
 * @param {string | undefined} address the database address (DB_URL)
 * @returns {string}
 */
function connectionLabel(address) {
  const plain = plainAddress(address);
  if (!plain) {
    return NOT_SHOWN;
  }
  return `${plain.host}:${plain.port}/${plain.database}`;
}

module.exports = { connectionLabel, plainAddress };
