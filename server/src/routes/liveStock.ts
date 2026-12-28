import { Router, type Response } from 'express';
import { prisma } from '../lib/prisma.js';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';

const router = Router();
// Mount specifically at /api/live-stock so existing handlers are unchanged.
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
router.use(authenticate);

function failure(res: Response, error: unknown) {
  console.error('Live stock read failed:', error instanceof Error ? error.name : 'Unknown error');
  return res.status(500).json({ error: 'Unable to load live stock.' });
}

router.get('/catalog', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const data = await prisma.$transaction(async tx => {
      const actor = await tx.staff.findFirst({
        where: { companyId, id: staffId, isActive: true },
        select: {
          name: true, role: { select: { name: true } },
          company: { select: { id: true, name: true } },
          sites: { select: { siteId: true } },
        },
      });
      if (!actor) return null;
      const sites = await tx.site.findMany({
        where: { companyId, id: { in: actor.sites.map(s => s.siteId) } },
        select: { id: true, name: true, code: true, locations: {
          select: { id: true, name: true, code: true }, orderBy: { name: 'asc' },
        } },
        orderBy: { name: 'asc' },
      });
      const items = await tx.itemVariant.findMany({
        where: { companyId, isActive: true },
        select: { id: true, code: true, name: true, baseUnit: true },
        orderBy: [{ name: 'asc' }, { code: 'asc' }],
      });
      return {
        company: actor.company, staff: { name: actor.name, role: actor.role.name },
        // The direct-entry demonstration is intentionally limited to admin,
        // and does not replace the existing receiving or approval workflows.
        canPost: ['admin', 'administrator'].includes(actor.role.name.trim().toLowerCase()),
        sites, items,
      };
    }, { isolationLevel: 'RepeatableRead' });
    if (!data) return res.status(403).json({ error: 'Active staff required.' });
    return res.json(data);
  } catch (e) { return failure(res, e); }
});

router.get('/snapshot', async (req, res) => {
  try {
    const { companyId, staffId } = (req as AuthenticatedRequest).auth!;
    const { siteId, locationId, itemVariantId } = req.query;
    if (typeof siteId !== 'string' || !siteId ||
        typeof locationId !== 'string' || !locationId ||
        typeof itemVariantId !== 'string' || !itemVariantId) {
      return res.status(400).json({ error: 'siteId, locationId and itemVariantId are required.' });
    }
    const data = await prisma.$transaction(async tx => {
      const assigned = await tx.staffSite.findFirst({
        where: { companyId, staffId, siteId, staff: { isActive: true } }, select: { siteId: true },
      });
      if (!assigned) return { denied: true } as const;
      const location = await tx.location.findFirst({
        where: { companyId, siteId, id: locationId }, select: { id: true },
      });
      const item = await tx.itemVariant.findFirst({
        where: { companyId, id: itemVariantId, isActive: true },
        select: { id: true, code: true, name: true, baseUnit: true },
      });
      if (!location || !item) return null;
      const scope = { companyId, siteId, locationId, itemVariantId };
      const balances = await tx.stockMovement.groupBy({
        by: ['baseUnit', 'grade'], where: scope,
        orderBy: [{ baseUnit: 'asc' }, { grade: 'asc' }], _sum: { baseQuantity: true },
      });
      const offcuts = await tx.offcut.findMany({
        where: { companyId, sale: { is: null }, cuttingOperation: { sourceMovement: scope } },
        select: { id: true, grade: true, lengthM: true, standardWeightKg: true,
          observations: { orderBy: { sequence: 'desc' }, take: 1, select: { present: true } } },
        orderBy: [{ lengthM: 'asc' }, { id: 'asc' }],
      });
      const recent = await tx.stockMovement.findMany({
        where: scope, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 10,
        select: { id: true, grade: true, movementType: true, baseQuantity: true, baseUnit: true, createdAt: true },
      });
      return {
        companyId, siteId, locationId, itemVariantId, item,
        balances: balances.map(row => ({
          grade: row.grade, unit: row.baseUnit, quantity: row._sum.baseQuantity?.toString() ?? '0',
        })),
        offcuts: offcuts.map(row => ({
          id: row.id, grade: row.grade, lengthM: row.lengthM.toString(),
          standardWeightKg: row.standardWeightKg?.toString() ?? null,
          sellable: row.grade === 'GOOD' && row.observations[0]?.present !== false,
          missing: row.observations[0]?.present === false,
        })),
        recent: recent.map(row => ({ ...row, baseQuantity: row.baseQuantity.toString() })),
      };
    }, { isolationLevel: 'RepeatableRead' });
    if (data && 'denied' in data) return res.status(403).json({ error: 'You are not assigned to this site.' });
    if (!data) return res.status(404).json({ error: 'Item or location not found.' });
    return res.json(data);
  } catch (e) { return failure(res, e); }
});

export default router;
