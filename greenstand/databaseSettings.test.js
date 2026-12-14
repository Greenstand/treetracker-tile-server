const { createRequire } = require('module');
const util = require('util');
const { parse } = require('pg-connection-string');
const mapnik = require('../lib/mapnik');
const {
  readDatabaseSettings,
  withDatabaseSettings,
} = require('./databaseSettings');
const { xml, xmlTree } = require('./xml');
const { xml2, xmlTree2, xmlTree3 } = require('./xml2');

// Values with the characters that libpq, XML and String.replace treat in a
// special way: a space, a quote, a backslash, "&", "<", ">", the end of a
// CDATA section, and the replacement patterns "$&" and "$1".
const USER = "t i'l\\e";
const PASSWORD = 'a b\'c\\d&<>]]>$&$1"#?/@:%é';
const DATABASE = 'tree$1tracker';

/**
 * An address with the user and the password escaped, as an operator writes
 * it.
 * @param {string} host
 * @returns {string}
 */
function addressOf(host) {
  return `postgresql://${encodeURIComponent(USER)}:${encodeURIComponent(
    PASSWORD,
  )}@${host}:5432/${DATABASE}`;
}

/**
 * The settings with the password as an enumerable field, as pg-connection-string
 * gives them.
 * @param {import('./databaseSettings').DatabaseSettings} settings
 * @returns {import('./databaseSettings').DatabaseSettings}
 */
function withPassword(settings) {
  return { ...settings, password: settings.password };
}

// The 5 database parameters of the Mapnik templates, with their placeholder
// values.
const PLACEHOLDERS = [
  '<Parameter name="user"><![CDATA[postgres]]></Parameter>',
  '<Parameter name="host"><![CDATA[172.17.0.2]]></Parameter>',
  '<Parameter name="port"><![CDATA[5432]]></Parameter>',
  '<Parameter name="password"><![CDATA[greenstand]]></Parameter>',
  '<Parameter name="dbname"><![CDATA[treetracker_dev]]></Parameter>',
];

describe('readDatabaseSettings', () => {
  // pg reads DB_URL with the pg-connection-string that it loads itself: the
  // settings are the same only when pg and databaseSettings.js load 1 copy.
  it('loads the same pg-connection-string as pg', () => {
    const fromPg = createRequire(require.resolve('pg')).resolve(
      'pg-connection-string',
    );
    const fromHere = createRequire(
      require.resolve('./databaseSettings'),
    ).resolve('pg-connection-string');
    expect(fromPg).toBe(fromHere);
  });

  it.each([
    'postgresql://tile:made-up@db.example.org:5432/treetracker',
    'postgres://tile:made-up@db.example.org:5432/treetracker',
    'postgresql://tile@db.example.org:5432/treetracker',
    'postgresql://tile:p%40ss%3Aw%2Fo%23rd@db.example.org:25060/treetracker?sslmode=require',
    'postgresql://tile:pa:ss@db.example.org:5432/treetracker',
    'postgresql://tile:made-up@[2001:db8::1]:5432/treetracker',
    // pg ignores a line break and a tab at the ends of the address, for
    // example the line break at the end of a value from a file.
    'postgresql://tile:made-up@db.example.org:5432/treetracker\n',
    '\tpostgresql://tile:made-up@db.example.org:5432/treetracker\r\n',
    addressOf('db.example.org'),
  ])('gives the settings that pg reads from %j', (address) => {
    expect(withPassword(readDatabaseSettings(address))).toEqual(parse(address));
  });

  it('reads the escaped user and password as pg does', () => {
    expect(readDatabaseSettings(addressOf('db.example.org'))).toMatchObject({
      user: USER,
      password: PASSWORD,
      database: DATABASE,
      host: 'db.example.org',
      port: '5432',
    });
  });

  it('keeps the password out of the enumerable fields, as pg does', () => {
    const settings = readDatabaseSettings(addressOf('db.example.org'));
    expect(settings.password).toBe(PASSWORD);
    expect(Object.keys(settings)).not.toContain('password');
    expect(util.inspect(settings)).not.toContain('a b');
    expect(JSON.stringify(settings)).not.toContain('a b');
  });

  it.each([undefined, ''])(
    'gives no settings when DB_URL is %p, so that pg and libpq use their defaults',
    (address) => {
      expect(readDatabaseSettings(address)).toEqual({});
    },
  );

  // Each address has 1 defect. pg reads the user, the password, the host and
  // the port only from the text before the first "/", "?", "#" or "\", so a
  // user or a password with such a character that is not escaped goes into
  // another setting; without a host, a port or a database name, pg reads a
  // part of the address as the database name, or takes the value from the
  // environment. The full list of the forms is in connectionLabel.test.js.
  it.each([
    [
      'a "/" in the password',
      'postgresql://tile:made/up@db.example.org:5432/treetracker',
    ],
    [
      'a "?" in the password',
      'postgresql://tile:made?up@db.example.org:5432/treetracker',
    ],
    [
      'a "#" in the password',
      'postgresql://tile:made#up@db.example.org:5432/treetracker',
    ],
    [
      'a "\\" in the password',
      'postgresql://tile:made\\up@db.example.org:5432/treetracker',
    ],
    [
      'an "@" in the password',
      'postgresql://tile:made@up@db.example.org:5432/treetracker',
    ],
    [
      'a space in the password',
      'postgresql://tile:made up@db.example.org:5432/treetracker',
    ],
    [
      'a "/" in the user',
      'postgresql://ti/le:made-up@db.example.org:5432/treetracker',
    ],
    [
      'an "@" in the database name',
      'postgresql://tile:made-up@db.example.org:5432/tree@tracker',
    ],
    [
      'an "@" in a parameter',
      'postgresql://tile:made-up@db.example.org:5432/treetracker?application_name=a@b',
    ],
    [
      'no ":" after the scheme',
      'postgresql//tile:made-up@db.example.org:5432/treetracker',
    ],
    [
      'one "/" after the scheme',
      'postgresql:/tile:made-up@db.example.org:5432/treetracker',
    ],
    ['another scheme', 'mysql://tile:made-up@db.example.org:5432/treetracker'],
    ['no host', 'postgresql://tile:made-up@:5432/treetracker'],
    ['no user', 'postgresql://db.example.org:5432/treetracker'],
    ['no port', 'postgresql://tile:made-up@db.example.org/treetracker'],
    [
      'a port above 65535',
      'postgresql://tile:made-up@db.example.org:70000/treetracker',
    ],
    [
      'a port that is not a number',
      'postgresql://tile:made-up@db.example.org:abc/treetracker',
    ],
    ['no database name', 'postgresql://tile:made-up@db.example.org:5432'],
    [
      'an escape in the database name',
      'postgresql://tile:made-up@db.example.org:5432/tree%20tracker',
    ],
    [
      'an escape that is not UTF-8',
      'postgresql://tile:made%C3up@db.example.org:5432/treetracker',
    ],
    [
      'a host parameter',
      'postgresql://tile:made-up@db.example.org:5432/treetracker?host=/var/run/postgresql',
    ],
    ['the path of a Unix socket', '/var/run/postgresql treetracker'],
    // pg reads a space at the end into the database name.
    [
      'a space at the end',
      'postgresql://tile:made-up@db.example.org:5432/treetracker ',
    ],
  ])('stops with a fixed text for %s', (_case, address) => {
    expect(() => readDatabaseSettings(address)).toThrow(
      new Error(
        'DB_URL is not of the form postgresql://user:password@host:port/database, with ' +
          'an optional "?" and parameters but no host parameter. Escape each special ' +
          'character of the user and the password, for example "/" as %2F and "@" as %40.',
      ),
    );
  });

  // pg decodes the user and the password, then splits them at the first ":".
  it.each([
    [
      'the user and the password',
      'postgresql://ti%3Ale:made-up@db.example.org:5432/treetracker',
      { user: 'ti', password: 'le:made-up' },
    ],
    [
      'the user only',
      'postgresql://tile%3A@db.example.org:5432/treetracker',
      { user: 'tile', password: '' },
    ],
  ])(
    'stops with a fixed text when pg reads another %s: an escaped ":" in the user',
    (_case, address, read) => {
      expect(parse(address)).toMatchObject(read);
      expect(() => readDatabaseSettings(address)).toThrow(
        new Error(
          'pg reads another user or password from DB_URL. The user cannot have a ":", ' +
            'also not as %3A.',
        ),
      );
    },
  );

  it('reads a user of 63 bytes, and stops with a fixed text for a user of 64 bytes', () => {
    // "é" is 2 bytes in UTF-8.
    const user63 = `${'a'.repeat(61)}é`;
    const user64 = `${'a'.repeat(62)}é`;
    expect(
      readDatabaseSettings(
        `postgresql://${encodeURIComponent(
          user63,
        )}:made-up@db.example.org:5432/treetracker`,
      ),
    ).toMatchObject({ user: user63 });
    expect(() =>
      readDatabaseSettings(
        `postgresql://${encodeURIComponent(
          user64,
        )}:made-up@db.example.org:5432/treetracker`,
      ),
    ).toThrow(
      new Error(
        'DB_URL has a user of more than 63 bytes. PostgreSQL cuts a user name ' +
          'to 63 bytes.',
      ),
    );
  });

  it.each(['%00', '%09', '%0A', '%1F', '%7F', '%C2%80', '%C2%9F'])(
    'stops with a fixed text when the user has the control character %s',
    (escape) => {
      expect(() =>
        readDatabaseSettings(
          `postgresql://ti${escape}le:made-up@db.example.org:5432/treetracker`,
        ),
      ).toThrow(
        new Error(
          'DB_URL has a control character in the user. The log cannot hide such a ' +
            'user in each form.',
        ),
      );
    },
  );

  it('reads a user with the characters next to the control characters', () => {
    const address =
      'postgresql://t%20i%7El%C2%A0e:made-up@db.example.org:5432/treetracker';
    expect(readDatabaseSettings(address)).toMatchObject({
      user: `t i~l${String.fromCharCode(0xa0)}e`,
    });
  });

  it('stops with a fixed text when the password has a NUL character', () => {
    expect(() =>
      readDatabaseSettings(
        'postgresql://tile:made%00up@db.example.org:5432/treetracker',
      ),
    ).toThrow(
      new Error(
        'DB_URL has a NUL character in the password. A database connection ' +
          'cannot take it.',
      ),
    );
  });

  it('reads a password with a tab and a line break', () => {
    expect(
      readDatabaseSettings(
        'postgresql://tile:made%09up%0A@db.example.org:5432/treetracker',
      ),
    ).toMatchObject({ password: 'made\tup\n' });
  });
});

describe('withDatabaseSettings', () => {
  it.each([
    ['xml', xml],
    ['xmlTree', xmlTree],
    ['xml2', xml2],
    ['xmlTree2', xmlTree2],
    ['xmlTree3', xmlTree3],
  ])('puts each setting into the template %s', (_name, template) => {
    const style = withDatabaseSettings(
      template,
      readDatabaseSettings(
        'postgresql://tile:made-up@db.example.org:25060/treetracker',
      ),
    );
    for (const placeholder of PLACEHOLDERS) {
      expect(style).not.toContain(placeholder);
    }
    expect(style).toContain(`<Parameter name="user">'tile'</Parameter>`);
    expect(style).toContain(
      `<Parameter name="host">'db.example.org'</Parameter>`,
    );
    expect(style).toContain(`<Parameter name="port">'25060'</Parameter>`);
    expect(style).toContain(`<Parameter name="password">'made-up'</Parameter>`);
    expect(style).toContain(
      `<Parameter name="dbname">'treetracker'</Parameter>`,
    );
  });

  it('quotes each value for libpq and escapes it for XML, with no replacement patterns', () => {
    const style = withDatabaseSettings(
      xmlTree,
      readDatabaseSettings(addressOf('db.example.org')),
    );
    expect(style).toContain(
      String.raw`<Parameter name="user">'t i\'l\\e'</Parameter>`,
    );
    expect(style).toContain(
      String.raw`<Parameter name="password">'a b\'c\\d&amp;&lt;&gt;]]&gt;$&amp;$1"#?/@:%` +
        'é' +
        `'</Parameter>`,
    );
    expect(style).toContain(
      `<Parameter name="dbname">'tree$1tracker'</Parameter>`,
    );
  });

  it('leaves out the password when the address has none', () => {
    const style = withDatabaseSettings(
      xmlTree,
      readDatabaseSettings('postgresql://tile@db.example.org:5432/treetracker'),
    );
    expect(style).toContain(`<Parameter name="user">'tile'</Parameter>`);
    expect(style).not.toContain(`<Parameter name="password">`);
  });

  it('leaves out each setting when DB_URL is not set', () => {
    const style = withDatabaseSettings(
      xmlTree,
      readDatabaseSettings(undefined),
    );
    for (const name of ['user', 'host', 'port', 'password', 'dbname']) {
      expect(style).not.toContain(`<Parameter name="${name}">`);
    }
  });

  it('stops when the style does not have each placeholder exactly 1 time', () => {
    const settings = readDatabaseSettings(
      'postgresql://tile:made-up@db.example.org:5432/treetracker',
    );
    const withoutHost = xmlTree.replace(PLACEHOLDERS[1], '');
    expect(() => withDatabaseSettings(withoutHost, settings)).toThrow(
      new Error(
        'The Mapnik style does not have the host parameter exactly 1 time.',
      ),
    );
    const twoPasswords = xmlTree.replace(
      PLACEHOLDERS[3],
      `${PLACEHOLDERS[3]}${PLACEHOLDERS[3]}`,
    );
    expect(() => withDatabaseSettings(twoPasswords, settings)).toThrow(
      new Error(
        'The Mapnik style does not have the password parameter exactly 1 time.',
      ),
    );
  });

  // Real Mapnik and libpq: Mapnik joins the parameters into the connection
  // string of libpq, and its error for a failed connection repeats that
  // string without the password. The host db.invalid has no address, so
  // libpq reads the whole string and then fails to find the host.
  it('gives Mapnik a connection string that libpq reads as the settings', async () => {
    const error = await mapnikError(
      withDatabaseSettings(
        xmlTree,
        readDatabaseSettings(addressOf('db.invalid')),
      ),
    );
    expect(error.message).toContain(
      'could not translate host name "db.invalid" to address',
    );
    expect(error.message).toContain(
      String.raw`Connection string: 'host='db.invalid' port='5432' dbname='tree$1tracker' user='t i\'l\\e' `,
    );
  });

  // The XML loader of Mapnik trims the whitespace at the ends of a text
  // only, and the quotes of libpq are the ends.
  it('gives Mapnik each space of a value as it is', async () => {
    const user = ' a  b ';
    const error = await mapnikError(
      withDatabaseSettings(
        xmlTree,
        readDatabaseSettings(
          `postgresql://${encodeURIComponent(
            user,
          )}@db.invalid:5432/treetracker`,
        ),
      ),
    );
    expect(error.message).toContain(
      'could not translate host name "db.invalid" to address',
    );
    expect(error.message).toContain(` user='${user}' `);
  });
});

/**
 * Loads a style in real Mapnik, which connects to the database of the style
 * at once, and gives the error of that connection.
 * @param {string} style
 * @returns {Promise<Error>}
 */
async function mapnikError(style) {
  mapnik.register_default_input_plugins();
  const map = new mapnik.Map(256, 256);
  try {
    return await new Promise((resolve, reject) => {
      map.fromString(
        style,
        { strict: true, base: __dirname },
        (/** @type {Error | null} */ e) => {
          if (e) resolve(e);
          else reject(new Error('the map loaded with no database'));
        },
      );
    });
  } finally {
    map.clear();
  }
}
