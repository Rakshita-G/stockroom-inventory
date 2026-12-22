
import "dotenv/config";
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "../src/generated/prisma/client.js";

// Prevent accidental testing against the client database.
const databaseUrl = process.env.DATABASE_URL;

if (
  !databaseUrl ||
  new URL(databaseUrl).pathname !== "/stockroom_schema_test"
) {
  throw new Error(
    "Schema tests must use stockroom_schema_test"
  );
}

const prisma = new PrismaClient();

after(async () => {
  await prisma.$disconnect();
});

async function withTestCompanies(
  run: (companyA: string, companyB: string) => Promise<void>
) {
  const companyA = randomUUID();
  const companyB = randomUUID();

  try {
    await prisma.company.createMany({
      data: [
        { id: companyA, name: "Test Company A" },
        { id: companyB, name: "Test Company B" }
      ]
    });

    await run(companyA, companyB);
  } finally {
    await prisma.itemVariant.deleteMany({
      where: {
        companyId: { in: [companyA, companyB] }
      }
    });

    await prisma.company.deleteMany({
      where: {
        id: { in: [companyA, companyB] }
      }
    });
  }
}

test("Reject duplicate item code within the same company", async () => {
  await withTestCompanies(async (companyA) => {
    await prisma.itemVariant.create({
      data: {
        companyId: companyA,
        code: "ITEM001",
        name: "Test Item A",
        baseUnit: "KG"
      }
    });

    await assert.rejects(
      () =>
        prisma.itemVariant.create({
          data: {
            companyId: companyA,
            code: "ITEM001",
            name: "Duplicate Item",
            baseUnit: "KG"
          }
        }),
      { code: "P2002" }
    );
  });
});

test("Allow the same item code in different companies", async () => {
  await withTestCompanies(async (companyA, companyB) => {
    const first = await prisma.itemVariant.create({
      data: {
        companyId: companyA,
        code: "ITEM001",
        name: "Test Item A",
        baseUnit: "KG"
      }
    });

    const second = await prisma.itemVariant.create({
      data: {
        companyId: companyB,
        code: "ITEM001",
        name: "Test Item B",
        baseUnit: "KG"
      }
    });

    assert.equal(first.code, second.code);
    assert.notEqual(first.companyId, second.companyId);
    assert.notEqual(first.id, second.id);
  });
});
test("Validate staff employee codes and site assignments", async () => {
  const companyA = randomUUID();
  const companyB = randomUUID();

  try {
    await prisma.company.createMany({
      data: [
        { id: companyA, name: "Staff Test Company A" },
        { id: companyB, name: "Staff Test Company B" }
      ]
    });

    const role = await prisma.staffRole.create({
      data: {
        companyId: companyA,
        name: "Manager"
      }
    });

    const staff = await prisma.staff.create({
      data: {
        companyId: companyA,
        roleId: role.id,
        employeeCode: "EMP001",
        name: "Test Employee"
      }
    });

    // Reject duplicate employee codes.
    await assert.rejects(
      () =>
        prisma.staff.create({
          data: {
            companyId: companyA,
            roleId: role.id,
            employeeCode: "EMP001",
            name: "Duplicate Employee"
          }
        }),
      { code: "P2002" }
    );

    const siteA = await prisma.site.create({
      data: {
        companyId: companyA,
        name: "Test Site A",
        code: "SITE001"
      }
    });

    const siteB = await prisma.site.create({
      data: {
        companyId: companyA,
        name: "Test Site B",
        code: "SITE002"
      }
    });

    const foreignSite = await prisma.site.create({
      data: {
        companyId: companyB,
        name: "Foreign Company Site",
        code: "SITE001"
      }
    });

    // Allow multiple sites within the same company.
    await prisma.staffSite.createMany({
      data: [
        {
          companyId: companyA,
          staffId: staff.id,
          siteId: siteA.id
        },
        {
          companyId: companyA,
          staffId: staff.id,
          siteId: siteB.id
        }
      ]
    });

    const assignments = await prisma.staffSite.count({
      where: {
        companyId: companyA,
        staffId: staff.id
      }
    });

    assert.equal(assignments, 2);

    // Reject duplicate site assignments.
    await assert.rejects(
      () =>
        prisma.staffSite.create({
          data: {
            companyId: companyA,
            staffId: staff.id,
            siteId: siteA.id
          }
        }),
      { code: "P2002" }
    );

    // Reject cross-company site assignments.
    await assert.rejects(
      () =>
        prisma.staffSite.create({
          data: {
            companyId: companyA,
            staffId: staff.id,
            siteId: foreignSite.id
          }
        }),
      { code: "P2003" }
    );

  } finally {
    const companyIds = [companyA, companyB];

    await prisma.staffSite.deleteMany({
      where: { companyId: { in: companyIds } }
    });

    await prisma.staff.deleteMany({
      where: { companyId: { in: companyIds } }
    });

    await prisma.staffRole.deleteMany({
      where: { companyId: { in: companyIds } }
    });

    await prisma.site.deleteMany({
      where: { companyId: { in: companyIds } }
    });

    await prisma.company.deleteMany({
      where: { id: { in: companyIds } }
    });
  }
});
