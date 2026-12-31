import { Router } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();

const allowedMovementTypes = [
  'RECEIPT',
  'ISSUE',
  'TRANSFER_DISPATCH',
  'TRANSFER_RECEIPT',
  'COUNT_ADJUSTMENT',
  'ADJUSTMENT',
  'REGRADE',
  'APPROVED_WRITE_OFF',
] as const;

// Create an append-only stock movement
router.post('/stock-movements', async (req, res) => {
  try {
    const {
      companyId,
      siteId,
      locationId,
      itemVariantId,
      actorId,
      movementType,
      quantity,
      unit,
      reference,
    } = req.body ?? {};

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
        allowedTypes: allowedMovementTypes,
      });
    }

    const unitText = unit.trim();

    const quantityText = String(quantity ?? '').trim();

    if (
      !/^-?\d+(\.\d{1,12})?$/.test(quantityText) ||
      !Number.isFinite(Number(quantityText)) ||
      Number(quantityText) === 0
    ) {
      return res.status(400).json({
        error: 'Quantity must be a non-zero decimal with at most 12 decimal places.',
      });
    }

    // Validate optional reference field
    if (
      reference !== undefined &&
      reference !== null &&
      typeof reference !== 'string'
    ) {
      return res.status(400).json({
        error: 'Reference must be a string.',
      });
    }

    // Verify that the item belongs to this company
    const item = await prisma.itemVariant.findFirst({
      where: {
        id: itemVariantId,
        companyId,
      },
      select: {
        id: true,
      },
    });

    if (!item) {
      return res.status(400).json({
        error: 'Item variant not found.',
      });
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
    const movement = await prisma.stockMovement.create({
      data: {
        companyId,
        siteId,
        locationId,
        itemVariantId,
        actorId,
        movementType: movementTypeText,
        quantity: quantityText,
        unit: unitText,
        reference:
          typeof reference === 'string'
            ? reference.trim() || null
            : null,
      },
    });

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

    console.error('Stock movement error:', error);

    return res.status(500).json({
      error: 'Failed to create stock movement.',
    });
  }
});

// Read stock ledger
router.get('/stock-movements', async (req, res) => {
  try {
    const companyId =
      typeof req.query.companyId === 'string'
        ? req.query.companyId
        : '';

    if (!companyId) {
      return res.status(400).json({
        error: 'companyId is required.',
      });
    }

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

// Calculate stock-on-hand separately for each unit
router.get('/stock-on-hand', async (req, res) => {
  try {
    const companyId =
      typeof req.query.companyId === 'string'
        ? req.query.companyId
        : '';

    const itemVariantId =
      typeof req.query.itemVariantId === 'string'
        ? req.query.itemVariantId
        : '';

    const locationId =
      typeof req.query.locationId === 'string'
        ? req.query.locationId
        : '';

    if (!companyId || !itemVariantId || !locationId) {
      return res.status(400).json({
        error: 'companyId, itemVariantId and locationId are required.',
      });
    }

    const siteId =
      typeof req.query.siteId === 'string'
        ? req.query.siteId
        : undefined;

    const balances = await prisma.stockMovement.groupBy({
      by: ['unit'],
      where: {
        companyId,
        itemVariantId,
        locationId,
        ...(siteId ? { siteId } : {}),
      },
      _sum: {
        quantity: true,
      },
    });

    return res.json({
      companyId,
      itemVariantId,
      locationId,
      balances: balances.map(row => ({
        unit: row.unit,
        quantity: row._sum.quantity?.toString() ?? '0',
      })),
    });
  } catch (error) {
    console.error('Stock balance error:', error);

    return res.status(500).json({
      error: 'Failed to calculate stock balance.',
    });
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