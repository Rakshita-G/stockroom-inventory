import { Router, type Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';

const router = Router();
router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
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

function decimal(value: unknown, field: string, allowZero = false): { text: string; scaled: bigint } {
  const input = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,12})?$/.test(input)) {
    throw new ApiError(400, `${field} must be a positive decimal with at most 12 decimal places.`);
  }
  const [wholeText, fractionText = ''] = input.split('.');
  const whole = wholeText.replace(/^0+(?=\d)/, '');
  if (whole.length > 12) throw new ApiError(400, `${field} exceeds the supported quantity range.`);
  const scaled = BigInt(whole) * DECIMAL_SCALE + BigInt(fractionText.padEnd(12, '0'));
  if (scaled < 0n || (!allowZero && scaled === 0n)) throw new ApiError(400, `${field} must be greater than zero.`);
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

function optionalText(value: unknown, field: string, max = 500): string | null {
  if (value == null || value === '') return null;
  const result = requiredString(value, field);
  if (result.length > max) throw new ApiError(400, field + ' is too long.');
  return result;
}
function pieces(value: unknown, field: string, allowZero = false) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,9}$/.test(text) || (!allowZero && Number(text) === 0)) throw new ApiError(400, field + ' must be a whole piece count.');
  return Number(text);
}
function steel(category: string | null) {
  return ['STEEL', 'STE'].includes((category ?? '').trim().toUpperCase());
}
function checkSteelQuantity(baseUnit: string, baseQuantity: bigint, count: number, kg: bigint) {
  const unit = baseUnit.trim().toUpperCase();
  if (['KG','KGS'].includes(unit) && baseQuantity !== kg) throw new ApiError(400, 'Steel KG quantity must equal recorded weight.');
  if (['MT','TON','TONNE'].includes(unit) && baseQuantity * 1000n !== kg) throw new ApiError(400, 'Steel MT quantity must equal recorded weight divided by 1000.');
  if (['NOS','NO','PCS','PIECE','PIECES'].includes(unit) && baseQuantity !== BigInt(count) * DECIMAL_SCALE) throw new ApiError(400, 'Steel piece quantity must equal physical piece count.');
  if (!['KG','KGS','MT','TON','TONNE','NOS','NO','PCS','PIECE','PIECES'].includes(unit)) throw new ApiError(400, 'Steel base unit must be verified before transfer.');
  if ((count === 0) !== (kg === 0n)) throw new ApiError(400, 'Steel weight and piece count must both be zero or both be positive.');
}
async function access(repo: Pick<typeof prisma, 'staff'>, companyId: string, actorId: string) {
  const actor = await repo.staff.findFirst({
    where: { companyId, id: actorId, isActive: true },
    select: { role: { select: { name: true } }, sites: { select: { siteId: true } } },
  });
  if (!actor) throw new ApiError(403, 'Active staff required.');
  const role = actor.role.name.trim().toLowerCase();
  const admin = ['admin','administrator'].includes(role);
  return { admin, yard: role === 'yard supervisor', canDispatch: admin || role === 'yard supervisor',
    canReceive: admin || ['yard supervisor','showroom manager'].includes(role), siteIds: actor.sites.map(s => s.siteId) };
}
function assertRole(allowed: boolean) {
  if (!allowed) throw new ApiError(403, 'Your role is not authorized for this transfer action.');
}
const includeDetails = {
  lines: { orderBy: { id: 'asc' as const }, include: { itemVariant: { select: { id: true, code: true, name: true, baseUnit: true, category: true } } } },
  originSite: { select: { id: true, name: true, code: true } },
  destinationSite: { select: { id: true, name: true, code: true } },
  originLocation: { select: { id: true, name: true, code: true } },
  destinationLocation: { select: { id: true, name: true, code: true } },
  createdBy: { select: { name: true } }, dispatchedBy: { select: { name: true } },
  receivedBy: { select: { name: true } }, closedBy: { select: { name: true } },
} as const;
function assignedWhere(siteIds: string[]) {
  return { OR: [{ originSiteId: { in: siteIds } }, { destinationSiteId: { in: siteIds } }] };
}
router.get('/transfers/context', async (req, res) => {
  try {
    const { companyId, actorId } = identity(req as AuthenticatedRequest);
    const auth = await access(prisma, companyId, actorId);
    const sites = await prisma.site.findMany({
      where: { companyId, ...(auth.canDispatch && auth.siteIds.length ? {} : { id: { in: auth.siteIds } }) },
      select: { id: true, name: true, code: true, locations: { select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } } },
      orderBy: { name: 'asc' },
    });
    const items = await prisma.itemVariant.findMany({ where: { companyId, isActive: true },
      select: { id: true, name: true, code: true, baseUnit: true, category: true }, orderBy: { name: 'asc' } });
    return res.json({ ...auth, sites, items });
  } catch (error) { return sendError(res, error); }
});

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
    const auth = await access(prisma, companyId, actorId);
    assertRole(auth.canDispatch);
    const originSiteId = requiredString(body.originSiteId, 'originSiteId');
    const originLocationId = requiredString(body.originLocationId, 'originLocationId');
    const destinationSiteId = requiredString(body.destinationSiteId, 'destinationSiteId');
    const destinationLocationId = requiredString(body.destinationLocationId, 'destinationLocationId');
    const reference = optionalText(body.reference, 'Reference', 200);
    const truckNumber = optionalText(body.truckNumber, 'Truck number', 100);
    const driverName = optionalText(body.driverName, 'Driver name', 150);
    const loadedBy = optionalText(body.loadedBy, 'Loaded by', 150);
    const weighbridgeSlip = optionalText(body.weighbridgeSlip, 'Dispatch weighbridge slip', 200);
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
        select: { id: true, baseUnit: true, category: true },
      });
      if (!item) throw new ApiError(400, 'Each line must use an active item from this company.');
      const normalized = await normalizeQuantity(
        prisma, companyId, itemVariantId, quantity, unit, item.baseUnit,
      );
      const measured = steel(item.category);
      const dispatchedPieces = measured ? pieces(raw.dispatchedPieces, 'Dispatched pieces') : null;
      const dispatchedWeightKg = measured ? decimal(raw.dispatchedWeightKg, 'Dispatched weight (kg)') : null;
      if (measured && dispatchedPieces !== null && dispatchedWeightKg) {
        if (!weighbridgeSlip) throw new ApiError(400, 'Steel dispatch requires its weighbridge slip.');
        checkSteelQuantity(item.baseUnit, decimal(normalized.baseQuantity, 'Base quantity').scaled, dispatchedPieces, dispatchedWeightKg.scaled);
      }
      lines.push({
        dispatchedPieces,
        dispatchedWeightKg: dispatchedWeightKg?.text ?? null,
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
        reference, truckNumber, driverName, loadedBy, weighbridgeSlip,
        status: 'DRAFT',
        lines: { create: lines },
      },
      include: includeDetails,
    });
    return res.status(201).json(transfer);
  } catch (error) {
    return sendError(res, error);
  }
});

router.get('/transfers', async (req, res) => {
  try {
    const { companyId, actorId } = identity(req as AuthenticatedRequest);
    const auth = await access(prisma, companyId, actorId);
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    if (status && !['DRAFT', 'DISPATCHED', 'RECEIVED'].includes(status)) {
      throw new ApiError(400, 'status must be DRAFT, DISPATCHED or RECEIVED.');
    }
    const transfers = await prisma.transfer.findMany({
      where: { companyId, ...assignedWhere(auth.siteIds), ...(status ? { status: status as 'DRAFT' | 'DISPATCHED' | 'RECEIVED' } : {}) },
      include: includeDetails,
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
    const { companyId, actorId } = identity(req as AuthenticatedRequest);
    const auth = await access(prisma, companyId, actorId);
    const transfer = await prisma.transfer.findFirst({
      where: { id: asTransferId(req.params.id), companyId, ...assignedWhere(auth.siteIds) },
      include: includeDetails,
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
        include: includeDetails,
      });
      if (!current) throw new ApiError(404, 'Transfer not found.');
      assertRole((await access(tx, companyId, actorId)).canDispatch);
      if (current.status !== 'DRAFT') throw new ApiError(409, 'Only a draft transfer can be dispatched.');
      await assertAssigned(tx, companyId, actorId, current.originSiteId);
      if (!current.truckNumber || !current.driverName || !current.loadedBy) throw new ApiError(400, 'Truck number, driver and loaded-by name must be recorded before dispatch.');
      if (current.lines.some(line => steel(line.itemVariant.category) && (line.dispatchedPieces === null || line.dispatchedWeightKg === null || !current.weighbridgeSlip))) throw new ApiError(400, 'Legacy steel draft lacks verified dispatch pieces/weight. Create a documented draft before dispatch.');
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
        include: includeDetails,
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
    const body = isRecord(req.body) ? req.body : {};
    const evidence = optionalText(body.receiptWeightEvidence, 'Receipt weight evidence', 200);
    const transfer = await prisma.$transaction(async (tx) => {
      const current = await tx.transfer.findFirst({ where: { id: transferId, companyId }, include: includeDetails });
      if (!current) throw new ApiError(404, 'Transfer not found.');
      assertRole((await access(tx, companyId, actorId)).canReceive);
      if (current.status !== 'DISPATCHED') throw new ApiError(409, 'Only a dispatched transfer can be received.');
      await assertAssigned(tx, companyId, actorId, current.destinationSiteId);
      if (!Array.isArray(body.lines) || body.lines.length !== current.lines.length) throw new ApiError(400, 'Record actual arrivals for every dispatched line.');
      const actuals = new Map<string, Record<string, unknown>>();
      for (const raw of body.lines) {
        if (!isRecord(raw)) throw new ApiError(400, 'Invalid receipt line.');
        const id = requiredString(raw.lineId, 'Transfer line');
        if (actuals.has(id)) throw new ApiError(400, 'Each receipt line must be recorded once.');
        actuals.set(id, raw);
      }
      const prepared = current.lines.map(line => {
        const raw = actuals.get(line.id);
        if (!raw) throw new ApiError(400, 'Record every dispatched line.');
        const received = decimal(raw.receivedQuantity, 'Actual quantity', true);
        const expected = decimal(line.quantity.toString(), 'Dispatched quantity');
        if (received.scaled > expected.scaled) throw new ApiError(400, 'Actual quantity cannot exceed dispatch. Hold and reconcile excess stock separately.');
        const factor = decimal(line.conversionFactor.toString(), 'Stored factor').scaled;
        const baseScaled = (received.scaled * factor + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
        if (received.scaled > 0n && baseScaled === 0n) throw new ApiError(400, 'Actual base quantity is below supported precision.');
        const measured = line.dispatchedWeightKg !== null || steel(line.itemVariant.category);
        let receivedPieces: number | null = null;
        let receivedWeightKg: string | null = null;
        let weightReview = false;
        let pieceDifference = false;
        let weightDifference = false;
        if (measured) {
          if (!evidence || line.dispatchedPieces === null || line.dispatchedWeightKg === null) throw new ApiError(400, 'Verified out/in weight evidence and piece count are required. Leave in transit until confirmed.');
          receivedPieces = pieces(raw.receivedPieces, 'Received pieces', true);
          const kg = decimal(raw.receivedWeightKg, 'Received weight (kg)', true);
          receivedWeightKg = kg.text;
          if (receivedPieces > line.dispatchedPieces) throw new ApiError(400, 'Received pieces cannot exceed dispatched pieces.');
          checkSteelQuantity(line.baseUnit, baseScaled, receivedPieces, kg.scaled);
          const out = decimal(line.dispatchedWeightKg.toString(), 'Dispatch weight').scaled;
          const diff = kg.scaled > out ? kg.scaled - out : out - kg.scaled;
          weightDifference = diff > 0n;
          weightReview = diff * 200n > out; // strictly above 0.5%
          pieceDifference = receivedPieces !== line.dispatchedPieces;
        }
        const requiresReview = received.scaled !== expected.scaled || pieceDifference || weightReview;
        const shortageReason = optionalText(raw.shortageReason, 'Difference reason');
        if ((requiresReview || weightDifference) && !shortageReason) throw new ApiError(400, 'A quantity, piece or weight difference needs a documented reason.');
        return { line, receivedQuantity: received.text, receivedBaseQuantity: format(baseScaled), receivedPieces, receivedWeightKg, shortageReason, weightReview, requiresReview };
      });
      const changed = await tx.transfer.updateMany({
        where: { id: current.id, companyId, status: 'DISPATCHED' },
        data: { status: 'RECEIVED', receivedById: actorId, receivedAt: new Date(), receiptWeightEvidence: evidence,
          requiresReview: prepared.some(row => row.requiresReview) },
      });
      if (changed.count !== 1) throw new ApiError(409, 'Transfer changed. Reload before receiving.');
      for (const { line, requiresReview: _review, ...actual } of prepared) {
        await tx.transferLine.update({ where: { id: line.id }, data: actual });
        if (actual.receivedQuantity === '0') continue;
        await tx.stockMovement.create({
          data: { companyId, siteId: current.destinationSiteId, locationId: current.destinationLocationId,
            itemVariantId: line.itemVariantId, actorId, movementType: 'TRANSFER_RECEIPT', grade: line.grade,
            quantity: actual.receivedQuantity, unit: line.unit, baseQuantity: actual.receivedBaseQuantity,
            baseUnit: line.baseUnit, conversionFactor: line.conversionFactor, unitConversionId: line.unitConversionId,
            idempotencyKey: `transfer:${current.id}:receive:${line.id}`,
            reference: `Transfer ${current.id}${current.reference ? ` / ${current.reference}` : ''}` },
        });
      }
      return tx.transfer.findFirstOrThrow({ where: { id: current.id, companyId }, include: includeDetails });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return res.json(transfer);
  } catch (error) { return sendError(res, error); }
});

router.post('/transfers/:id/close-review', async (req, res) => {
  try {
    const { companyId, actorId } = identity(req as AuthenticatedRequest);
    const id = asTransferId(req.params.id);
    const note = optionalText(isRecord(req.body) ? req.body.note : undefined, 'Closure note');
    if (!note) throw new ApiError(400, 'A closure note is required.');
    const result = await prisma.$transaction(async tx => {
      const auth = await access(tx, companyId, actorId);
      const current = await tx.transfer.findFirst({ where: { id, companyId }, include: includeDetails });
      if (!current) throw new ApiError(404, 'Transfer not found.');
      await assertAssigned(tx, companyId, actorId, current.originSiteId);
      assertRole(current.lines.some(line => line.weightReview) ? auth.yard : auth.yard || auth.admin);
      const changed = await tx.transfer.updateMany({ where: { id, companyId, status: 'RECEIVED', requiresReview: true, closedAt: null },
        data: { closureNote: note, closedById: actorId, closedAt: new Date() } });
      if (changed.count !== 1) throw new ApiError(409, 'No open discrepancy to close.');
      return tx.transfer.findFirstOrThrow({ where: { id, companyId }, include: includeDetails });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return res.json(result);
  } catch (error) { return sendError(res, error); }
});

router.get('/stock-in-transit', async (req, res) => {
  try {
    const { companyId, actorId } = identity(req as AuthenticatedRequest);
    const auth = await access(prisma, companyId, actorId);
    const transfers = await prisma.transfer.findMany({
      where: { companyId, status: 'DISPATCHED', ...assignedWhere(auth.siteIds) },
      include: includeDetails,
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
