import { Router, type Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';

const router = Router();
router.use(authenticate);
const DECIMAL_SCALE = 1_000_000_000_000n;

class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, `${field} is required.`);
  }
  return value.trim();
}

function decimalToScaled(
  value: unknown,
  field: string,
  allowZero = false,
): { text: string; scaled: bigint } {
  const text = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,12})?$/.test(text)) {
    throw new ApiError(400, `${field} must be a positive decimal with at most 12 decimal places.`);
  }

  const [wholeText, fractionText = ''] = text.split('.');
  const whole = wholeText.replace(/^0+(?=\d)/, '');
  if (whole.length > 12) {
    throw new ApiError(400, `${field} exceeds the supported quantity range.`);
  }

  const scaled = BigInt(whole) * DECIMAL_SCALE + BigInt(fractionText.padEnd(12, '0'));
  if (scaled < 0n || (!allowZero && scaled === 0n)) {
    throw new ApiError(400, `${field} must be ${allowZero ? 'zero or greater' : 'greater than zero'}.`);
  }

  return { text: formatScaled(scaled), scaled };
}

function formatScaled(value: bigint): string {
  const whole = value / DECIMAL_SCALE;
  const fraction = (value % DECIMAL_SCALE).toString().padStart(12, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function withOpenQuantities<T extends {
  lines: Array<{ orderedQuantity: unknown; receivedQuantity: unknown }>;
}>(order: T) {
  return {
    ...order,
    lines: order.lines.map((line) => {
      const ordered = decimalToScaled(line.orderedQuantity, 'ordered quantity').scaled;
      const received = decimalToScaled(line.receivedQuantity, 'received quantity', true);
      return {
        ...line,
        openQuantity: formatScaled(ordered - received.scaled),
      };
    }),
  };
}

function sendError(res: Response, error: unknown) {
  if (error instanceof ApiError) {
    return res.status(error.statusCode).json({ error: error.message, ...error.details });
  }

  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';

  if (code === 'P2002') {
    return res.status(409).json({ error: 'A record with these details already exists.' });
  }
  if (code === 'P2003' || code === 'P2025') {
    return res.status(400).json({ error: 'One or more company, site, location, staff or item references are invalid.' });
  }
  if (code === 'P2034') {
    return res.status(409).json({ error: 'The order changed during this receipt. Please reload it and try again.' });
  }

  console.error('Receiving API error:', error);
  return res.status(500).json({ error: 'The receiving request could not be completed.' });
}

function authIdentity(req: AuthenticatedRequest) {
  const auth = req.auth!;
  return { companyId: auth.companyId, actorId: auth.staffId };
}

function resolveBaseQuantity(
  quantity: { text: string; scaled: bigint },
  unit: string,
  baseUnit: string,
  conversion: { id: string; factor: { toString(): string } } | null,
) {
  if (unit.trim().toUpperCase() === baseUnit.trim().toUpperCase()) {
    return { baseQuantity: quantity.text, baseUnit, conversionFactor: '1', unitConversionId: null };
  }
  if (!conversion) throw new ApiError(400, 'Purchase order unit must match the item base unit or an active approved conversion.');

  const factor = decimalToScaled(conversion.factor.toString(), 'conversion factor');
  const product = quantity.scaled * factor.scaled;
  const absolute = product < 0n ? -product : product;
  const scaled = (absolute + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  if (scaled === 0n) throw new ApiError(400, 'Converted base quantity is below supported precision.');
  return {
    baseQuantity: formatScaled(scaled),
    baseUnit,
    conversionFactor: factor.text,
    unitConversionId: conversion.id,
  };
}

async function currentConversion(
  repo: Pick<typeof prisma, 'unitConversion'>,
  companyId: string,
  itemVariantId: string,
  unit: string,
  baseUnit: string,
) {
  if (unit.trim().toUpperCase() === baseUnit.trim().toUpperCase()) return null;
  const conversions = await repo.unitConversion.findMany({
    where: { companyId, itemVariantId, isActive: true, effectiveFrom: { lte: new Date() } },
    orderBy: { effectiveFrom: 'desc' },
  });
  return conversions.find((conversion) =>
    conversion.fromUnit.trim().toUpperCase() === unit.trim().toUpperCase()
    && conversion.toUnit.trim().toUpperCase() === baseUnit.trim().toUpperCase(),
  ) ?? null;
}

async function assertActorAssigned(companyId: string, actorId: string, siteId: string) {
  const actor = await prisma.staff.findFirst({
    where: { id: actorId, companyId, isActive: true },
    select: { id: true },
  });
  if (!actor) throw new ApiError(400, 'Active staff actor not found.');

  const assignment = await prisma.staffSite.findUnique({
    where: { companyId_staffId_siteId: { companyId, staffId: actorId, siteId } },
    select: { staffId: true },
  });
  if (!assignment) throw new ApiError(403, 'Actor is not assigned to this site.');
}

router.post('/purchase-orders', async (req, res) => {
  try {
    const body = isRecord(req.body) ? req.body : {};
    const { companyId, actorId } = authIdentity(req as AuthenticatedRequest);
    const siteId = requiredString(body.siteId, 'siteId');
    const orderNumber = requiredString(body.orderNumber, 'orderNumber');
    const supplierName = typeof body.supplierName === 'string' ? body.supplierName.trim() : null;

    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      throw new ApiError(400, 'At least one purchase order line is required.');
    }

    const lines = body.lines.map((value, index) => {
      if (!isRecord(value)) throw new ApiError(400, `lines[${index}] must be an object.`);
      const itemVariantId = requiredString(value.itemVariantId, `lines[${index}].itemVariantId`);
      const unit = requiredString(value.unit, `lines[${index}].unit`);
      const orderedQuantity = decimalToScaled(value.orderedQuantity, `lines[${index}].orderedQuantity`);
      return { itemVariantId, unit, orderedQuantity: orderedQuantity.text };
    });

    for (const line of lines) {
      const item = await prisma.itemVariant.findFirst({
        where: { id: line.itemVariantId, companyId, isActive: true },
        select: { id: true, baseUnit: true },
      });
      if (!item) throw new ApiError(400, 'An active item from this company is required for each line.');
      if (line.unit.trim().toUpperCase() !== item.baseUnit.trim().toUpperCase()
        && !await currentConversion(prisma, companyId, item.id, line.unit, item.baseUnit)) {
        throw new ApiError(400, 'Purchase order unit must match the item base unit or an active approved conversion.');
      }
    }

    await assertActorAssigned(companyId, actorId, siteId);

    const order = await prisma.purchaseOrder.create({
      data: {
        companyId,
        siteId,
        orderNumber,
        supplierName: supplierName || null,
        status: 'OPEN',
        lines: { create: lines },
      },
      include: { lines: true },
    });

    return res.status(201).json(withOpenQuantities(order));
  } catch (error) {
    return sendError(res, error);
  }
});

router.get('/purchase-orders/:id', async (req, res) => {
  try {
    const { companyId } = authIdentity(req as AuthenticatedRequest);
    const id = requiredString(req.params.id, 'purchase order id');
    const order = await prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: { lines: { orderBy: { id: 'asc' } }, receipts: { include: { lines: true } } },
    });

    if (!order) throw new ApiError(404, 'Purchase order not found.');
    return res.json(withOpenQuantities(order));
  } catch (error) {
    return sendError(res, error);
  }
});

router.post('/purchase-orders/:id/receipts', async (req, res) => {
  try {
    const body = isRecord(req.body) ? req.body : {};
    const { companyId, actorId } = authIdentity(req as AuthenticatedRequest);
    const idempotencyKey = requiredString(body.idempotencyKey, 'idempotencyKey');
    const purchaseOrderLineId = requiredString(body.purchaseOrderLineId, 'purchaseOrderLineId');
    const locationId = requiredString(body.locationId, 'locationId');
    const received = decimalToScaled(body.quantity, 'quantity');
    const reference = typeof body.reference === 'string' ? body.reference.trim() || null : null;
    const orderId = requiredString(req.params.id, 'purchase order id');

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.purchaseReceipt.findFirst({
        where: { companyId, idempotencyKey },
        include: { lines: true },
      });
      if (existing) {
        const receiptLine = existing.lines.length === 1 ? existing.lines[0] : null;
        const sameRequest = existing.purchaseOrderId === orderId
          && existing.actorId === actorId
          && existing.reference === reference
          && receiptLine?.purchaseOrderLineId === purchaseOrderLineId
          && receiptLine.locationId === locationId
          && receiptLine.quantity.toString() === received.text;
        if (!sameRequest || !receiptLine) {
          throw new ApiError(409, 'idempotencyKey was already used for a different receipt.');
        }
        const [stockMovement, purchaseOrder] = await Promise.all([
          tx.stockMovement.findUnique({ where: { id: receiptLine.stockMovementId } }),
          tx.purchaseOrder.findFirst({
            where: { id: orderId, companyId },
            include: { lines: { orderBy: { id: 'asc' } } },
          }),
        ]);
        if (!stockMovement || !purchaseOrder) throw new ApiError(404, 'The original receipt could not be found.');
        return { receipt: existing, stockMovement, purchaseOrder, replayed: true };
      }

      const order = await tx.purchaseOrder.findFirst({
        where: { id: orderId, companyId },
        include: { lines: true },
      });
      if (!order) throw new ApiError(404, 'Purchase order not found.');

      const line = order.lines.find((candidate) => candidate.id === purchaseOrderLineId);
      if (!line) throw new ApiError(404, 'Purchase order line not found.');

      const actor = await tx.staff.findFirst({
        where: { id: actorId, companyId, isActive: true },
        select: { id: true },
      });
      if (!actor) throw new ApiError(400, 'Active staff actor not found.');

      const assignment = await tx.staffSite.findUnique({
        where: { companyId_staffId_siteId: { companyId, staffId: actorId, siteId: order.siteId } },
        select: { staffId: true },
      });
      if (!assignment) throw new ApiError(403, 'Actor is not assigned to this site.');

      const location = await tx.location.findFirst({
        where: { id: locationId, companyId, siteId: order.siteId },
        select: { id: true },
      });
      if (!location) throw new ApiError(400, 'Location must belong to the purchase order site.');

      const item = await tx.itemVariant.findFirst({
        where: { id: line.itemVariantId, companyId, isActive: true },
        select: { id: true, baseUnit: true },
      });
      if (!item) throw new ApiError(400, 'The purchase order item is no longer active.');
      const conversion = await currentConversion(tx, companyId, item.id, line.unit, item.baseUnit);
      const normalized = resolveBaseQuantity(received, line.unit, item.baseUnit, conversion);

      const ordered = decimalToScaled(line.orderedQuantity, 'ordered quantity').scaled;
      const alreadyReceived = decimalToScaled(line.receivedQuantity, 'received quantity', true).scaled;
      const remaining = ordered - alreadyReceived;
      if (received.scaled > remaining) {
        throw new ApiError(400, 'Receipt quantity exceeds the quantity still open on this order line.', {
          orderedQuantity: formatScaled(ordered),
          receivedQuantity: formatScaled(alreadyReceived),
          remainingQuantity: formatScaled(remaining),
        });
      }

      const newReceived = alreadyReceived + received.scaled;
      const updatedLine = await tx.purchaseOrderLine.updateMany({
        where: {
          id: line.id,
          companyId,
          purchaseOrderId: order.id,
          receivedQuantity: line.receivedQuantity,
        },
        data: { receivedQuantity: formatScaled(newReceived) },
      });
      if (updatedLine.count !== 1) {
        throw new ApiError(409, 'The order line changed during this receipt. Reload it and try again.');
      }

      const receipt = await tx.purchaseReceipt.create({
        data: { companyId, purchaseOrderId: order.id, actorId, reference, idempotencyKey },
      });
      const movement = await tx.stockMovement.create({
        data: {
          companyId,
          siteId: order.siteId,
          locationId,
          itemVariantId: line.itemVariantId,
          actorId,
          movementType: 'RECEIPT',
          quantity: received.text,
          unit: line.unit,
          baseQuantity: normalized.baseQuantity,
          baseUnit: normalized.baseUnit,
          conversionFactor: normalized.conversionFactor,
          unitConversionId: normalized.unitConversionId,
          idempotencyKey: `receiving:${idempotencyKey}`,
          reference: `PO ${order.orderNumber} / Receipt ${receipt.id}${reference ? ` / ${reference}` : ''}`,
        },
      });
      await tx.purchaseReceiptLine.create({
        data: {
          companyId,
          purchaseOrderId: order.id,
          receiptId: receipt.id,
          purchaseOrderLineId: line.id,
          siteId: order.siteId,
          locationId,
          stockMovementId: movement.id,
          quantity: received.text,
        },
      });

      const orderLines = await tx.purchaseOrderLine.findMany({
        where: { companyId, purchaseOrderId: order.id },
      });
      const allReceived = orderLines.every((orderLine) =>
        decimalToScaled(orderLine.receivedQuantity, 'received quantity').scaled >=
        decimalToScaled(orderLine.orderedQuantity, 'ordered quantity').scaled,
      );
      const anyReceived = orderLines.some((orderLine) =>
        decimalToScaled(orderLine.receivedQuantity, 'received quantity', true).scaled > 0n,
      );
      const status = allReceived ? 'RECEIVED' : anyReceived ? 'PARTIALLY_RECEIVED' : 'OPEN';
      const updatedOrder = await tx.purchaseOrder.update({
        where: { id: order.id },
        data: { status },
        include: { lines: { orderBy: { id: 'asc' } } },
      });

      return { receipt, stockMovement: movement, purchaseOrder: updatedOrder, replayed: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return res.status(result.replayed ? 200 : 201).json({
      ...result,
      purchaseOrder: withOpenQuantities(result.purchaseOrder),
    });
  } catch (error) {
    return sendError(res, error);
  }
});

export default router;
