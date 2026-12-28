import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { QueueEvents } from "bullmq";
import { redisConnection } from "../config/redis.js";
import { prisma } from "../config/prisma.js";
import { dataLoaderQueue } from "./dataLoader.queue.js";

async function main() {
  const companyId = randomUUID();

  const queueEvents = new QueueEvents("data-loader", {
    connection: redisConnection
  });

  const data = {
    companyId,
    sourceId: "BULLMQ-SYNTHETIC-V1",
    rows: [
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
    ]
  };

  try {
    await queueEvents.waitUntilReady();

    await prisma.company.create({
      data: {
        id: companyId,
        name: "BullMQ Import Test Company"
      }
    });

    const firstJob = await dataLoaderQueue.add(
      "test-database-import",
      data
    );

    const firstResult = await firstJob.waitUntilFinished(
      queueEvents
    );

    const firstRecords = await prisma.itemVariant.findMany({
      where: { companyId },
      orderBy: { code: "asc" }
    });

    console.log("First BullMQ import:");
    console.table(firstResult.summary);

    const secondJob = await dataLoaderQueue.add(
      "test-database-import",
      data
    );

    const secondResult = await secondJob.waitUntilFinished(
      queueEvents
    );

    const secondRecords = await prisma.itemVariant.findMany({
      where: { companyId },
      orderBy: { code: "asc" }
    });

    console.log("Second BullMQ import:");
    console.table(secondResult.summary);

    assert.deepEqual(firstResult.summary, {
      totalRows: 3,
      loaded: 1,
      corrected: 1,
      skipped: 1
    });

    assert.equal(firstResult.report.length, 3);
    assert.deepEqual(firstResult, secondResult);
    assert.deepEqual(firstRecords, secondRecords);
    assert.equal(secondRecords.length, 2);

    console.log("BullMQ database import test passed");
    console.log("Repeat job report test passed");
    console.log("Database idempotency test passed");

  } finally {
    await prisma.itemVariant.deleteMany({
      where: { companyId }
    });

    await prisma.company.deleteMany({
      where: { id: companyId }
    });

    await queueEvents.close();
    await dataLoaderQueue.close();
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});