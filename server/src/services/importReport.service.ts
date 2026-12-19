import { mapExcelColumns } from "./columnMapper.service.js";
import { validateRow } from "./rowValidator.service.js";
import { normalizeRow } from "./dataNormalizer.service.js";
import { detectDuplicates } from "./duplicateDetector.service.js";
import { generateItemCode } from "./itemCode.service.js";

export async function generateImportReport(filePath: string | Buffer) {
  const rows = await mapExcelColumns(filePath);

  const duplicateGroups = detectDuplicates(rows);

  const duplicateMap = new Map<
    number,
    (typeof duplicateGroups)[number]
  >();

  for (const group of duplicateGroups) {
    for (const rowNumber of group.rowNumbers) {
      duplicateMap.set(rowNumber, group);
    }
  }

  const report = rows.map(row => {
    const validation = validateRow(row);
    const normalization = normalizeRow(row);
    const duplicate = duplicateMap.get(row.rowNumber);

    const errors = [...validation.errors];
    const warnings = [...validation.warnings];

    if (duplicate) {
      warnings.push(
        "Suspected duplicate item requires client confirmation"
      );
    }

    let status:
      | "SKIP_CANDIDATE"
      | "REQUIRES_REVIEW"
      | "CORRECTION_PROPOSED"
      | "UNCHANGED_CANDIDATE";

    if (errors.length > 0) {
      status = "SKIP_CANDIDATE";
    } else if (warnings.length > 0) {
      status = "REQUIRES_REVIEW";
    } else if (normalization.isCorrected) {
      status = "CORRECTION_PROPOSED";
    } else {
      status = "UNCHANGED_CANDIDATE";
    }

    return {
      rowNumber: row.rowNumber,

      itemCode: generateItemCode(
        "KBM_ITEMMASTER_17NOV",
        row.rowNumber
      ),

      status,

      original: normalization.original,

      normalized: normalization.normalized,

      corrections: normalization.corrections,

      errors,

      warnings,

      suspectedDuplicate: duplicate
        ? {
            matchingRowNumbers: duplicate.rowNumbers.filter(
              number => number !== row.rowNumber
            ),
            matchingFields: duplicate.matchingFields,
            reason: duplicate.reason
          }
        : null
    };
  });

  const summary = {
    totalRows: report.length,

    unchangedCandidates: report.filter(
      row => row.status === "UNCHANGED_CANDIDATE"
    ).length,

    correctionProposed: report.filter(
      row => row.status === "CORRECTION_PROPOSED"
    ).length,

    requiresReview: report.filter(
      row => row.status === "REQUIRES_REVIEW"
    ).length,

    skipCandidates: report.filter(
      row => row.status === "SKIP_CANDIDATE"
    ).length
  };

  return {
    mode: "DRY_RUN",
    summary,
    duplicateSummary: {
      suspectedDuplicateGroups: duplicateGroups.length,
      suspectedDuplicateRows: duplicateMap.size
    },
    report
  };
}