import { Router, type Request, type Response } from 'express';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';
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

export default router;
