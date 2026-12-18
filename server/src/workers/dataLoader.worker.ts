import { Worker } from "bullmq";
import { redisConnection } from "../config/redis.js";
import { generateImportReport } from "../services/importReport.service.js";
import { saveImportReport } from "../services/reportStorage.service.js";
import { importTestRows } from "../services/databaseImport.service.js";
import { prisma } from "../config/prisma.js";
import { importExcelItems } from "../services/excelDatabaseImport.service.js";
const worker = new Worker(
  "data-loader",

  async (job) => {
    console.log(`Processing job: ${job.id}`);

    if (job.name === "test-database-import") {
      const { companyId, sourceId, rows } = job.data;

      if (
        typeof companyId !== "string" ||
        typeof sourceId !== "string" ||
        !Array.isArray(rows)
      ) {
        throw new Error("Invalid test import data");
      }

      await job.updateProgress(10);

      const result = await importTestRows(
        companyId,
        sourceId,
        rows
      );

      await job.updateProgress(100);

      console.log("Database import completed");
      console.table(result.summary);

      return {
        mode: "SYNTHETIC_TEST",
        ...result
      };
    }
if (job.name === "import-excel-items") {
  const { companyId, sourceId, filePath } = job.data;

  if (
    typeof companyId !== "string" ||
    typeof sourceId !== "string" ||
    typeof filePath !== "string" ||
    !companyId.trim() ||
    !sourceId.trim() ||
    !filePath.trim()
  ) {
    throw new Error("Invalid Excel import data");
  }

  await job.updateProgress(10);

  const result = await importExcelItems(
    companyId,
    sourceId,
    filePath
  );

  const reportPath = await saveImportReport(
    String(job.id),
    result
  );

  await job.updateProgress(100);

  console.table(result.summary);
  console.log("Report saved:", reportPath);

  return {
    mode: result.mode,
    summary: result.summary,
    reportPath
  };
}
    if (job.name !== "import-excel") {
      throw new Error("Unsupported job type");
    }

    const { filePath } = job.data;

    if (
      typeof filePath !== "string" ||
      !filePath.trim()
    ) {
      throw new Error("Excel file path is required");
    }

    await job.updateProgress(10);

    const result = await generateImportReport(filePath);

    await job.updateProgress(80);

    const reportPath = await saveImportReport(
      String(job.id),
      result
    );

    await job.updateProgress(100);

    console.log("Import report generated successfully");
    console.table(result.summary);
    console.log("Report saved:", reportPath);

    return {
      status: "completed",
      mode: result.mode,
      summary: result.summary
    };
  },

  {
    connection: redisConnection,
    concurrency: 1
  }
);

worker.on("completed", (job) => {
  console.log(`Job ${job.id} completed successfully`);
});

worker.on("failed", (job, error) => {
  console.error(`Job ${job?.id} failed: ${error.message}`);
});

worker.on("error", (error) => {
  console.error("Worker error:", error.message);
});

async function shutdown() {
  await worker.close();
  await prisma.$disconnect();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

console.log("Data Loader worker started");