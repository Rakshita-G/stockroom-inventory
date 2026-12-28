import { normalizeRow } from "./dataNormalizer.service.js";

type MappedRow = Parameters<typeof normalizeRow>[0];

// PROVISIONAL: Awaiting client confirmation.
// Do not automatically apply these category mappings.
const provisionalCategoryMappings: Record<string, string> = {
  CEM: "CEMENT",
  CEMENT: "CEMENT",
  ELE: "ELECTRICAL",
  ELECTRICAL: "ELECTRICAL",
  FIT: "FITTINGS",
  FITTINGS: "FITTINGS",
  HAR: "HARDWARE",
  HW: "HARDWARE",
  HARDWARE: "HARDWARE",
  PAI: "PAINT",
  PAINT: "PAINT",
  PIP: "PIPES",
  PIPES: "PIPES",
  SAN: "SANITARY",
  SANITARY: "SANITARY",
  STE: "STEEL",
  STEEL: "STEEL",
  TIL: "TILES",
  TILE: "TILES",
  TILES: "TILES"
};

// PROVISIONAL: Awaiting Mr. Narayanan's confirmation.
const provisionalPrimaryUnits = new Set([
  "BAG", "BOX", "COIL", "KG", "LTR",
  "MT", "MTR", "NOS", "PCS", "PKT",
  "RMT", "TIN"
]);

// Existing canonical categories.
// Category aliases remain provisional.
const confirmedCategories = new Set<string>([
  "CEMENT",
  "ELECTRICAL",
  "FITTINGS",
  "HARDWARE",
  "PAINT",
  "PIPES",
  "SANITARY",
  "STEEL",
  "TILES"
]);

// Currently accepted primary units.
const confirmedPrimaryUnits = new Set<string>([
  "BAG",
  "BOX",
  "KG",
  "NOS"
]);

function isMissing(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === 0 ||
    (
      typeof value === "string" &&
      (value.trim() === "" || value.trim() === "0")
    )
  );
}

export function validateRow(input: MappedRow) {
  const { normalized: row } = normalizeRow(input);

  const errors: string[] = [];
  const warnings: string[] = [];
  const pendingReasons: string[] = [];

  function addError(
    field: string,
    value: unknown,
    reason: string
  ) {
    errors.push(
      `${field}: ${reason}. Original value: ${JSON.stringify(value)}`
    );
  }

  function addPending(
    field: string,
    value: unknown,
    reason: string
  ) {
    pendingReasons.push(
      `${field}: ${reason}. Original value: ${JSON.stringify(value)}`
    );
  }

  // Validate item name.
  if (
    isMissing(row.itemName) ||
    typeof row.itemName !== "string"
  ) {
    addError(
      "ITEM_NAME",
      input.itemName,
      "Missing or invalid item name"
    );
  }

  // Validate mandatory fields.
  const requiredFields = {
    GRP: input.category,
    BRAND: input.brand,
    HSN: input.hsnCode,
    SUPP: input.supplier
  };

  for (const [field, value] of Object.entries(requiredFields)) {
    if (isMissing(value)) {
      addError(field, value, "Required value missing");
    }
  }

  // Validate category without applying provisional mappings.
  const category = String(row.category ?? "").toUpperCase();

  if (!isMissing(row.category)) {
    if (!confirmedCategories.has(String(row.category))) {
      const proposed =
        Object.prototype.hasOwnProperty.call(
          provisionalCategoryMappings,
          category
        )
          ? provisionalCategoryMappings[category]
          : undefined;

      addError(
        "GRP",
        input.category,
        proposed
          ? `Provisional category ${proposed} awaiting client confirmation`
          : "Unknown category requires client confirmation"
      );
    }
  }

  // Validate primary unit.
  const unit = String(row.unit ?? "");

  if (isMissing(row.unit)) {
    addError(
      "UOM",
      input.unit,
      "Missing primary unit"
    );
  } else if (unit.toUpperCase() === "SQFT") {
    addError(
      "UOM",
      input.unit,
      "SQFT is not allowed as a primary unit"
    );
  } else if (!confirmedPrimaryUnits.has(unit)) {
    addError(
      "UOM",
      input.unit,
      provisionalPrimaryUnits.has(unit)
        ? "Provisional primary unit awaiting client confirmation"
        : "Unknown primary unit requires client confirmation"
    );
  }

  // Tiles must be stocked by BOX.
  const isTile = ["TIL", "TILE", "TILES"].includes(category);

  if (isTile && unit !== "BOX") {
    addError(
      "UOM",
      input.unit,
      "Tiles must be stocked by BOX"
    );
  }

  // Validate rate.
  if (
    typeof row.rate !== "number" ||
    !Number.isFinite(row.rate) ||
    row.rate <= 0
  ) {
    addError(
      "RATE",
      input.rate,
      "Missing, zero or invalid rate"
    );
  }

  // Validate stock quantities for all five sites.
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

  // CLIENT APPROVED:
  // Load otherwise valid item master records.
  // Keep unconfirmed conversions and dependent
  // opening-stock quantities pending.
  if (
    !isMissing(row.alternateUnit) ||
    (
      row.conversionFactor !== null &&
      row.conversionFactor !== undefined
    )
  ) {
    addPending(
      "ALT_UOM",
      input.alternateUnit,
      "Conversion direction not confirmed"
    );

    addPending(
      "CONV",
      input.conversionFactor,
      "Conversion factor requires verification"
    );
  }

  // Identify steel rows.
  const itemName = String(row.itemName ?? "").toUpperCase();

  const isSteel =
    category === "STEEL" ||
    category === "STE" ||
    /\b(TMT|STEEL|FE500D|FE500|FE550)\b/.test(itemName);

  // Retain the existing restriction on unconfirmed
  // steel yard quantities.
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
    warnings,
    pendingReasons
  };
}