/*
 * The HTTP behaviour of the tile routes. Only the 2 system boundaries are
 * stubs: the native Mapnik module and the PostgreSQL pool.
 */
const request = require("supertest");

const SECRET = "secret detail from the database or Mapnik";

jest.mock(
  "../lib/mapnik",
  () => {
    class Map {
      registerFonts() {}
      fonts() {
        return [];
      }
      /**
       * @param {string} _xml
       * @param {object} _options
       * @param {(error: Error) => void} callback
       */
      fromString(_xml, _options, callback) {
        callback(new Error(SECRET));
      }
    }
    class Projection {
      /**
       * @param {number[]} bbox
       * @returns {number[]}
       */
      forward(bbox) {
        return bbox;
      }
    }
    return {
      Map,
      Projection,
      register_default_fonts() {},
      register_default_input_plugins() {},
      fonts: () => [],
      Logger: { DEBUG: 0, setSeverity() {}, getSeverity: () => 0 },
    };
  },
  { virtual: true },
);

jest.mock("pg", () => {
  const actual = jest.requireActual("pg");
  class Pool {
    async query() {
      return { rows: [] };
    }
  }
  return { ...actual, Pool };
});

const app = require("./app");

describe("tile routes", () => {
  const routes = [
    "/10/512/511.png",
    "/10/512/511.grid.json",
    "/new/10/512/511.png",
    "/new/10/512/511.grid.json",
  ];

  it.each(routes)("%s answers 500 with no error detail when the map fails", async (route) => {
    const response = await request(app).get(`${route}?icon=ptk-b`);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ message: "Internal Server Error" });
    expect(response.text).not.toContain(SECRET);
  });
});
