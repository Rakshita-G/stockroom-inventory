
import { dataLoaderQueue } from "./dataLoader.queue.js";

async function addTestJob() {
  try {
    const job = await dataLoaderQueue.add("test-import", {
      message: "Testing StockRoom Data Loader",
    });

    console.log(`Test job added successfully: ${job.id}`);
  } catch (error) {
    console.error("Failed to add test job:", error);
    process.exitCode = 1;
  } finally {
    await dataLoaderQueue.close();
  }
}

addTestJob();
