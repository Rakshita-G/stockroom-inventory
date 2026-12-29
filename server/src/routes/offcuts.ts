import { Router, type Response } from 'express';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';

const router = Router();
router.use(authenticate);

type Grade = 'GOOD' | 'SECONDS' | 'SCRAP';
class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function bad(message: string): never { throw new ApiError(400, message); }
function requiredText(value: unknown, label: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) bad(`${label} is required (maximum ${max} characters).`);
  return value.trim();
}
function optionalText(value: unknown, label: string, max = 500): string | null {
  return value === undefined || value === null || value === '' ? null : requiredText(value, label, max);
}
function six(value: unknown, label: string, allowZero = false): bigint {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (!/^\d{1,6}(?:\.\d{1,6})?$/.test(text)) bad(`${label} must be a decimal with at most six places and six integer digits.`);
  const [whole, fraction = ''] = text.split('.');
  const n = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  if (!allowZero && n === 0n) bad(`${label} must be positive.`);
  return n;
}
function fmt(n: bigint, places: number): string {
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const scale = 10n ** BigInt(places);
  const fraction = (abs % scale).toString().padStart(places, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${abs / scale}${fraction ? `.${fraction}` : ''}`;
}
function grade(value: unknown): Grade {
  if (value === 'GOOD' || value === 'SECONDS' || value === 'SCRAP') return value;
  return bad('Grade must be GOOD, SECONDS or SCRAP.');
}
function errorResponse(res: Response, error: unknown) {
  if (error instanceof ApiError) return res.status(error.status).json({ error: error.message });
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  if (code === 'P2002' || code === 'P2034') {
    return res.status(409).json({ error: 'Concurrent or conflicting operation. Retry with the same idempotency key.' });
  }
  if (code === 'P2003' || code === 'P2025') return res.status(400).json({ error: 'Invalid company-scoped stock reference.' });
  if (code === 'P2004' || (error instanceof Error && error.message.includes('Insufficient available stock'))) {
    return res.status(409).json({ error: 'Stock or cutting rule rejected the operation.' });
  }
  console.error('Offcut operation failed:', error);
  return res.status(500).json({ error: 'Offcut operation failed.' });
}

async function activeActor(tx: Prisma.TransactionClient, companyId: string, actorId: string) {
  const staff = await tx.staff.findFirst({
    where: { id: actorId, companyId, isActive: true },
    include: { role: { select: { name: true } } },
  });
  if (!staff) throw new ApiError(403, 'Active staff account required.');
  return staff;
}
async function requireAdmin(tx: Prisma.TransactionClient, companyId: string, actorId: string) {
  const staff = await activeActor(tx, companyId, actorId);
  if (!['administrator', 'admin'].includes(staff.role.name.trim().toLowerCase())) {
    throw new ApiError(403, 'Administrator approval is required to configure cutting.');
  }
}
async function requireSiteAssignment(tx: Prisma.TransactionClient, companyId: string, actorId: string, siteId: string) {
  await activeActor(tx, companyId, actorId);
  const assignment = await tx.staffSite.findFirst({ where: { companyId, staffId: actorId, siteId } });
  if (!assignment) throw new ApiError(403, 'Staff member is not assigned to this site.');
}

// Configuration only: an administrator marks an existing site as a cutting yard.
// No existing site is assumed to be a yard by the migration.
router.patch('/cutting-yards/:siteId', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const siteId = requiredText(req.params.siteId, 'siteId');
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') bad('enabled must be true or false.');
    const site = await prisma.$transaction(async tx => {
      await requireAdmin(tx, companyId, staffId);
      const found = await tx.site.findFirst({ where: { companyId, id: siteId } });
      if (!found) throw new ApiError(404, 'Site not found.');
      return tx.site.update({ where: { id: found.id }, data: { isCuttingYard: enabled } });
    });
    return res.json(site);
  } catch (error) { return errorResponse(res, error); }
});

// Only approved values may be entered by the administrator. For TMT the
// standard kg/metre is mandatory; for pipes it is required if stocked by KG.
router.post('/cutting-profiles', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const itemVariantId = requiredText(req.body?.itemVariantId, 'itemVariantId');
    const material = req.body?.material;
    if (material !== 'TMT' && material !== 'PIPE') bad('material must be TMT or PIPE.');
    const full = six(req.body?.fullLengthM ?? (material === 'TMT' ? '12' : '6'), 'fullLengthM');
    const kgPerM = req.body?.standardKgPerM == null ? null : six(req.body.standardKgPerM, 'standardKgPerM');
    const approvalReference = requiredText(req.body?.approvalReference, 'approvalReference', 500);
    if (material === 'TMT' && kgPerM === null) bad('The approved standard kg per metre is required for TMT.');
    const profile = await prisma.$transaction(async tx => {
      await requireAdmin(tx, companyId, staffId);
      const item = await tx.itemVariant.findFirst({ where: { companyId, id: itemVariantId, isActive: true } });
      if (!item) throw new ApiError(404, 'Item not found.');
      if (item.baseUnit.trim().toUpperCase() === 'KG' && kgPerM === null) bad('KG-stocked items need an approved standard kg per metre.');
      return tx.cuttingProfile.create({ data: {
        companyId, itemVariantId, material, fullLengthM: fmt(full, 6),
        standardKgPerM: kgPerM === null ? null : fmt(kgPerM, 6),
        approvalReference, approvedById: staffId,
      } });
    });
    return res.status(201).json(profile);
  } catch (error) { return errorResponse(res, error); }
});

router.get('/cutting-profiles', async (req, res) => {
  try {
    const { companyId } = (req as AuthenticatedRequest).auth!;
    const itemVariantId = req.query.itemVariantId === undefined ? undefined : requiredText(req.query.itemVariantId, 'itemVariantId');
    return res.json(await prisma.cuttingProfile.findMany({
      where: { companyId, ...(itemVariantId ? { itemVariantId } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
  } catch (error) { return errorResponse(res, error); }
});

// One request cuts ONE complete GOOD piece, with one or more issued lengths.
// A separate offcut record receives its remaining length. No fraction of a
// piece is posted as normal stock; no measured offcut weight is accepted.
router.post('/cutting-operations', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const siteId = requiredText(req.body?.siteId, 'siteId');
    const locationId = requiredText(req.body?.locationId, 'locationId');
    const itemVariantId = requiredText(req.body?.itemVariantId, 'itemVariantId');
    const idempotencyKey = requiredText(req.body?.idempotencyKey, 'idempotencyKey', 100);
    const reference = requiredText(req.body?.reference, 'delivery slip or cutting reference', 500);
    // An interactive client may pin the approved profile it displayed.
    // Older callers remain valid without this field.
    const expectedProfileId = req.body?.expectedProfileId === undefined ? null : requiredText(req.body.expectedProfileId, 'expectedProfileId');
    if (req.body?.measuredWeightKg !== undefined || req.body?.weightKg !== undefined || req.body?.standardKgPerM !== undefined) {
      bad('Weight is calculated using the approved profile, not request-supplied weights.');
    }
    const inputs: unknown = req.body?.cutLengthsM;
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 100) bad('Supply between 1 and 100 cut lengths.');
    const lengths = inputs.map((v: unknown) => six(v, 'cut length'));
    const issuedLength = lengths.reduce((sum, n) => sum + n, 0n);
    const canonicalLengths = lengths.map(n => fmt(n, 6));
    const condition = req.body?.remainderCondition === undefined ? null : grade(req.body.remainderCondition);
    const note = optionalText(req.body?.remainderNote, 'remainderNote');
    const fingerprint = createHash('sha256').update(JSON.stringify([
      staffId, siteId, locationId, itemVariantId, canonicalLengths, condition, note, reference,
      ...(expectedProfileId ? [expectedProfileId] : []),
    ])).digest('hex');

    const result = await prisma.$transaction(async tx => {
      await requireSiteAssignment(tx, companyId, staffId, siteId);
      const previous = await tx.cuttingOperation.findFirst({
        where: { companyId, idempotencyKey }, include: { offcut: true, sourceMovement: true, profile: true },
      });
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new ApiError(409, 'Idempotency key already used for a different cut.');
        return { cut: previous, replayed: true };
      }
      const location = await tx.location.findFirst({
        where: { companyId, siteId, id: locationId, site: { isCuttingYard: true } },
      });
      if (!location) bad('Location must belong to an enabled cutting yard in your company.');
      const item = await tx.itemVariant.findFirst({ where: { companyId, id: itemVariantId, isActive: true } });
      if (!item) throw new ApiError(404, 'Item not found.');
      const profile = await tx.cuttingProfile.findFirst({
        where: { companyId, itemVariantId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (!profile) bad('No approved cutting profile. Configure the client-approved length and weight first.');
      if (expectedProfileId && profile.id !== expectedProfileId) throw new ApiError(409, 'The approved cutting profile has changed. Refresh and verify the current standard before posting.');
      const full = six(profile.fullLengthM.toFixed(6), 'approved full length');
      if (issuedLength > full) bad('Total issued length exceeds one full piece.');
      const remainder = full - issuedLength;
      const minimum = profile.material === 'TMT' ? 1_000_000n : 500_000n;
      let remainderGrade: Grade | null = null;
      let remainderNote: string | null = null;
      if (remainder > 0n) {
        if (remainder < minimum) {
          remainderGrade = 'SCRAP';
          remainderNote = note ? `Below confirmed minimum. ${note}` : 'Below confirmed minimum usable length.';
        } else {
          if (!condition) bad('Confirm the physical condition of the remainder: GOOD, SECONDS or SCRAP.');
          if (condition !== 'GOOD' && !note) bad('A damaged remainder requires a reason.');
          remainderGrade = condition;
          remainderNote = note;
        }
      } else if (condition !== null || note !== null) {
        bad('There is no remainder to classify.');
      }

      const rate = profile.standardKgPerM === null ? null : six(profile.standardKgPerM.toFixed(6), 'approved kg per metre');
      // Length and kg/m use six decimal places; their product is exact at 12.
      const fullWeight = rate === null ? null : fmt(full * rate, 12);
      const issuedWeight = rate === null ? null : fmt(issuedLength * rate, 12);
      const remainderWeight = rate === null ? null : fmt(remainder * rate, 12);

      const baseUnit = item.baseUnit;
      const canonicalUnit = baseUnit.trim().toUpperCase();
      let debit: string;
      if (canonicalUnit === 'KG') {
        if (fullWeight === null) bad('An approved standard kg per metre is required for KG stock.');
        debit = fullWeight;
      } else if (canonicalUnit === 'NOS' || canonicalUnit === 'PCS') {
        debit = '1';
      } else if (['M', 'MTR', 'RMT'].includes(canonicalUnit)) {
        debit = fmt(full, 6);
      } else {
        bad('Unsupported full-piece base unit; confirm its conversion before cutting.');
      }

      const movement = await tx.stockMovement.create({ data: {
        companyId, siteId, locationId, itemVariantId, actorId: staffId,
        grade: 'GOOD', movementType: 'ISSUE', quantity: '-' + debit, unit: baseUnit,
        baseQuantity: '-' + debit, baseUnit, conversionFactor: '1',
        idempotencyKey: 'cutting:' + idempotencyKey, reference,
      } });
      const cut = await tx.cuttingOperation.create({ data: {
        companyId, itemVariantId, profileId: profile.id, sourceMovementId: movement.id,
        idempotencyKey, fingerprint, reference, cutLengthsM: canonicalLengths,
        fullLengthM: fmt(full, 6), issuedLengthM: fmt(issuedLength, 6), remainderLengthM: fmt(remainder, 6),
        minimumOffcutM: fmt(minimum, 6), fullWeightKg: fullWeight, issuedWeightKg: issuedWeight,
        remainderWeightKg: remainderWeight, remainderGrade, remainderNote,
      } });
      if (remainderGrade) {
        await tx.offcut.create({ data: {
          companyId, cuttingOperationId: cut.id,
          lengthM: fmt(remainder, 6), standardWeightKg: remainderWeight, grade: remainderGrade,
        } });
      }
      const complete = await tx.cuttingOperation.findFirstOrThrow({
        where: { companyId, id: cut.id }, include: { offcut: true, sourceMovement: true, profile: true },
      });
      return { cut: complete, replayed: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) { return errorResponse(res, error); }
});

const offcutInclude = {
  cuttingOperation: { include: {
    profile: { select: { id: true, itemVariantId: true, material: true, standardKgPerM: true, approvalReference: true } },
    sourceMovement: { select: { id: true, itemVariantId: true, siteId: true, locationId: true, actorId: true, baseQuantity: true, baseUnit: true, reference: true } },
  } },
  sale: true,
  observations: { orderBy: { sequence: 'desc' }, take: 1 },
} satisfies Prisma.OffcutInclude;

function isSellable(row: { grade: string; sale: unknown; observations: { present: boolean }[] }) {
  return row.grade === 'GOOD' && !row.sale && row.observations[0]?.present !== false;
}

async function offcutList(companyId: string, query: Record<string, unknown>, goodOnly: boolean) {
  const siteId = query.siteId === undefined ? undefined : requiredText(query.siteId, 'siteId');
  const locationId = query.locationId === undefined ? undefined : requiredText(query.locationId, 'locationId');
  const itemVariantId = query.itemVariantId === undefined ? undefined : requiredText(query.itemVariantId, 'itemVariantId');
  const minLength = query.minLengthM === undefined ? undefined : fmt(six(query.minLengthM, 'minLengthM', true), 6);
  const gradeFilter = goodOnly ? 'GOOD' : query.grade === undefined ? undefined : grade(query.grade);
  const rows = await prisma.offcut.findMany({
    where: {
      companyId, sale: { is: null },
      ...(gradeFilter ? { grade: gradeFilter } : {}),
      ...(minLength === undefined ? {} : { lengthM: { gte: minLength } }),
      cuttingOperation: { sourceMovement: {
        ...(siteId ? { siteId } : {}), ...(locationId ? { locationId } : {}),
        ...(itemVariantId ? { itemVariantId } : {}),
      } },
    },
    include: offcutInclude, orderBy: [{ lengthM: 'asc' }, { id: 'asc' }],
  });
  return rows.filter(row => !goodOnly || isSellable(row)).map(row => ({
    ...row,
    quantity: 1,
    sellable: isSellable(row),
    lastCountPresent: row.observations[0]?.present ?? null,
    stockStatus: row.observations[0]?.present === false ? 'MISSING_REQUIRES_RECONCILIATION' : 'IN_STOCK',
  }));
}

// Available stock search never includes damaged, scrap, sold or missing pieces.
router.get('/offcuts', async (req, res) => {
  try {
    const { companyId } = (req as AuthenticatedRequest).auth!;
    const rows = await offcutList(companyId, req.query, true);
    return res.json({ count: rows.length, rows });
  } catch (error) { return errorResponse(res, error); }
});

// Internal yard inventory displays all unsold grades separately and labels
// missing observations. It is not a normal sales-availability endpoint.
router.get('/offcuts/inventory', async (req, res) => {
  try {
    const { companyId } = (req as AuthenticatedRequest).auth!;
    const rows = await offcutList(companyId, req.query, false);
    const countsByGrade = ['GOOD', 'SECONDS', 'SCRAP'].map(grade => ({
      grade,
      recordedCount: rows.filter(row => row.grade === grade).length,
      missingCount: rows.filter(row => row.grade === grade && row.lastCountPresent === false).length,
      sellableCount: rows.filter(row => row.grade === grade && row.sellable).length,
    }));
    return res.json({ count: rows.length, countsByGrade, rows });
  } catch (error) { return errorResponse(res, error); }
});

router.get('/cutting-operations', async (req, res) => {
  try {
    const { companyId } = (req as AuthenticatedRequest).auth!;
    const itemVariantId = req.query.itemVariantId === undefined ? undefined : requiredText(req.query.itemVariantId, 'itemVariantId');
    const cuts = await prisma.cuttingOperation.findMany({
      where: { companyId, ...(itemVariantId ? { itemVariantId } : {}) },
      include: { profile: true, sourceMovement: true, offcut: { include: { sale: true, observations: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return res.json(cuts);
  } catch (error) { return errorResponse(res, error); }
});

// Count one physical offcut by ID. Missing stock is held from normal sale;
// no inventory write-off occurs without an approved discrepancy workflow.
router.post('/offcuts/:id/count', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const offcutId = requiredText(req.params.id, 'offcutId');
    const idempotencyKey = requiredText(req.body?.idempotencyKey, 'idempotencyKey', 100);
    const present = req.body?.present;
    if (typeof present !== 'boolean') bad('present must be true or false.');
    const note = optionalText(req.body?.note, 'note');
    if (!present && !note) bad('Record a reason/note for a missing offcut.');
    const result = await prisma.$transaction(async tx => {
      const offcut = await tx.offcut.findFirst({ where: { companyId, id: offcutId }, include: offcutInclude });
      if (!offcut) throw new ApiError(404, 'Offcut not found.');
      await requireSiteAssignment(tx, companyId, staffId, offcut.cuttingOperation.sourceMovement.siteId);
      const previous = await tx.offcutObservation.findFirst({ where: { companyId, idempotencyKey } });
      if (previous) {
        if (previous.offcutId !== offcutId || previous.actorId !== staffId || previous.present !== present || previous.note !== note) {
          throw new ApiError(409, 'Idempotency key already used for another count.');
        }
        return { observation: previous, replayed: true };
      }
      if (offcut.sale) throw new ApiError(409, 'Sold offcuts cannot be counted as current stock.');
      const observation = await tx.offcutObservation.create({ data: { companyId, offcutId, actorId: staffId, idempotencyKey, present, note } });
      return { observation, replayed: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) { return errorResponse(res, error); }
});

// Whole-offcut issue against a delivery reference; the original full piece
// has already been debited, so this sale does not debit it a second time.
router.post('/offcuts/:id/sell', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const offcutId = requiredText(req.params.id, 'offcutId');
    const idempotencyKey = requiredText(req.body?.idempotencyKey, 'idempotencyKey', 100);
    const reference = requiredText(req.body?.reference, 'delivery slip reference', 500);
    const result = await prisma.$transaction(async tx => {
      const offcut = await tx.offcut.findFirst({ where: { companyId, id: offcutId }, include: offcutInclude });
      if (!offcut) throw new ApiError(404, 'Offcut not found.');
      await requireSiteAssignment(tx, companyId, staffId, offcut.cuttingOperation.sourceMovement.siteId);
      const previous = await tx.offcutSale.findFirst({ where: { companyId, idempotencyKey } });
      if (previous) {
        if (previous.offcutId !== offcutId || previous.actorId !== staffId || previous.reference !== reference) {
          throw new ApiError(409, 'Idempotency key already used for a different offcut sale.');
        }
        return { sale: previous, replayed: true };
      }
      if (!isSellable(offcut)) throw new ApiError(409, 'Offcut is damaged, scrap, sold or reported missing.');
      const sale = await tx.offcutSale.create({ data: { companyId, offcutId, actorId: staffId, idempotencyKey, reference } });
      return { sale, replayed: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) { return errorResponse(res, error); }
});

export default router;
