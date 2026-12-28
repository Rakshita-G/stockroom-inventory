import { Router, type Response } from 'express';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';

const router = Router();
// Prevent sensitive responses from being stored in browser/proxy HTTP caches.
router.use(['/regrade-cost-evidence', '/regrade-requests', '/seconds-scrap-statement'], (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.use(authenticate);
const admins = ['admin', 'administrator'];
const supervisors = ['yard supervisor', 'showroom manager'];
// Fail closed while the client confirms which accounts/auditor roles are
// permitted to receive purchase-cost information. A site's assignment is
// still required independently of role.
function canReadCost(actorRole: string): boolean {
  return admins.includes(actorRole);
}
const reasons = ['BREAKAGE', 'WASTAGE_IN_CUTTING', 'MISCOUNT', 'FOUND', 'SAMPLE', 'THEFT_SUSPECTED', 'OTHER'];
class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function text(v: unknown, name: string, limit = 200): string {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > limit) throw new ApiError(400, name + ' is required.');
  return v.trim();
}
function units(v: unknown, decimals: number, integerDigits = 12): bigint {
  const s = String(v ?? '').trim();
  if (!new RegExp('^\\d{1,' + integerDigits + '}(?:\\.\\d{1,' + decimals + '})?$').test(s)) throw new ApiError(400, 'Invalid decimal.');
  const [w, f = ''] = s.split('.');
  const n = BigInt(w) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, '0'));
  if (n <= 0n) throw new ApiError(400, 'Quantity and documented unit cost must be positive.');
  return n;
}
function format(n: bigint, places: number) {
  const scale = 10n ** BigInt(places);
  const a = n < 0n ? -n : n;
  const f = (a % scale).toString().padStart(places, '0').replace(/0+$/, '');
  return (n < 0n ? '-' : '') + (a / scale).toString() + (f ? '.' + f : '');
}
function scaled(v: { toFixed(n: number): string }, places: number): bigint {
  return BigInt(v.toFixed(places).replace('.', ''));
}
function replyError(res: Response, e: unknown) {
  if (e instanceof ApiError) return res.status(e.status).json({ error: e.message });
  const code = typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : '';
  if (['P2002', 'P2034', 'P2004'].includes(code) || (e instanceof Error && /Insufficient available stock|Regrade exceeds|Regrade requires|23514/.test(e.message))) {
    return res.status(409).json({ error: 'Stock, receipt-cost allocation or approval conflict. Check the request and retry with the same key.' });
  }
  if (['P2003', 'P2025'].includes(code)) return res.status(400).json({ error: 'Invalid company-scoped reference.' });
  console.error('Regrade error:', e);
  return res.status(500).json({ error: 'Regrade operation failed.' });
}
async function role(tx: Prisma.TransactionClient, companyId: string, staffId: string, siteId?: string) {
  const actor = await tx.staff.findFirst({ where: { companyId, id: staffId, isActive: true }, include: { role: true } });
  if (!actor) throw new ApiError(403, 'Active staff required.');
  if (siteId && !await tx.staffSite.findFirst({ where: { companyId, staffId, siteId } })) throw new ApiError(403, 'Staff member is not assigned to the site.');
  return actor.role.name.trim().toLowerCase();
}
const serial = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
const include = { costEvidence: true, posting: true, movements: true } as const;
type RequestWithCost = Prisma.RegradeRequestGetPayload<{ include: typeof include }>;

async function postRegrade(tx: Prisma.TransactionClient, r: RequestWithCost, staffId: string, mode: 'ADMIN' | 'SUPERVISOR') {
  if (r.posting) return r;
  const e = r.costEvidence;
  const common = {
    companyId: r.companyId, siteId: e.siteId, locationId: e.locationId,
    itemVariantId: e.itemVariantId, actorId: staffId, movementType: 'REGRADE',
    unit: e.baseUnit, baseUnit: e.baseUnit, conversionFactor: '1',
    regradeRequestId: r.id, reference: 'REGRADE ' + r.id + ' / ' + r.reason,
  };
  await tx.stockMovement.create({ data: { ...common, grade: 'GOOD', quantity: r.quantity.negated(), baseQuantity: r.quantity.negated() } });
  await tx.stockMovement.create({ data: { ...common, grade: r.targetGrade, quantity: r.quantity, baseQuantity: r.quantity } });
  await tx.regradePosting.create({ data: { companyId: r.companyId, requestId: r.id, approvedById: staffId, approvalMode: mode } });
  return tx.regradeRequest.findFirstOrThrow({ where: { companyId: r.companyId, id: r.id }, include });
}
function response(r: RequestWithCost, discloseCost: boolean) {
  const status = r.posting ? 'POSTED' : 'PENDING_APPROVAL';
  if (discloseCost) return { ...r, status };
  // Explicit allow-list: never serialize the nested receipt evidence,
  // originalCost, approval-cost flag, source reference or fingerprint for
  // operational roles. Keep the opaque evidence ID for existing workflows.
  return {
    id: r.id,
    companyId: r.companyId,
    requesterId: r.requesterId,
    costEvidenceId: r.costEvidenceId,
    siteId: r.costEvidence.siteId,
    locationId: r.costEvidence.locationId,
    itemVariantId: r.costEvidence.itemVariantId,
    baseUnit: r.costEvidence.baseUnit,
    quantity: r.quantity,
    targetGrade: r.targetGrade,
    reason: r.reason,
    note: r.note,
    idempotencyKey: r.idempotencyKey,
    createdAt: r.createdAt,
    status,
    posting: r.posting ? {
      id: r.posting.id,
      requestId: r.posting.requestId,
      approvedById: r.posting.approvedById,
      approvalMode: r.posting.approvalMode,
      createdAt: r.posting.createdAt,
    } : null,
    movements: r.movements.map(m => ({
      id: m.id, grade: m.grade, movementType: m.movementType,
      quantity: m.quantity, unit: m.unit, baseQuantity: m.baseQuantity,
      baseUnit: m.baseUnit, createdAt: m.createdAt,
    })),
  };
}

// No cost estimate is accepted from the regrade requester. An administrator
// records the actual verified receipt document, applicable quantity and cost.
router.post('/regrade-cost-evidence', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const b = req.body ?? {};
    const siteId = text(b.siteId, 'siteId'), locationId = text(b.locationId, 'locationId'), itemVariantId = text(b.itemVariantId, 'itemVariantId');
    const sourceReference = text(b.sourceReference, 'Receipt/invoice line reference', 500);
    const unitCost = format(units(b.unitCost, 6), 6);
    const verifiedQuantity = format(units(b.verifiedQuantity, 12), 12);
    const result = await prisma.$transaction(async tx => {
      if (!admins.includes(await role(tx, companyId, staffId, siteId))) throw new ApiError(403, 'Administrator required for receipt cost verification.');
      const item = await tx.itemVariant.findFirst({ where: { companyId, id: itemVariantId, isActive: true } });
      const location = await tx.location.findFirst({ where: { companyId, siteId, id: locationId } });
      if (!item || !location) throw new ApiError(404, 'Item or location not found.');
      if (item.baseUnit !== item.baseUnit.trim()) throw new ApiError(400, 'Correct the item base unit before documenting cost.');
      return tx.regradeCostEvidence.create({ data: { companyId, siteId, locationId, itemVariantId, recordedById: staffId, sourceReference,
        unitCost, verifiedQuantity, baseUnit: item.baseUnit } });
    }, serial);
    return res.status(201).json(result);
  } catch (e) { return replyError(res, e); }
});

router.post('/regrade-requests', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const b = req.body ?? {};
    const costEvidenceId = text(b.costEvidenceId, 'costEvidenceId');
    const qty = units(b.quantity, 12);
    const quantity = format(qty, 12);
    const targetGrade = b.targetGrade;
    if (targetGrade !== 'SECONDS' && targetGrade !== 'SCRAP') throw new ApiError(400, 'Target must be SECONDS or SCRAP.');
    const reason = text(b.reason, 'reason').toUpperCase().replace(/ +/g, '_');
    if (!reasons.includes(reason)) throw new ApiError(400, 'Choose a documented adjustment reason.');
    const note = b.note == null || b.note === '' ? null : text(b.note, 'note', 500);
    if (reason === 'OTHER' && !note) throw new ApiError(400, 'OTHER requires a note.');
    const idempotencyKey = text(b.idempotencyKey, 'idempotencyKey', 100);
    const fingerprint = createHash('sha256').update(JSON.stringify([staffId, costEvidenceId, quantity, targetGrade, reason, note])).digest('hex');
    const result = await prisma.$transaction(async tx => {
      const e = await tx.regradeCostEvidence.findFirst({ where: { companyId, id: costEvidenceId } });
      if (!e) throw new ApiError(404, 'Verified cost evidence not found.');
      const actorRole = await role(tx, companyId, staffId, e.siteId);
      const previous = await tx.regradeRequest.findFirst({ where: { companyId, idempotencyKey }, include });
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new ApiError(409, 'Idempotency key reused with different data.');
        return { r: previous, replayed: true, discloseCost: canReadCost(actorRole) };
      }
      if (qty > scaled(e.verifiedQuantity, 12)) throw new ApiError(400, 'Quantity exceeds verified receipt-cost quantity.');
      const cost = qty * scaled(e.unitCost, 6);
      const u = e.baseUnit.trim().toUpperCase();
      // Other base units might conceal a weight/box threshold. Require admin,
      // rather than guess a conversion factor.
      const requiresAdminApproval = (u === 'BOX' && qty > 20n * 10n ** 12n)
        || (u === 'KG' && qty > 100n * 10n ** 12n)
        || !['BOX', 'KG'].includes(u) || cost > 10000n * 10n ** 18n;
      const r = await tx.regradeRequest.create({ data: { companyId, costEvidenceId, requesterId: staffId,
        quantity, targetGrade, reason, note, originalCost: format(cost, 18), requiresAdminApproval, idempotencyKey, fingerprint }, include });
      if (!requiresAdminApproval && (admins.includes(actorRole) || supervisors.includes(actorRole))) {
        return { r: await postRegrade(tx, r, staffId, admins.includes(actorRole) ? 'ADMIN' : 'SUPERVISOR'), replayed: false, discloseCost: canReadCost(actorRole) };
      }
      return { r, replayed: false, discloseCost: canReadCost(actorRole) };
    }, serial);
    return res.status(result.replayed ? 200 : 201).json({ ...response(result.r, result.discloseCost), replayed: result.replayed });
  } catch (e) { return replyError(res, e); }
});

router.post('/regrade-requests/:id/approve', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const id = text(req.params.id, 'request id');
    const result = await prisma.$transaction(async tx => {
      const r = await tx.regradeRequest.findFirst({ where: { companyId, id }, include });
      if (!r) throw new ApiError(404, 'Regrade request not found.');
      if (!admins.includes(await role(tx, companyId, staffId, r.costEvidence.siteId))) throw new ApiError(403, 'Administrator approval required.');
      return { r: await postRegrade(tx, r, staffId, 'ADMIN'), replayed: Boolean(r.posting) };
    }, serial);
    return res.json({ ...response(result.r, true), replayed: result.replayed });
  } catch (e) { return replyError(res, e); }
});

router.get('/regrade-requests', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const siteId = req.query.siteId == null ? undefined : text(req.query.siteId, 'siteId');
    const rows = await prisma.$transaction(async tx => {
      const actorRole = await role(tx, companyId, staffId, siteId);
      const assignments = await tx.staffSite.findMany({ where: { companyId, staffId }, select: { siteId: true } });
      const records = await tx.regradeRequest.findMany({ where: { companyId, costEvidence: { siteId: { in: siteId ? [siteId] : assignments.map(x => x.siteId) } } }, include, orderBy: { createdAt: 'desc' } });
      return records.map(r => response(r, canReadCost(actorRole)));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return res.json(rows);
  } catch (e) { return replyError(res, e); }
});

// Reconstruct current ledger condition at a selected UTC timestamp. Cost
// is exact only for buckets made entirely from documented regrade credits.
// Do not guess allocation when other grade movements have occurred.
router.get('/seconds-scrap-statement', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const siteId = req.query.siteId == null ? undefined : text(req.query.siteId, 'siteId');
    const category = req.query.category == null ? undefined : text(req.query.category, 'category');
    const rawDate = req.query.asOf == null ? null : text(req.query.asOf, 'asOf');
    const dateOnly = rawDate !== null && /^\d{4}-\d{2}-\d{2}$/.test(rawDate);
    const asOf = rawDate === null ? new Date() : new Date(dateOnly ? rawDate + 'T23:59:59.999+05:30' : rawDate);
    if (!Number.isFinite(asOf.getTime())) throw new ApiError(400, 'Use a valid ISO timestamp or YYYY-MM-DD.');
    if (dateOnly && new Date(asOf.getTime() + 330 * 60_000).toISOString().slice(0, 10) !== rawDate) throw new ApiError(400, 'Invalid date.');
    if (asOf.getTime() > Date.now()) {
      if (!dateOnly || rawDate !== new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)) throw new ApiError(400, 'Future dates are not allowed.');
      asOf.setTime(Date.now());
    }
    const data = await prisma.$transaction(async tx => {
      if (!canReadCost(await role(tx, companyId, staffId, siteId))) {
        throw new ApiError(403, 'Receipt costs and monetary statements are restricted to authorized administrators.');
      }
      const assignments = await tx.staffSite.findMany({ where: { companyId, staffId }, select: { siteId: true } });
      const siteIds = siteId ? [siteId] : assignments.map(x => x.siteId);
      const movements = await tx.stockMovement.findMany({
        where: { companyId, siteId: { in: siteIds }, grade: { in: ['SECONDS', 'SCRAP'] }, createdAt: { lte: asOf }, ...(category ? { itemVariant: { category } } : {}) },
        include: { site: true, itemVariant: true, regradeRequest: { include: { posting: { include: { approvedBy: { select: { name: true } } } }, costEvidence: true } } },
      });
      const offcuts = await tx.offcut.findMany({
        where: { companyId, grade: { in: ['SECONDS', 'SCRAP'] }, createdAt: { lte: asOf },
          OR: [{ sale: { is: null } }, { sale: { createdAt: { gt: asOf } } }],
          cuttingOperation: { sourceMovement: { siteId: { in: siteIds }, ...(category ? { itemVariant: { category } } : {}) } } },
        include: { cuttingOperation: { include: { sourceMovement: { include: { site: true, itemVariant: true } } } },
          observations: { where: { createdAt: { lte: asOf } }, orderBy: { sequence: 'desc' }, take: 1 } },
      });
      const company = await tx.company.findUniqueOrThrow({
        where: { id: companyId }, select: { id: true, name: true },
      });
      const sites = await tx.site.findMany({
        where: { companyId, id: { in: siteIds } },
        select: { id: true, name: true, code: true },
        orderBy: { name: 'asc' },
      });
      return { company, sites, movements, offcuts };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    type Bucket = { siteId: string; site: string; locationId: string; itemVariantId: string; item: string; category: string | null; grade: string; unit: string;
      quantity: bigint; cost: bigint; known: boolean; reasons: Set<string>; approvers: Set<string> };
    const buckets = new Map<string, Bucket>();
    for (const m of data.movements) {
      if (m.movementType === 'REGRADE' && (!m.regradeRequest?.posting || m.regradeRequest.posting.createdAt > asOf)) continue;
      const key = JSON.stringify([m.siteId, m.locationId, m.itemVariantId, m.grade, m.baseUnit]);
      const b: Bucket = buckets.get(key) ?? { siteId: m.siteId, site: m.site.name, locationId: m.locationId, itemVariantId: m.itemVariantId,
        item: m.itemVariant.name, category: m.itemVariant.category, grade: m.grade, unit: m.baseUnit,
        quantity: 0n, cost: 0n, known: true, reasons: new Set<string>(), approvers: new Set<string>() };
      b.quantity += scaled(m.baseQuantity, 12);
      const r = m.regradeRequest;
      if (m.movementType === 'REGRADE' && r?.posting && r.posting.createdAt <= asOf && m.baseQuantity.gt(0)) {
        b.cost += scaled(r.originalCost, 18); b.reasons.add(r.reason); b.approvers.add(r.posting.approvedBy.name);
      } else b.known = false;
      buckets.set(key, b);
    }
    type Row = { siteId: string; site: string; item: string; itemVariantId: string; category: string | null; locationId: string; grade: string; unit: string;
      quantity: string; originalCost: string | null; costValue: string | null; valuationStatus: string; reason: string; approvedBy: string | null;
      offcutId?: string; lengthM?: string; standardWeightKg?: string | null; countPresent?: boolean | null };
    const rows: Row[] = Array.from(buckets.values()).filter(b => b.quantity > 0n).map(b => ({
      siteId: b.siteId, site: b.site, locationId: b.locationId, itemVariantId: b.itemVariantId, item: b.item, category: b.category,
      grade: b.grade, unit: b.unit, quantity: format(b.quantity, 12), originalCost: b.known ? format(b.cost, 18) : null,
      costValue: b.grade === 'SCRAP' ? '0' : b.known ? format(b.cost * 5n, 19) : null,
      valuationStatus: b.known ? 'DOCUMENTED' : 'PENDING_RECONCILIATION',
      reason: b.known ? Array.from(b.reasons).join('; ') : 'Mixed or uncosted movements; reconciliation needed',
      approvedBy: b.known ? Array.from(b.approvers).join('; ') : null,
    }));
    for (const o of data.offcuts) {
      const cut = o.cuttingOperation, m = cut.sourceMovement;
      rows.push({ siteId: m.siteId, site: m.site.name, locationId: m.locationId, itemVariantId: m.itemVariantId,
        item: m.itemVariant.name, category: m.itemVariant.category, grade: o.grade, unit: 'OFFCUT', quantity: '1',
        offcutId: o.id, lengthM: o.lengthM.toString(), standardWeightKg: o.standardWeightKg?.toString() ?? null,
        originalCost: null, costValue: o.grade === 'SCRAP' ? '0' : null, valuationStatus: 'PENDING_RECONCILIATION',
        reason: cut.remainderNote ?? 'WASTAGE_IN_CUTTING', approvedBy: null, countPresent: o.observations[0]?.present ?? null });
    }
    // Decimal totals by site. Never add quantities from different units.
    const totals = new Map<string, { site: string; knownCost: bigint; unresolvedRows: number; quantities: Map<string, bigint> }>();
    for (const r of rows) {
      const t = totals.get(r.siteId) ?? { site: r.site, knownCost: 0n, unresolvedRows: 0, quantities: new Map<string, bigint>() };
      if (r.costValue !== null) { const [w, f = ''] = r.costValue.split('.'); t.knownCost += BigInt(w) * 10n ** 19n + BigInt(f.padEnd(19, '0')); }
      if (r.valuationStatus !== 'DOCUMENTED') t.unresolvedRows++;
      t.quantities.set(r.unit, (t.quantities.get(r.unit) ?? 0n) + units(r.quantity, 12, 30));
      totals.set(r.siteId, t);
    }
    return res.json({ company: data.company, sites: data.sites, asOf: asOf.toISOString(), currency: 'INR', rows,
      totalsBySite: Array.from(totals.entries()).map(([id, t]) => ({ siteId: id, site: t.site, knownCostValue: format(t.knownCost, 19),
        unresolvedRows: t.unresolvedRows, valuationComplete: t.unresolvedRows === 0,
        quantities: Array.from(t.quantities.entries()).map(([unit, quantity]) => ({ unit, quantity: format(quantity, 12) })) })),
      note: 'Ledger and recorded offcuts as of timestamp. Unknown costs are not estimated; reconcile against physical count and receipt evidence.' });
  } catch (e) { return replyError(res, e); }
});
export default router;
