import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { importTestRows } from "./databaseImport.service.js";

async function main() {
  const companyId = randomUUID();
  const sourceId = "SYNTHETIC-IMPORT-V1";

  const rows = [
    {
      rowNumber: 2,
      itemName: "CEMENT",
      unit: "BAG"
    },
    {
      rowNumber: 3,
      itemName: " cement premium ",
      unit: "BAGS"
    },
    {
      rowNumber: 4,
      itemName: "",
      unit: "KG"
    }
  ];

  try {
    await prisma.company.create({
      data: {
        id: companyId,
        name: "Synthetic Import Test Company"
      }
    });

    const firstReport = await importTestRows(
      companyId,
      sourceId,
      rows
    );

    const firstRecords = await prisma.itemVariant.findMany({
      where: { companyId },
      orderBy: { code: "asc" }
    });

    console.log("First import report:");
    console.table(firstReport.summary);

    const secondReport = await importTestRows(
      companyId,
      sourceId,
      rows
    );

    const secondRecords = await prisma.itemVariant.findMany({
      where: { companyId },
      orderBy: { code: "asc" }
    });

    console.log("Second import report:");
    console.table(secondReport.summary);

    assert.deepEqual(firstReport.summary, {
      totalRows: 3,
      loaded: 1,
      corrected: 1,
      skipped: 1
    });

    assert.equal(firstReport.report.length, rows.length);
    assert.equal(firstRecords.length, 2);
    assert.equal(secondRecords.length, 2);

    assert.deepEqual(firstReport, secondReport);
    assert.deepEqual(firstRecords, secondRecords);

    console.log("Row-by-row report test passed");
    console.log("Repeat import counts test passed");
    console.log("Database consistency test passed");
    console.log("Full synthetic item import test passed");

  } finally {
    await prisma.itemVariant.deleteMany({
      where: { companyId }
    });

    await prisma.company.deleteMany({
      where: { id: companyId }
    });

    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});