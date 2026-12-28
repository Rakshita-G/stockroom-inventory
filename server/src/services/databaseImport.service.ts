import { importItem } from "./itemImport.service.js";
import { generateItemCode } from "./itemCode.service.js";

export interface TestImportRow {
  rowNumber: number;
  itemName: string;
  unit: string;
}

export async function importTestRows(
  companyId: string,
  sourceId: string,
  rows: TestImportRow[]
) {
  const report = [];

  for (const row of rows) {
    const corrections: string[] = [];

    const name = row.itemName.trim().toUpperCase();

    let baseUnit = row.unit.trim().toUpperCase();

    if (baseUnit === "BAGS") {
      baseUnit = "BAG";
    }

    if (name !== row.itemName) {
      corrections.push(
        `ITEM_NAME: ${row.itemName} -> ${name}`
      );
    }

    if (baseUnit !== row.unit) {
      corrections.push(
        `UOM: ${row.unit} -> ${baseUnit}`
      );
    }

    if (!name || !["BAG", "KG", "NOS"].includes(baseUnit)) {
      report.push({
        rowNumber: row.rowNumber,
        status: "SKIPPED",
        corrections,
        reason: "Missing item name or unsupported unit"
      });

      continue;
    }

    await importItem({
      companyId,
      code: generateItemCode(sourceId, row.rowNumber),
      name,
      baseUnit
    });

    report.push({
      rowNumber: row.rowNumber,
      status: corrections.length > 0
        ? "CORRECTED"
        : "LOADED",
      corrections,
      reason: null
    });
  }

  return {
    summary: {
      totalRows: report.length,
      loaded: report.filter(
        row => row.status === "LOADED"
      ).length,
      corrected: report.filter(
        row => row.status === "CORRECTED"
      ).length,
      skipped: report.filter(
        row => row.status === "SKIPPED"
      ).length
    },
    report
  };
}