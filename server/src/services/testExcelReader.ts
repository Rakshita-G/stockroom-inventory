
import { readExcelFile } from "./excelReader.service.js";

async function testExcelReader() {
  try {
    const filePath = process.argv[2];

    if (!filePath) {
      throw new Error("Please provide an Excel file path");
    }

    const result = await readExcelFile(filePath);

    console.log("Excel file read successfully");
    console.log("Headers:", result.headers);
    console.log("Total rows:", result.totalRows);

  } catch (error) {
    console.error("Excel reading failed:", error);
    process.exitCode = 1;
  }
}

testExcelReader();
