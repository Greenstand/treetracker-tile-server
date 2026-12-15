const { parse } = require('pg-connection-string');
const { connectionLabel, plainAddress } = require('./connectionLabel');
const { Client } = require('pg');

describe('plainAddress', () => {
  it('gives the decoded user and password, the host in lower case, the port and the database', () => {
    expect(
      plainAddress(
        'postgresql://t%20i:p%40ss:w@DB.Example.org:05432/treetracker?sslmode=require',
      ),
    ).toEqual({
      user: 't i',
      password: 'p@ss:w',
      host: 'db.example.org',
      port: 5432,
      database: 'treetracker',
    });
  });

  it('gives an empty password when the address has none', () => {
    expect(
      plainAddress('postgresql://tile@db.example.org:5432/treetracker'),
    ).toMatchObject({ user: 'tile', password: '' });
  });

  it.each([
    undefined,
    '',
    'postgresql://tile:made/up@db.example.org:5432/treetracker',
    'postgresql://tile:made-up@db.example.org:70000/treetracker',
  ])('gives null for %p', (address) => {
    expect(plainAddress(address)).toBeNull();
  });

  const PLAIN = 'postgresql://tile:made-up@db.example.org:5432/treetracker';

  it.each([
    ['a line break at the end', `${PLAIN}\n`],
    ['a carriage return and a line break at the end', `${PLAIN}\r\n`],
    ['a tab at the start', `\t${PLAIN}`],
    ['a form feed at the end', `${PLAIN}\f`],
    ['U+00A0 at the end', `${PLAIN}${String.fromCharCode(0xa0)}`],
    ['U+FEFF at the start', `${String.fromCharCode(0xfeff)}${PLAIN}`],
  ])('ignores %s, as pg does', (_case, address) => {
    expect(parse(address)).toEqual(parse(PLAIN));
    expect(plainAddress(address)).toEqual(plainAddress(PLAIN));
    expect(connectionLabel(address)).toBe('db.example.org:5432/treetracker');
  });

  it.each([
    ['a space at the end', `${PLAIN} `],
    ['a space at the start', ` ${PLAIN}`],
    ['a vertical tab at the end', `${PLAIN}\v`],
  ])(
    'gives null for %s, which pg reads as a part of the address',
    (_case, address) => {
      expect(parse(address)).not.toEqual(parse(PLAIN));
      expect(plainAddress(address)).toBeNull();
    },
  );
});

const USER = 'not-a-real-user';
const PASSWORD = 'not-a-real-password';
const NOT_SHOWN = '(DB_URL not shown)';
// A host name of 253 characters, the longest that the label shows.
const HOST_253 = `${'a'.repeat(63)}.`.repeat(3) + 'a'.repeat(61);

// pg takes PGHOST, PGPORT and PGDATABASE when an address does not give the
// host, the port or the database. These values show such a fallback.
const PG_ENV = {
  PGHOST: 'host-from-the-environment',
  PGPORT: '1111',
  PGDATABASE: 'database-from-the-environment',
};

/**
 * The host, the port and the database that pg uses for an address, in the
 * form of the label. A new client reads the address but does not connect.
 * @param {string} address
 * @returns {string}
 */
function pgLabel(address) {
  const { host, port, database } = new Client({ connectionString: address });
  const shownHost = host && host.includes(':') ? `[${host}]` : host;
  return `${shownHost}:${port}/${database}`;
}

describe('connectionLabel', () => {
  const savedEnv = process.env;

  beforeAll(() => {
    process.env = { ...savedEnv, ...PG_ENV };
  });

  afterAll(() => {
    process.env = savedEnv;
  });

  it.each([
    [
      'postgresql://',
      `postgresql://${USER}:${PASSWORD}@db.example.org:25060/treetracker`,
      'db.example.org:25060/treetracker',
    ],
    [
      'postgres://',
      `postgres://${USER}:${PASSWORD}@db.example.org:25060/treetracker`,
      'db.example.org:25060/treetracker',
    ],
    [
      'parameters',
      `postgresql://${USER}:${PASSWORD}@db.example.org:25060/treetracker?sslmode=require&application_name=tiles`,
      'db.example.org:25060/treetracker',
    ],
    [
      'a host in capital letters and a port with a leading 0',
      `postgresql://${USER}:${PASSWORD}@DB.Example.ORG:05432/treetracker`,
      'db.example.org:5432/treetracker',
    ],
    [
      'a user and no password',
      `postgresql://${USER}@db.example.org:5432/treetracker`,
      'db.example.org:5432/treetracker',
    ],
    [
      'an IPv6 host',
      `postgresql://${USER}:${PASSWORD}@[2001:db8::1]:5432/treetracker`,
      '[2001:db8::1]:5432/treetracker',
    ],
    [
      'a host name of 253 characters',
      `postgresql://${USER}:${PASSWORD}@${HOST_253}:5432/treetracker`,
      `${HOST_253}:5432/treetracker`,
    ],
    [
      'escaped characters in the password',
      `postgresql://${USER}:${PASSWORD}%40%2F%3F%23%25%5C%20@db.example.org:5432/treetracker`,
      'db.example.org:5432/treetracker',
    ],
    [
      'a ":" in the password',
      `postgresql://${USER}:${PASSWORD}:x@db.example.org:5432/treetracker`,
      'db.example.org:5432/treetracker',
    ],
    [
      'a password in the parameters',
      `postgresql://${USER}@db.example.org:5432/treetracker?password=${PASSWORD}`,
      'db.example.org:5432/treetracker',
    ],
  ])(
    'gives the host, the port and the database that pg takes from an address with %s',
    (_case, address, label) => {
      expect(connectionLabel(address)).toBe(label);
      expect(pgLabel(address)).toBe(label);
    },
  );

  // The label shows only the plain form, so it refuses each of these
  // characters. For example, with "/", "?", "#" or "\" in the password, pg
  // takes a part of the user or the password as the host or the database,
  // and with a space and an IPv6 host, pg takes the host as a part of the
  // database. Each address has only this one defect.
  it.each([
    [
      '"/"',
      `postgresql://${USER}:ab/${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      '"/" after digits',
      `postgresql://${USER}:12/${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      '"?"',
      `postgresql://${USER}:12?${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      '"#"',
      `postgresql://${USER}:ab#${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    ['"@"', `postgresql://${USER}:ab@cd@db.example.org:5432/treetracker`],
    [
      '"\\"',
      `postgresql://${USER}:not-a\\real@db.example.org:5432/treetracker`,
    ],
    [
      'a space',
      `postgresql://${USER}:not-a real@db.example.org:5432/treetracker`,
    ],
    [
      'a tab',
      `postgresql://${USER}:not-a\treal@db.example.org:5432/treetracker`,
    ],
    [
      'a "%" with no 2 hex digits',
      `postgresql://${USER}:50%off@[2001:db8::1]:5432/treetracker`,
    ],
    [
      'a letter that is not ASCII',
      `postgresql://${USER}:not-a-réal@db.example.org:5432/treetracker`,
    ],
  ])(
    'gives a fixed text for a password with %s that is not escaped',
    (_case, address) => {
      expect(connectionLabel(address)).toBe(NOT_SHOWN);
    },
  );

  it.each([
    [
      '"/"',
      `postgresql://not-a/real-user:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      '"?"',
      `postgresql://not-a?real-user:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      '"#"',
      `postgresql://not-a#real-user:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      '"@"',
      `postgresql://not-a@real-user:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      '"\\"',
      `postgresql://not-a\\real-user:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      'a space',
      `postgresql://not-a real-user:${PASSWORD}@[2001:db8::1]:5432/treetracker`,
    ],
    [
      'a "%" with no 2 hex digits',
      `postgresql://not-a%real-user:${PASSWORD}@[2001:db8::1]:5432/treetracker`,
    ],
  ])(
    'gives a fixed text for a user with %s that is not escaped',
    (_case, address) => {
      expect(connectionLabel(address)).toBe(NOT_SHOWN);
    },
  );

  it.each([
    ['no address', undefined],
    ['an empty address', ''],
    ['a value that is not an address', `${USER}:${PASSWORD}`],
    [
      'another scheme (pg reads "socket://" as a Unix socket)',
      `socket://${USER}:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      'a scheme in capital letters',
      `POSTGRESQL://${USER}:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      'no user (a parser takes the user as the host)',
      'postgresql://tileuser:12345/treetracker',
    ],
    ['no host', 'postgresql:///treetracker'],
    [
      'an empty host (pg uses PGHOST or localhost)',
      `postgresql://${USER}:${PASSWORD}@:5432/treetracker`,
    ],
    [
      'a host name of more than 253 characters',
      `postgresql://${USER}:${PASSWORD}@${HOST_253}a:5432/treetracker`,
    ],
    [
      'no port (pg takes the port from the environment)',
      `postgresql://${USER}:${PASSWORD}@db.example.org/treetracker`,
    ],
    [
      'no database (pg takes PGDATABASE or the user name)',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432`,
    ],
    [
      'a port of 0',
      `postgresql://${USER}:${PASSWORD}@db.example.org:0/treetracker`,
    ],
    [
      'a port above 65535',
      `postgresql://${USER}:${PASSWORD}@db.example.org:65536/treetracker`,
    ],
    [
      'an escape in the password that is not UTF-8 (pg cannot read it)',
      `postgresql://${USER}:${PASSWORD}%FF@db.example.org:5432/treetracker`,
    ],
    [
      'an escape in the user that is not UTF-8 (pg cannot read it)',
      `postgresql://${USER}%C3:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      'a host of another form',
      `postgresql://${USER}:${PASSWORD}@db%20example.org:5432/treetracker`,
    ],
    [
      'a "~" in the host name (pg ends the host there)',
      `postgresql://${USER}:${PASSWORD}@db~1.example.org:5432/treetracker`,
    ],
    [
      'an IPv6 host with a zone (pg reads another host)',
      `postgresql://${USER}:${PASSWORD}@[fe80::1%25eth0]:5432/treetracker`,
    ],
    [
      'brackets with no IPv6 address (pg removes the brackets)',
      `postgresql://${USER}:${PASSWORD}@[cafe]:5432/treetracker`,
    ],
    [
      'an IPv4 address in brackets (pg removes the brackets)',
      `postgresql://${USER}:${PASSWORD}@[1.2.3.4]:5432/treetracker`,
    ],
    [
      'a host name with a bad punycode label (pg reads another host)',
      `postgresql://${USER}:${PASSWORD}@xn--a.example.org:5432/treetracker`,
    ],
    [
      'a space before the address',
      ` postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      'a path of more than one part',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432/x/../treetracker`,
    ],
    [
      'a path of dots',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432/..`,
    ],
    [
      'an escape in the database name (pg decodes it)',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432/tree%41`,
    ],
    [
      'a space in the database name (pg reads another host)',
      `postgresql://${USER}:${PASSWORD}@[2001:db8::1]:5432/tree tracker`,
    ],
    [
      'a "%" with no 2 hex digits in a parameter',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker?application_name=50%off`,
    ],
    [
      'an "@" in a parameter',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker?x=@`,
    ],
    [
      'a fragment',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker#x`,
    ],
    [
      'a host parameter, which pg takes in place of the host',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker?host=other.example.org`,
    ],
    [
      'an escaped key of a host parameter (pg decodes the key)',
      `postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker?ho%73t=other.example.org`,
    ],
  ])('gives a fixed text for an address with %s', (_case, address) => {
    expect(connectionLabel(address)).toBe(NOT_SHOWN);
  });

  // Each character in each part of an address: the label is the fixed text,
  // or it is exactly what pg uses and has no part of the user or the password.
  // Each part of a user or a password in these addresses (the text before or
  // after the character) has one of these texts; no host, port, database or
  // parameter has one of them.
  const SECRET_PARTS = ['not-a', '12', 'real'];
  const CHARACTERS = [
    // the space and the printable ASCII characters
    ...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)),
    '\t',
    '\n',
    '\r',
    String.fromCharCode(0xa0),
    String.fromCharCode(0xfeff),
    'é',
  ];
  const IPV6 = '[2001:db8::1]';

  /**
   * What pg uses for an address, or a fixed text when pg cannot read it.
   * @param {string} address
   * @returns {string}
   */
  function pgUses(address) {
    try {
      return pgLabel(address);
    } catch {
      return 'an error of pg';
    }
  }

  /** @type {Array<[string, (c: string) => string]>} */
  const PLACES = [
    [
      'the scheme',
      (c) =>
        `postgres${c}ql://${USER}:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      'the user',
      (c) =>
        `postgresql://not-a${c}real-user:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      'the user, with an IPv6 host',
      (c) =>
        `postgresql://not-a${c}real-user:${PASSWORD}@${IPV6}:5432/treetracker`,
    ],
    [
      'the password',
      (c) =>
        `postgresql://${USER}:not-a${c}real-password@db.example.org:5432/treetracker`,
    ],
    [
      'the password, with an IPv6 host',
      (c) =>
        `postgresql://${USER}:not-a${c}real-password@${IPV6}:5432/treetracker`,
    ],
    [
      'the password, after digits',
      (c) => `postgresql://${USER}:12${c}real@db.example.org:5432/treetracker`,
    ],
    [
      'the host name',
      (c) =>
        `postgresql://${USER}:${PASSWORD}@db.exam${c}le.org:5432/treetracker`,
    ],
    [
      'the IPv6 host',
      (c) =>
        `postgresql://${USER}:${PASSWORD}@[2001:db8::${c}1]:5432/treetracker`,
    ],
    [
      'the port',
      (c) =>
        `postgresql://${USER}:${PASSWORD}@db.example.org:54${c}32/treetracker`,
    ],
    [
      'the database name',
      (c) =>
        `postgresql://${USER}:${PASSWORD}@db.example.org:5432/tree${c}tracker`,
    ],
    [
      'the database name, with an IPv6 host',
      (c) => `postgresql://${USER}:${PASSWORD}@${IPV6}:5432/tree${c}tracker`,
    ],
    [
      'the parameters',
      (c) =>
        `postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker?application_name=a${c}b`,
    ],
    [
      'the parameters, with an IPv6 host',
      (c) =>
        `postgresql://${USER}:${PASSWORD}@${IPV6}:5432/treetracker?application_name=a${c}b`,
    ],
    [
      'the start',
      (c) =>
        `${c}postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker`,
    ],
    [
      'the end',
      (c) =>
        `postgresql://${USER}:${PASSWORD}@db.example.org:5432/treetracker${c}`,
    ],
  ];

  it.each(PLACES)(
    'gives the fixed text or what pg uses, for each character in %s',
    (_place, addressWith) => {
      const wrong = CHARACTERS.map(addressWith).filter((address) => {
        const label = connectionLabel(address);
        return (
          label !== NOT_SHOWN &&
          (label !== pgUses(address) ||
            SECRET_PARTS.some((part) => label.includes(part)))
        );
      });
      expect(wrong).toEqual([]);
    },
  );
});
