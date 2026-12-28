import { readFile } from "node:fs/promises";
import { verifyImportSource } from "./importSource.service.js";
import { generateImportReport } from "./importReport.service.js";
import {
  importItem,
  ItemImportConflictError
} from "./itemImport.service.js";
import { prisma } from "../config/prisma.js";
import { generateItemCode } from "./itemCode.service.js";

export async function importExcelItems(
  companyId: string,
  sourceId: string,
  filePath: string | Buffer
) {
  const company = await prisma.company.findUnique({
    where: { id: companyId }
  });

  if (!company) {
    throw new Error("Company not found");
  }

  const fileContent = Buffer.isBuffer(filePath)
    ? filePath
    : await readFile(filePath);

  const dryRun = await generateImportReport(fileContent);

  // Prevent changed source files from being imported
  // under an existing source identity.
  await verifyImportSource(
    companyId,
    sourceId,
    fileContent
  );

  const report = [];

  for (const row of dryRun.report) {
    const itemCode = generateItemCode(
      sourceId,
      row.rowNumber
    );

    const reasons = [
      ...row.errors,
      ...row.warnings,
      ...row.pendingReasons
    ];

    // Retain all blocking validation rules.
    if (
      row.status === "SKIP_CANDIDATE" ||
      row.status === "REQUIRES_REVIEW"
    ) {
      report.push({
        ...row,
        itemCode,
        status: "SKIPPED",
        reasons,
        openingStockStatus: "NOT_IMPORTED",
        openingStockReasons: [
          "Item master record held by validation rules",
          ...row.pendingReasons
        ]
      });

      continue;
    }

    const item = row.normalized;

    try {
      // Each source row receives its own stable item code.
      // Suspected duplicates are not merged.
      await importItem({
        companyId,
        code: itemCode,
        name: String(item.itemName),
        baseUnit: String(item.unit),

        category: item.category == null
          ? undefined
          : String(item.category),

        brand: item.brand == null
          ? undefined
          : String(item.brand),

        hsnCode: item.hsnCode == null
          ? undefined
          : String(item.hsnCode)
      });

      report.push({
        ...row,
        itemCode,

        status: row.corrections.length > 0
          ? "CORRECTED"
          : "LOADED",

        // Preserve non-blocking duplicate warnings
        // and pending conversion reasons.
        reasons: [
          ...row.warnings,
          ...row.pendingReasons
        ],

        // Opening stock is not posted by this loader.
        openingStockStatus: row.pendingReasons.length > 0
          ? "PENDING_CONVERSION"
          : "PENDING",

        openingStockReasons: [
          ...row.pendingReasons,
          "Opening stock awaiting stock-ledger integration"
        ]
      });

    } catch (error) {
      if (!(error instanceof ItemImportConflictError)) {
        throw error;
      }

      report.push({
        ...row,
        itemCode,
        status: "SKIPPED",

        reasons: [
          ...reasons,
          `Database import conflict: ${error.message}`
        ],

        openingStockStatus: "NOT_IMPORTED",

        openingStockReasons: [
          "Item master database import conflict",
          ...row.pendingReasons
        ]
      });
    }
  }

  const importedRows = report.filter(
    row =>
      row.status === "LOADED" ||
      row.status === "CORRECTED"
  );

  return {
    mode: "ITEM_MASTER_ONLY",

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
      ).length,

      totalImported: importedRows.length,

      importedDuplicateRows: importedRows.filter(
        row => row.suspectedDuplicate !== null
      ).length,

      importedPendingConversionRows: importedRows.filter(
        row => row.pendingReasons.length > 0
      ).length,

      pendingOpeningStockRows: importedRows.length,

      openingStockImported: 0
    },

    duplicateSummary: dryRun.duplicateSummary,

    report
  };
}