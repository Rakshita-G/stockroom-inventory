import { Router, type Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';

const router = Router();
router.use(authenticate);
const DECIMAL_SCALE = 1_000_000_000_000n;
type TransferGrade = 'GOOD' | 'SECONDS' | 'SCRAP';

class ApiError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new ApiError(400, `${field} is required.`);
  return value.trim();
}

function decimal(value: unknown, field: string): { text: string; scaled: bigint } {
  const input = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,12})?$/.test(input)) {
    throw new ApiError(400, `${field} must be a positive decimal with at most 12 decimal places.`);
  }
  const [wholeText, fractionText = ''] = input.split('.');
  const whole = wholeText.replace(/^0+(?=\d)/, '');
  if (whole.length > 12) throw new ApiError(400, `${field} exceeds the supported quantity range.`);
  const scaled = BigInt(whole) * DECIMAL_SCALE + BigInt(fractionText.padEnd(12, '0'));
  if (scaled <= 0n) throw new ApiError(400, `${field} must be greater than zero.`);
  return { text: format(scaled), scaled };
}

function format(value: bigint): string {
  const whole = value / DECIMAL_SCALE;
  const fraction = (value % DECIMAL_SCALE).toString().padStart(12, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function parseGrade(value: unknown): TransferGrade {
  if (value === undefined) return 'GOOD';
  if (typeof value !== 'string') throw new ApiError(400, 'grade must be GOOD, SECONDS or SCRAP.');
  const grade = value.trim().toUpperCase();
  if (grade !== 'GOOD' && grade !== 'SECONDS' && grade !== 'SCRAP') {
    throw new ApiError(400, 'grade must be GOOD, SECONDS or SCRAP.');
  }
  return grade;
}

function sendError(res: Response, error: unknown) {
  if (error instanceof ApiError) return res.status(error.statusCode).json({ error: error.message });
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code) : '';
  if (code === 'P2002') return res.status(409).json({ error: 'A transfer with these lines already exists.' });
  if (code === 'P2003' || code === 'P2025') {
    return res.status(400).json({ error: 'One or more company, site, location, staff or item references are invalid.' });
  }
  if (code === 'P2034') return res.status(409).json({ error: 'The transfer changed concurrently. Reload it and try again.' });
  if (code === 'P2004' || (error instanceof Error && error.message.includes('Insufficient available stock'))) {
    return res.status(409).json({ error: 'There is not enough available stock to dispatch this transfer.' });
  }
  console.error('Transfers API error:', error);
  return res.status(500).json({ error: 'The transfer request could not be completed.' });
}

function identity(req: AuthenticatedRequest) {
  return { companyId: req.auth!.companyId, actorId: req.auth!.staffId };
}

async function assertAssigned(
  repo: Pick<typeof prisma, 'staff' | 'staffSite'>,
  companyId: string,
  actorId: string,
  siteId: string,
) {
  const actor = await repo.staff.findFirst({
    where: { id: actorId, companyId, isActive: true },
    select: { id: true },
  });
  if (!actor) throw new ApiError(400, 'Active staff actor not found.');
  const assignment = await repo.staffSite.findUnique({
    where: { companyId_staffId_siteId: { companyId, staffId: actorId, siteId } },
    select: { staffId: true },
  });
  if (!assignment) throw new ApiError(403, 'Actor is not assigned to this site.');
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

async function normalizeQuantity(
  repo: Pick<typeof prisma, 'unitConversion'>,
  companyId: string,
  itemVariantId: string,
  quantity: { text: string; scaled: bigint },
  unit: string,
  baseUnit: string,
) {
  const conversion = await currentConversion(repo, companyId, itemVariantId, unit, baseUnit);
  if (unit.trim().toUpperCase() !== baseUnit.trim().toUpperCase() && !conversion) {
    throw new ApiError(400, 'Transfer unit must match the item base unit or an active approved conversion.');
  }
  if (!conversion) return { baseQuantity: quantity.text, conversionFactor: '1', unitConversionId: null };
  const factor = decimal(conversion.factor.toString(), 'conversion factor');
  const product = quantity.scaled * factor.scaled;
  const rounded = (product + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  if (rounded <= 0n) throw new ApiError(400, 'Converted base quantity is below supported precision.');
  return { baseQuantity: format(rounded), conversionFactor: factor.text, unitConversionId: conversion.id };
}

function asTransferId(value: unknown) {
  return requiredString(value, 'transfer id');
}

router.post('/transfers', async (req, res) => {
  try {
    const body = isRecord(req.body) ? req.body : {};
    const { companyId, actorId } = identity(req as AuthenticatedRequest);
    const originSiteId = requiredString(body.originSiteId, 'originSiteId');
    const originLocationId = requiredString(body.originLocationId, 'originLocationId');
    const destinationSiteId = requiredString(body.destinationSiteId, 'destinationSiteId');
    const destinationLocationId = requiredString(body.destinationLocationId, 'destinationLocationId');
    const reference = typeof body.reference === 'string' ? body.reference.trim() || null : null;
    if (originSiteId === destinationSiteId && originLocationId === destinationLocationId) {
      throw new ApiError(400, 'Origin and destination must be different locations.');
    }
    if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 100) {
      throw new ApiError(400, 'A transfer must contain between 1 and 100 lines.');
    }

    const seen = new Set<string>();
    const lines = [];
    for (let index = 0; index < body.lines.length; index += 1) {
      const raw = body.lines[index];
      if (!isRecord(raw)) throw new ApiError(400, `lines[${index}] must be an object.`);
      const itemVariantId = requiredString(raw.itemVariantId, `lines[${index}].itemVariantId`);
      const unit = requiredString(raw.unit, `lines[${index}].unit`);
      const quantity = decimal(raw.quantity, `lines[${index}].quantity`);
      const grade = parseGrade(raw.grade);
      const lineKey = `${itemVariantId}:${grade}`;
      if (seen.has(lineKey)) throw new ApiError(400, 'Each item and grade can appear only once per transfer.');
      seen.add(lineKey);
      const item = await prisma.itemVariant.findFirst({
        where: { id: itemVariantId, companyId, isActive: true },
        select: { id: true, baseUnit: true },
      });
      if (!item) throw new ApiError(400, 'Each line must use an active item from this company.');
      const normalized = await normalizeQuantity(
        prisma, companyId, itemVariantId, quantity, unit, item.baseUnit,
      );
      lines.push({
        itemVariantId,
        grade,
        quantity: quantity.text,
        unit: unit.trim(),
        baseQuantity: normalized.baseQuantity,
        baseUnit: item.baseUnit,
        conversionFactor: normalized.conversionFactor,
        unitConversionId: normalized.unitConversionId,
      });
    }

    const [origin, destination] = await Promise.all([
      prisma.location.findFirst({ where: { id: originLocationId, companyId, siteId: originSiteId }, select: { id: true } }),
      prisma.location.findFirst({ where: { id: destinationLocationId, companyId, siteId: destinationSiteId }, select: { id: true } }),
    ]);
    if (!origin || !destination) throw new ApiError(400, 'Transfer locations must belong to the selected sites.');
    await assertAssigned(prisma, companyId, actorId, originSiteId);

    const transfer = await prisma.transfer.create({
      data: {
        companyId,
        originSiteId,
        originLocationId,
        destinationSiteId,
        destinationLocationId,
        createdById: actorId,
        reference,
        status: 'DRAFT',
        lines: { create: lines },
      },
      include: {
        lines: { orderBy: { id: 'asc' } },
        originSite: true,
        destinationSite: true,
      },
    });
    return res.status(201).json(transfer);
  } catch (error) {
    return sendError(res, error);
  }
});

router.get('/transfers', async (req, res) => {
  try {
    const { companyId } = identity(req as AuthenticatedRequest);
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    if (status && !['DRAFT', 'DISPATCHED', 'RECEIVED'].includes(status)) {
      throw new ApiError(400, 'status must be DRAFT, DISPATCHED or RECEIVED.');
    }
    const transfers = await prisma.transfer.findMany({
      where: { companyId, ...(status ? { status: status as 'DRAFT' | 'DISPATCHED' | 'RECEIVED' } : {}) },
      include: { lines: { orderBy: { id: 'asc' } }, originSite: true, destinationSite: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return res.json(transfers);
  } catch (error) {
    return sendError(res, error);
  }
});

router.get('/transfers/:id', async (req, res) => {
  try {
    const { companyId } = identity(req as AuthenticatedRequest);
    const transfer = await prisma.transfer.findFirst({
      where: { id: asTransferId(req.params.id), companyId },
      include: { lines: { orderBy: { id: 'asc' } }, originSite: true, destinationSite: true },
    });
    if (!transfer) throw new ApiError(404, 'Transfer not found.');
    return res.json(transfer);
  } catch (error) {
    return sendError(res, error);
  }
});

router.post('/transfers/:id/dispatch', async (req, res) => {
  try {
    const { companyId, actorId } = identity(req as AuthenticatedRequest);
    const transferId = asTransferId(req.params.id);
    const transfer = await prisma.$transaction(async (tx) => {
      const current = await tx.transfer.findFirst({
        where: { id: transferId, companyId },
        include: { lines: { orderBy: { id: 'asc' } } },
      });
      if (!current) throw new ApiError(404, 'Transfer not found.');
      if (current.status !== 'DRAFT') throw new ApiError(409, 'Only a draft transfer can be dispatched.');
      await assertAssigned(tx, companyId, actorId, current.originSiteId);
      const changed = await tx.transfer.updateMany({
        where: { id: current.id, companyId, status: 'DRAFT' },
        data: { status: 'DISPATCHED', dispatchedById: actorId, dispatchedAt: new Date() },
      });
      if (changed.count !== 1) throw new ApiError(409, 'The transfer status changed. Reload it before dispatching.');
      for (const line of current.lines) {
        await tx.stockMovement.create({
          data: {
            companyId,
            siteId: current.originSiteId,
            locationId: current.originLocationId,
            itemVariantId: line.itemVariantId,
            actorId,
            movementType: 'TRANSFER_DISPATCH',
            grade: line.grade,
            quantity: `-${line.quantity.toString()}`,
            unit: line.unit,
            baseQuantity: `-${line.baseQuantity.toString()}`,
            baseUnit: line.baseUnit,
            conversionFactor: line.conversionFactor,
            unitConversionId: line.unitConversionId,
            idempotencyKey: `transfer:${current.id}:dispatch:${line.id}`,
            reference: `Transfer ${current.id}${current.reference ? ` / ${current.reference}` : ''}`,
          },
        });
      }
      return tx.transfer.findFirstOrThrow({
        where: { id: current.id, companyId },
        include: { lines: { orderBy: { id: 'asc' } }, originSite: true, destinationSite: true },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return res.json(transfer);
  } catch (error) {
    return sendError(res, error);
  }
});

router.post('/transfers/:id/receive', async (req, res) => {
  try {
    const { companyId, actorId } = identity(req as AuthenticatedRequest);
    const transferId = asTransferId(req.params.id);
    const transfer = await prisma.$transaction(async (tx) => {
      const current = await tx.transfer.findFirst({
        where: { id: transferId, companyId },
        include: { lines: { orderBy: { id: 'asc' } } },
      });
      if (!current) throw new ApiError(404, 'Transfer not found.');
      if (current.status !== 'DISPATCHED') throw new ApiError(409, 'Only a dispatched transfer can be received.');
      await assertAssigned(tx, companyId, actorId, current.destinationSiteId);
      const changed = await tx.transfer.updateMany({
        where: { id: current.id, companyId, status: 'DISPATCHED' },
        data: { status: 'RECEIVED', receivedById: actorId, receivedAt: new Date() },
      });
      if (changed.count !== 1) throw new ApiError(409, 'The transfer status changed. Reload it before receiving.');
      for (const line of current.lines) {
        await tx.stockMovement.create({
          data: {
            companyId,
            siteId: current.destinationSiteId,
            locationId: current.destinationLocationId,
            itemVariantId: line.itemVariantId,
            actorId,
            movementType: 'TRANSFER_RECEIPT',
            grade: line.grade,
            quantity: line.quantity,
            unit: line.unit,
            baseQuantity: line.baseQuantity,
            baseUnit: line.baseUnit,
            conversionFactor: line.conversionFactor,
            unitConversionId: line.unitConversionId,
            idempotencyKey: `transfer:${current.id}:receive:${line.id}`,
            reference: `Transfer ${current.id}${current.reference ? ` / ${current.reference}` : ''}`,
          },
        });
      }
      return tx.transfer.findFirstOrThrow({
        where: { id: current.id, companyId },
        include: { lines: { orderBy: { id: 'asc' } }, originSite: true, destinationSite: true },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return res.json(transfer);
  } catch (error) {
    return sendError(res, error);
  }
});

router.get('/stock-in-transit', async (req, res) => {
  try {
    const { companyId } = identity(req as AuthenticatedRequest);
    const transfers = await prisma.transfer.findMany({
      where: { companyId, status: 'DISPATCHED' },
      include: {
        originSite: { select: { id: true, name: true, code: true } },
        destinationSite: { select: { id: true, name: true, code: true } },
        lines: {
          include: { itemVariant: { select: { id: true, code: true, name: true, baseUnit: true } } },
          orderBy: { id: 'asc' },
        },
      },
      orderBy: { dispatchedAt: 'asc' },
      take: 500,
    });
    const totals = new Map<string, { itemVariantId: string; itemCode: string; itemName: string; grade: TransferGrade; baseUnit: string; originSiteId: string; destinationSiteId: string; scaled: bigint }>();
    for (const transfer of transfers) {
      for (const line of transfer.lines) {
        const key = [line.itemVariantId, line.grade, line.baseUnit, transfer.originSiteId, transfer.destinationSiteId].join('|');
        const current = totals.get(key) ?? {
          itemVariantId: line.itemVariantId,
          itemCode: line.itemVariant.code,
          itemName: line.itemVariant.name,
          grade: line.grade as TransferGrade,
          baseUnit: line.baseUnit,
          originSiteId: transfer.originSiteId,
          destinationSiteId: transfer.destinationSiteId,
          scaled: 0n,
        };
        current.scaled += decimal(line.baseQuantity.toString(), 'base quantity').scaled;
        totals.set(key, current);
      }
    }
    return res.json({
      companyId,
      transfers,
      balances: Array.from(totals.values(), ({ scaled, ...balance }) => ({
        ...balance,
        quantity: format(scaled),
      })),
    });
  } catch (error) {
    return sendError(res, error);
  }
});

export default router;
