import { mapExcelColumns } from "./columnMapper.service.js";
import { detectDuplicates } from "./duplicateDetector.service.js";
import assert from "node:assert/strict";

async function main() {
  const filePath = process.argv[2];

  if (!filePath) {
    throw new Error("Excel file path is required");
  }

  const rows = await mapExcelColumns(filePath);

  const duplicates = detectDuplicates(rows);

  const duplicateRows = new Set(
    duplicates.flatMap(group => group.rowNumbers)
  );

  console.log("Duplicate detection completed");

  console.table({
    totalRows: rows.length,
    suspectedDuplicateGroups: duplicates.length,
    suspectedDuplicateRows: duplicateRows.size,
    otherRows: rows.length - duplicateRows.size
  });

  console.log("First five suspected duplicate groups:");
  console.log(duplicates.slice(0, 5));

  assert.deepEqual(
    duplicates,
    detectDuplicates(rows)
  );

  console.log("Repeat duplicate detection test passed");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});