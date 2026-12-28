
import { generateImportReport } from "./importReport.service.js";
import assert from "node:assert/strict";

async function testImportReport() {
  try {
    const filePath = process.argv[2];

    if (!filePath) {
      throw new Error("Please provide an Excel file path");
    }

    const result = await generateImportReport(filePath);

    console.log("Import report generated successfully");
    console.log("Mode:", result.mode);
    console.table(result.summary);

    const summary = result.summary;

    const accountedRows =
      summary.unchangedCandidates +
      summary.correctionProposed +
      summary.requiresReview +
      summary.skipCandidates;

    assert.equal(summary.totalRows, 6512);
    assert.equal(accountedRows, summary.totalRows);
    assert.equal(result.report.length, summary.totalRows);

    assert.equal(
      new Set(result.report.map(row => row.rowNumber)).size,
      summary.totalRows
    );

    console.log("Total accounted rows:", accountedRows);
    console.log("All records accounted for successfully");

    const repeatedResult = await generateImportReport(filePath);

    assert.deepEqual(result, repeatedResult);

    console.log("Repeat report consistency test passed");

  } catch (error) {
    console.error("Report generation failed:", error);
    process.exitCode = 1;
  }
}

testImportReport();
