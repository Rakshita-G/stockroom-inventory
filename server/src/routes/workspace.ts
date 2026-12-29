import { Router, type Request, type Response } from 'express';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';
import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';

const router = Router();
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
router.use(authenticate);
const pageSize = 25;

function query(req: Request, res: Response) {
  const { siteId, page = '1' } = req.query;
  if (typeof siteId !== 'string' || !siteId.trim() || typeof page !== 'string' ||
      !/^\d{1,5}$/.test(page) || Number(page) < 1) {
    res.status(400).json({ error: 'Select an assigned site and a valid page.' });
    return null;
  }
  const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
  return { companyId, staffId, siteId, page: Number(page) };
}

router.get('/purchase-orders', async (req, res) => {
  const scope = query(req, res);
  if (!scope) return;
  try {
    const { companyId, staffId, siteId, page } = scope;
    const data = await prisma.$transaction(async tx => {
      const access = await tx.staffSite.findFirst({ where: { companyId, staffId, siteId, staff: { isActive: true } }, select: { siteId: true } });
      if (!access) return null;
      const where = { companyId, siteId };
      const total = await tx.purchaseOrder.count({ where });
      const orders = await tx.purchaseOrder.findMany({
        where, skip: (page - 1) * pageSize, take: pageSize,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true, orderNumber: true, supplierName: true, status: true, createdAt: true,
          lines: { orderBy: { id: 'asc' }, select: {
            id: true, itemVariantId: true, orderedQuantity: true, receivedQuantity: true, unit: true,
            itemVariant: { select: { name: true, code: true } },
          } },
        },
      });
      return { total, page, pageSize, rows: orders.map(order => ({
        ...order, lines: order.lines.map(line => ({
          ...line, orderedQuantity: line.orderedQuantity.toString(), receivedQuantity: line.receivedQuantity.toString(),
          openQuantity: line.orderedQuantity.minus(line.receivedQuantity).toString(),
        })),
      })) };
    }, { isolationLevel: 'RepeatableRead' });
    if (!data) return res.status(403).json({ error: 'You are not assigned to this site.' });
    return res.json(data);
  } catch (e) {
    console.error('Workspace order list failed:', e instanceof Error ? e.name : 'Unknown error');
    return res.status(500).json({ error: 'Unable to load purchase orders.' });
  }
});

router.get('/stock-counts', async (req, res) => {
  const scope = query(req, res);
  if (!scope) return;
  try {
    const { companyId, staffId, siteId, page } = scope;
    const data = await prisma.$transaction(async tx => {
      const access = await tx.staffSite.findFirst({ where: { companyId, staffId, siteId, staff: { isActive: true } }, select: { siteId: true } });
      if (!access) return null;
      const where = { companyId, siteId };
      const total = await tx.stockCount.count({ where });
      const counts = await tx.stockCount.findMany({
        where, skip: (page - 1) * pageSize, take: pageSize,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true, grade: true, countedQuantity: true, systemQuantity: true, difference: true, unit: true, status: true,
          createdAt: true, approvedAt: true,
          itemVariant: { select: { name: true, code: true } },
          location: { select: { name: true, code: true } },
          actor: { select: { name: true } },
          approvedBy: { select: { name: true } },
        },
      });
      return { total, page, pageSize, rows: counts.map(count => ({
        ...count, countedQuantity: count.countedQuantity.toString(),
        systemQuantity: count.systemQuantity.toString(), difference: count.difference.toString(),
      })) };
    }, { isolationLevel: 'RepeatableRead' });
    if (!data) return res.status(403).json({ error: 'You are not assigned to this site.' });
    return res.json(data);
  } catch (e) {
    console.error('Workspace count list failed:', e instanceof Error ? e.name : 'Unknown error');
    return res.status(500).json({ error: 'Unable to load stock counts.' });
  }
});

// Additional workspace readers: every read is scoped to an active staff
// assignment. Monetary fields are selected only after a fresh role check.
type Scope = NonNullable<ReturnType<typeof query>>;
async function accessAt(tx: Prisma.TransactionClient, scope: Scope) {
  return tx.staffSite.findFirst({
    where: { companyId: scope.companyId, staffId: scope.staffId, siteId: scope.siteId, staff: { isActive: true } },
    select: { staff: { select: { role: { select: { name: true } } } }, site: { select: { isCuttingYard: true } } },
  });
}
function adminRole(name: string) { return ['admin', 'administrator'].includes(name.trim().toLowerCase()); }
function optionalFilter(value: unknown) {
  if (typeof value === 'string' && value.trim() && value.length <= 200) return value.trim();
  if (value === undefined || value === '') return undefined;
  return null;
}
function listResult<T>(scope: Scope, total: number, rows: T[]) {
  return { total, page: scope.page, pageSize, rows };
}
const denied = (res: Response) => res.status(403).json({ error: 'You are not assigned to this site.' });
function readFailed(res: Response, error: unknown) {
  console.error('Workspace operation list failed:', error instanceof Error ? error.name : 'Unknown error');
  return res.status(500).json({ error: 'Unable to load this workspace.' });
}

router.get('/cutting-context', async (req, res) => {
  const scope = query(req, res);
  if (!scope) return;
  const itemVariantId = optionalFilter(req.query.itemVariantId);
  if (itemVariantId === null) return res.status(400).json({ error: 'Invalid item.' });
  try {
    const data = await prisma.$transaction(async tx => {
      const access = await accessAt(tx, scope);
      if (!access) return null;
      const profile = itemVariantId ? await tx.cuttingProfile.findFirst({
        where: { companyId: scope.companyId, itemVariantId, itemVariant: { isActive: true } },
        select: { id: true, material: true, fullLengthM: true, standardKgPerM: true, approvalReference: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }) : null;
      return { isCuttingYard: access.site.isCuttingYard, canConfigure: adminRole(access.staff.role.name), profile };
    }, { isolationLevel: 'RepeatableRead' });
    if (!data) return denied(res);
    return res.json(data);
  } catch (error) { return readFailed(res, error); }
});

router.get('/offcuts', async (req, res) => {
  const scope = query(req, res);
  if (!scope) return;
  const itemVariantId = optionalFilter(req.query.itemVariantId);
  const locationId = optionalFilter(req.query.locationId);
  const grade = req.query.grade;
  const min = req.query.minLengthM;
  if (itemVariantId === null || locationId === null || (grade !== undefined && grade !== 'GOOD' && grade !== 'SECONDS' && grade !== 'SCRAP') ||
      (min !== undefined && (typeof min !== 'string' || !/^\d{1,6}(?:\.\d{1,6})?$/.test(min)))) return res.status(400).json({ error: 'Invalid offcut filter.' });
  try {
    const data = await prisma.$transaction(async tx => {
      if (!await accessAt(tx, scope)) return null;
      const where: Prisma.OffcutWhereInput = {
        companyId: scope.companyId, sale: { is: null },
        ...(grade ? { grade } : {}), ...(min !== undefined ? { lengthM: { gte: min } } : {}),
        cuttingOperation: { sourceMovement: { companyId: scope.companyId, siteId: scope.siteId, ...(itemVariantId ? { itemVariantId } : {}), ...(locationId ? { locationId } : {}) } },
      };
      const total = await tx.offcut.count({ where });
      const rows = await tx.offcut.findMany({
        where, skip: (scope.page - 1) * pageSize, take: pageSize,
        orderBy: [{ lengthM: 'asc' }, { id: 'asc' }],
        select: {
          id: true, lengthM: true, standardWeightKg: true, grade: true, createdAt: true,
          cuttingOperation: { select: { id: true, reference: true, fullLengthM: true, sourceMovementId: true,
            sourceMovement: { select: { location: { select: { name: true, code: true } }, itemVariant: { select: { name: true, code: true } } } },
          } },
          observations: { orderBy: { sequence: 'desc' }, take: 1, select: { present: true, note: true, createdAt: true } },
        },
      });
      return listResult(scope, total, rows.map(row => ({ ...row, sellable: row.grade === 'GOOD' && row.observations[0]?.present !== false })));
    }, { isolationLevel: 'RepeatableRead' });
    if (!data) return denied(res);
    return res.json(data);
  } catch (error) { return readFailed(res, error); }
});

router.get('/cutting-history', async (req, res) => {
  const scope = query(req, res);
  if (!scope) return;
  const itemVariantId = optionalFilter(req.query.itemVariantId);
  const locationId = optionalFilter(req.query.locationId);
  if (itemVariantId === null || locationId === null) return res.status(400).json({ error: 'Invalid history filter.' });
  try {
    const data = await prisma.$transaction(async tx => {
      if (!await accessAt(tx, scope)) return null;
      const where = { companyId: scope.companyId, sourceMovement: { companyId: scope.companyId, siteId: scope.siteId, ...(locationId ? { locationId } : {}) }, ...(itemVariantId ? { itemVariantId } : {}) };
      const total = await tx.cuttingOperation.count({ where });
      const rows = await tx.cuttingOperation.findMany({
        where, skip: (scope.page - 1) * pageSize, take: pageSize, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, reference: true, fullLengthM: true, cutLengthsM: true, issuedLengthM: true, remainderLengthM: true, remainderGrade: true, remainderNote: true, issuedWeightKg: true, remainderWeightKg: true, createdAt: true,
          sourceMovement: { select: { id: true, baseQuantity: true, baseUnit: true, location: { select: { name: true, code: true } }, itemVariant: { select: { name: true, code: true } } } },
          offcut: { select: { id: true, sale: { select: { reference: true, createdAt: true } } } },
        },
      });
      return listResult(scope, total, rows);
    }, { isolationLevel: 'RepeatableRead' });
    if (!data) return denied(res);
    return res.json(data);
  } catch (error) { return readFailed(res, error); }
});

router.get('/regrade-evidence', async (req, res) => {
  const scope = query(req, res);
  if (!scope) return;
  const itemVariantId = optionalFilter(req.query.itemVariantId);
  const locationId = optionalFilter(req.query.locationId);
  if (itemVariantId === null || locationId === null) return res.status(400).json({ error: 'Invalid evidence filter.' });
  try {
    const data = await prisma.$transaction(async tx => {
      const access = await accessAt(tx, scope);
      if (!access) return null;
      const disclose = adminRole(access.staff.role.name);
      const where = { companyId: scope.companyId, siteId: scope.siteId, ...(locationId ? { locationId } : {}), ...(itemVariantId ? { itemVariantId } : {}) };
      const total = await tx.regradeCostEvidence.count({ where });
      const rows = await tx.regradeCostEvidence.findMany({
        where, skip: (scope.page - 1) * pageSize, take: pageSize, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, baseUnit: true, verifiedQuantity: true, createdAt: true, itemVariantId: true, locationId: true,
          itemVariant: { select: { name: true, code: true } }, location: { select: { name: true, code: true } },
          unitCost: disclose, sourceReference: disclose,
        },
      });
      const used = await tx.regradeRequest.groupBy({
        by: ['costEvidenceId'], where: { companyId: scope.companyId, costEvidenceId: { in: rows.map(row => row.id) }, posting: { isNot: null } },
        _sum: { quantity: true },
      });
      return listResult(scope, total, rows.map(row => ({
        ...row, remainingQuantity: row.verifiedQuantity.minus(used.find(u => u.costEvidenceId === row.id)?._sum.quantity ?? 0).toString(),
      })));
    }, { isolationLevel: 'RepeatableRead' });
    if (!data) return denied(res);
    return res.json(data);
  } catch (error) { return readFailed(res, error); }
});

router.get('/regrade-register', async (req, res) => {
  const scope = query(req, res);
  if (!scope) return;
  const itemVariantId = optionalFilter(req.query.itemVariantId);
  const locationId = optionalFilter(req.query.locationId);
  if (itemVariantId === null || locationId === null) return res.status(400).json({ error: 'Invalid regrade filter.' });
  try {
    const data = await prisma.$transaction(async tx => {
      const access = await accessAt(tx, scope);
      if (!access) return null;
      const disclose = adminRole(access.staff.role.name);
      const where = { companyId: scope.companyId, costEvidence: { companyId: scope.companyId, siteId: scope.siteId,
        ...(itemVariantId ? { itemVariantId } : {}), ...(locationId ? { locationId } : {}) } };
      const total = await tx.regradeRequest.count({ where });
      const rows = await tx.regradeRequest.findMany({
        where, skip: (scope.page - 1) * pageSize, take: pageSize, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, quantity: true, targetGrade: true, reason: true, note: true, createdAt: true,
          originalCost: disclose, requester: { select: { name: true } },
          costEvidence: { select: { id: true, baseUnit: true, itemVariant: { select: { name: true, code: true } }, location: { select: { name: true, code: true } },
            unitCost: disclose, sourceReference: disclose } },
          posting: { select: { approvalMode: true, createdAt: true, approvedBy: { select: { name: true } } } },
        },
      });
      return listResult(scope, total, rows.map(row => ({ ...row, status: row.posting ? 'POSTED' : 'PENDING_APPROVAL' })));
    }, { isolationLevel: 'RepeatableRead' });
    if (!data) return denied(res);
    return res.json(data);
  } catch (error) { return readFailed(res, error); }
});

export default router;
