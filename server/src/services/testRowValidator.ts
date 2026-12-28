
import { mapExcelColumns } from "./columnMapper.service.js";
import { validateRow } from "./rowValidator.service.js";

async function testRowValidator() {
  try {
    const filePath = process.argv[2];

    if (!filePath) {
      throw new Error("Please provide an Excel file path");
    }

    const records = await mapExcelColumns(filePath);
    const results = records.map(validateRow);

    const valid = results.filter(
      row => row.isValid && row.warnings.length === 0
    );

    const needsReview = results.filter(
      row => row.isValid && row.warnings.length > 0
    );

    const invalid = results.filter(
      row => !row.isValid
    );

    console.log("Row validation completed");
    console.log("Total records:", results.length);
    console.log("Valid records:", valid.length);
    console.log("Records requiring review:", needsReview.length);
    console.log("Invalid records:", invalid.length);

    const issueCounts: Record<string, number> = {};

    for (const result of results) {
      for (const issue of [...result.errors, ...result.warnings]) {
        issueCounts[issue] = (issueCounts[issue] ?? 0) + 1;
      }
    }

    console.log("Validation issue summary:");
    console.table(issueCounts);

  } catch (error) {
    console.error("Validation failed:", error);
    process.exitCode = 1;
  }
}

testRowValidator();
