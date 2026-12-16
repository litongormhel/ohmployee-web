import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isValidPersonName,
  hasDisallowedPersonNameChars,
  sanitizePersonName,
  hasDisallowedStandardChars,
  sanitizeStandardText,
  stripInvisibleAndEmoji,
  normalizeWhitespace,
  normalizePhMobile,
  normalizePersonNameCase,
  normalizeCodeCase,
  sanitizeCodeText,
  DEFAULT_MAX_LENGTHS,
} from "../inputValidation";

describe("inputValidation (all 7 global rules)", () => {
  describe("Rule 0: person names & standard text allowlists", () => {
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

    it("allows alphanumeric, spaces, and basic punctuation in standard text", () => {
      assert.equal(hasDisallowedStandardChars("CG-FG1-0006"), false);
      assert.equal(hasDisallowedStandardChars("G1 - FOREVER OFFICE"), false);
      assert.equal(hasDisallowedStandardChars("SM City (North), Brgy. 1/2"), false);
    });

    it("blocks disallowed special characters in standard text", () => {
      assert.equal(hasDisallowedStandardChars("Ag=n"), true);
      assert.equal(hasDisallowedStandardChars("Test@123!"), true);
      assert.equal(sanitizeStandardText("Ag=n #1 $test"), "Agn 1 test");
    });
  });

  describe("Rule 1: invisible Unicode & emoji stripper", () => {
    it("strips emojis and zero-width characters from pasted chat text", () => {
      assert.equal(stripInvisibleAndEmoji("Juan\u200B Dela\uFEFF Cruz 😀🔥"), "Juan Dela Cruz ");
      assert.equal(hasDisallowedPersonNameChars("Juan😀"), true);
      assert.equal(sanitizePersonName("Juan\u200B 😀Dela Cruz"), "Juan Dela Cruz");
      assert.equal(sanitizeStandardText("Store\u200B #1 🏪"), "Store 1 ");
    });
  });

  describe("Rule 2: whitespace hygiene", () => {
    it("trims edges and collapses repeated spaces on single-line inputs", () => {
      assert.equal(normalizeWhitespace("   Juan   Dela   Cruz  "), "Juan Dela Cruz");
    });

    it("preserves paragraphs while cleaning extra spaces on multiline textareas", () => {
      assert.equal(
        normalizeWhitespace("  Line   one  \n\n\n\n  Line   two  ", { multiline: true }),
        "Line one\n\nLine two"
      );
    });
  });

  describe("Rule 3: PH mobile number normalizer", () => {
    it("normalizes +63, 639, 00639, and 10-digit 9XX formats to 09XXXXXXXXX", () => {
      assert.equal(normalizePhMobile("+63 917 123 4567"), "09171234567");
      assert.equal(normalizePhMobile("63917-123-4567"), "09171234567");
      assert.equal(normalizePhMobile("0063 917 123 4567"), "09171234567");
      assert.equal(normalizePhMobile("9171234567"), "09171234567");
      assert.equal(normalizePhMobile("(0917) 123-4567"), "09171234567");
    });
  });

  describe("Rule 4: default max-length ceilings", () => {
    it("exposes expected default limits", () => {
      assert.equal(DEFAULT_MAX_LENGTHS.name, 80);
      assert.equal(DEFAULT_MAX_LENGTHS.code, 40);
      assert.equal(DEFAULT_MAX_LENGTHS.input, 120);
      assert.equal(DEFAULT_MAX_LENGTHS.textarea, 1000);
    });
  });

  describe("Rule 7: casing normalization", () => {
    it("normalizes person names to smart Title Case preserving suffixes & Roman numerals", () => {
      assert.equal(normalizePersonNameCase("  jUaN   deLA  cruz-santos  jr. "), "Juan Dela Cruz-Santos Jr.");
      assert.equal(normalizePersonNameCase("pedro o'connor iii"), "Pedro O'Connor III");
      assert.equal(normalizePersonNameCase("ma. niña peñaflor"), "Ma. Niña Peñaflor");
      assert.equal(normalizePersonNameCase("n/a", { allowNA: true }), "N/A");
    });

    it("uppercases code inputs cleanly", () => {
      assert.equal(normalizeCodeCase("  cg-fg1-0006 "), "CG-FG1-0006");
      assert.equal(sanitizeCodeText("cg-fg1=0006!"), "CG-FG10006");
    });
  });
});
