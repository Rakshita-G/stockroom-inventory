import 'dotenv/config';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { app } from '../src/app.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || new URL(databaseUrl).pathname !== '/stockroom_schema_test') {
  throw new Error('Receiving API tests must use stockroom_schema_test.');
}

const prisma = new PrismaClient();
let server: ReturnType<typeof app.listen>;
let baseUrl = '';

before(async () => {
  server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test API did not bind to a TCP port.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

async function createFixture() {
  const companyId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  await prisma.company.create({ data: { id: companyId, name: `Receiving test ${suffix}` } });
  const site = await prisma.site.create({
    data: { companyId, name: 'Receiving yard', code: `SITE-${suffix}` },
  });
  const location = await prisma.location.create({
    data: { companyId, siteId: site.id, name: 'Main storage', code: `LOC-${suffix}` },
  });
  const role = await prisma.staffRole.create({ data: { companyId, name: `Receiver-${suffix}` } });
  const staff = await prisma.staff.create({
    data: {
      companyId,
      roleId: role.id,
      employeeCode: `EMP-${suffix}`,
      name: 'Receiving Test User',
    },
  });
  await prisma.staffSite.create({ data: { companyId, staffId: staff.id, siteId: site.id } });
  const item = await prisma.itemVariant.create({
    data: {
      companyId,
      code: `ITEM-${suffix}`,
      name: 'Test item',
      baseUnit: 'BOX',
    },
  });

  return {
    companyId,
    siteId: site.id,
    locationId: location.id,
    actorId: staff.id,
    itemVariantId: item.id,
    async cleanup() {
      await prisma.purchaseReceiptLine.deleteMany({ where: { companyId } });
      await prisma.stockMovement.deleteMany({ where: { companyId } });
      await prisma.purchaseReceipt.deleteMany({ where: { companyId } });
      await prisma.purchaseOrderLine.deleteMany({ where: { companyId } });
      await prisma.purchaseOrder.deleteMany({ where: { companyId } });
      await prisma.staffSite.deleteMany({ where: { companyId } });
      await prisma.location.deleteMany({ where: { companyId } });
      await prisma.staff.deleteMany({ where: { companyId } });
      await prisma.staffRole.deleteMany({ where: { companyId } });
      await prisma.itemVariant.deleteMany({ where: { companyId } });
      await prisma.site.deleteMany({ where: { companyId } });
      await prisma.company.deleteMany({ where: { id: companyId } });
    },
  };
}

async function createOrder(fixture: Awaited<ReturnType<typeof createFixture>>) {
  const response = await fetch(`${baseUrl}/api/purchase-orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      companyId: fixture.companyId,
      siteId: fixture.siteId,
      actorId: fixture.actorId,
      orderNumber: `PO-${randomUUID()}`,
      lines: [{ itemVariantId: fixture.itemVariantId, orderedQuantity: '5', unit: 'BOX' }],
    }),
  });
  const body = await response.json() as {
    id: string;
    lines: Array<{ id: string; openQuantity: string }>;
  };
  assert.equal(response.status, 201);
  assert.equal(body.lines[0]?.openQuantity, '5');
  return { orderId: body.id, lineId: body.lines[0]!.id };
}

async function receive(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  orderId: string,
  lineId: string,
  quantity: string,
) {
  return fetch(`${baseUrl}/api/purchase-orders/${orderId}/receipts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      companyId: fixture.companyId,
      actorId: fixture.actorId,
      purchaseOrderLineId: lineId,
      locationId: fixture.locationId,
      quantity,
    }),
  });
}

test('receiving part of an order records stock and leaves the remaining quantity open', async () => {
  const fixture = await createFixture();
  try {
    const { orderId, lineId } = await createOrder(fixture);
    const response = await receive(fixture, orderId, lineId, '3');
    const body = await response.json() as {
      purchaseOrder: { status: string; lines: Array<{ receivedQuantity: string; openQuantity: string }> };
      stockMovement: { movementType: string; quantity: string };
    };

    assert.equal(response.status, 201);
    assert.equal(body.purchaseOrder.status, 'PARTIALLY_RECEIVED');
    assert.equal(body.purchaseOrder.lines[0]?.receivedQuantity, '3');
    assert.equal(body.purchaseOrder.lines[0]?.openQuantity, '2');
    assert.equal(body.stockMovement.movementType, 'RECEIPT');
    assert.equal(body.stockMovement.quantity, '3');

    const orderResponse = await fetch(
      `${baseUrl}/api/purchase-orders/${orderId}?companyId=${fixture.companyId}`,
    );
    const orderBody = await orderResponse.json() as {
      lines: Array<{ receivedQuantity: string; openQuantity: string }>;
    };
    assert.equal(orderResponse.status, 200);
    assert.equal(orderBody.lines[0]?.receivedQuantity, '3');
    assert.equal(orderBody.lines[0]?.openQuantity, '2');
  } finally {
    await fixture.cleanup();
  }
});

test('receiving above the ordered total is rejected without adding another movement', async () => {
  const fixture = await createFixture();
  try {
    const { orderId, lineId } = await createOrder(fixture);
    const firstReceipt = await receive(fixture, orderId, lineId, '3');
    assert.equal(firstReceipt.status, 201);

    const overReceipt = await receive(fixture, orderId, lineId, '3');
    const error = await overReceipt.json() as { remainingQuantity: string };
    assert.equal(overReceipt.status, 400);
    assert.equal(error.remainingQuantity, '2');

    const order = await prisma.purchaseOrder.findFirst({
      where: { id: orderId, companyId: fixture.companyId },
      include: { lines: true },
    });
    assert.ok(order);
    assert.equal(order.lines[0]?.receivedQuantity.toString(), '3');

    const movementCount = await prisma.stockMovement.count({
      where: { companyId: fixture.companyId, movementType: 'RECEIPT' },
    });
    assert.equal(movementCount, 1);
  } finally {
    await fixture.cleanup();
  }
});
