
import { readSheet } from "read-excel-file/node";
import { readFile } from "node:fs/promises";

export async function readExcelFile(input: string | Buffer) {
  const fileContent = typeof input === "string"
    ? await readFile(input)
    : input;

  const rows = await readSheet(fileContent);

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
    rows: dataRows
  };
}
