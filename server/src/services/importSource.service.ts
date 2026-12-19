
import { createHash } from "node:crypto";
import { prisma } from "../config/prisma.js";

export async function verifyImportSource(
  companyId: string,
  sourceId: string,
  fileContent: Buffer
) {
  if (!sourceId.trim()) {
    throw new Error("Source ID is required");
  }

  const fingerprint = createHash("sha256")
    .update(fileContent)
    .digest("hex");

  const source = await prisma.importSource.upsert({
    where: {
      companyId_sourceId: {
        companyId,
        sourceId
      }
    },

    update: {},

    create: {
      companyId,
      sourceId,
      fingerprint
    }
  });

  if (source.fingerprint !== fingerprint) {
    throw new Error(
      "Source file has changed. Import blocked to prevent incorrect item matching."
    );
  }

  return source;
}
