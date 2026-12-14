/*
 * A label of the database address for the log.
 *
 * DB_URL holds the user and the password of the database, so no log line
 * takes it. A log line takes connectionLabel(DB_URL): the host, the port and
 * the database name.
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
 * Gives the host, the port and the database name of a database address, for
 * example "db.example.org:5432/treetracker", with no user, password or
 * parameter. Gives a fixed text, and no part of the value, for an address of
 * another form (see ADDRESS), for an address that pg cannot read or reads in
 * another way (an escape that is not UTF-8, a port that is not 1 to 65535, a
 * host that is not plain), and for an address with a "host" parameter, which
 * pg takes in place of the host.
 * @param {string | undefined} address the database address (DB_URL)
 * @returns {string}
 */
function connectionLabel(address) {
  const parts = ADDRESS.exec(address || '');
  if (!parts) {
    return NOT_SHOWN;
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
    return NOT_SHOWN;
  }
  return `${host.toLowerCase()}:${portNumber}/${database}`;
}

module.exports = { connectionLabel };
