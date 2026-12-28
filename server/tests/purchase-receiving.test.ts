import 'dotenv/config';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { app } from '../src/app.js';
import { hashPassword, issueAccessToken } from '../src/lib/auth.js';

process.env.JWT_SECRET ??= 'test-only-jwt-secret-32-characters-minimum';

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

async function createFixture(baseUnit = 'BOX') {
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
      passwordHash: await hashPassword('Test-password-123!'),
    },
  });
  await prisma.staffSite.create({ data: { companyId, staffId: staff.id, siteId: site.id } });
  const item = await prisma.itemVariant.create({
    data: {
      companyId,
      code: `ITEM-${suffix}`,
      name: 'Test item',
      baseUnit,
    },
  });

  return {
    companyId,
    siteId: site.id,
    locationId: location.id,
    actorId: staff.id,
    accessToken: issueAccessToken(staff.id, companyId),
    itemVariantId: item.id,
    async cleanup() {
      await prisma.purchaseReceiptLine.deleteMany({ where: { companyId } });
      await prisma.$executeRaw`ALTER TABLE "stock_movements" DISABLE TRIGGER "stock_movements_append_only"`;
      try {
        await prisma.stockMovement.deleteMany({ where: { companyId } });
        await prisma.$executeRaw`DELETE FROM "stock_movement_balances" WHERE "company_id" = ${companyId}`;
      } finally {
        await prisma.$executeRaw`ALTER TABLE "stock_movements" ENABLE TRIGGER "stock_movements_append_only"`;
      }
      await prisma.purchaseReceipt.deleteMany({ where: { companyId } });
      await prisma.purchaseOrderLine.deleteMany({ where: { companyId } });
      await prisma.purchaseOrder.deleteMany({ where: { companyId } });
      await prisma.unitConversion.deleteMany({ where: { companyId } });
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

async function createOrder(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  unit = 'BOX',
) {
  const response = await fetch(`${baseUrl}/api/purchase-orders`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${fixture.accessToken}`,
    },
    body: JSON.stringify({
      siteId: fixture.siteId,
      orderNumber: `PO-${randomUUID()}`,
      lines: [{ itemVariantId: fixture.itemVariantId, orderedQuantity: '5', unit }],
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
  idempotencyKey = `receipt:${randomUUID()}`,
) {
  return fetch(`${baseUrl}/api/purchase-orders/${orderId}/receipts`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${fixture.accessToken}`,
    },
    body: JSON.stringify({
      purchaseOrderLineId: lineId,
      locationId: fixture.locationId,
      quantity,
      idempotencyKey,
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
      `${baseUrl}/api/purchase-orders/${orderId}`,
      { headers: { authorization: `Bearer ${fixture.accessToken}` } },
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

test('retries with the same receipt key return the original movement and reject mismatched reuse', async () => {
  const fixture = await createFixture();
  try {
    const { orderId, lineId } = await createOrder(fixture);
    const key = `receipt:${randomUUID()}`;
    const first = await receive(fixture, orderId, lineId, '3', key);
    const firstBody = await first.json() as { receipt: { id: string }; stockMovement: { id: string } };
    assert.equal(first.status, 201);

    const retry = await receive(fixture, orderId, lineId, '3', key);
    const retryBody = await retry.json() as { receipt: { id: string }; stockMovement: { id: string } };
    assert.equal(retry.status, 200);
    assert.equal(retryBody.receipt.id, firstBody.receipt.id);
    assert.equal(retryBody.stockMovement.id, firstBody.stockMovement.id);

    const mismatchedReuse = await receive(fixture, orderId, lineId, '2', key);
    assert.equal(mismatchedReuse.status, 409);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: fixture.companyId } }), 1);
  } finally {
    await fixture.cleanup();
  }
});

test('full receipt marks the purchase order received with no open quantity', async () => {
  const fixture = await createFixture();
  try {
    const { orderId, lineId } = await createOrder(fixture);
    assert.equal((await receive(fixture, orderId, lineId, '3')).status, 201);
    const final = await receive(fixture, orderId, lineId, '2');
    const body = await final.json() as {
      purchaseOrder: { status: string; lines: Array<{ openQuantity: string }> };
    };
    assert.equal(final.status, 201);
    assert.equal(body.purchaseOrder.status, 'RECEIVED');
    assert.equal(body.purchaseOrder.lines[0]?.openQuantity, '0');
  } finally {
    await fixture.cleanup();
  }
});

test('concurrent receipts cannot receive more than the ordered total', async () => {
  const fixture = await createFixture();
  try {
    const { orderId, lineId } = await createOrder(fixture);
    const results = await Promise.all([
      receive(fixture, orderId, lineId, '3'),
      receive(fixture, orderId, lineId, '3'),
    ]);
    assert.equal(results.filter((result) => result.status === 201).length, 1);
    assert.ok(results.some((result) => result.status === 400 || result.status === 409));
    const order = await prisma.purchaseOrder.findFirst({
      where: { id: orderId, companyId: fixture.companyId },
      include: { lines: true },
    });
    assert.equal(order?.lines[0]?.receivedQuantity.toString(), '3');
    assert.equal(await prisma.purchaseReceipt.count({ where: { companyId: fixture.companyId } }), 1);
  } finally {
    await fixture.cleanup();
  }
});

test('purchase orders reject units without an active approved base-unit conversion', async () => {
  const fixture = await createFixture();
  try {
    const response = await fetch(`${baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${fixture.accessToken}`,
      },
      body: JSON.stringify({
        siteId: fixture.siteId,
        orderNumber: `PO-${randomUUID()}`,
        lines: [{ itemVariantId: fixture.itemVariantId, orderedQuantity: '5', unit: 'PALLET' }],
      }),
    });
    assert.equal(response.status, 400);
  } finally {
    await fixture.cleanup();
  }
});

test('receiving converts an approved purchase unit into the item base unit', async () => {
  const fixture = await createFixture('KG');
  try {
    await prisma.unitConversion.create({
      data: {
        companyId: fixture.companyId,
        itemVariantId: fixture.itemVariantId,
        fromUnit: 'BAG',
        toUnit: 'KG',
        factor: '25',
        effectiveFrom: new Date(Date.now() - 60_000),
      },
    });
    const { orderId, lineId } = await createOrder(fixture, 'BAG');
    const response = await receive(fixture, orderId, lineId, '2');
    const body = await response.json() as {
      stockMovement: { quantity: string; unit: string; baseQuantity: string; baseUnit: string };
    };
    assert.equal(response.status, 201);
    assert.equal(body.stockMovement.quantity, '2');
    assert.equal(body.stockMovement.unit, 'BAG');
    assert.equal(body.stockMovement.baseQuantity, '50');
    assert.equal(body.stockMovement.baseUnit, 'KG');
  } finally {
    await fixture.cleanup();
  }
});

test('signed-in staff cannot read another company purchase orders', async () => {
  const own = await createFixture();
  const foreign = await createFixture();
  try {
    const { orderId: foreignOrderId } = await createOrder(foreign);
    const response = await fetch(
      `${baseUrl}/api/purchase-orders/${foreignOrderId}?companyId=${foreign.companyId}`,
      { headers: { authorization: `Bearer ${own.accessToken}` } },
    );
    assert.equal(response.status, 404);
  } finally {
    await own.cleanup();
    await foreign.cleanup();
  }
});

test('workspace lists show real orders and counts only at the signed-in staff assigned site', async () => {
  const own = await createFixture();
  const foreign = await createFixture();
  try {
    const ownOrder = await createOrder(own);
    await createOrder(foreign);
    const count = await fetch(baseUrl + '/api/stock-counts', {
      method: 'POST', headers: { authorization: 'Bearer ' + own.accessToken, 'content-type': 'application/json' },
      body: JSON.stringify({ siteId: own.siteId, locationId: own.locationId, itemVariantId: own.itemVariantId, countedQuantity: '2', grade: 'GOOD' }),
    });
    assert.equal(count.status, 201, await count.clone().text());
    const countId = (await count.json() as { id: string }).id;
    const headers = { authorization: 'Bearer ' + own.accessToken };
    const unassigned = await prisma.site.create({ data: { companyId: own.companyId, name: 'No staff assignment', code: 'NO-ASSIGNMENT' } });
    const orderResponse = await fetch(baseUrl + '/api/workspace/purchase-orders?siteId=' + own.siteId, { headers });
    assert.equal(orderResponse.status, 200);
    assert.equal(orderResponse.headers.get('cache-control'), 'no-store');
    const orders = await orderResponse.json() as { rows: { id: string; lines: { openQuantity: string }[] }[]; total: number };
    assert.equal(orders.total, 1);
    assert.equal(orders.rows[0]!.id, ownOrder.orderId);
    assert.equal(orders.rows[0]!.lines[0]!.openQuantity, '5');
    const countResponse = await fetch(baseUrl + '/api/workspace/stock-counts?siteId=' + own.siteId, { headers });
    assert.equal(countResponse.status, 200);
    const counts = await countResponse.json() as { rows: { id: string; difference: string; status: string }[]; total: number };
    assert.deepEqual(counts.rows.map(c => [c.id, c.difference, c.status]), [[countId, '2', 'PENDING']]);
    assert.equal(counts.total, 1);
    for (const endpoint of ['purchase-orders', 'stock-counts']) {
      for (const siteId of [foreign.siteId, unassigned.id]) {
        const forbidden = await fetch(baseUrl + '/api/workspace/' + endpoint + '?siteId=' + siteId, { headers });
        assert.equal(forbidden.status, 403);
      }
      assert.equal((await fetch(baseUrl + '/api/workspace/' + endpoint + '?siteId=' + own.siteId)).status, 401);
      assert.equal((await fetch(baseUrl + '/api/workspace/' + endpoint + '?siteId=' + own.siteId + '&page=0', { headers })).status, 400);
    }
  } finally {
    await prisma.stockCount.deleteMany({ where: { companyId: own.companyId } });
    await own.cleanup();
    await foreign.cleanup();
  }
});
