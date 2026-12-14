const { redactor, installLogRedaction } = require('./logRedaction');
const { readDatabaseSettings } = require('./databaseSettings');

// With a quote, so that the form of each value that libpq takes differs from
// the value; and the password with an "&", so that its form in the Mapnik
// style differs from its form in libpq.
const USER = "not-a-real'user";
const PASSWORD = "not-a-real'pass&word";
const ADDRESS = `postgresql://${encodeURIComponent(USER)}:${encodeURIComponent(
  PASSWORD,
)}@db.example.org:25060/treetracker`;

describe('redactor', () => {
  const redact = redactor(readDatabaseSettings(ADDRESS), ADDRESS);

  it.each([
    [
      'the whole address',
      `cannot connect to ${ADDRESS} now`,
      'cannot connect to *** now',
    ],
    ['the password', `the password is ${PASSWORD}.`, 'the password is ***.'],
    [
      'the password in the form that libpq takes',
      String.raw`password='not-a-real\'pass&word'`,
      'password=***',
    ],
    [
      'the password in the form of the Mapnik style',
      String.raw`<Parameter name="password">'not-a-real\'pass&amp;word'</Parameter>`,
      '<Parameter name="password">***</Parameter>',
    ],
    ['each copy of the password', `${PASSWORD} and ${PASSWORD}`, '*** and ***'],
    [
      'the user of a failed password login',
      `password authentication failed for user "${USER}"`,
      'password authentication failed for user "***"',
    ],
    [
      'the user of a login with no pg_hba.conf entry',
      `no pg_hba.conf entry for host "10.0.0.1", user "${USER}", database "treetracker", SSL off`,
      'no pg_hba.conf entry for host "10.0.0.1", user "***", database "treetracker", SSL off',
    ],
    [
      'a role that does not exist',
      `role "${USER}" does not exist`,
      'role "***" does not exist',
    ],
    [
      'the user of a failed login of pgpool',
      `pool_passwd file does not contain an entry for "${USER}"`,
      'pool_passwd file does not contain an entry for "***"',
    ],
    [
      'the user in the connection string of Mapnik',
      String.raw`Connection string: 'host='db.example.org' port='25060' dbname='treetracker' user='not-a-real\'user' connect_timeout=180'`,
      "Connection string: 'host='db.example.org' port='25060' dbname='treetracker' user=*** connect_timeout=180'",
    ],
  ])('hides %s', (_case, text, hidden) => {
    expect(redact(text)).toBe(hidden);
  });

  it.each([
    // The password is the start of the quoted user: the quoted user holds it.
    ['tile-reader', '"tile', 'for user "tile-reader"', 'for user "***"'],
    // The quoted user holds the password.
    ['tile-reader', 'reader', 'for user "tile-reader"', 'for user "***"'],
    // The password ends with the end of the quoted user.
    ['tile-reader', 'reader"', 'for user "tile-reader"', 'for user "***"'],
    // The password starts in the quoted user and goes on after it.
    [
      'ab',
      'b" or',
      'username "ab" or password does not exist',
      'username *** password does not exist',
    ],
    // The password starts before the quoted user and goes on in it.
    ['tile-reader', 'r "tile', 'for user "tile-reader"', 'for use***'],
    // The password overlaps itself.
    ['tile', 'aa', 'a key aaa here', 'a key *** here'],
  ])(
    'hides each overlap of the user %p and the password %p as 1 text',
    (user, password, text, hidden) => {
      const address = `postgresql://${user}:${encodeURIComponent(
        password,
      )}@db.example.org:5432/treetracker`;
      const redactBoth = redactor(readDatabaseSettings(address), address);
      expect(redactBoth(text)).toBe(hidden);
    },
  );

  it('hides the address also without the line break at its end', () => {
    const address = `${ADDRESS}\n`;
    const redactEnd = redactor(readDatabaseSettings(address), address);
    expect(redactEnd(`cannot connect to ${ADDRESS} now`)).toBe(
      'cannot connect to *** now',
    );
  });

  it('keeps the host, the port, the database name and other text', () => {
    const text = `pool settings:db:db.example.org:25060/treetracker; the role of ${USER}s`;
    expect(redact(text)).toBe(text);
  });

  it.each([undefined, ''])('hides nothing when DB_URL is %p', (address) => {
    const text = `password authentication failed for user "${USER}"`;
    expect(redactor(readDatabaseSettings(address), address)(text)).toBe(text);
  });
});

describe('installLogRedaction', () => {
  /** @type {jest.SpyInstance[]} */
  let spies = [];

  beforeEach(() => {
    spies = ['log', 'info', 'warn', 'error', 'debug', 'trace'].map((method) =>
      // @ts-ignore: each name is a method of the console
      jest.spyOn(console, method).mockImplementation(() => {}),
    );
  });

  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
  });

  /**
   * The arguments of each console call.
   * @returns {unknown[][]}
   */
  function consoleCalls() {
    return spies.flatMap((spy) => spy.mock.calls);
  }

  /**
   * A new copy of loglevel at the level trace, with the redaction.
   * @param {string} [address] the database address (DB_URL)
   * @returns {import('loglevel').Logger}
   */
  function newLog(address = ADDRESS) {
    /** @type {import('loglevel').Logger | undefined} */
    let log;
    jest.isolateModules(() => {
      log = require('loglevel');
    });
    if (!log) throw new Error('loglevel did not load');
    log.setLevel('trace', false);
    installLogRedaction(log, redactor(readDatabaseSettings(address), address));
    return log;
  }

  // pg gives the detail of a failed login of pgpool as a field of its error,
  // and util.inspect writes such a field with each "\" escaped, and also each
  // "'" when the text has "'", '"' and "`".
  it.each([
    ['a "\\"', 'zq7\\user'],
    ['a "\\" and a "\'"', "zq7'us\\er"],
    ['a "\\", a "\'" and a "`"', "zq7'us\\er`x"],
  ])('hides a user with %s in a field of an error', (_case, user) => {
    const log = newLog(
      `postgresql://${encodeURIComponent(
        user,
      )}:made-up@db.example.org:5432/treetracker`,
    );
    const error = Object.assign(new Error('authentication failed'), {
      detail: `username "${user}" or password does not exist in backend`,
    });
    log.error('got error in handler:', error);
    const calls = consoleCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toContain(
      'username "***" or password does not exist in backend',
    );
    expect(calls[0][0]).not.toContain('zq7');
  });

  it('hides the password and the user in the line of each log method', () => {
    const log = newLog();
    const error = new Error(
      `password authentication failed for user "${USER}"`,
    );
    log.trace('trace', PASSWORD);
    log.debug('debug', PASSWORD);
    log.info('info', PASSWORD);
    log.warn('warn', PASSWORD);
    log.error('got error in handler:', error);
    const calls = consoleCalls();
    expect(calls).toHaveLength(5);
    for (const args of calls) {
      expect(args).toHaveLength(1);
      expect(args[0]).not.toContain(PASSWORD);
      expect(args[0]).not.toContain(USER);
    }
    expect(calls).toContainEqual([
      expect.stringMatching(
        /^got error in handler: Error: password authentication failed for user "\*\*\*"\n {4}at /,
      ),
    ]);
  });

  it('writes the line that the console writes for the same arguments', () => {
    const log = newLog();
    log.warn('get from db:%d, took time:%d', 3, 12);
    log.info(
      'pool settings:db:%s; pool size: %d',
      'db.example.org:25060/treetracker',
      20,
    );
    log.info('rows:', [{ id: 1 }], 'end');
    // consoleCalls gives the calls of each console method together.
    expect(consoleCalls()).toHaveLength(3);
    expect(consoleCalls()).toEqual(
      expect.arrayContaining([
        ['get from db:3, took time:12'],
        ['pool settings:db:db.example.org:25060/treetracker; pool size: 20'],
        ['rows: [ { id: 1 } ] end'],
      ]),
    );
  });

  it('keeps the log level', () => {
    const log = newLog();
    log.setLevel('warn', false);
    log.info('info', PASSWORD);
    log.warn('warn', PASSWORD);
    expect(consoleCalls()).toEqual([['warn ***']]);
  });
});
