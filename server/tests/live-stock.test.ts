import 'dotenv/config';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { io, type Socket } from 'socket.io-client';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { app } from '../src/app.js';
import { hashPassword } from '../src/lib/auth.js';
import { attachLiveStock } from '../src/lib/liveStock.js';
import { prisma as appPrisma } from '../src/lib/prisma.js';

process.env.JWT_SECRET ??= 'test-only-jwt-secret-32-characters-minimum';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || new URL(databaseUrl).pathname !== '/stockroom_schema_test') {
  throw new Error('Live stock tests must use stockroom_schema_test.');
}
if (process.env.LIVE_STOCK_DATABASE_URL &&
    new URL(process.env.LIVE_STOCK_DATABASE_URL).pathname !== '/stockroom_schema_test') {
  throw new Error('The notification connection must also use stockroom_schema_test.');
}
const prisma = new PrismaClient();
let live: Awaited<ReturnType<typeof attachLiveStock>>;
const server = createServer(app);
let baseUrl = '';
const password = 'Synthetic-live-test-password!';
const sockets = new Set<Socket>();

before(async () => {
  live = await attachLiveStock(server);
  assert.equal(live.isOnline(), true, 'PostgreSQL LISTEN must be connected');
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
after(async () => {
  for (const socket of sockets) socket.disconnect();
  if (live) await live.close();
  await prisma.$disconnect();
  await appPrisma.$disconnect();
});

async function fixture() {
  const companyId = randomUUID();
  await prisma.company.create({ data: { id: companyId, name: 'Synthetic live-stock fixture' } });
  const site = await prisma.site.create({ data: { companyId, name: 'Test yard', code: 'YARD', isCuttingYard: true } });
  const location = await prisma.location.create({ data: { companyId, siteId: site.id, name: 'Test rack', code: 'RACK' } });
  const role = await prisma.staffRole.create({ data: { companyId, name: 'Administrator' } });
  const passwordHash = await hashPassword(password);
  const staff = await prisma.staff.create({ data: { companyId, roleId: role.id, employeeCode: 'ADMIN', name: 'Live administrator', passwordHash } });
  const unassigned = await prisma.staff.create({ data: { companyId, roleId: role.id, employeeCode: 'UNASSIGNED', name: 'Unassigned staff', passwordHash } });
  await prisma.staffSite.create({ data: { companyId, staffId: staff.id, siteId: site.id } });
  const item = await prisma.itemVariant.create({ data: { companyId, code: 'LIVE-TEST', name: 'Live test material', baseUnit: 'KG' } });
  async function login(employeeCode: string) {
    const res = await fetch(baseUrl + '/api/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyId, employeeCode, password }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json() as { accessToken: string }).accessToken;
  }
  return {
    companyId, siteId: site.id, locationId: location.id, itemVariantId: item.id, staffId: staff.id,
    token: await login('ADMIN'), unassignedToken: await login('UNASSIGNED'),
    async cleanup() {
      // The existing test convention disables only the immutable-history
      // triggers in the isolated schema test DB, within one transaction.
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
      await prisma.company.delete({ where: { id: companyId } });
    },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
function socketFor(token: string, extra: Record<string, string> = {}) {
  const socket = io(baseUrl, { autoConnect: false, reconnection: false, forceNew: true,
    transports: ['websocket'], auth: { ...extra, token } });
  sockets.add(socket);
  return socket;
}
function nextEvent<T>(socket: Socket, event: string) {
  return new Promise<T>((resolve, reject) => {
    const listener = (value: T) => { clearTimeout(timer); socket.off(event, listener); resolve(value); };
    const timer = setTimeout(() => { socket.off(event, listener); reject(new Error('Timed out waiting for ' + event)); }, 6000);
    socket.on(event, listener);
  });
}
async function connect(token: string, extra?: Record<string, string>) {
  const socket = socketFor(token, extra);
  const ready = nextEvent<{ live: boolean }>(socket, 'stock:ready');
  socket.connect();
  assert.deepEqual(await ready, { live: true });
  return socket;
}
function disconnect(...clients: Socket[]) {
  for (const socket of clients) { socket.disconnect(); sockets.delete(socket); }
}
function post(path: string, token: string, body: Record<string, unknown>) {
  return fetch(baseUrl + '/api' + path, { method: 'POST', headers: {
    authorization: 'Bearer ' + token, 'content-type': 'application/json',
  }, body: JSON.stringify(body) });
}
function get(path: string, token: string) {
  return fetch(baseUrl + '/api' + path, { headers: { authorization: 'Bearer ' + token } });
}
function movement(f: Fixture, qty: string, type = 'RECEIPT', key = randomUUID()) {
  return post('/stock-movements', f.token, {
    companyId: f.companyId, siteId: f.siteId, locationId: f.locationId,
    itemVariantId: f.itemVariantId, grade: 'GOOD', movementType: type,
    quantity: qty, unit: 'KG', idempotencyKey: key,
  });
}
function path(f: Fixture, endpoint = '/live-stock/snapshot') {
  return endpoint + '?' + new URLSearchParams({ siteId: f.siteId, locationId: f.locationId, itemVariantId: f.itemVariantId });
}
type Snapshot = { companyId: string; balances: { grade: string; quantity: string; unit: string }[]; offcuts: { id: string; sellable: boolean; missing: boolean }[] };
async function snapshot(f: Fixture) {
  const res = await get(path(f), f.token);
  assert.equal(res.status, 200, await res.clone().text());
  return await res.json() as Snapshot;
}
function good(s: Snapshot) { return s.balances.find(b => b.grade === 'GOOD')?.quantity ?? '0'; }
function exact(value: string): bigint {
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  return (BigInt(whole) * 10n ** 12n + BigInt(fraction.padEnd(12, '0'))) * (negative ? -1n : 1n);
}

test('two authenticated live tabs receive a committed movement; foreign company and unassigned site see nothing', async () => {
  const f = await fixture(); const other = await fixture();
  const a = await connect(f.token, { companyId: other.companyId, siteId: other.siteId });
  const b = await connect(f.token);
  const foreign = await connect(other.token);
  const unassigned = await connect(f.unassignedToken);
  try {
    const foreignEvents: unknown[] = [], unassignedEvents: unknown[] = [], ownEvents: unknown[] = [];
    foreign.on('stock:changed', event => foreignEvents.push(event));
    unassigned.on('stock:changed', event => unassignedEvents.push(event));
    a.on('stock:changed', event => ownEvents.push(event));
    assert.equal(good(await snapshot(f)), '0');
    assert.equal((await get(path(f), f.unassignedToken)).status, 403);
    assert.equal((await get(path(other), f.token)).status, 403);
    const catalog = await get('/live-stock/catalog', f.token);
    assert.equal(catalog.status, 200);
    const data = await catalog.json() as { company: { id: string }; sites: { id: string }[] };
    assert.equal(data.company.id, f.companyId);
    assert.deepEqual(data.sites.map(s => s.id), [f.siteId]);

    const eventA = nextEvent(a, 'stock:changed'), eventB = nextEvent(b, 'stock:changed');
    const created = await movement(f, '5');
    assert.equal(created.status, 201, await created.clone().text());
    assert.deepEqual(await Promise.all([eventA, eventB]), [{ siteId: f.siteId }, { siteId: f.siteId }]);
    assert.equal(good(await snapshot(f)), '5');
    await delay(180);
    assert.equal(foreignEvents.length, 0);
    assert.equal(unassignedEvents.length, 0);

    const eventForeign = nextEvent(foreign, 'stock:changed');
    assert.equal((await movement(other, '8')).status, 201);
    assert.deepEqual(await eventForeign, { siteId: other.siteId });
    await delay(180);
    assert.equal(ownEvents.length, 1);
    assert.equal(unassignedEvents.length, 0);
  } finally {
    disconnect(a, b, foreign, unassigned);
    await f.cleanup(); await other.cleanup();
  }
});

test('forged websocket token rejected; revoked site assignment is checked again before event delivery', async () => {
  const f = await fixture();
  const bad = socketFor('invalid-token');
  const rejected = nextEvent<Error>(bad, 'connect_error');
  bad.connect();
  assert.equal((await rejected).message, 'UNAUTHORIZED');
  disconnect(bad);
  const revoked = await connect(f.token);
  try {
    const events: unknown[] = [];
    revoked.on('stock:changed', e => events.push(e));
    await prisma.staffSite.deleteMany({ where: { companyId: f.companyId, staffId: f.staffId } });
    assert.equal((await get(path(f), f.token)).status, 403);
    // Write from a different active staff member at the same site, using a
    // database transaction because the revoked actor cannot create a movement.
    const otherStaff = await prisma.staff.findFirstOrThrow({ where: { companyId: f.companyId, employeeCode: 'UNASSIGNED' } });
    await prisma.staffSite.create({ data: { companyId: f.companyId, staffId: otherStaff.id, siteId: f.siteId } });
    const lost = nextEvent(revoked, 'disconnect');
    assert.equal((await post('/stock-movements', f.unassignedToken, {
      siteId: f.siteId, locationId: f.locationId, itemVariantId: f.itemVariantId, grade: 'GOOD',
      movementType: 'RECEIPT', quantity: '1', unit: 'KG', idempotencyKey: randomUUID(),
    })).status, 201);
    await lost;
    assert.equal(events.length, 0);
  } finally { disconnect(revoked); await f.cleanup(); }
});

test('50 parallel unique receipt and issue entries all succeed and stock equals exact ledger sum', async () => {
  const f = await fixture();
  try {
    assert.equal((await movement(f, '100', 'OPENING_STOCK')).status, 201);
    const inputs = Array.from({ length: 50 }, (_, i) => ({
      quantity: i % 2 === 0 ? '1.125' : '-0.425',
      type: i % 2 === 0 ? 'RECEIPT' : 'ISSUE',
      key: randomUUID(),
    }));
    const results = await Promise.all(inputs.map(async x => {
      const res = await movement(f, x.quantity, x.type, x.key);
      assert.equal(res.status, 201, await res.clone().text());
      return await res.json() as { id: string };
    }));
    assert.equal(new Set(results.map(r => r.id)).size, 50);
    const rows = await prisma.stockMovement.findMany({
      where: { companyId: f.companyId, siteId: f.siteId, locationId: f.locationId, itemVariantId: f.itemVariantId, grade: 'GOOD' },
      select: { baseQuantity: true, id: true },
    });
    assert.equal(rows.length, 51);
    const ledgerSum = rows.reduce((sum, row) => sum + exact(row.baseQuantity.toString()), 0n);
    const expected = exact('100') + inputs.reduce((sum, x) => sum + exact(x.quantity), 0n);
    assert.equal(ledgerSum, expected);
    assert.equal(expected, exact('117.5'));
    const res = await get(path(f, '/stock-on-hand'), f.token);
    assert.equal(res.status, 200);
    const stock = await res.json() as { balances: { unit: string; quantity: string }[] };
    assert.deepEqual(stock.balances, [{ unit: 'KG', quantity: '117.5' }]);
    assert.equal(exact(good(await snapshot(f))), ledgerSum);
    const balances = await prisma.$queryRaw<{ quantity: string }[]>`
      SELECT quantity::text FROM stock_movement_balances
      WHERE company_id = ${f.companyId} AND site_id = ${f.siteId} AND location_id = ${f.locationId}
        AND item_variant_id = ${f.itemVariantId} AND grade = 'GOOD' AND base_unit = 'KG'`;
    assert.equal(balances.length, 1);
    assert.equal(exact(balances[0].quantity), ledgerSum);
    // Retrying an existing idempotent entry cannot inflate the verified sum.
    assert.equal((await movement(f, inputs[0].quantity, inputs[0].type, inputs[0].key)).status, 200);
    assert.equal(good(await snapshot(f)), '117.5');
  } finally { await f.cleanup(); }
});

test('rolled-back ledger inserts never notify and a committed database insert refreshes live stock', async () => {
  const f = await fixture();
  const socket = await connect(f.token);
  try {
    const seen: unknown[] = [];
    socket.on('stock:changed', e => seen.push(e));
    const entry = {
      companyId: f.companyId, siteId: f.siteId, locationId: f.locationId, itemVariantId: f.itemVariantId, actorId: f.staffId,
      grade: 'GOOD' as const, movementType: 'RECEIPT', quantity: '3', unit: 'KG', baseQuantity: '3', baseUnit: 'KG', conversionFactor: '1',
    };
    await assert.rejects(prisma.$transaction(async tx => {
      await tx.stockMovement.create({ data: entry });
      await delay(200);
      assert.equal(seen.length, 0);
      throw new Error('intentional rollback');
    }), /intentional rollback/);
    await delay(180);
    assert.equal(seen.length, 0);
    assert.equal(good(await snapshot(f)), '0');
    const committed = nextEvent(socket, 'stock:changed');
    await prisma.$transaction(async tx => {
      await tx.stockMovement.create({ data: entry });
      await delay(200);
      assert.equal(seen.length, 0);
    });
    assert.deepEqual(await committed, { siteId: f.siteId });
    assert.equal(good(await snapshot(f)), '3');
  } finally { disconnect(socket); await f.cleanup(); }
});

test('offcut observations and sales notify live stock without double-debiting full pieces', async () => {
  const f = await fixture();
  const socket = await connect(f.token);
  try {
    assert.equal((await post('/cutting-profiles', f.token, { itemVariantId: f.itemVariantId, material: 'TMT', standardKgPerM: '2.5', approvalReference: 'SYNTHETIC' })).status, 201);
    const openEvent = nextEvent(socket, 'stock:changed');
    assert.equal((await movement(f, '60', 'OPENING_STOCK')).status, 201);
    await openEvent;
    const cutEvent = nextEvent(socket, 'stock:changed');
    const cut = await post('/cutting-operations', f.token, { siteId: f.siteId, locationId: f.locationId,
      itemVariantId: f.itemVariantId, cutLengthsM: ['10'], remainderCondition: 'GOOD', reference: 'SYNTHETIC', idempotencyKey: randomUUID(),
    });
    assert.equal(cut.status, 201, await cut.clone().text());
    await cutEvent;
    const initial = await snapshot(f);
    assert.equal(good(initial), '30');
    assert.equal(initial.offcuts.length, 1);
    const offcutId = initial.offcuts[0].id;
    const missingEvent = nextEvent(socket, 'stock:changed');
    const missing = await post('/offcuts/' + offcutId + '/count', f.token, { present: false, note: 'Synthetic missing', idempotencyKey: randomUUID() });
    assert.equal(missing.status, 201, await missing.clone().text());
    await missingEvent;
    assert.equal((await snapshot(f)).offcuts[0].missing, true);
    const foundEvent = nextEvent(socket, 'stock:changed');
    const found = await post('/offcuts/' + offcutId + '/count', f.token, { present: true, note: 'Synthetic found', idempotencyKey: randomUUID() });
    assert.equal(found.status, 201, await found.clone().text());
    await foundEvent;
    const saleEvent = nextEvent(socket, 'stock:changed');
    const sale = await post('/offcuts/' + offcutId + '/sell', f.token, { reference: 'SYNTHETIC', idempotencyKey: randomUUID() });
    assert.equal(sale.status, 201, await sale.clone().text());
    await saleEvent;
    const final = await snapshot(f);
    assert.equal(final.offcuts.length, 0);
    assert.equal(good(final), '30');
  } finally { disconnect(socket); await f.cleanup(); }
});
