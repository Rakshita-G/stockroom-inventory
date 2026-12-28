import { Router } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';

const router = Router();
router.use(authenticate);

class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, `${field} is required.`);
  }
  return value.trim();
}

function parseGrade(value: unknown): 'GOOD' | 'SECONDS' | 'SCRAP' {
  const grade = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (grade !== 'GOOD' && grade !== 'SECONDS' && grade !== 'SCRAP') {
    throw new ApiError(400, 'grade must be GOOD, SECONDS or SCRAP.');
  }
  return grade;
}

function parseQuantity(value: unknown): Prisma.Decimal {
  const text = String(value ?? '').trim();

  if (!/^\d{1,12}(\.\d{1,12})?$/.test(text)) {
    throw new ApiError(400, 'Quantity must be a non-negative decimal with at most 12 decimal places.');
  }

  return new Prisma.Decimal(text);
}

async function assertActorAssigned(
  tx: Prisma.TransactionClient,
  companyId: string,
  siteId: string,
  actorId: string,
) {
  const actor = await tx.staff.findFirst({
    where: { id: actorId, companyId, isActive: true },
    select: { id: true },
  });

  if (!actor) {
    throw new ApiError(400, 'Active staff actor not found.');
  }

  const assignment = await tx.staffSite.findUnique({
    where: {
      companyId_staffId_siteId: {
        companyId,
        staffId: actorId,
        siteId,
      },
    },
  });

  if (!assignment) {
    throw new ApiError(403, 'Staff member is not assigned to this site.');
  }
}

async function getSystemQuantity(
  tx: Prisma.TransactionClient,
  companyId: string,
  siteId: string,
  locationId: string,
  itemVariantId: string,
  unit: string,
  grade: 'GOOD' | 'SECONDS' | 'SCRAP',
): Promise<Prisma.Decimal> {
  const result = await tx.stockMovement.aggregate({
    where: {
      companyId,
      siteId,
      locationId,
      itemVariantId,
      baseUnit: unit,
      grade,
    },
    _sum: { baseQuantity: true },
  });

  return result._sum.baseQuantity ?? new Prisma.Decimal(0);
}

function authIdentity(req: AuthenticatedRequest) {
  return { companyId: req.auth!.companyId, actorId: req.auth!.staffId };
}

// Create a physical stock count.
router.post('/stock-counts', async (req, res) => {
  try {
    const body = req.body ?? {};

    const { companyId, actorId } = authIdentity(req as AuthenticatedRequest);
    const siteId = requiredString(body.siteId, 'siteId');
    const locationId = requiredString(body.locationId, 'locationId');
    const itemVariantId = requiredString(body.itemVariantId, 'itemVariantId');
    const countedQuantity = parseQuantity(body.countedQuantity);
    const grade = parseGrade(body.grade === undefined ? 'GOOD' : body.grade);

    const result = await prisma.$transaction(
      async tx => {
        await assertActorAssigned(tx, companyId, siteId, actorId);

        const location = await tx.location.findFirst({
          where: { id: locationId, companyId, siteId },
        });

        if (!location) {
          throw new ApiError(400, 'Location does not belong to this company and site.');
        }

        const item = await tx.itemVariant.findFirst({
          where: { id: itemVariantId, companyId, isActive: true },
        });

        if (!item) {
          throw new ApiError(400, 'Active item variant not found.');
        }

        const unit = item.baseUnit;

        if (
          typeof body.unit === 'string' &&
          body.unit.trim().toLowerCase() !== unit.trim().toLowerCase()
        ) {
          throw new ApiError(400, `Count must use the item's base unit: ${unit}.`);
        }

        const systemQuantity = await getSystemQuantity(
          tx,
          companyId,
          siteId,
          locationId,
          itemVariantId,
          unit,
          grade,
        );

        const difference = countedQuantity.minus(systemQuantity);

        const status = difference.isZero()
          ? 'NO_DIFFERENCE'
          : 'PENDING';

        const count = await tx.stockCount.create({
          data: {
            companyId,
            siteId,
            locationId,
            itemVariantId,
            actorId,
            countedQuantity,
            grade,
            systemQuantity,
            difference,
            unit,
            status,
          },
        });

        return count;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return res.status(error.statusCode).json({ error: error.message });
    }

    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : '';

    if (code === 'P2034') {
      return res.status(409).json({
        error: 'Stock changed during count creation. Please retry.',
      });
    }

    console.error('Stock count creation error:', error);
    return res.status(500).json({ error: 'Failed to create stock count.' });
  }
});

// Approve a pending count and create exactly one adjustment movement.
router.post('/stock-counts/:id/approve', async (req, res) => {
  try {
    const body = req.body ?? {};

    const { companyId, actorId: approverId } = authIdentity(req as AuthenticatedRequest);
    const countId = requiredString(req.params.id, 'count id');

    const result = await prisma.$transaction(
      async tx => {
        const count = await tx.stockCount.findFirst({
          where: { id: countId, companyId },
        });

        if (!count) {
          throw new ApiError(404, 'Stock count not found.');
        }

        if (count.status !== 'PENDING') {
          throw new ApiError(409, 'Only pending counts can be approved.');
        }

        if (count.grade === 'UNCLASSIFIED') {
          throw new ApiError(409, 'Historical unclassified counts cannot be approved; create a new grade-specific count after reconciliation.');
        }

        await assertActorAssigned(
          tx,
          companyId,
          count.siteId,
          approverId,
        );

        // Do not apply a stale count if stock changed after it was recorded.
        const currentQuantity = await getSystemQuantity(
          tx,
          companyId,
          count.siteId,
          count.locationId,
          count.itemVariantId,
          count.unit,
          count.grade,
        );

        if (!currentQuantity.equals(count.systemQuantity)) {
          throw new ApiError(
            409,
            'Stock changed after this count was recorded. Please create a new count.',
          );
        }

        if (count.difference.isZero()) {
          throw new ApiError(400, 'A count without a difference does not need approval.');
        }

        const movement = await tx.stockMovement.create({
          data: {
            companyId,
            siteId: count.siteId,
            locationId: count.locationId,
            itemVariantId: count.itemVariantId,
            actorId: approverId,
            movementType: 'ADJUSTMENT',
            grade: count.grade,
            quantity: count.difference,
            unit: count.unit,
            baseQuantity: count.difference,
            baseUnit: count.unit,
            conversionFactor: '1',
            unitConversionId: null,
            idempotencyKey: `stock-count:${count.id}`,
            reference: `Stock count ${count.id}`,
          },
        });

        const updated = await tx.stockCount.updateMany({
          where: {
            id: count.id,
            companyId,
            status: 'PENDING',
            adjustmentMovementId: null,
          },
          data: {
            status: 'APPROVED',
            approvedById: approverId,
            approvedAt: new Date(),
            adjustmentMovementId: movement.id,
          },
        });

        if (updated.count !== 1) {
          throw new ApiError(409, 'This count has already been approved.');
        }

        return {
          countId: count.id,
          status: 'APPROVED',
          adjustmentMovement: movement,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    return res.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return res.status(error.statusCode).json({ error: error.message });
    }

    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : '';

    if (code === 'P2034' || code === 'P2002') {
      return res.status(409).json({
        error: 'The count changed or was approved concurrently. Please reload it.',
      });
    }

    console.error('Stock count approval error:', error);
    return res.status(500).json({ error: 'Failed to approve stock count.' });
  }
});

export default router;
