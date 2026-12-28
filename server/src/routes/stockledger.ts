import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';

const router = Router();
router.use(authenticate);
const DECIMAL_SCALE = 1_000_000_000_000n;

function parseGrade(value: unknown): 'GOOD' | 'SECONDS' | 'SCRAP' | null {
  if (typeof value !== 'string') return null;
  const grade = value.trim().toUpperCase();
  return grade === 'GOOD' || grade === 'SECONDS' || grade === 'SCRAP' ? grade : null;
}

const allowedMovementTypes = [
  'RECEIPT',
  'ISSUE',
  'TRANSFER_DISPATCH',
  'TRANSFER_RECEIPT',
  'COUNT_ADJUSTMENT',
  'ADJUSTMENT',
  'REGRADE',
  'APPROVED_WRITE_OFF',
  'OPENING_STOCK',
] as const;

function parseDecimal(value: unknown): { text: string; scaled: bigint } | null {
  const text = String(value ?? '').trim();
  if (!/^-?\d+(?:\.\d{1,12})?$/.test(text)) return null;
  const negative = text.startsWith('-');
  const unsignedText = negative ? text.slice(1) : text;
  const [wholeText, fractionText = ''] = unsignedText.split('.');
  const whole = wholeText.replace(/^0+(?=\d)/, '');
  if (whole.length > 12) return null;
  let scaled = BigInt(whole) * DECIMAL_SCALE + BigInt(fractionText.padEnd(12, '0'));
  if (negative) scaled = -scaled;
  return { text: formatDecimal(scaled), scaled };
}

function formatDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / DECIMAL_SCALE;
  const fraction = (absolute % DECIMAL_SCALE).toString().padStart(12, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

function multiplyDecimals(quantity: bigint, factor: bigint): bigint {
  const product = quantity * factor;
  const negative = product < 0n;
  const absolute = negative ? -product : product;
  const rounded = (absolute + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  return negative ? -rounded : rounded;
}

function matchesExistingMovement(
  movement: {
    siteId: string;
    locationId: string;
    itemVariantId: string;
    actorId: string;
    movementType: string;
    grade: string;
    quantity: { toString(): string };
    unit: string;
    baseQuantity: { toString(): string };
    baseUnit: string;
    reference: string | null;
  },
  expected: {
    siteId: string;
    locationId: string;
    itemVariantId: string;
    actorId: string;
    movementType: string;
    grade: string;
    quantity: string;
    unit: string;
    baseQuantity: string;
    baseUnit: string;
    reference: string | null;
  },
) {
  return movement.siteId === expected.siteId
    && movement.locationId === expected.locationId
    && movement.itemVariantId === expected.itemVariantId
    && movement.actorId === expected.actorId
    && movement.movementType === expected.movementType
    && movement.grade === expected.grade
    && movement.quantity.toString() === expected.quantity
    && movement.unit.toUpperCase() === expected.unit.toUpperCase()
    && movement.baseQuantity.toString() === expected.baseQuantity
    && movement.baseUnit.toUpperCase() === expected.baseUnit.toUpperCase()
    && movement.reference === expected.reference;
}

// Create an append-only stock movement
router.post('/stock-movements', async (req, res) => {
  let expectedMovement: {
    siteId: string;
    locationId: string;
    itemVariantId: string;
    actorId: string;
    movementType: string;
    grade: string;
    quantity: string;
    unit: string;
    baseQuantity: string;
    baseUnit: string;
    reference: string | null;
  } | null = null;
  try {
    const auth = (req as AuthenticatedRequest).auth!;
    const {
      siteId,
      locationId,
      itemVariantId,
      movementType,
      quantity,
      unit,
      reference,
      idempotencyKey,
      grade: requestedGrade,
    } = req.body ?? {};
    const { companyId, staffId: actorId } = auth;

    const required = [
      companyId,
      siteId,
      locationId,
      itemVariantId,
      actorId,
      movementType,
      unit,
    ];

    if (required.some(
      value => typeof value !== 'string' || !value.trim()
    )) {
      return res.status(400).json({
        error: 'All required fields must be provided.',
      });
    }

    const movementTypeText = movementType.trim().toUpperCase();

    if (
      !allowedMovementTypes.includes(
        movementTypeText as (typeof allowedMovementTypes)[number]
      )
    ) {
      return res.status(400).json({
        error: 'Invalid movement type.',
      });
    }

    // Ordinary receipts retain the existing GOOD default. Opening stock
    // must explicitly state a verified grade; do not infer it from source data.
    const grade = parseGrade(
      requestedGrade === undefined && movementTypeText !== 'OPENING_STOCK'
        ? 'GOOD'
        : requestedGrade,
    );
    if (!grade) {
      return res.status(400).json({
        error: 'grade must be GOOD, SECONDS or SCRAP; opening stock requires an explicit grade.',
      });
    }

    if (movementTypeText === 'TRANSFER_DISPATCH' || movementTypeText === 'TRANSFER_RECEIPT') {
      return res.status(400).json({ error: 'Transfer movements must use the transfer workflow.' });
    }

    // Regrading needs paired, approved movements; never accept a standalone
    // REGRADE entry through this generic endpoint.
    if (movementTypeText === 'REGRADE') {
      return res.status(400).json({ error: 'Regrading requires the dedicated approval workflow.' });
    }

    if (movementTypeText === 'ISSUE' && grade !== 'GOOD') {
      return res.status(400).json({ error: 'Only GOOD stock can be issued as normal stock.' });
    }

    const unitText = unit.trim();
    const parsedQuantity = parseDecimal(quantity);
    if (!parsedQuantity || parsedQuantity.scaled === 0n) {
      return res.status(400).json({
        error: 'Quantity must be a non-zero decimal with at most 12 decimal places.',
      });
    }
    if (['RECEIPT', 'TRANSFER_RECEIPT', 'OPENING_STOCK'].includes(movementTypeText)
      && parsedQuantity.scaled < 0n) {
      return res.status(400).json({ error: `${movementTypeText} quantity must be positive.` });
    }
    if (['ISSUE', 'TRANSFER_DISPATCH', 'APPROVED_WRITE_OFF'].includes(movementTypeText)
      && parsedQuantity.scaled > 0n) {
      return res.status(400).json({ error: `${movementTypeText} quantity must be negative.` });
    }
    const quantityText = parsedQuantity.text;
    const idempotencyKeyText =
      typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
    if (movementTypeText === 'OPENING_STOCK' && !idempotencyKeyText) {
      return res.status(400).json({
        error: 'idempotencyKey is required for opening-stock movements.',
      });
    }

    // Verify that the item belongs to this company
    const item = await prisma.itemVariant.findFirst({
      where: {
        id: itemVariantId,
        companyId,
        isActive: true,
      },
      select: {
        id: true,
        baseUnit: true,
      },
    });

    if (!item) {
      return res.status(400).json({
        error: 'Item variant not found.',
      });
    }

    const baseUnit = item.baseUnit.trim();
    let conversionFactor = '1';
    let unitConversionId: string | null = null;
    let baseQuantityScaled = parsedQuantity.scaled;
    if (unitText.toUpperCase() !== baseUnit.toUpperCase()) {
      const conversions = await prisma.unitConversion.findMany({
        where: {
          companyId,
          itemVariantId,
          isActive: true,
          effectiveFrom: { lte: new Date() },
        },
        orderBy: { effectiveFrom: 'desc' },
      });
      const conversion = conversions.find((candidate) =>
        candidate.fromUnit.trim().toUpperCase() === unitText.toUpperCase()
        && candidate.toUnit.trim().toUpperCase() === baseUnit.toUpperCase(),
      );
      if (!conversion) {
        return res.status(400).json({
          error: 'Movement unit must match the item base unit or an active approved conversion.',
        });
      }
      const parsedFactor = parseDecimal(conversion.factor.toString());
      if (!parsedFactor || parsedFactor.scaled <= 0n) {
        return res.status(400).json({ error: 'The item unit conversion is invalid.' });
      }
      conversionFactor = parsedFactor.text;
      unitConversionId = conversion.id;
      baseQuantityScaled = multiplyDecimals(parsedQuantity.scaled, parsedFactor.scaled);
      if (baseQuantityScaled === 0n) {
        return res.status(400).json({ error: 'Converted base quantity is below supported precision.' });
      }
    }

    const baseQuantity = formatDecimal(baseQuantityScaled);
    const currentRequest = {
      siteId,
      locationId,
      itemVariantId,
      actorId,
      movementType: movementTypeText,
      grade,
      quantity: quantityText,
      unit: unitText,
      baseQuantity,
      baseUnit,
      reference: typeof reference === 'string' ? reference.trim() || null : null,
    };
    expectedMovement = currentRequest;

    if (idempotencyKeyText) {
      const existing = await prisma.stockMovement.findFirst({
        where: { companyId, idempotencyKey: idempotencyKeyText },
      });
      if (existing) {
        if (!matchesExistingMovement(existing, currentRequest)) {
          return res.status(409).json({
            error: 'idempotencyKey was already used for a different movement.',
          });
        }
        return res.status(200).json(existing);
      }
    }

    // Verify active staff actor
    const actor = await prisma.staff.findFirst({
      where: {
        id: actorId,
        companyId,
        isActive: true,
      },
    });

    if (!actor) {
      return res.status(400).json({
        error: 'Active staff actor not found.',
      });
    }

    // Verify staff site assignment
    const assignment = await prisma.staffSite.findUnique({
      where: {
        companyId_staffId_siteId: {
          companyId,
          staffId: actorId,
          siteId,
        },
      },
    });

    if (!assignment) {
      return res.status(403).json({
        error: 'Actor is not assigned to this site.',
      });
    }

    // Create immutable ledger entry
    const movement = await prisma.$transaction((tx) => tx.stockMovement.create({
      data: {
        companyId,
        siteId,
        locationId,
        itemVariantId,
        actorId,
        movementType: movementTypeText,
        grade,
        quantity: quantityText,
        unit: unitText,
        baseQuantity,
        baseUnit,
        conversionFactor,
        unitConversionId,
        idempotencyKey: idempotencyKeyText || null,
        reference: currentRequest.reference,
      },
    }));

    return res.status(201).json(movement);
  } catch (error) {
    const code =
      typeof error === 'object' &&
      error !== null &&
      'code' in error
        ? String((error as { code: unknown }).code)
        : '';

    if (code === 'P2003' || code === 'P2025') {
      return res.status(400).json({
        error: 'Invalid company, site, location or item reference.',
      });
    }

    if (
      code === 'P2002'
      && expectedMovement
      && typeof req.body?.idempotencyKey === 'string'
    ) {
      const companyId = (req as AuthenticatedRequest).auth?.companyId ?? '';
      const idempotencyKey = req.body.idempotencyKey.trim();
      const existing = await prisma.stockMovement.findFirst({
        where: { companyId, idempotencyKey },
      });
      if (existing) {
        if (matchesExistingMovement(existing, expectedMovement)) {
          return res.status(200).json(existing);
        }
        return res.status(409).json({ error: 'idempotencyKey was already used for a different movement.' });
      }
    }

    if (code === 'P2004'
      || (error instanceof Error && error.message.includes('Insufficient available stock'))) {
      return res.status(409).json({
        error: 'The movement violates a stock ledger rule, including the available stock balance.',
      });
    }

    console.error('Stock movement error:', error);

    return res.status(500).json({
      error: 'Failed to create stock movement.',
    });
  }
});

// Read stock ledger
router.get('/stock-movements', async (req, res) => {
  try {
    const companyId = (req as AuthenticatedRequest).auth!.companyId;

    const siteId =
      typeof req.query.siteId === 'string'
        ? req.query.siteId
        : undefined;

    const locationId =
      typeof req.query.locationId === 'string'
        ? req.query.locationId
        : undefined;

    const itemVariantId =
      typeof req.query.itemVariantId === 'string'
        ? req.query.itemVariantId
        : undefined;

    const movements = await prisma.stockMovement.findMany({
      where: {
        companyId,
        ...(siteId ? { siteId } : {}),
        ...(locationId ? { locationId } : {}),
        ...(itemVariantId ? { itemVariantId } : {}),
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: 100,
    });

    return res.json(movements);
  } catch (error) {
    console.error('Ledger fetch error:', error);

    return res.status(500).json({
      error: 'Failed to fetch stock ledger.',
    });
  }
});

// Showroom stock-on-hand: only GOOD stock, separately for each base unit.
router.get('/stock-on-hand', async (req, res) => {
  try {
    const companyId = (req as AuthenticatedRequest).auth!.companyId;

    const itemVariantId =
      typeof req.query.itemVariantId === 'string'
        ? req.query.itemVariantId
        : '';

    const locationId =
      typeof req.query.locationId === 'string'
        ? req.query.locationId
        : '';

    if (!itemVariantId || !locationId) {
      return res.status(400).json({
        error: 'itemVariantId and locationId are required.',
      });
    }

    const siteId =
      typeof req.query.siteId === 'string'
        ? req.query.siteId
        : undefined;

    const [balances, offcutRows] = await prisma.$transaction([prisma.stockMovement.groupBy({
      by: ['baseUnit'],
      orderBy: { baseUnit: 'asc' },
      where: {
        companyId,
        grade: 'GOOD',
        itemVariantId,
        locationId,
        ...(siteId ? { siteId } : {}),
      },
      _sum: { baseQuantity: true },
    }), prisma.offcut.findMany({
      where: {
        companyId,
        sale: { is: null },
        grade: 'GOOD',
        cuttingOperation: { sourceMovement: {
          itemVariantId, locationId, ...(siteId ? { siteId } : {}),
        } },
      },
      include: {
        observations: { orderBy: { sequence: 'desc' }, take: 1 },
      },
      orderBy: [{ lengthM: 'asc' }, { id: 'asc' }],
    })], { isolationLevel: 'RepeatableRead' });

    const offcuts = offcutRows.filter(row => row.observations[0]?.present !== false).map(row => ({
      id: row.id,
      cuttingOperationId: row.cuttingOperationId,
      grade: row.grade,
      quantity: 1,
      lengthM: row.lengthM.toString(),
      standardWeightKg: row.standardWeightKg?.toString() ?? null,
      sellable: row.grade === 'GOOD' && row.observations[0]?.present !== false,
      missingRequiresReconciliation: row.observations[0]?.present === false,
    }));

    return res.json({
      companyId,
      itemVariantId,
      locationId,
      offcuts, // Separate physical pieces; never add these to full-piece quantities.
      balances: balances.map(row => ({
        unit: row.baseUnit,
        quantity: row._sum?.baseQuantity?.toString() ?? '0',
      })),
    });
  } catch (error) {
    console.error('Stock balance error:', error);

    return res.status(500).json({
      error: 'Failed to calculate stock balance.',
    });
  }
});

// Physical stock report includes every grade, but explicitly labels
// the quantity's eligibility for normal showroom stock.
router.get('/stock-by-grade', async (req, res) => {
  try {
    const companyId = (req as AuthenticatedRequest).auth!.companyId;
    const itemVariantId = typeof req.query.itemVariantId === 'string'
      ? req.query.itemVariantId : '';
    const locationId = typeof req.query.locationId === 'string'
      ? req.query.locationId : '';
    const siteId = typeof req.query.siteId === 'string' ? req.query.siteId : undefined;

    if (!itemVariantId || !locationId) {
      return res.status(400).json({ error: 'itemVariantId and locationId are required.' });
    }

    const [balances, offcutRows] = await prisma.$transaction([prisma.stockMovement.groupBy({
      by: ['baseUnit', 'grade'],
      orderBy: [{ baseUnit: 'asc' }, { grade: 'asc' }],
      where: {
        companyId,
        itemVariantId,
        locationId,
        ...(siteId ? { siteId } : {}),
      },
      _sum: { baseQuantity: true },
    }), prisma.offcut.findMany({
      where: {
        companyId,
        sale: { is: null },
        cuttingOperation: { sourceMovement: {
          itemVariantId, locationId, ...(siteId ? { siteId } : {}),
        } },
      },
      include: {
        observations: { orderBy: { sequence: 'desc' }, take: 1 },
      },
      orderBy: [{ lengthM: 'asc' }, { id: 'asc' }],
    })], { isolationLevel: 'RepeatableRead' });

    const offcuts = offcutRows.map(row => ({
      id: row.id,
      cuttingOperationId: row.cuttingOperationId,
      grade: row.grade,
      quantity: 1,
      lengthM: row.lengthM.toString(),
      standardWeightKg: row.standardWeightKg?.toString() ?? null,
      sellable: row.grade === 'GOOD' && row.observations[0]?.present !== false,
      missingRequiresReconciliation: row.observations[0]?.present === false,
    }));

    return res.json({
      companyId,
      itemVariantId,
      locationId,
      offcuts, // Separate physical pieces; never add these to full-piece quantities.
      balances: balances.map(row => ({
        grade: row.grade,
        unit: row.baseUnit,
        quantity: row._sum?.baseQuantity?.toString() ?? '0',
        countsAsGoodStock: row.grade === 'GOOD',
      })),
    });
  } catch (error) {
    console.error('Stock grade report error:', error);
    return res.status(500).json({ error: 'Failed to calculate stock by grade.' });
  }
});

// Ledger records cannot be edited or deleted
router.put('/stock-movements/:id', (_req, res) =>
  res.status(405).json({
    error: 'Stock movements cannot be updated.',
  })
);

router.patch('/stock-movements/:id', (_req, res) =>
  res.status(405).json({
    error: 'Stock movements cannot be updated.',
  })
);

router.delete('/stock-movements/:id', (_req, res) =>
  res.status(405).json({
    error: 'Stock movements cannot be deleted.',
  })
);

export default router;
