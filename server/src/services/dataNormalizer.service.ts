import { mapExcelColumns } from "./columnMapper.service.js";

type MappedRow =
  Awaited<ReturnType<typeof mapExcelColumns>>[number];

// Unit corrections approved by the client.
const unitMapping: Record<string, string> = {
  "KGS": "KG",
  "NOS.": "NOS",
  "BAGS": "BAG"
};

export function normalizeRow(row: MappedRow) {
  const normalized = { ...row };
  const corrections: string[] = [];

  function normalizeUnit(
    value: unknown,
    field: string
  ) {
    if (typeof value !== "string") {
      return value;
    }

    const key = value.toUpperCase();

    const correctedValue =
      Object.prototype.hasOwnProperty.call(unitMapping, key)
        ? unitMapping[key]
        : value;

    if (correctedValue !== value) {
      corrections.push(
        `${field}: ${value} -> ${correctedValue}`
      );
    }

    return correctedValue;
  }

  normalized.unit = normalizeUnit(
    row.unit,
    "UOM"
  ) as MappedRow["unit"];

  normalized.alternateUnit = normalizeUnit(
    row.alternateUnit,
    "ALT_UOM"
  ) as MappedRow["alternateUnit"];

  return {
    rowNumber: row.rowNumber,
    original: row,
    normalized,
    corrections,
    isCorrected: corrections.length > 0
  };
}