import { Router, type Response } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();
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
    const companyId = requiredString(body.companyId, 'companyId');
    const siteId = requiredString(body.siteId, 'siteId');
    const actorId = requiredString(body.actorId, 'actorId');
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
    const companyId = requiredString(req.query.companyId, 'companyId');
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
    const companyId = requiredString(body.companyId, 'companyId');
    const actorId = requiredString(body.actorId, 'actorId');
    const purchaseOrderLineId = requiredString(body.purchaseOrderLineId, 'purchaseOrderLineId');
    const locationId = requiredString(body.locationId, 'locationId');
    const received = decimalToScaled(body.quantity, 'quantity');
    const reference = typeof body.reference === 'string' ? body.reference.trim() || null : null;
    const orderId = requiredString(req.params.id, 'purchase order id');

    const result = await prisma.$transaction(async (tx) => {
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
        data: { companyId, purchaseOrderId: order.id, actorId, reference },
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

      return { receipt, stockMovement: movement, purchaseOrder: updatedOrder };
    });

    return res.status(201).json({
      ...result,
      purchaseOrder: withOpenQuantities(result.purchaseOrder),
    });
  } catch (error) {
    return sendError(res, error);
  }
});

export default router;
