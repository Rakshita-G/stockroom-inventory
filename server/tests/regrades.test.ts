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
  throw new Error('Regrade tests must use stockroom_schema_test.');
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

async function fixture(baseUnit = 'BOX', workerRoleName = 'Yard Supervisor') {
  const companyId = randomUUID();
  const company = await prisma.company.create({ data: { id: companyId, name: 'Synthetic regrade test' } });
  const site = await prisma.site.create({ data: { companyId, name: 'Test yard', code: 'YARD', isCuttingYard: false } });
  const location = await prisma.location.create({ data: { companyId, siteId: site.id, name: 'Cut rack', code: 'RACK' } });
  const role = await prisma.staffRole.create({ data: { companyId, name: 'Administrator' } });
  const workerRole = await prisma.staffRole.create({ data: { companyId, name: workerRoleName } });
  const admin = await prisma.staff.create({ data: { companyId, roleId: role.id, name: 'Test admin', employeeCode: 'ADMIN' } });
  const worker = await prisma.staff.create({ data: { companyId, roleId: workerRole.id, name: 'Test worker', employeeCode: 'WORKER' } });
  await prisma.staffSite.create({ data: { companyId, staffId: admin.id, siteId: site.id } });
  await prisma.staffSite.create({ data: { companyId, staffId: worker.id, siteId: site.id } });
  const item = await prisma.itemVariant.create({ data: { companyId, name: 'Synthetic test material', code: 'TEST-REGRADE', category: 'TILES', baseUnit } });
  return {
    companyId: company.id, siteId: site.id, locationId: location.id, itemVariantId: item.id,
    workerId: worker.id, token: issueAccessToken(worker.id, companyId), adminToken: issueAccessToken(admin.id, companyId),
    baseUnit,
    async cleanup() {
      // Disable audit triggers ONLY in the isolated test database and only
      // inside this transaction, then restore them before committing.
      await prisma.$transaction(async tx => {
        await tx.$executeRaw`ALTER TABLE "regrade_postings" DISABLE TRIGGER "regrade_postings_append_only"`;
        await tx.$executeRaw`ALTER TABLE "regrade_requests" DISABLE TRIGGER "regrade_requests_append_only"`;
        await tx.$executeRaw`ALTER TABLE "regrade_cost_evidence" DISABLE TRIGGER "regrade_cost_append_only"`;
        await tx.$executeRaw`ALTER TABLE "stock_movements" DISABLE TRIGGER "stock_movements_append_only"`;
        await tx.regradePosting.deleteMany({ where: { companyId } });
        await tx.stockMovement.deleteMany({ where: { companyId } });
        await tx.regradeRequest.deleteMany({ where: { companyId } });
        await tx.regradeCostEvidence.deleteMany({ where: { companyId } });
        await tx.$executeRaw`DELETE FROM stock_movement_balances WHERE company_id = ${companyId}`;
        await tx.$executeRaw`ALTER TABLE "stock_movements" ENABLE TRIGGER "stock_movements_append_only"`;
        await tx.$executeRaw`ALTER TABLE "regrade_cost_evidence" ENABLE TRIGGER "regrade_cost_append_only"`;
        await tx.$executeRaw`ALTER TABLE "regrade_requests" ENABLE TRIGGER "regrade_requests_append_only"`;
        await tx.$executeRaw`ALTER TABLE "regrade_postings" ENABLE TRIGGER "regrade_postings_append_only"`;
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
async function opening(f: F, quantity: string, grade = 'GOOD') {
  const r = await post('/stock-movements', f.adminToken, { siteId: f.siteId, locationId: f.locationId,
    itemVariantId: f.itemVariantId, movementType: 'OPENING_STOCK', grade, quantity,
    unit: f.baseUnit, idempotencyKey: randomUUID() });
  assert.equal(r.status, 201, await r.clone().text());
}
async function evidence(f: F, quantity = '100', unitCost = '100', token = f.adminToken) {
  return post('/regrade-cost-evidence', token, { siteId: f.siteId, locationId: f.locationId,
    itemVariantId: f.itemVariantId, verifiedQuantity: quantity, unitCost,
    sourceReference: 'SYNTHETIC-RECEIPT-' + randomUUID() });
}
async function verified(f: F, quantity = '100', unitCost = '100') {
  const r = await evidence(f, quantity, unitCost);
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json() as { id: string }).id;
}
function payload(costEvidenceId: string, quantity: string, targetGrade = 'SECONDS', reason = 'BREAKAGE') {
  return { costEvidenceId, quantity, targetGrade, reason, idempotencyKey: randomUUID() };
}
type Regrade = { id: string; status: string; requiresAdminApproval?: boolean; originalCost?: string; replayed: boolean; movements: { grade: string; baseQuantity: string }[] };
type AuthorizedRegrade = Regrade & { originalCost: string; requiresAdminApproval: boolean; costEvidence: { unitCost: string; sourceReference: string } };
async function adminRequests(f: F) {
  const r = await get('/regrade-requests', f.adminToken);
  assert.equal(r.status, 200, await r.clone().text());
  return await r.json() as AuthorizedRegrade[];
}
async function request(f: F, body: ReturnType<typeof payload>, expected = 201) {
  const r = await post('/regrade-requests', f.token, body);
  assert.equal(r.status, expected, await r.clone().text());
  return await r.json() as Regrade;
}
async function approve(f: F, id: string, token = f.adminToken) {
  return post('/regrade-requests/' + id + '/approve', token, {});
}
async function balance(f: F, grade: 'GOOD' | 'SECONDS' | 'SCRAP') {
  const r = await prisma.stockMovement.aggregate({ where: { companyId: f.companyId, itemVariantId: f.itemVariantId, grade }, _sum: { baseQuantity: true } });
  return r._sum.baseQuantity?.toString() ?? '0';
}
type Statement = { company: { id: string; name: string }; sites: { id: string; name: string; code: string }[]; rows: { grade: string; quantity: string; costValue: string | null; originalCost: string | null; approvedBy: string | null; valuationStatus: string; siteId: string }[];
  totalsBySite: { knownCostValue: string; valuationComplete: boolean }[] };
async function statement(f: F, suffix = '') {
  const r = await get('/seconds-scrap-statement' + suffix, f.adminToken);
  assert.equal(r.status, 200, await r.clone().text());
  return await r.json() as Statement;
}

test('a regrade at exactly 20 boxes and Rs 10000 posts both legs and seconds have half cost', async () => {
  const f = await fixture();
  try {
    await opening(f, '50');
    const cost = await verified(f, '50', '500');
    const b = payload(cost, '20');
    const r = await request(f, b);
    assert.equal(r.status, 'POSTED');
    assert.equal(r.requiresAdminApproval, undefined);
    assert.equal(r.originalCost, undefined);
    const adminRecord = (await adminRequests(f)).find(x => x.id === r.id);
    assert.equal(adminRecord?.requiresAdminApproval, false);
    assert.equal(adminRecord?.originalCost, '10000');
    assert.equal(r.movements.length, 2);
    assert.equal(await balance(f, 'GOOD'), '30');
    assert.equal(await balance(f, 'SECONDS'), '20');
    assert.equal((await request(f, b, 200)).replayed, true);
    const report = await statement(f, '?category=TILES');
    assert.equal(report.rows.length, 1);
    assert.equal(report.rows[0].quantity, '20');
    assert.equal(report.rows[0].costValue, '5000');
    assert.equal(report.totalsBySite[0].knownCostValue, '5000');
    assert.equal(report.totalsBySite[0].valuationComplete, true);
  } finally { await f.cleanup(); }
});

test('above 20 boxes waits for admin; a supervisor cannot approve; repeat approval is safe', async () => {
  const f = await fixture();
  try {
    await opening(f, '50');
    const r = await request(f, payload(await verified(f), '21', 'SCRAP'));
    assert.equal(r.status, 'PENDING_APPROVAL');
    assert.equal(r.movements.length, 0);
    assert.equal(await balance(f, 'GOOD'), '50');
    assert.equal((await approve(f, r.id, f.token)).status, 403);
    const a = await approve(f, r.id);
    assert.equal(a.status, 200, await a.clone().text());
    assert.equal((await a.json() as Regrade).movements.length, 2);
    assert.equal(await balance(f, 'GOOD'), '29');
    assert.equal(await balance(f, 'SCRAP'), '21');
    assert.equal((await (await approve(f, r.id)).json() as Regrade).replayed, true);
    const report = await statement(f);
    assert.equal(report.rows[0].costValue, '0');
    assert.equal(report.rows[0].originalCost, '2100');
  } finally { await f.cleanup(); }
});

test('100 kg is permitted at the boundary; greater KG and greater cost require approval', async () => {
  const f = await fixture('KG');
  try {
    await opening(f, '400');
    const cost = await verified(f, '400', '10');
    assert.equal((await request(f, payload(cost, '100'))).status, 'POSTED');
    assert.equal((await request(f, payload(cost, '100.001'))).status, 'PENDING_APPROVAL');
    assert.equal((await request(f, payload(await verified(f, '100', '1001'), '10'))).status, 'PENDING_APPROVAL');
    assert.equal(await balance(f, 'GOOD'), '300');
  } finally { await f.cleanup(); }
});

test('invalid reason, unverified cost, foreign references and generic regrade are rejected', async () => {
  const f = await fixture(); const other = await fixture();
  try {
    await opening(f, '20');
    assert.equal((await evidence(f, '20', '1', f.token)).status, 403);
    assert.equal((await evidence(f, '20', '0')).status, 400);
    const cost = await verified(f);
    await request(f, payload(cost, '1', 'SCRAP', 'OTHER'), 400);
    await request(f, payload(randomUUID(), '1'), 404);
    await request(f, payload(await verified(other), '1'), 404);
    const generic = await post('/stock-movements', f.adminToken, { siteId: f.siteId, locationId: f.locationId,
      itemVariantId: f.itemVariantId, grade: 'SCRAP', quantity: '1', unit: 'BOX', movementType: 'REGRADE' });
    assert.equal(generic.status, 400);
    const b = payload(cost, '1');
    await request(f, b);
    await request(f, { ...b, quantity: '2' }, 409);
    await opening(other, '20');
    const high = await request(other, payload(await verified(other), '21'));
    assert.equal((await approve(f, high.id)).status, 404);
    const scopedReport = await statement(f);
    assert.equal(scopedReport.company.id, f.companyId);
    assert.equal(scopedReport.sites.some(site => site.id === other.siteId), false);
    assert.equal(scopedReport.rows.some(row => row.siteId === other.siteId), false);
    assert.equal((await get('/seconds-scrap-statement?siteId=' + other.siteId, f.adminToken)).status, 403);
  } finally { await f.cleanup(); await other.cleanup(); }
});

test('insufficient GOOD stock and reused receipt quantity cannot inflate stock', async () => {
  const f = await fixture();
  try {
    await opening(f, '30');
    await opening(f, '20', 'SECONDS');
    const cost = await verified(f, '10', '50');
    await request(f, payload(cost, '8'));
    await request(f, payload(cost, '3'), 409);
    assert.equal(await balance(f, 'GOOD'), '22');
    assert.equal(await balance(f, 'SECONDS'), '28');
    const cost2 = await verified(f, '100', '5');
    const pending = await request(f, payload(cost2, '23', 'SCRAP'));
    assert.equal((await approve(f, pending.id)).status, 409);
    assert.equal(await balance(f, 'SCRAP'), '0');
    const report = await statement(f);
    assert.equal(report.rows[0].costValue, null);
    assert.equal(report.rows[0].valuationStatus, 'PENDING_RECONCILIATION');
    assert.equal(report.totalsBySite[0].valuationComplete, false);
  } finally { await f.cleanup(); }
});

test('a non-BOX/KG unit is held for admin and report respects the historical cutoff', async () => {
  const f = await fixture('NOS');
  try {
    await opening(f, '10');
    const before = new Date(Date.now() - 1000).toISOString();
    const r = await request(f, payload(await verified(f, '10', '4'), '1'));
    assert.equal(r.status, 'PENDING_APPROVAL');
    const a = await approve(f, r.id);
    assert.equal(a.status, 200, await a.clone().text());
    assert.equal((await statement(f, '?asOf=' + encodeURIComponent(before))).rows.length, 0);
    assert.equal((await statement(f)).rows[0].costValue, '2');
  } finally { await f.cleanup(); }
});

test('concurrent approvals never create more than two ledger movements per request', async () => {
  const f = await fixture();
  try {
    await opening(f, '50');
    const r = await request(f, payload(await verified(f), '21', 'SCRAP'));
    const results = await Promise.all([approve(f, r.id), approve(f, r.id)]);
    assert.ok(results.some(a => a.status === 200));
    assert.ok(results.every(a => [200, 409].includes(a.status)));
    assert.equal(await prisma.stockMovement.count({ where: { companyId: f.companyId, regradeRequestId: r.id } }), 2);
    assert.equal(await balance(f, 'GOOD'), '29');
    assert.equal(await balance(f, 'SCRAP'), '21');
  } finally { await f.cleanup(); }
});

// These synthetic tests intentionally exercise the same operational endpoints
// under distinct roles, including retry responses and pending-to-posted changes.
const privateFields = new Set([
  'originalCost', 'unitCost', 'costEvidence', 'sourceReference', 'costValue',
  'knownCostValue', 'verifiedQuantity', 'requiresAdminApproval', 'fingerprint',
  'totalsBySite',
]);
function assertNoCost(value: unknown) {
  if (Array.isArray(value)) {
    value.forEach(assertNoCost);
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      assert.equal(privateFields.has(key), false, 'Private field exposed: ' + key);
      assertNoCost(nested);
    }
  }
}
function assertNoStore(r: Awaited<ReturnType<typeof get>>) {
  assert.match(r.headers.get('cache-control') ?? '', /no-store/i);
}
for (const roleName of ['Yard Supervisor', 'Showroom Manager', 'Showroom Staff']) {
  test(roleName + ' cannot access receipt costs or monetary reports, including regrade retries', async () => {
    const f = await fixture('BOX', roleName);
    try {
      await opening(f, '50');
      const cost = await verified(f, '50', '620');
      const deniedReport = await get('/seconds-scrap-statement', f.token);
      assert.equal(deniedReport.status, 403);
      assertNoStore(deniedReport);
      assertNoCost(await deniedReport.json());
      const deniedEvidence = await evidence(f, '50', '620', f.token);
      assert.equal(deniedEvidence.status, 403);
      assertNoCost(await deniedEvidence.json());

      // A receipt-value threshold sends this request to admin approval,
      // without disclosing the receipt cost or threshold flag to the worker.
      const b = payload(cost, '17');
      const first = await post('/regrade-requests', f.token, b);
      assert.equal(first.status, 201, await first.clone().text());
      assertNoStore(first);
      const pending = await first.json() as Regrade;
      assert.equal(pending.status, 'PENDING_APPROVAL');
      assertNoCost(pending);

      const retry = await request(f, b, 200);
      assert.equal(retry.replayed, true);
      assertNoCost(retry);
      const list = await get('/regrade-requests?siteId=' + f.siteId, f.token);
      assert.equal(list.status, 200, await list.clone().text());
      assertNoStore(list);
      const visible = await list.json() as Regrade[];
      assert.ok(visible.some(r => r.id === pending.id));
      assertNoCost(visible);
      assert.equal((await approve(f, pending.id, f.token)).status, 403);

      const adminList = await adminRequests(f);
      const adminRecord = adminList.find(r => r.id === pending.id);
      assert.equal(adminRecord?.originalCost, '10540');
      assert.equal(adminRecord?.costEvidence.unitCost, '620');
      assert.match(adminRecord?.costEvidence.sourceReference ?? '', /^SYNTHETIC-RECEIPT-/);
      const approved = await approve(f, pending.id);
      assert.equal(approved.status, 200, await approved.clone().text());
      assertNoStore(approved);
      assert.equal((await approved.json() as AuthorizedRegrade).originalCost, '10540');
      const posted = await request(f, b, 200);
      assert.equal(posted.status, 'POSTED');
      assert.equal(posted.movements.length, 2);
      assertNoCost(posted);
      const after = await get('/regrade-requests', f.token);
      assert.equal(after.status, 200);
      assertNoCost(await after.json());
      const deniedAfter = await get('/seconds-scrap-statement?siteId=' + f.siteId, f.token);
      assert.equal(deniedAfter.status, 403);
      assertNoCost(await deniedAfter.json());

      // The two supervisor roles also have the existing immediate-post path.
      if (roleName !== 'Showroom Staff') {
        const immediate = await request(f, payload(cost, '1', 'SCRAP'));
        assert.equal(immediate.status, 'POSTED');
        assert.equal(immediate.movements.length, 2);
        assertNoCost(immediate);
      }
      const reportResponse = await get('/seconds-scrap-statement?siteId=' + f.siteId, f.adminToken);
      assert.equal(reportResponse.status, 200, await reportResponse.clone().text());
      assertNoStore(reportResponse);
      const report = await reportResponse.json() as Statement;
      assert.equal(report.company.id, f.companyId);
      const seconds = report.rows.find(row => row.grade === 'SECONDS');
      assert.equal(seconds?.quantity, '17');
      assert.equal(seconds?.originalCost, '10540');
      assert.equal(seconds?.costValue, '5270');
    } finally { await f.cleanup(); }
  });
}
for (const roleName of ['Accounts', 'Viewer', 'Purchase']) {
  test(roleName + ' cost access remains denied until client authorization', async () => {
    const f = await fixture('BOX', roleName);
    try {
      await opening(f, '20');
      const b = payload(await verified(f, '20', '620'), '2');
      const created = await post('/regrade-requests', f.adminToken, b);
      assert.equal(created.status, 201, await created.clone().text());
      const record = await created.json() as AuthorizedRegrade;
      assert.equal(record.originalCost, '1240');
      assert.equal((await evidence(f, '20', '620', f.token)).status, 403);
      const denied = await get('/seconds-scrap-statement', f.token);
      assert.equal(denied.status, 403);
      assertNoStore(denied);
      assertNoCost(await denied.json());
      const list = await get('/regrade-requests', f.token);
      assert.equal(list.status, 200);
      const visible = await list.json() as Regrade[];
      assert.ok(visible.some(row => row.id === record.id));
      assertNoCost(visible);
      assert.equal((await approve(f, record.id, f.token)).status, 403);

      // Even an administrator cannot request an unassigned site in their
      // own company, in addition to the existing foreign-company test.
      const unassigned = await prisma.site.create({ data: {
        companyId: f.companyId, code: 'UNASSIGNED', name: 'Unassigned site', isCuttingYard: false,
      } });
      assert.equal((await get('/seconds-scrap-statement?siteId=' + unassigned.id, f.adminToken)).status, 403);
      assert.equal((await get('/regrade-requests?siteId=' + unassigned.id, f.adminToken)).status, 403);
    } finally { await f.cleanup(); }
  });
}

test('regrade workspace selects receipt evidence and requests by assigned site while only administrators receive monetary fields', async () => {
  const f = await fixture();
  const foreign = await fixture();
  try {
    await opening(f, '60');
    const costId = await verified(f, '60', '620');
    const source = await prisma.regradeCostEvidence.findUniqueOrThrow({ where: { id: costId } });
    const pending = await request(f, payload(costId, '21'));
    assert.equal(pending.status, 'PENDING_APPROVAL');
    const posted = await request(f, payload(costId, '2', 'SCRAP'));
    assert.equal(posted.status, 'POSTED');
    const unassigned = await prisma.site.create({ data: { companyId: f.companyId, name: 'Unassigned site', code: 'OTHER' } });
    const otherLocation = await prisma.location.create({ data: { companyId: f.companyId, siteId: unassigned.id, name: 'Other rack', code: 'OTHER' } });
    const admin = await prisma.staff.findFirstOrThrow({ where: { companyId: f.companyId, employeeCode: 'ADMIN' } });
    await prisma.staffSite.create({ data: { companyId: f.companyId, staffId: admin.id, siteId: unassigned.id } });
    assert.equal((await evidence({ ...f, siteId: unassigned.id, locationId: otherLocation.id }, '100', '777')).status, 201);
    assert.equal((await evidence(foreign, '100', '888')).status, 201);
    const base = '?siteId=' + f.siteId;
    function assertRedacted(value: unknown) {
      const json = JSON.stringify(value);
      for (const forbidden of ['unitCost', 'sourceReference', 'originalCost', 'requiresAdminApproval', 'fingerprint', source.sourceReference]) assert.ok(!json.includes(forbidden), forbidden);
    }
    const list = await get('/workspace/regrade-evidence' + base, f.token);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'no-store');
    const rows = await list.json() as { total: number; rows: { id: string; remainingQuantity: string }[] };
    assertRedacted(rows);
    assert.equal(rows.total, 1);
    assert.equal(rows.rows[0].id, costId);
    assert.equal(rows.rows[0].remainingQuantity, '58'); // pending is not a reservation
    const adminList = await get('/workspace/regrade-evidence' + base, f.adminToken);
    assert.equal(adminList.status, 200);
    const adminBody = await adminList.json() as { rows: { unitCost: string; sourceReference: string }[] };
    assert.equal(adminBody.rows[0].unitCost, '620');
    assert.equal(adminBody.rows[0].sourceReference, source.sourceReference);
    const register = await get('/workspace/regrade-register' + base, f.token);
    assert.equal(register.status, 200);
    const workerRows = await register.json() as { total: number; rows: { status: string }[] };
    assert.equal(workerRows.total, 2);
    assertRedacted(workerRows);
    assert.deepEqual(workerRows.rows.map(r => r.status).sort(), ['PENDING_APPROVAL', 'POSTED']);
    const adminRegister = await get('/workspace/regrade-register' + base, f.adminToken);
    const adminRows = await adminRegister.json() as { rows: { id: string; originalCost: string; costEvidence: { unitCost: string } }[] };
    assert.equal(adminRows.rows.find(r => r.id === posted.id)?.originalCost, '1240');
    assert.equal(adminRows.rows.find(r => r.id === posted.id)?.costEvidence.unitCost, '620');
    for (const path of ['regrade-register', 'regrade-evidence']) {
      for (const id of [foreign.siteId, unassigned.id]) assert.equal((await get('/workspace/' + path + '?siteId=' + id, f.token)).status, 403);
      assert.equal((await fetch(baseUrl + '/api/workspace/' + path + base)).status, 401);
      assert.equal((await get('/workspace/' + path + base + '&page=0', f.token)).status, 400);
    }
    assert.equal((await approve(f, pending.id)).status, 200);
    const after = await (await get('/workspace/regrade-evidence' + base, f.token)).json() as { rows: { remainingQuantity: string }[] };
    assert.equal(after.rows[0].remainingQuantity, '37');
    await prisma.staff.update({ where: { id: f.workerId }, data: { isActive: false } });
    assert.equal((await get('/workspace/regrade-evidence' + base, f.token)).status, 403);
  } finally { await f.cleanup(); await foreign.cleanup(); }
});
