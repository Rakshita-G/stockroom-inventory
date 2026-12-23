
import { mapExcelColumns } from "./columnMapper.service.js";
import { normalizeRow } from "./dataNormalizer.service.js";

async function testDataNormalizer() {
  try {
    const filePath = process.argv[2];

    if (!filePath) {
      throw new Error("Please provide an Excel file path");
    }

    const records = await mapExcelColumns(filePath);
    const results = records.map(normalizeRow);

    const corrected = results.filter(
      row => row.isCorrected
    );

    const unchanged = results.filter(
      row => !row.isCorrected
    );

    console.log("Data normalization completed");
    console.log("Total records:", results.length);
    console.log("Records with proposed corrections:", corrected.length);
    console.log("Unchanged records:", unchanged.length);

    const correctionCounts: Record<string, number> = {};

    for (const result of results) {
      for (const correction of result.corrections) {
        const field = correction.split(":")[0];

        correctionCounts[field] =
          (correctionCounts[field] ?? 0) + 1;
      }
    }

    console.log("Correction summary:");
    console.table(correctionCounts);

  } catch (error) {
    console.error("Normalization failed:", error);
    process.exitCode = 1;
  }
}

testDataNormalizer();
