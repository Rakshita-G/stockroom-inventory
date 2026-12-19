
import { mapExcelColumns } from "./columnMapper.service.js";

async function testColumnMapper() {
  try {
    const filePath = process.argv[2];

    if (!filePath) {
      throw new Error("Please provide an Excel file path");
    }

    const records = await mapExcelColumns(filePath);

    console.log("Column mapping successful");
    console.log("Total mapped records:", records.length);
    console.log("Mapped fields:", Object.keys(records[0] ?? {}));
    console.log("First Excel row:", records[0]?.rowNumber);
    console.log("Last Excel row:", records[records.length - 1]?.rowNumber);

  } catch (error) {
    console.error("Column mapping failed:", error);
    process.exitCode = 1;
  }
}

testColumnMapper();
