const { literal, integer, envelope } = require("./sqlValues");

describe("sqlValues", () => {

  describe("literal", () => {

    it("quotes a plain value", () => {
      expect(literal("freetown")).toBe("'freetown'");
    });

    it("doubles a single quote", () => {
      expect(literal("Children's Fund")).toBe("'Children''s Fund'");
    });

    it("writes a value with a backslash as an E'' string", () => {
      expect(literal("a\\b")).toBe(" E'a\\\\b'");
    });

    it("refuses a value that is not a string", () => {
      expect(() => literal(undefined)).toThrow(/string/);
      expect(() => literal(12)).toThrow(/string/);
    });
  });

  describe("integer", () => {

    it("keeps the text of a non-negative integer", () => {
      expect(integer("12")).toBe("12");
      expect(integer(12)).toBe("12");
    });

    it("refuses a value that is not a non-negative integer", () => {
      for (const value of ["12a", "", "1.5", "-1", " 1", null, undefined]) {
        expect(() => integer(value)).toThrow(/integer/);
      }
    });
  });

  describe("envelope", () => {

    it("keeps four finite numbers", () => {
      expect(envelope("-13.5,8.25,-13.25,8.5")).toBe("-13.5,8.25,-13.25,8.5");
    });

    it("refuses anything else", () => {
      for (const value of ["1,2,3", "1,2,3,4,5", "1,2,3,x", "1,2,3,Infinity", "", undefined]) {
        expect(() => envelope(value)).toThrow(/envelope/);
      }
    });
  });
});
