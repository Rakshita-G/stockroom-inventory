import 'dotenv/config';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { app } from '../src/app.js';
import { issueAccessToken } from '../src/lib/auth.js';

process.env.JWT_SECRET ??= 'test-only-jwt-secret-32-characters-minimum';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || new URL(databaseUrl).pathname !== '/stockroom_schema_test') {
  throw new Error('Offcut tests must use stockroom_schema_test.');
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
  if (!address || typeof address === 'string') throw new Error('Test API did not bind.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

async function fixture(baseUnit = 'KG', yard = true, assigned = true) {
  const companyId = randomUUID();
  const company = await prisma.company.create({ data: { id: companyId, name: 'Synthetic offcut test' } });
  const site = await prisma.site.create({ data: { companyId, name: 'Test yard', code: 'YARD', isCuttingYard: yard } });
  const location = await prisma.location.create({ data: { companyId, siteId: site.id, name: 'Cut rack', code: 'RACK' } });
  const role = await prisma.staffRole.create({ data: { companyId, name: 'Administrator' } });
  const workerRole = await prisma.staffRole.create({ data: { companyId, name: 'Yard Supervisor' } });
  const admin = await prisma.staff.create({ data: { companyId, roleId: role.id, name: 'Test admin', employeeCode: 'ADMIN' } });
  const worker = await prisma.staff.create({ data: { companyId, roleId: workerRole.id, name: 'Test worker', employeeCode: 'WORKER' } });
  await prisma.staffSite.create({ data: { companyId, staffId: admin.id, siteId: site.id } });
  if (assigned) await prisma.staffSite.create({ data: { companyId, staffId: worker.id, siteId: site.id } });
  const item = await prisma.itemVariant.create({ data: { companyId, name: 'Synthetic test material', code: 'TEST-CUT', baseUnit } });
  return {
    companyId: company.id, siteId: site.id, locationId: location.id, itemVariantId: item.id,
    workerId: worker.id, token: issueAccessToken(worker.id, companyId), adminToken: issueAccessToken(admin.id, companyId),
    baseUnit,
    async cleanup() {
      // Disable audit triggers ONLY in the isolated test database and only
      // inside this transaction, then restore them before committing.
      await prisma.$transaction(async tx => {
        await tx.$executeRaw`ALTER TABLE "offcut_observations" DISABLE TRIGGER "offcut_observations_append_only"`;
        await tx.$executeRaw`ALTER TABLE "offcut_sales" DISABLE TRIGGER "offcut_sales_append_only"`;
        await tx.$executeRaw`ALTER TABLE "offcuts" DISABLE TRIGGER "offcuts_append_only"`;
        await tx.$executeRaw`ALTER TABLE "cutting_operations" DISABLE TRIGGER "cutting_operations_append_only"`;
        await tx.$executeRaw`ALTER TABLE "cutting_profiles" DISABLE TRIGGER "cutting_profiles_append_only"`;
        await tx.$executeRaw`ALTER TABLE "stock_movements" DISABLE TRIGGER "stock_movements_append_only"`;
        await tx.offcutObservation.deleteMany({ where: { companyId } });
        await tx.offcutSale.deleteMany({ where: { companyId } });
        await tx.offcut.deleteMany({ where: { companyId } });
        await tx.cuttingOperation.deleteMany({ where: { companyId } });
        await tx.cuttingProfile.deleteMany({ where: { companyId } });
        await tx.stockMovement.deleteMany({ where: { companyId } });
        await tx.$executeRaw`DELETE FROM stock_movement_balances WHERE company_id = ${companyId}`;
        await tx.$executeRaw`ALTER TABLE "stock_movements" ENABLE TRIGGER "stock_movements_append_only"`;
        await tx.$executeRaw`ALTER TABLE "cutting_profiles" ENABLE TRIGGER "cutting_profiles_append_only"`;
        await tx.$executeRaw`ALTER TABLE "cutting_operations" ENABLE TRIGGER "cutting_operations_append_only"`;
        await tx.$executeRaw`ALTER TABLE "offcuts" ENABLE TRIGGER "offcuts_append_only"`;
        await tx.$executeRaw`ALTER TABLE "offcut_sales" ENABLE TRIGGER "offcut_sales_append_only"`;
        await tx.$executeRaw`ALTER TABLE "offcut_observations" ENABLE TRIGGER "offcut_observations_append_only"`;
      });
      await prisma.staffSite.deleteMany({ where: { companyId } });
      await prisma.staff.deleteMany({ where: { companyId } });
      await prisma.staffRole.deleteMany({ where: { companyId } });
      await prisma.itemVariant.deleteMany({ where: { companyId } });
      await prisma.location.deleteMany({ where: { companyId } });
      await prisma.site.deleteMany({ where: { companyId } });
      await prisma.company.deleteMany({ where: { id: companyId } });
    },
  };
}
type F = Awaited<ReturnType<typeof fixture>>;
async function post(path: string, token: string, body: Record<string, unknown>, method = 'POST') {
  return fetch(baseUrl + '/api' + path, {
    method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function get(path: string, token: string) {
  return fetch(baseUrl + '/api' + path, { headers: { authorization: 'Bearer ' + token } });
}
async function profile(f: F, material: 'TMT' | 'PIPE', rate: string | null = null) {
  // Test-only synthetic rate, never a value for real client data.
  return post('/cutting-profiles', f.adminToken, {
    itemVariantId: f.itemVariantId, material, standardKgPerM: rate, approvalReference: 'SYNTHETIC TEST TABLE',
  });
}
async function opening(f: F, quantity: string, stockGrade = 'GOOD') {
  return post('/stock-movements', f.adminToken, {
    siteId: f.siteId, locationId: f.locationId, itemVariantId: f.itemVariantId,
    movementType: 'OPENING_STOCK', grade: stockGrade, quantity, unit: f.baseUnit, idempotencyKey: randomUUID(),
  });
}
function cutBody(f: F, lengths: string[], key = randomUUID()) {
  return { siteId: f.siteId, locationId: f.locationId, itemVariantId: f.itemVariantId,
    cutLengthsM: lengths, remainderCondition: 'GOOD', reference: 'TEST-SLIP', idempotencyKey: key };
}
type CutResponse = {
  replayed: boolean;
  cut: {
    id: string; fullLengthM: string; issuedLengthM: string; remainderLengthM: string;
    fullWeightKg: string | null; issuedWeightKg: string | null; remainderWeightKg: string | null;
    offcut: { id: string; grade: string; lengthM: string; standardWeightKg: string | null } | null;
    sourceMovement: { id: string; baseQuantity: string; baseUnit: string };
  };
};
type StockResponse = {
  balances: { unit: string; quantity: string }[];
  offcuts: { id: string; grade: string; lengthM: string; sellable: boolean; standardWeightKg: string | null }[];
};
type ListResponse = {
  count: number; rows: { id: string; grade: string; lengthM: string; sellable: boolean; stockStatus: string }[];
  countsByGrade?: { grade: string; recordedCount: number; missingCount: number; sellableCount: number }[];
};
function stockPath(f: F, path = '/stock-on-hand') {
  return `${path}?itemVariantId=${f.itemVariantId}&locationId=${f.locationId}&siteId=${f.siteId}`;
}

test('TMT cutting uses approved standard mass, keeps length and weight balanced, and displays separate usable offcut stock', async () => {
  const f = await fixture();
  try {
    assert.equal((await profile(f, 'TMT', '2.5')).status, 201);
    assert.equal((await opening(f, '60')).status, 201);
    const body = cutBody(f, ['7', '3']);
    const response = await post('/cutting-operations', f.token, body);
    assert.equal(response.status, 201);
    const { cut } = await response.json() as CutResponse;
    assert.equal(cut.fullLengthM, '12');
    assert.equal(cut.issuedLengthM, '10');
    assert.equal(cut.remainderLengthM, '2');
    assert.equal(cut.fullWeightKg, '30');
    assert.equal(cut.issuedWeightKg, '25');
    assert.equal(cut.remainderWeightKg, '5');
    assert.equal(cut.sourceMovement.baseQuantity, '-30');
    assert.equal(cut.offcut?.grade, 'GOOD');
    assert.equal(cut.offcut?.standardWeightKg, '5');

    const stockResponse = await get(stockPath(f), f.token);
    assert.equal(stockResponse.status, 200);
    const stock = await stockResponse.json() as StockResponse;
    assert.equal(stock.balances[0].quantity, '30');
    assert.equal(stock.offcuts.length, 1);
    assert.equal(stock.offcuts[0].id, cut.offcut?.id);
    assert.equal(stock.offcuts[0].standardWeightKg, '5');

    const exact = await get('/offcuts?minLengthM=2', f.token);
    assert.equal((await exact.json() as ListResponse).count, 1);
    const tooLong = await get('/offcuts?minLengthM=2.001', f.token);
    assert.equal((await tooLong.json() as ListResponse).count, 0);

    const retry = await post('/cutting-operations', f.token, body);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json() as CutResponse).cut.id, cut.id);
    assert.equal((await post('/cutting-operations', f.token, { ...body, cutLengthsM: ['9'] })).status, 409);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: f.companyId } }), 2);
  } finally { await f.cleanup(); }
});

test('confirmed TMT and pipe minimums classify short remainders as SCRAP and preserve damaged SECONDS separately', async () => {
  const tmt = await fixture('KG');
  const pipe = await fixture('NOS');
  try {
    assert.equal((await profile(tmt, 'TMT', '2.5')).status, 201);
    assert.equal((await opening(tmt, '60')).status, 201);
    assert.equal((await profile(pipe, 'PIPE')).status, 201);
    assert.equal((await opening(pipe, '3')).status, 201);
    const tmtAt = await post('/cutting-operations', tmt.token, cutBody(tmt, ['11']));
    const tmtBelow = await post('/cutting-operations', tmt.token, cutBody(tmt, ['11.001']));
    assert.equal(tmtAt.status, 201); assert.equal(tmtBelow.status, 201);
    assert.equal((await tmtAt.json() as CutResponse).cut.offcut?.grade, 'GOOD');
    assert.equal((await tmtBelow.json() as CutResponse).cut.offcut?.grade, 'SCRAP');

    const at = await post('/cutting-operations', pipe.token, cutBody(pipe, ['5.5']));
    const below = await post('/cutting-operations', pipe.token, cutBody(pipe, ['5.501']));
    const damaged = await post('/cutting-operations', pipe.token, {
      ...cutBody(pipe, ['4']), remainderCondition: 'SECONDS', remainderNote: 'Test damage',
    });
    assert.equal(at.status, 201); assert.equal(below.status, 201); assert.equal(damaged.status, 201);
    assert.equal((await at.json() as CutResponse).cut.offcut?.grade, 'GOOD');
    const scrap = (await below.json() as CutResponse).cut.offcut!;
    assert.equal(scrap.grade, 'SCRAP');
    const seconds = (await damaged.json() as CutResponse).cut.offcut!;
    assert.equal(seconds.grade, 'SECONDS');

    const available = await get('/offcuts', pipe.token);
    assert.equal((await available.json() as ListResponse).count, 1);
    const inventory = await get('/offcuts/inventory', pipe.token);
    const data = await inventory.json() as ListResponse;
    assert.equal(data.count, 3);
    assert.deepEqual(data.rows.filter(r => r.sellable).map(r => r.grade), ['GOOD']);
    assert.equal((await post('/offcuts/' + scrap.id + '/sell', pipe.token, { idempotencyKey: randomUUID(), reference: 'SALE' })).status, 409);
    assert.equal((await post('/offcuts/' + seconds.id + '/sell', pipe.token, { idempotencyKey: randomUUID(), reference: 'SALE' })).status, 409);

    const stock = await (await get(stockPath(pipe), pipe.token)).json() as StockResponse;
    assert.equal(stock.balances[0].quantity, '0');
    assert.equal(stock.offcuts.length, 1);
    const gradeStock = await (await get(stockPath(pipe, '/stock-by-grade'), pipe.token)).json() as StockResponse;
    assert.equal(gradeStock.offcuts.length, 3);
  } finally { await tmt.cleanup(); await pipe.cleanup(); }
});

test('count observations hold missing offcuts; a found good offcut can be sold once without a second full-piece debit', async () => {
  const f = await fixture('NOS');
  try {
    assert.equal((await profile(f, 'PIPE')).status, 201);
    assert.equal((await opening(f, '1')).status, 201);
    const response = await post('/cutting-operations', f.token, cutBody(f, ['3']));
    assert.equal(response.status, 201);
    const id = (await response.json() as CutResponse).cut.offcut!.id;
    const missing = { present: false, note: 'Not at rack', idempotencyKey: randomUUID() };
    assert.equal((await post('/offcuts/' + id + '/count', f.token, missing)).status, 201);
    assert.equal((await post('/offcuts/' + id + '/count', f.token, missing)).status, 200);
    assert.equal((await (await get('/offcuts', f.token)).json() as ListResponse).count, 0);
    const inv = await (await get('/offcuts/inventory', f.token)).json() as ListResponse;
    assert.equal(inv.rows[0].stockStatus, 'MISSING_REQUIRES_RECONCILIATION');
    const body = { reference: 'SALE-1', idempotencyKey: randomUUID() };
    assert.equal((await post('/offcuts/' + id + '/sell', f.token, body)).status, 409);
    assert.equal((await post('/offcuts/' + id + '/count', f.token, { present: true, idempotencyKey: randomUUID() })).status, 201);
    assert.equal((await post('/offcuts/' + id + '/sell', f.token, body)).status, 201);
    assert.equal((await post('/offcuts/' + id + '/sell', f.token, body)).status, 200);
    assert.equal((await post('/offcuts/' + id + '/sell', f.token, { ...body, idempotencyKey: randomUUID() })).status, 409);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: f.companyId } }), 2);
    assert.equal(await prisma.offcutSale.count({ where: { companyId: f.companyId } }), 1);
    assert.equal((await (await get('/offcuts', f.token)).json() as ListResponse).count, 0);
  } finally { await f.cleanup(); }
});

test('invalid cuts, missing standard weights, unapproved configuration and non-yard sites do not debit stock', async () => {
  const f = await fixture('KG', false);
  try {
    assert.equal((await opening(f, '30')).status, 201);
    assert.equal((await post('/cutting-profiles', f.token, {
      itemVariantId: f.itemVariantId, material: 'TMT', standardKgPerM: '2.5', approvalReference: 'TEST',
    })).status, 403);
    assert.equal((await profile(f, 'TMT')).status, 400);
    assert.equal((await post('/cutting-yards/' + f.siteId, f.token, { enabled: true }, 'PATCH')).status, 403);
    assert.equal((await profile(f, 'TMT', '2.5')).status, 201);
    assert.equal((await post('/cutting-operations', f.token, cutBody(f, ['10']))).status, 400);
    assert.equal((await post('/cutting-yards/' + f.siteId, f.adminToken, { enabled: true }, 'PATCH')).status, 200);
    assert.equal((await post('/cutting-operations', f.token, cutBody(f, ['12.001']))).status, 400);
    assert.equal((await post('/cutting-operations', f.token, { ...cutBody(f, ['10']), measuredWeightKg: '100' })).status, 400);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: f.companyId } }), 1);
    assert.equal(await prisma.offcut.count({ where: { companyId: f.companyId } }), 0);
  } finally { await f.cleanup(); }
});

test('offcut search and cutting history never expose another company; foreign sale and cut are rejected', async () => {
  const a = await fixture('NOS');
  const b = await fixture('NOS');
  try {
    assert.equal((await profile(b, 'PIPE')).status, 201);
    assert.equal((await opening(b, '1')).status, 201);
    const cut = await post('/cutting-operations', b.token, cutBody(b, ['2']));
    assert.equal(cut.status, 201);
    const id = (await cut.json() as CutResponse).cut.offcut!.id;
    assert.equal((await (await get('/offcuts?itemVariantId=' + b.itemVariantId, a.token)).json() as ListResponse).count, 0);
    assert.equal((await (await get('/offcuts/inventory?siteId=' + b.siteId, a.token)).json() as ListResponse).count, 0);
    assert.deepEqual(await (await get('/cutting-operations?itemVariantId=' + b.itemVariantId, a.token)).json(), []);
    assert.equal((await post('/offcuts/' + id + '/sell', a.token, { idempotencyKey: randomUUID(), reference: 'FOREIGN' })).status, 404);
    assert.equal((await post('/cutting-operations', a.token, cutBody(b, ['2']))).status, 403);
    const stock = await (await get(stockPath(b), a.token)).json() as StockResponse;
    assert.deepEqual(stock.balances, []);
    assert.deepEqual(stock.offcuts, []);
  } finally { await a.cleanup(); await b.cleanup(); }
});

test('no-cut profile or insufficient GOOD stock blocks cutting; concurrent requests cannot overdraw a full piece', async () => {
  const f = await fixture('NOS');
  try {
    assert.equal((await opening(f, '1')).status, 201);
    assert.equal((await post('/cutting-operations', f.token, cutBody(f, ['2']))).status, 400);
    assert.equal((await profile(f, 'PIPE')).status, 201);
    const results = await Promise.all([
      post('/cutting-operations', f.token, cutBody(f, ['2'])),
      post('/cutting-operations', f.token, cutBody(f, ['3'])),
    ]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    assert.equal(await prisma.cuttingOperation.count({ where: { companyId: f.companyId } }), 1);
    assert.equal(await prisma.offcut.count({ where: { companyId: f.companyId } }), 1);
    const available = await (await get(stockPath(f), f.token)).json() as StockResponse;
    assert.equal(available.balances[0].quantity, '0');
    assert.equal(available.offcuts.length, 1);
  } finally { await f.cleanup(); }
});

test('cutting workspace lists assigned-yard offcuts, approved profiles and sale history without foreign or unassigned records', async () => {
  const f = await fixture('KG');
  const foreign = await fixture('KG');
  try {
    const unassigned = await prisma.site.create({ data: { companyId: f.companyId, name: 'Unassigned yard', code: 'OTHER', isCuttingYard: true } });
    const rack = await prisma.location.create({ data: { companyId: f.companyId, siteId: unassigned.id, name: 'Other rack', code: 'OTHER' } });
    const admin = await prisma.staff.findFirstOrThrow({ where: { companyId: f.companyId, employeeCode: 'ADMIN' } });
    await prisma.staffSite.create({ data: { companyId: f.companyId, staffId: admin.id, siteId: unassigned.id } });
    const hidden = { ...f, siteId: unassigned.id, locationId: rack.id, token: f.adminToken };
    assert.equal((await profile(f, 'TMT', '2.5')).status, 201);
    assert.equal((await opening(f, '90')).status, 201);
    assert.equal((await opening(hidden, '30')).status, 201);
    const result = await post('/cutting-operations', f.token, cutBody(f, ['10']));
    assert.equal(result.status, 201, await result.clone().text());
    const cut = (await result.json() as CutResponse).cut;
    assert.ok(cut.offcut);
    assert.equal((await post('/cutting-operations', hidden.token, cutBody(hidden, ['9']))).status, 201);
    const base = '?siteId=' + f.siteId;
    const list = async (suffix = '') => {
      const r = await get('/workspace/offcuts' + base + suffix, f.token);
      assert.equal(r.status, 200, await r.clone().text());
      return await r.json() as { total: number; rows: { id: string; sellable: boolean; observations: { present: boolean }[] }[] };
    };
    const context = await get('/workspace/cutting-context' + base + '&itemVariantId=' + f.itemVariantId, f.token);
    assert.equal(context.status, 200);
    assert.deepEqual(await context.json().then(x => [x.isCuttingYard, x.canConfigure, x.profile.standardKgPerM]), [true, false, '2.5']);
    assert.equal((await list()).total, 1);
    assert.equal((await list('&minLengthM=2.001')).total, 0);
    assert.equal((await list('&grade=SCRAP')).total, 0);
    assert.equal((await list('&locationId=' + rack.id)).total, 0);
    for (const path of ['offcuts', 'cutting-history', 'cutting-context']) {
      for (const id of [foreign.siteId, unassigned.id]) assert.equal((await get('/workspace/' + path + '?siteId=' + id, f.token)).status, 403);
      assert.equal((await fetch(baseUrl + '/api/workspace/' + path + base)).status, 401);
    }
    const offcutId = cut.offcut.id;
    assert.equal((await post('/offcuts/' + offcutId + '/count', f.token, { present: false, note: 'Synthetic missing', idempotencyKey: randomUUID() })).status, 201);
    assert.equal((await list()).rows[0].sellable, false);
    assert.equal((await post('/offcuts/' + offcutId + '/count', f.token, { present: true, idempotencyKey: randomUUID() })).status, 201);
    assert.equal((await list()).rows[0].sellable, true);
    assert.equal((await post('/offcuts/' + offcutId + '/sell', f.token, { reference: 'TEST-SALE', idempotencyKey: randomUUID() })).status, 201);
    assert.equal((await list()).total, 0);
    const history = await get('/workspace/cutting-history' + base, f.token);
    assert.equal(history.status, 200);
    const body = await history.json() as { total: number; rows: { id: string; offcut: { id: string; sale: { reference: string } } }[] };
    assert.equal(body.total, 1);
    assert.equal(body.rows[0].id, cut.id);
    assert.equal(body.rows[0].offcut.sale.reference, 'TEST-SALE');
    await prisma.staff.update({ where: { id: f.workerId }, data: { isActive: false } });
    assert.equal((await get('/workspace/offcuts' + base, f.token)).status, 403);
  } finally { await f.cleanup(); await foreign.cleanup(); }
});

test('cutting with a displayed profile rejects a stale approved version before withdrawing stock', async () => {
  const f = await fixture('KG');
  try {
    const first = await profile(f, 'TMT', '2.5');
    assert.equal(first.status, 201);
    const oldId = (await first.json() as { id: string }).id;
    assert.equal((await opening(f, '60')).status, 201);
    const current = await profile(f, 'TMT', '3');
    assert.equal(current.status, 201);
    const newId = (await current.json() as { id: string }).id;
    const body = cutBody(f, ['10']);
    assert.equal((await post('/cutting-operations', f.token, { ...body, expectedProfileId: oldId })).status, 409);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: f.companyId } }), 1);
    const request = { ...body, expectedProfileId: newId };
    assert.equal((await post('/cutting-operations', f.token, request)).status, 201);
    assert.equal((await post('/cutting-operations', f.token, request)).status, 200);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: f.companyId } }), 2);
  } finally { await f.cleanup(); }
});
