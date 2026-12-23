
import { dataLoaderQueue } from "./dataLoader.queue.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

async function addImportJob() {
  try {
    const inputPath = process.argv[2];
    const companyId = process.argv[3];
    const sourceId = process.argv[4];

    if (!inputPath) {
      throw new Error("Please provide an Excel file path");
    }

    const filePath = resolve(inputPath);

    if (!existsSync(filePath)) {
      throw new Error("Excel file not found");
    }

    if (Boolean(companyId) !== Boolean(sourceId)) {
      throw new Error(
        "Provide both company ID and source ID"
      );
    }

    const databaseImport = Boolean(companyId && sourceId);

    const job = await dataLoaderQueue.add(
      databaseImport
        ? "import-excel-items"
        : "import-excel",

      databaseImport
        ? { filePath, companyId, sourceId }
        : { filePath },

      {
        attempts: 1,
        removeOnComplete: 100,
        removeOnFail: 100
      }
    );

    console.log("Excel import job added successfully");
    console.log("Job ID:", job.id);
    console.log(
      "Mode:",
      databaseImport ? "ITEM_MASTER_ONLY" : "DRY_RUN"
    );

  } catch (error) {
    console.error("Failed to add import job:", error);
    process.exitCode = 1;
  } finally {
    await dataLoaderQueue.close();
  }
}

addImportJob();
