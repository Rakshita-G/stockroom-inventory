
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

export async function saveImportReport(
  jobId: string,
  report: unknown
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error("Invalid job ID");
  }

  const reportsDirectory = resolve("reports");

  await mkdir(reportsDirectory, {
    recursive: true
  });

  const filePath = join(
    reportsDirectory,
    `import-report-${jobId}.json`
  );

  await writeFile(
    filePath,
    JSON.stringify(report, null, 2),
    "utf-8"
  );

  return filePath;
}
