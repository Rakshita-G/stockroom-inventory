import { mapExcelColumns } from "./columnMapper.service.js";
import { normalizeRow } from "./dataNormalizer.service.js";

type MappedRow =
  Awaited<ReturnType<typeof mapExcelColumns>>[number];

// Provisional recognized units from the client documents.
// No additional unit aliases are automatically corrected.
const knownUnits = new Set([
  "NOS", "PCS", "BAG", "KG", "MT",
  "MTR", "RMT", "FT", "BOX", "SQFT", "LTR"
]);

// Provisional categories, pending the client's full list.
const knownCategories = new Set([
  "CEMENT", "STEEL", "PIPES", "TILES", "PAINT"
]);

export function validateRow(row: MappedRow) {
  const errors: string[] = [];
  const warnings: string[] = [];

  const { normalized } = normalizeRow(row);

  function isMissing(value: unknown): boolean {
    return (
      value === null ||
      value === undefined ||
      value === 0 ||
      (typeof value === "string" &&
        (value.trim() === "" || value.trim() === "0"))
    );
  }

  function addError(
    field: string,
    value: unknown,
    reason: string
  ) {
    errors.push(
      `${field}: ${reason}; original value: ${JSON.stringify(value)}`
    );
  }

  if (
    typeof row.itemName !== "string" ||
    isMissing(row.itemName)
  ) {
    addError(
      "ITEM_NAME",
      row.itemName,
      "Missing or invalid item name"
    );
  }

  if (
    typeof normalized.unit !== "string" ||
    !knownUnits.has(normalized.unit)
  ) {
    addError(
      "UOM",
      row.unit,
      "Missing or unconfirmed unit"
    );
  }

  const requiredFields = {
    GRP: row.category,
    BRAND: row.brand,
    HSN: row.hsnCode,
    SUPP: row.supplier
  };

  for (const [field, value] of Object.entries(requiredFields)) {
    if (isMissing(value)) {
      addError(field, value, "Missing or zero field");
    }
  }

  if (
    !isMissing(row.category) &&
    (
      typeof row.category !== "string" ||
      !knownCategories.has(row.category)
    )
  ) {
    addError(
      "GRP",
      row.category,
      "Category requires client confirmation"
    );
  }

  if (
    typeof row.rate !== "number" ||
    !Number.isFinite(row.rate) ||
    row.rate <= 0
  ) {
    addError(
      "RATE",
      row.rate,
      "Missing, zero or invalid rate"
    );
  }

  const quantities = {
    QTY_GP: row.quantityGP,
    QTY_SC: row.quantitySC,
    QTY_SN: row.quantitySN,
    QTY_UK: row.quantityUK,
    QTY_KP: row.quantityKP
  };

  for (const [field, quantity] of Object.entries(quantities)) {
    if (
      typeof quantity !== "number" ||
      !Number.isFinite(quantity)
    ) {
      addError(
        field,
        quantity,
        "Missing or invalid stock quantity"
      );
    } else if (quantity < 0) {
      addError(
        field,
        quantity,
        "Negative stock quantity"
      );
    }
  }

  // Hold conversions until the direction is confirmed.
  if (
    !isMissing(row.alternateUnit) ||
    row.conversionFactor !== null
  ) {
    addError(
      "ALT_UOM",
      row.alternateUnit,
      "Conversion direction not confirmed"
    );

    addError(
      "CONV",
      row.conversionFactor,
      "Conversion factor requires verification"
    );
  }

  // Hold identified steel rows with unconfirmed yard stock.
  const category = String(row.category ?? "").toUpperCase();
  const itemName = String(row.itemName ?? "").toUpperCase();

  const isSteel =
    category === "STEEL" ||
    category === "STE" ||
    /\b(TMT|STEEL|FE500D|FE500|FE550)\b/.test(itemName);

  if (isSteel) {
    const yardQuantities = {
      QTY_UK: row.quantityUK,
      QTY_KP: row.quantityKP
    };

    for (const [field, quantity] of Object.entries(yardQuantities)) {
      if (typeof quantity === "number" && quantity !== 0) {
        addError(
          field,
          quantity,
          "Steel yard unit markings not confirmed"
        );
      }
    }
  }

  return {
    rowNumber: row.rowNumber,
    isValid: errors.length === 0,
    errors,
    warnings
  };
}