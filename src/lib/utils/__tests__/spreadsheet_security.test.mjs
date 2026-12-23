import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SPREADSHEET_FILE_BYTES,
  escapeSpreadsheetExportCell,
  neutralizeImportedFormulaCell,
  validateSpreadsheetFile,
  parseSpreadsheetToRows,
} from "../data_control_xlsx.ts";

test("SEC-XLSX-01: Rejects files exceeding MAX_SPREADSHEET_FILE_BYTES before reading", async () => {
  const oversized = {
    name: "huge.xlsx",
    size: MAX_SPREADSHEET_FILE_BYTES + 1,
    slice() {
      throw new Error("Should not read bytes when file.size exceeds cap");
    },
    arrayBuffer() {
      throw new Error("Should not allocate full ArrayBuffer when file.size exceeds cap");
    },
  };
  await assert.rejects(
    () => validateSpreadsheetFile(oversized),
    /exceeds the maximum allowed size/i
  );
});

test("SEC-XLSX-02: Rejects spoofed .xlsx file without PK ZIP magic bytes", async () => {
  const spoofed = new File(["<html><script>alert(1)</script></html>"], "fake.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  await assert.rejects(
    () => validateSpreadsheetFile(spoofed),
    /Invalid \.xlsx file signature/i
  );
});

test("SEC-XLSX-03: Rejects binary payload disguised as .csv", async () => {
  const peBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
  const spoofedCsv = new File([peBytes], "payload.csv", { type: "text/csv" });
  await assert.rejects(
    () => validateSpreadsheetFile(spoofedCsv),
    /Invalid \.csv file content/i
  );
});

test("SEC-XLSX-04: Rejects unsupported file extensions", async () => {
  const badExt = new File(["hello"], "notes.txt", { type: "text/plain" });
  await assert.rejects(
    () => validateSpreadsheetFile(badExt),
    /Unsupported file format/i
  );
});

test("SEC-XLSX-05: Formula injection neutralized on import & escaped on export without corrupting numbers/phones", async () => {
  assert.equal(escapeSpreadsheetExportCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  assert.equal(escapeSpreadsheetExportCell("@SUM(1+1)"), "'@SUM(1+1)");
  assert.equal(escapeSpreadsheetExportCell("+1+1"), "'+1+1");
  assert.equal(escapeSpreadsheetExportCell("-125.50"), "-125.50");
  assert.equal(escapeSpreadsheetExportCell("DELA CRUZ, JUAN"), "DELA CRUZ, JUAN");

  assert.equal(neutralizeImportedFormulaCell("=HYPERLINK(\"http://evil\")"), "HYPERLINK(\"http://evil\")");
  assert.equal(neutralizeImportedFormulaCell("+CMD|' /C calc'!A0"), "CMD|' /C calc'!A0");
  assert.equal(neutralizeImportedFormulaCell("@SUM(A1:A2)"), "SUM(A1:A2)");
  assert.equal(neutralizeImportedFormulaCell("+639171234567"), "+639171234567");
  assert.equal(neutralizeImportedFormulaCell("-50.25"), "-50.25");

  const csvFile = new File(
    ["Employee No.,Fullname,Account\n10001,=CMD|' /C calc'!A0,ACTISERVE\n"],
    "mika_formula.csv",
    { type: "text/csv" }
  );
  const { rows } = await parseSpreadsheetToRows(csvFile);
  assert.equal(rows.length, 1);
  assert.ok(!rows[0].Fullname.startsWith("="), "Imported cell must not retain leading '='");
});
