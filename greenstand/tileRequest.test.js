const { checkTileQuery, checkTileCoordinates, checkTileRequest, TileRequestError } = require("./tileRequest");

describe("tileRequest", () => {

  describe("checkTileQuery", () => {

    it("keeps the values that the tile server uses", () => {
      const query = {
        userid: "12",
        wallet: "greenstand.org@test-1",
        timeline: "2018-02-01_2022-02-19",
        map_name: "freetown",
        icon: "ptk-b",
      };
      expect(checkTileQuery(query)).toEqual(query);
    });

    it("drops the keys that the tile server sets itself or does not use", () => {
      expect(checkTileQuery({ zoomLevel: "3", bounds: "1,2,3,4", newIcons: "1", other: "x" })).toEqual({});
    });

    it("refuses a value of the wrong form", () => {
      const bad = [
        { userid: "12a" },
        { userid: "" },
        { wallet: "" },
        { wallet: "a!b" },
        { wallet: "a]b" },
        { wallet: "a\u0001b" },
        { wallet: "x".repeat(255) },
        { timeline: "2018-02-01" },
        { timeline: "2018-02-01_2022-02-19x" },
        { map_name: "a]b" },
        { icon: "a b" },
        { userid: ["1", "2"] },
      ];
      for (const query of bad) {
        expect(() => checkTileQuery(query)).toThrow(TileRequestError);
      }
    });

    it("keeps a userid only in the range of the integer column planter_id", () => {
      expect(checkTileQuery({ userid: "0" })).toEqual({ userid: "0" });
      expect(checkTileQuery({ userid: "2147483647" })).toEqual({ userid: "2147483647" });
      for (const userid of ["2147483648", "99999999999", "999999999999999999"]) {
        expect(() => checkTileQuery({ userid })).toThrow(TileRequestError);
      }
    });

    it("keeps a timeline only with 2 real calendar dates", () => {
      for (const timeline of ["2020-02-29_2024-02-29", "0001-01-01_9999-12-31"]) {
        expect(checkTileQuery({ timeline })).toEqual({ timeline });
      }
      const impossible = [
        "2020-13-01_2021-01-01",
        "2020-00-10_2021-01-01",
        "2020-01-32_2021-01-01",
        "2020-02-30_2021-01-01",
        "2020-01-01_2021-02-29",
        "0000-01-01_2021-01-01",
      ];
      for (const timeline of impossible) {
        expect(() => checkTileQuery({ timeline })).toThrow(TileRequestError);
      }
    });

    it("names the key in the error", () => {
      expect(() => checkTileQuery({ wallet: "a!b" })).toThrow("wallet");
    });

    it("keeps a name with spaces and punctuation", () => {
      const query = { wallet: "Children's Fund (Freetown)", map_name: "Sierra Leone 2" };
      expect(checkTileQuery(query)).toEqual(query);
    });
  });

  describe("checkTileCoordinates", () => {

    it("returns the coordinates as integers", () => {
      expect(checkTileCoordinates({ z: "10", x: "500", y: "300" })).toEqual({ z: 10, x: 500, y: 300 });
      expect(checkTileCoordinates({ z: "1", x: "1", y: "1" })).toEqual({ z: 1, x: 1, y: 1 });
      expect(checkTileCoordinates({ z: "22", x: "4194303", y: "0" })).toEqual({ z: 22, x: 4194303, y: 0 });
    });

    it("refuses coordinates that are not on the tile grid, and zoom 0", () => {
      const bad = [
        { z: "0", x: "0", y: "0" },
        { z: "23", x: "0", y: "0" },
        { z: "10", x: "-1", y: "0" },
        { z: "10", x: "1024", y: "0" },
        { z: "10", x: "0", y: "1.5" },
        { z: "a", x: "0", y: "0" },
      ];
      for (const coordinates of bad) {
        expect(() => checkTileCoordinates(coordinates)).toThrow(TileRequestError);
      }
    });
  });

  describe("checkTileRequest", () => {

    /** @typedef {Parameters<typeof checkTileRequest>[0]} TileRequest */
    /**
     * @typedef {{
     *   statusCode: number,
     *   body: unknown,
     *   status(code: number): FakeResponse,
     *   json(body: unknown): FakeResponse,
     * }} FakeResponse
     */

    /** @returns {FakeResponse} */
    function response() {
      /** @type {FakeResponse} */
      const res = {
        statusCode: 200,
        body: undefined,
        status(code) { res.statusCode = code; return res; },
        json(body) { res.body = body; return res; },
      };
      return res;
    }

    it("puts the checked request into req.tile", () => {
      /** @type {TileRequest} */
      const req = { params: { z: "16", x: "1", y: "2" }, query: { map_name: "freetown", other: "x" } };
      const next = jest.fn();
      checkTileRequest(req, response(), next);
      expect(next).toHaveBeenCalled();
      expect(req.tile).toEqual({ z: 16, x: 1, y: 2, params: { map_name: "freetown" } });
    });

    it("answers 400 for a value of the wrong form", () => {
      /** @type {TileRequest} */
      const req = { params: { z: "16", x: "1", y: "2" }, query: { userid: "1a" } };
      const res = response();
      const next = jest.fn();
      checkTileRequest(req, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ message: "bad value for userid" });
    });

    it("passes on an error that is not about the request", () => {
      // A request with no params, on purpose: the check must not hide this error.
      const req = /** @type {TileRequest} */ (/** @type {unknown} */ ({ params: undefined, query: {} }));
      expect(() => checkTileRequest(req, response(), jest.fn())).toThrow(TypeError);
    });
  });
});
