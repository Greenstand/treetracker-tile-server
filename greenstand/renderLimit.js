/*
 * The render limit: at most a fixed number of maps are built and rendered at
 * the same time in the server, for all tile routes together. A request that
 * finds no free place waits in a first-in-first-out queue, until the wait
 * limit, counted from the request start.
 */
const log = require("loglevel");

// The default of MAXIMUM_CONCURRENT_RENDERS.
const DEFAULT_MAXIMUM_CONCURRENT_RENDERS = 4;
// The default of MAXIMUM_RENDER_WAIT_MS.
const DEFAULT_MAXIMUM_RENDER_WAIT_MS = 20000;
// The longest time of a Node timer. Node fires a timer with a longer time at
// once.
const MAXIMUM_TIMER_MS = 2147483647;

// The outcomes in the info lines of a request that waited.
const GOT_A_PLACE = "got a place";
const CLIENT_CLOSED = "the client closed; no map";
const WAIT_LIMIT_ENDED = "the wait limit ended; refused";

/**
 * Reads a setting that is a whole number of 1 or more, and at most the
 * maximum. An empty or missing setting gives the default. Any other value
 * stops the server at startup.
 * @param {string} name the name of the setting, for the error message
 * @param {string | undefined} value
 * @param {number} defaultValue
 * @param {number} maximum a number, or Infinity for no maximum
 * @returns {number}
 */
function readWholeNumber(name, value, defaultValue, maximum) {
  if (value === undefined || value === "") return defaultValue;
  const number = Number(value);
  if (!/^[1-9][0-9]*$/.test(value) || number > maximum) {
    const range = maximum === Infinity ? "of 1 or more" : `from 1 to ${maximum}`;
    throw new Error(
      `${name} is not valid: ${JSON.stringify(value)}. Use a whole number ${range}, ` +
        `or leave it empty for the default ${defaultValue}.`,
    );
  }
  return number;
}

/** The client of a request closed before the map work of the request started. */
class ClientClosedError extends Error {
  constructor() {
    super("The client closed before the map work started.");
    this.name = "ClientClosedError";
  }
}

/** The wait limit of a request ended before the request got a place. */
class RenderWaitLimitError extends Error {
  constructor() {
    super("The wait limit ended before the map work started.");
    this.name = "RenderWaitLimitError";
  }
}

/**
 * Tells if the client of a request closed its connection.
 * @param {import("http").ServerResponse} res
 * @returns {boolean}
 */
function clientClosed(res) {
  return res.socket !== null && res.socket.destroyed;
}

/**
 * Makes the render limit of the server from its settings. A setting that is
 * not valid stops the server at startup.
 * @param {Record<string, string | undefined>} environment the process environment
 * @returns {{ run: <T>(res: import("http").ServerResponse, startedAt: number,
 *   work: () => Promise<T>) => Promise<T> }}
 */
function createRenderLimit(environment) {
  const maximumRenders = readWholeNumber(
    "MAXIMUM_CONCURRENT_RENDERS",
    environment.MAXIMUM_CONCURRENT_RENDERS,
    DEFAULT_MAXIMUM_CONCURRENT_RENDERS,
    Infinity,
  );
  const maximumWaitMs = readWholeNumber(
    "MAXIMUM_RENDER_WAIT_MS",
    environment.MAXIMUM_RENDER_WAIT_MS,
    DEFAULT_MAXIMUM_RENDER_WAIT_MS,
    MAXIMUM_TIMER_MS,
  );
  // The places that requests hold now: each place is the build and the render
  // of one map.
  let placesTaken = 0;
  /**
   * The requests that wait for a place, the oldest first. start gives the
   * place to the request; it returns false when the client closed.
   * @type {Array<{ start: () => boolean }>}
   */
  const waiting = [];

  /**
   * Writes the info line of a request that waited.
   * @param {string} outcome
   * @param {number} startedAt
   * @param {number} queuedAt
   */
  function logWait(outcome, startedAt, queuedAt) {
    const now = Date.now();
    log.info(
      "render limit: %s after %d ms in the queue (%d ms since the request start); %d requests wait",
      outcome,
      now - queuedAt,
      now - startedAt,
      waiting.length,
    );
  }

  /**
   * Gives the request a place now or when a place is free.
   * @param {import("http").ServerResponse} res
   * @param {number} startedAt
   * @returns {Promise<void>}
   */
  function takePlace(res, startedAt) {
    if (clientClosed(res)) {
      log.info("render limit: the client closed before the map work; no map");
      return Promise.reject(new ClientClosedError());
    }
    if (placesTaken < maximumRenders) {
      placesTaken += 1;
      return Promise.resolve();
    }
    const queuedAt = Date.now();
    const waitLeft = maximumWaitMs - (queuedAt - startedAt);
    if (waitLeft <= 0) {
      logWait(WAIT_LIMIT_ENDED, startedAt, queuedAt);
      return Promise.reject(new RenderWaitLimitError());
    }
    return new Promise((resolve, reject) => {
      const entry = { start };
      const timer = setTimeout(endWait, waitLeft);
      /**
       * Takes the request out of the queue.
       * @returns {boolean} false when the request was not in the queue
       */
      function leaveQueue() {
        const index = waiting.indexOf(entry);
        if (index === -1) return false;
        waiting.splice(index, 1);
        clearTimeout(timer);
        res.removeListener("close", leave);
        return true;
      }
      function endWait() {
        if (!leaveQueue()) return;
        logWait(WAIT_LIMIT_ENDED, startedAt, queuedAt);
        reject(new RenderWaitLimitError());
      }
      function start() {
        clearTimeout(timer);
        res.removeListener("close", leave);
        // A race: the client closed, but its close event did not run yet.
        /* istanbul ignore if */
        if (clientClosed(res)) {
          logWait(CLIENT_CLOSED, startedAt, queuedAt);
          reject(new ClientClosedError());
          return false;
        }
        logWait(GOT_A_PLACE, startedAt, queuedAt);
        resolve();
        return true;
      }
      function leave() {
        if (!leaveQueue()) return;
        logWait(CLIENT_CLOSED, startedAt, queuedAt);
        reject(new ClientClosedError());
      }
      res.once("close", leave);
      waiting.push(entry);
    });
  }

  function freePlace() {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      if (next.start()) return;
    }
    placesTaken -= 1;
  }

  /**
   * Runs the map work of a request when the request has a place, and frees
   * the place when the work ends, also on an error. A client close never
   * frees the place of work that runs: Mapnik cannot stop a parse or a render.
   * A request whose client closes before it has a place builds no map: run
   * then rejects with ClientClosedError. A request that has no place when its
   * wait limit ends builds no map: run then rejects with RenderWaitLimitError.
   * A request that finds a free place never waits, so it is never refused.
   * @template T
   * @param {import("http").ServerResponse} res
   * @param {number} startedAt the start time of the request
   * @param {() => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function run(res, startedAt, work) {
    await takePlace(res, startedAt);
    try {
      return await work();
    } finally {
      freePlace();
    }
  }

  return { run };
}

module.exports = {
  createRenderLimit,
  ClientClosedError,
  RenderWaitLimitError,
  readWholeNumber,
};
