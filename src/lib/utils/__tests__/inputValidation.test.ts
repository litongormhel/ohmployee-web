import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isValidPersonName,
  hasDisallowedPersonNameChars,
  sanitizePersonName,
  hasDisallowedStandardChars,
  sanitizeStandardText,
} from "../inputValidation";

describe("inputValidation", () => {
  describe("person names", () => {
    it("allows standard English and Filipino names with Ñ/ñ, hyphens, periods, apostrophes", () => {
      assert.equal(isValidPersonName("Juan Dela Cruz"), true);
      assert.equal(isValidPersonName("Ma. Niña O'Connor-Santos Jr."), true);
      assert.equal(isValidPersonName("Peñaflor"), true);
      assert.equal(hasDisallowedPersonNameChars("Peñaflor"), false);
    });

    it("blocks special characters like '=' and numbers in names", () => {
      assert.equal(isValidPersonName("Ag=n"), false);
      assert.equal(isValidPersonName("John@Doe"), false);
      assert.equal(isValidPersonName("Maria123"), false);
      assert.equal(hasDisallowedPersonNameChars("Ag=n"), true);
      assert.equal(sanitizePersonName("Ag=n"), "Agn");
    });

    it("supports N/A when allowNA is enabled (e.g., middle name)", () => {
      assert.equal(isValidPersonName("N/A", { allowNA: false }), false);
      assert.equal(isValidPersonName("N/A", { allowNA: true }), true);
      assert.equal(hasDisallowedPersonNameChars("N/A", { allowNA: true }), false);
      assert.equal(isValidPersonName("Ag=n", { allowNA: true }), false);
    });
  });

  describe("standard text inputs", () => {
    it("allows alphanumeric, spaces, and basic punctuation", () => {
      assert.equal(hasDisallowedStandardChars("CG-FG1-0006"), false);
      assert.equal(hasDisallowedStandardChars("G1 - FOREVER OFFICE"), false);
      assert.equal(hasDisallowedStandardChars("SM City (North), Brgy. 1/2"), false);
    });

    it("blocks disallowed special characters", () => {
      assert.equal(hasDisallowedStandardChars("Ag=n"), true);
      assert.equal(hasDisallowedStandardChars("Test@123!"), true);
      assert.equal(sanitizeStandardText("Ag=n #1 $test"), "Agn 1 test");
    });
  });
});
