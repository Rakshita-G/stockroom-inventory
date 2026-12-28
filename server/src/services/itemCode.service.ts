import { createHash } from "node:crypto";

export function generateItemCode(
  sourceId: string,
  rowNumber: number
): string {
  if (!sourceId.trim()) {
    throw new Error("Source ID is required");
  }

  if (!Number.isInteger(rowNumber) || rowNumber < 2) {
    throw new Error("Invalid Excel row number");
  }

  const hash = createHash("sha256")
    .update(JSON.stringify([sourceId, rowNumber]))
    .digest("hex")
    .toUpperCase();

  return `IMP-${hash}`;
}