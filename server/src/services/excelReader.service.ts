
import { readSheet } from "read-excel-file/node";
import { existsSync } from "node:fs";

export async function readExcelFile(filePath: string) {
  if (!existsSync(filePath)) {
    throw new Error("Excel file not found");
  }

  const rows = await readSheet(filePath);

  if (rows.length === 0) {
    throw new Error("Excel file is empty");
  }

  const headers = rows[0].map((cell) =>
    String(cell ?? "").trim()
  );

  const dataRows = rows.slice(1);

  return {
    headers,
    totalRows: dataRows.length,
    rows: dataRows,
  };
}
