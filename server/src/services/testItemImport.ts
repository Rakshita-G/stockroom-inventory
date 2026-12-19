import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { importItem } from "./itemImport.service.js";

async function main() {
  const companyId = randomUUID();

  try {
    await prisma.company.create({
      data: {
        id: companyId,
        name: "Data Loader Test Company"
      }
    });

    const item = {
      companyId,
      code: "TEST001",
      name: "Test Cement",
      baseUnit: "BAG",
      category: "CEMENT",
      brand: "TEST BRAND"
    };

    const firstImport = await importItem(item);

    const firstCount = await prisma.itemVariant.count({
      where: { companyId }
    });

    console.log("First import item count:", firstCount);

    const secondImport = await importItem(item);

    const secondCount = await prisma.itemVariant.count({
      where: { companyId }
    });

    console.log("Second import item count:", secondCount);

    assert.equal(firstCount, 1);
    assert.equal(secondCount, 1);
    assert.deepEqual(firstImport, secondImport);
    await assert.rejects(
  () =>
    importItem({
      ...item,
      name: "Different Cement"
    }),
  /Conflicting item details/
);

const finalCount = await prisma.itemVariant.count({
  where: { companyId }
});

assert.equal(finalCount, 1);

const savedItem = await prisma.itemVariant.findUniqueOrThrow({
  where: {
    companyId_code: {
      companyId,
      code: item.code
    }
  }
});

assert.deepEqual(savedItem, firstImport);

console.log("Conflicting item detection test passed");


    console.log("Database insertion test passed");
    console.log("Duplicate prevention test passed");
    console.log("Item import idempotency test passed");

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