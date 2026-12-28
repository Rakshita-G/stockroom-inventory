import { prisma } from "../config/prisma.js";
export class ItemImportConflictError extends Error {
  constructor(code: string) {
    super(`Conflicting item details for code: ${code}`);
    this.name = "ItemImportConflictError";
  }
}
interface ImportItem {
  companyId: string;
  code: string;
  name: string;
  baseUnit: string;
  category?: string;
  brand?: string;
  hsnCode?: string;
}

export async function importItem(item: ImportItem) {
  return prisma.$transaction(async (tx) => {
    const record = await tx.itemVariant.upsert({
      where: {
        companyId_code: {
          companyId: item.companyId,
          code: item.code
        }
      },
      update: {},
      create: {
        companyId: item.companyId,
        code: item.code,
        name: item.name,
        baseUnit: item.baseUnit,
        category: item.category,
        brand: item.brand,
        hsnCode: item.hsnCode
      }
    });

    if (
      record.name !== item.name ||
      record.baseUnit !== item.baseUnit ||
      record.category !== (item.category ?? null) ||
      record.brand !== (item.brand ?? null) ||
      record.hsnCode !== (item.hsnCode ?? null)
    ) {
     throw new ItemImportConflictError(item.code);
    }

    return record;
  });
}