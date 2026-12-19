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

  const fileContent = await readFile(filePath);

const dryRun = await generateImportReport(fileContent);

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

    const reasons = [...row.errors, ...row.warnings];

    if (
      row.status === "SKIP_CANDIDATE" ||
      row.status === "REQUIRES_REVIEW"
    ) {
      report.push({
        ...row,
        itemCode,
        status: "SKIPPED",
        reasons,
        openingStockStatus: "NOT_IMPORTED"
      });

      continue;
    }

    const item = row.normalized;

    try {
      await importItem({
        companyId,
        code: itemCode,
        name: String(item.itemName),
        baseUnit: String(item.unit),
        category: item.category == null
  ? undefined : String(item.category),

brand: item.brand == null
  ? undefined : String(item.brand),

hsnCode: item.hsnCode == null
  ? undefined : String(item.hsnCode)
      });

      report.push({
        ...row,
        itemCode,
        status: row.corrections.length > 0
          ? "CORRECTED"
          : "LOADED",
        reasons: [],
        openingStockStatus: "PENDING"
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
          `Database import conflict: ${error.message}`
        ],
        openingStockStatus: "NOT_IMPORTED"
      });
    }
  }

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
      ).length
    },

    duplicateSummary: dryRun.duplicateSummary,

    report
  };
}
