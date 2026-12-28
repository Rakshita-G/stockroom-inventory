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
  throw new Error('Stock ledger tests must use stockroom_schema_test.');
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
  await prisma.company.create({ data: { id: companyId, name: `Ledger test ${suffix}` } });
  const site = await prisma.site.create({
    data: { companyId, name: 'Test yard', code: `SITE-${suffix}` },
  });
  const location = await prisma.location.create({
    data: { companyId, siteId: site.id, name: 'Test location', code: `LOC-${suffix}` },
  });
  const role = await prisma.staffRole.create({ data: { companyId, name: `Role-${suffix}` } });
  const staff = await prisma.staff.create({
    data: {
      companyId,
      roleId: role.id,
      employeeCode: `EMP-${suffix}`,
      name: 'Test actor',
      passwordHash: await hashPassword('Test-password-123!'),
    },
  });
  await prisma.staffSite.create({ data: { companyId, staffId: staff.id, siteId: site.id } });
  const item = await prisma.itemVariant.create({
    data: { companyId, code: `ITEM-${suffix}`, name: 'Test material', baseUnit: 'KG' },
  });

  return {
    companyId,
    siteId: site.id,
    locationId: location.id,
    actorId: staff.id,
    accessToken: issueAccessToken(staff.id, companyId),
    employeeCode: `EMP-${suffix}`,
    itemVariantId: item.id,
    async cleanup() {
      await prisma.$transaction(async tx => {
        await tx.$executeRaw`ALTER TABLE "stock_movements" DISABLE TRIGGER "stock_movements_append_only"`;
        await tx.stockCount.deleteMany({ where: { companyId } });
        await tx.stockMovement.deleteMany({ where: { companyId } });
        await tx.$executeRaw`DELETE FROM "stock_movement_balances" WHERE "company_id" = ${companyId}`;
        await tx.$executeRaw`ALTER TABLE "stock_movements" ENABLE TRIGGER "stock_movements_append_only"`;
      });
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

async function createMovement(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  values: Record<string, unknown>,
) {
  return fetch(`${baseUrl}/api/stock-movements`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${fixture.accessToken}`,
    },
    body: JSON.stringify({
      companyId: fixture.companyId,
      siteId: fixture.siteId,
      locationId: fixture.locationId,
      itemVariantId: fixture.itemVariantId,
      actorId: fixture.actorId,
      movementType: 'RECEIPT',
      grade: 'GOOD',
      quantity: '1',
      unit: 'KG',
      ...values,
    }),
  });
}

test('requires a signed-in staff identity and issues company-scoped login tokens', async () => {
  const fixture = await createFixture();
  try {
    const unauthorized = await fetch(`${baseUrl}/api/stock-movements?companyId=${fixture.companyId}`);
    assert.equal(unauthorized.status, 401);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        companyId: fixture.companyId,
        employeeCode: fixture.employeeCode,
        password: 'Test-password-123!',
      }),
    });
    assert.equal(login.status, 200);
    const body = await login.json() as { accessToken: string; tokenType: string; expiresIn: number };
    assert.equal(body.tokenType, 'Bearer');
    assert.equal(body.expiresIn, 28800);
    assert.ok(body.accessToken);

    const invalidLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        companyId: fixture.companyId,
        employeeCode: fixture.employeeCode,
        password: 'wrong-password',
      }),
    });
    assert.equal(invalidLogin.status, 401);
  } finally {
    await fixture.cleanup();
  }
});

test('a signed-in company cannot read or write another company ledger', async () => {
  const own = await createFixture();
  const foreign = await createFixture();
  try {
    for (const [fixture, quantity] of [[own, '10'], [foreign, '9']] as const) {
      const opening = await createMovement(fixture, {
        movementType: 'OPENING_STOCK',
        quantity,
        idempotencyKey: `opening:${randomUUID()}`,
      });
      assert.equal(opening.status, 201);
    }

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        companyId: own.companyId,
        employeeCode: own.employeeCode,
        password: 'Test-password-123!',
      }),
    });
    assert.equal(login.status, 200);
    const { accessToken } = await login.json() as { accessToken: string };
    assert.ok(accessToken);
    const headers = { authorization: `Bearer ${accessToken}` };

    const stockUrl = (fixture: Awaited<ReturnType<typeof createFixture>>) =>
      `${baseUrl}/api/stock-on-hand?companyId=${fixture.companyId}&itemVariantId=${fixture.itemVariantId}&locationId=${fixture.locationId}&siteId=${fixture.siteId}`;

    const ownStock = await fetch(stockUrl(own), { headers });
    assert.equal(ownStock.status, 200);
    const ownBalance = await ownStock.json() as { companyId: string; balances: unknown[] };
    assert.equal(ownBalance.companyId, own.companyId);
    assert.deepEqual(ownBalance.balances, [{ unit: 'KG', quantity: '10' }]);

    const foreignStock = await fetch(stockUrl(foreign), {
      headers: { authorization: `Bearer ${foreign.accessToken}` },
    });
    assert.equal(foreignStock.status, 200);
    const foreignBalance = await foreignStock.json() as { companyId: string; balances: unknown[] };
    assert.equal(foreignBalance.companyId, foreign.companyId);
    assert.deepEqual(foreignBalance.balances, [{ unit: 'KG', quantity: '9' }]);

    const blockedStock = await fetch(stockUrl(foreign), { headers });
    assert.equal(blockedStock.status, 200);
    const blockedBalance = await blockedStock.json() as { companyId: string; balances: unknown[] };
    assert.equal(blockedBalance.companyId, own.companyId);
    assert.deepEqual(blockedBalance.balances, []);

    const foreignRead = await fetch(
      `${baseUrl}/api/stock-movements?companyId=${foreign.companyId}&itemVariantId=${foreign.itemVariantId}`,
      { headers },
    );
    assert.equal(foreignRead.status, 200);
    assert.deepEqual(await foreignRead.json(), []);

    const scopedRead = await fetch(`${baseUrl}/api/stock-movements?companyId=${foreign.companyId}`, { headers });
    assert.equal(scopedRead.status, 200);
    const movements = await scopedRead.json() as Array<{ companyId: string }>;
    assert.equal(movements.length, 1);
    assert.ok(movements.every(movement => movement.companyId === own.companyId));

    const foreignPost = await fetch(`${baseUrl}/api/stock-movements`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        companyId: foreign.companyId,
        siteId: foreign.siteId,
        locationId: foreign.locationId,
        itemVariantId: foreign.itemVariantId,
        actorId: foreign.actorId,
        movementType: 'RECEIPT',
        quantity: '1',
        unit: 'KG',
      }),
    });
    assert.equal(foreignPost.status, 400);
  } finally {
    await own.cleanup();
    await foreign.cleanup();
  }
});

test('rejects unknown movement types and units without an approved conversion', async () => {
  const fixture = await createFixture();
  try {
    const badType = await createMovement(fixture, { movementType: 'UNKNOWN' });
    assert.equal(badType.status, 400);

    const badUnit = await createMovement(fixture, { unit: 'BOX' });
    assert.equal(badUnit.status, 400);

    const negativeOpening = await createMovement(fixture, {
      movementType: 'OPENING_STOCK',
      quantity: '-1',
      idempotencyKey: `opening:${randomUUID()}:negative`,
    });
    assert.equal(negativeOpening.status, 400);
  } finally {
    await fixture.cleanup();
  }
});

test('normalizes an approved alternate unit into the item base unit', async () => {
  const fixture = await createFixture();
  try {
    await prisma.unitConversion.create({
      data: {
        companyId: fixture.companyId,
        itemVariantId: fixture.itemVariantId,
        fromUnit: 'BOX',
        toUnit: 'KG',
        factor: '10',
        effectiveFrom: new Date(Date.now() - 60_000),
      },
    });

    const response = await createMovement(fixture, { quantity: '2', unit: 'BOX' });
    const movement = await response.json() as {
      quantity: string;
      unit: string;
      baseQuantity: string;
      baseUnit: string;
      conversionFactor: string;
      unitConversionId: string;
    };

    assert.equal(response.status, 201);
    assert.equal(movement.quantity, '2');
    assert.equal(movement.unit, 'BOX');
    assert.equal(movement.baseQuantity, '20');
    assert.equal(movement.baseUnit, 'KG');
    assert.equal(movement.conversionFactor, '10');
    assert.ok(movement.unitConversionId);
  } finally {
    await fixture.cleanup();
  }
});

test('opening stock idempotency prevents duplicate entries and rejects key reuse with different data', async () => {
  const fixture = await createFixture();
  try {
    const idempotencyKey = `opening:${randomUUID()}:1`;
    const first = await createMovement(fixture, {
      movementType: 'OPENING_STOCK',
      quantity: '5',
      idempotencyKey,
    });
    const firstBody = await first.json() as { id: string };
    assert.equal(first.status, 201);

    const retry = await createMovement(fixture, {
      movementType: 'OPENING_STOCK',
      quantity: '5',
      idempotencyKey,
    });
    const retryBody = await retry.json() as { id: string };
    assert.equal(retry.status, 200);
    assert.equal(retryBody.id, firstBody.id);

    const reusedKey = await createMovement(fixture, {
      movementType: 'OPENING_STOCK',
      quantity: '6',
      idempotencyKey,
    });
    assert.equal(reusedKey.status, 409);

    assert.equal(await prisma.stockMovement.count({ where: { companyId: fixture.companyId } }), 1);
  } finally {
    await fixture.cleanup();
  }
});

test('concurrent issues cannot reduce stock below zero', async () => {
  const fixture = await createFixture();
  try {
    const opening = await createMovement(fixture, {
      movementType: 'OPENING_STOCK',
      quantity: '3',
      idempotencyKey: `opening:${randomUUID()}:1`,
    });
    assert.equal(opening.status, 201);

    const results = await Promise.all([
      createMovement(fixture, { movementType: 'ISSUE', quantity: '-2' }),
      createMovement(fixture, { movementType: 'ISSUE', quantity: '-2' }),
    ]);
    assert.deepEqual(results.map((response) => response.status).sort(), [201, 409]);

    const balance = await fetch(
      `${baseUrl}/api/stock-on-hand?companyId=${fixture.companyId}&itemVariantId=${fixture.itemVariantId}&locationId=${fixture.locationId}&siteId=${fixture.siteId}`,
      { headers: { authorization: `Bearer ${fixture.accessToken}` } },
    );
    const balanceBody = await balance.json() as { balances: Array<{ unit: string; quantity: string }> };
    assert.equal(balance.status, 200);
    assert.equal(balanceBody.balances[0]?.unit, 'KG');
    assert.equal(balanceBody.balances[0]?.quantity, '1');
  } finally {
    await fixture.cleanup();
  }
});

test('database trigger blocks direct stock movement updates and deletes', async () => {
  const fixture = await createFixture();
  try {
    const response = await createMovement(fixture, {
      movementType: 'OPENING_STOCK',
      quantity: '4',
      idempotencyKey: `opening:${randomUUID()}:1`,
    });
    const movement = await response.json() as { id: string };
    assert.equal(response.status, 201);

    const truncateTrigger = await prisma.$queryRaw<Array<{ tgname: string }>>`
      SELECT tgname FROM pg_trigger
      WHERE tgrelid = 'stock_movements'::regclass
        AND tgname = 'stock_movements_no_truncate'
        AND NOT tgisinternal
    `;
    assert.equal(truncateTrigger.length, 1);

    await assert.rejects(() => prisma.stockMovement.update({
      where: { id: movement.id },
      data: { reference: 'edited' },
    }));
    await assert.rejects(() => prisma.stockMovement.delete({ where: { id: movement.id } }));
  } finally {
    await fixture.cleanup();
  }
});

function stockReportUrl(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  path: 'stock-on-hand' | 'stock-by-grade',
) {
  return `${baseUrl}/api/${path}?companyId=${fixture.companyId}&siteId=${fixture.siteId}&itemVariantId=${fixture.itemVariantId}&locationId=${fixture.locationId}`;
}

test('only GOOD stock is available, while SECONDS and SCRAP remain visible by grade', async () => {
  const fixture = await createFixture();
  const foreign = await createFixture();
  try {
    for (const [grade, quantity] of [['GOOD', '10'], ['SECONDS', '4'], ['SCRAP', '2']] as const) {
      const response = await createMovement(fixture, {
        movementType: 'OPENING_STOCK',
        grade,
        quantity,
        idempotencyKey: `opening:${randomUUID()}`,
      });
      assert.equal(response.status, 201);
    }

    const foreignOpening = await createMovement(foreign, {
      movementType: 'OPENING_STOCK',
      grade: 'SCRAP',
      quantity: '99',
      idempotencyKey: `opening:${randomUUID()}`,
    });
    assert.equal(foreignOpening.status, 201);

    const headers = { authorization: `Bearer ${fixture.accessToken}` };
    const available = await fetch(stockReportUrl(fixture, 'stock-on-hand') + '&grade=SCRAP', { headers });
    assert.equal(available.status, 200);
    const availableBody = await available.json() as { balances: unknown[] };
    assert.deepEqual(availableBody.balances, [{ unit: 'KG', quantity: '10' }]);

    const physical = await fetch(stockReportUrl(fixture, 'stock-by-grade'), { headers });
    assert.equal(physical.status, 200);
    const physicalBody = await physical.json() as {
      balances: Array<{ grade: string; unit: string; quantity: string; countsAsGoodStock: boolean }>;
    };
    assert.deepEqual(
      physicalBody.balances.sort((a, b) => a.grade.localeCompare(b.grade)),
      [
        { grade: 'GOOD', unit: 'KG', quantity: '10', countsAsGoodStock: true },
        { grade: 'SCRAP', unit: 'KG', quantity: '2', countsAsGoodStock: false },
        { grade: 'SECONDS', unit: 'KG', quantity: '4', countsAsGoodStock: false },
      ],
    );

    const blocked = await fetch(stockReportUrl(foreign, 'stock-by-grade'), { headers });
    assert.equal(blocked.status, 200);
    const blockedBody = await blocked.json() as { companyId: string; balances: unknown[] };
    assert.equal(blockedBody.companyId, fixture.companyId);
    assert.deepEqual(blockedBody.balances, []);
    const anonymous = await fetch(stockReportUrl(fixture, 'stock-by-grade'));
    assert.equal(anonymous.status, 401);
  } finally {
    await fixture.cleanup();
    await foreign.cleanup();
  }
});

test('new opening stock requires a valid grade and repeat keys cannot change it', async () => {
  const fixture = await createFixture();
  try {
    const idempotencyKey = `opening:${randomUUID()}`;
    const missingGrade = await createMovement(fixture, {
      movementType: 'OPENING_STOCK',
      grade: undefined,
      idempotencyKey,
    });
    assert.equal(missingGrade.status, 400);
    for (const grade of ['UNKNOWN', 'UNCLASSIFIED', null]) {
      const invalid = await createMovement(fixture, { movementType: 'OPENING_STOCK', grade, idempotencyKey });
      assert.equal(invalid.status, 400);
    }
    const first = await createMovement(fixture, { movementType: 'OPENING_STOCK', grade: 'SECONDS', idempotencyKey });
    assert.equal(first.status, 201);
    const retry = await createMovement(fixture, { movementType: 'OPENING_STOCK', grade: 'SECONDS', idempotencyKey });
    assert.equal(retry.status, 200);
    const conflict = await createMovement(fixture, { movementType: 'OPENING_STOCK', grade: 'GOOD', idempotencyKey });
    assert.equal(conflict.status, 409);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: fixture.companyId } }), 1);
  } finally {
    await fixture.cleanup();
  }
});

test('grade balances cannot borrow stock from a different grade or create negative buckets', async () => {
  const fixture = await createFixture();
  try {
    const emptyIssue = await createMovement(fixture, { movementType: 'ISSUE', quantity: '-1' });
    assert.equal(emptyIssue.status, 409);
    const opening = await createMovement(fixture, {
      movementType: 'OPENING_STOCK', grade: 'GOOD', quantity: '10', idempotencyKey: `opening:${randomUUID()}`,
    });
    assert.equal(opening.status, 201);
    const emptyScrapDebit = await createMovement(fixture, {
      movementType: 'APPROVED_WRITE_OFF', grade: 'SCRAP', quantity: '-1',
    });
    assert.equal(emptyScrapDebit.status, 409);
    const scrapReceipt = await createMovement(fixture, { grade: 'SCRAP', quantity: '2' });
    assert.equal(scrapReceipt.status, 201);
    const scrapIssue = await createMovement(fixture, { movementType: 'ISSUE', grade: 'SCRAP', quantity: '-1' });
    assert.equal(scrapIssue.status, 400);
    const overScrapDebit = await createMovement(fixture, {
      movementType: 'APPROVED_WRITE_OFF', grade: 'SCRAP', quantity: '-3',
    });
    assert.equal(overScrapDebit.status, 409);
    const unapprovedRegrade = await createMovement(fixture, {
      movementType: 'REGRADE', grade: 'SCRAP', quantity: '1',
    });
    assert.equal(unapprovedRegrade.status, 400);

    // Bypass the route to verify that the database also enforces grade isolation.
    await assert.rejects(() => prisma.stockMovement.create({
      data: {
        companyId: fixture.companyId,
        siteId: fixture.siteId,
        locationId: fixture.locationId,
        itemVariantId: fixture.itemVariantId,
        actorId: fixture.actorId,
        movementType: 'ADJUSTMENT',
        grade: 'SECONDS',
        quantity: '-1',
        unit: 'KG',
        baseQuantity: '-1',
        baseUnit: 'KG',
        conversionFactor: '1',
      },
    }));
    const available = await fetch(stockReportUrl(fixture, 'stock-on-hand'), {
      headers: { authorization: `Bearer ${fixture.accessToken}` },
    });
    const body = await available.json() as { balances: unknown[] };
    assert.equal(available.status, 200);
    assert.deepEqual(body.balances, [{ unit: 'KG', quantity: '10' }]);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: fixture.companyId } }), 2);
  } finally {
    await fixture.cleanup();
  }
});

test('physical counts compare only the selected grade and adjust that grade on approval', async () => {
  const fixture = await createFixture();
  try {
    for (const [grade, quantity] of [['GOOD', '10'], ['SECONDS', '4']] as const) {
      const response = await createMovement(fixture, { grade, quantity });
      assert.equal(response.status, 201);
    }
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${fixture.accessToken}`,
    };
    const response = await fetch(`${baseUrl}/api/stock-counts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        siteId: fixture.siteId,
        locationId: fixture.locationId,
        itemVariantId: fixture.itemVariantId,
        countedQuantity: '3',
        grade: 'SECONDS',
        unit: 'KG',
      }),
    });
    assert.equal(response.status, 201);
    const count = await response.json() as { id: string; grade: string; systemQuantity: string; difference: string };
    assert.equal(count.grade, 'SECONDS');
    assert.equal(count.systemQuantity, '4');
    assert.equal(count.difference, '-1');
    const approval = await fetch(`${baseUrl}/api/stock-counts/${count.id}/approve`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(approval.status, 200);
    const available = await fetch(stockReportUrl(fixture, 'stock-on-hand'), { headers });
    assert.equal(available.status, 200);
    const body = await available.json() as { balances: unknown[] };
    assert.deepEqual(body.balances, [{ unit: 'KG', quantity: '10' }]);
    const gradeReport = await fetch(stockReportUrl(fixture, 'stock-by-grade'), { headers });
    assert.equal(gradeReport.status, 200);
    const physical = await gradeReport.json() as { balances: Array<{ grade: string; quantity: string }> };
    assert.equal(physical.balances.find(row => row.grade === 'SECONDS')?.quantity, '3');
  } finally {
    await fixture.cleanup();
  }
});
