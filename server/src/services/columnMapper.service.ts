
import { readExcelFile } from "./excelReader.service.js";

export async function mapExcelColumns(filePath: string | Buffer) {
  const { headers, rows } = await readExcelFile(filePath);

  const requiredHeaders = [
    "ITEM_NAME", "GRP", "BRAND", "UOM",
    "ALT_UOM", "CONV", "QTY_GP", "QTY_SC",
    "QTY_SN", "QTY_UK", "QTY_KP",
    "RATE", "HSN", "SUPP"
  ];

  for (const header of requiredHeaders) {
    if (!headers.includes(header)) {
      throw new Error(`Missing column: ${header}`);
    }
  }

  return rows.map((row, index) => {
    const getValue = (column: string) =>
      row[headers.indexOf(column)] ?? null;

    return {
      rowNumber: index + 2,
      itemName: getValue("ITEM_NAME"),
      category: getValue("GRP"),
      brand: getValue("BRAND"),
      unit: getValue("UOM"),
      alternateUnit: getValue("ALT_UOM"),
      conversionFactor: getValue("CONV"),
      quantityGP: getValue("QTY_GP"),
      quantitySC: getValue("QTY_SC"),
      quantitySN: getValue("QTY_SN"),
      quantityUK: getValue("QTY_UK"),
      quantityKP: getValue("QTY_KP"),
      rate: getValue("RATE"),
      hsnCode: getValue("HSN"),
      supplier: getValue("SUPP")
    };
  });
}
