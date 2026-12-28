import { mapExcelColumns } from "./columnMapper.service.js";
import { normalizeRow } from "./dataNormalizer.service.js";

type MappedRow =
  Awaited<ReturnType<typeof mapExcelColumns>>[number];

export function detectDuplicates(rows: MappedRow[]) {
  const groups = new Map<string, number[]>();

  function clean(value: unknown): string {
    return String(value ?? "")
      .trim()
      .toUpperCase()
      .replace(/\s+/g, " ");
  }

  for (const row of rows) {
    const { normalized } = normalizeRow(row);

    const fields = [
      clean(normalized.itemName),
      clean(normalized.brand),
      clean(normalized.unit)
    ];

    if (fields.some(value => value === "")) {
      continue;
    }

    const key = JSON.stringify(fields);

    const rowNumbers = groups.get(key) ?? [];

    rowNumbers.push(row.rowNumber);

    groups.set(key, rowNumbers);
  }

  const duplicates = [];

  for (const rowNumbers of groups.values()) {
    if (rowNumbers.length > 1) {
      duplicates.push({
        rowNumbers,
        matchingFields: [
          "ITEM_NAME",
          "BRAND",
          "UOM"
        ],
        reason: "Suspected duplicate item"
      });
    }
  }

  return duplicates;
}