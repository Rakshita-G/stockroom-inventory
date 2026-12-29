import 'dotenv/config';
import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { prisma as loaderPrisma } from '../src/config/prisma.js';
import { issueAccessToken } from '../src/lib/auth.js';
import { canImport, processImportJob, validateWorkbook, fingerprint, importQueue, startImportWorker, closeImportQueue, type ImportJobData } from '../src/lib/workspaceImport.js';

if (!process.env.DATABASE_URL || new URL(process.env.DATABASE_URL).pathname !== '/stockroom_schema_test') throw new Error('Use the isolated stockroom_schema_test database.');
process.env.JWT_SECRET ??= 'test-only-jwt-secret-32-characters-minimum';
const runQueueTests = process.env.RUN_IMPORT_QUEUE_TESTS === '1';
if (runQueueTests) process.env.WORKSPACE_IMPORT_TEST_NAMESPACE = randomUUID();
const sourceId = 'SYNTHETIC-IMPORT-TEST';
let workbook: Buffer;
let server: ReturnType<typeof app.listen>;
let url: string;
type Fixture = { companyId: string; staffId: string; token: string; roleId: string };
const fixtures: Fixture[] = [];
async function fixture(role: string) {
  const companyId = randomUUID();
  await prisma.company.create({ data: { id: companyId, name: 'Import fixture ' + companyId } });
  const r = await prisma.staffRole.create({ data: { companyId, name: role } });
  const s = await prisma.staff.create({ data: { companyId, roleId: r.id, name: 'Fixture staff', employeeCode: 'TEST001' } });
  const f = { companyId, staffId: s.id, token: issueAccessToken(s.id, companyId), roleId: r.id };
  fixtures.push(f);
  return f;
}
let admin: Fixture, otherAdmin: Fixture, showroom: Fixture;
before(async () => {
  workbook = await readFile(resolve('tests/fixtures/workspace-import.xlsx'));
  admin = await fixture('Administrator'); otherAdmin = await fixture('Administrator'); showroom = await fixture('Showroom Staff');
  server = app.listen(0);
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  url = 'http://127.0.0.1:' + address.port + '/api/item-import';
});
after(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
  await closeImportQueue();
  for (const f of fixtures) {
    await prisma.importSource.deleteMany({ where: { companyId: f.companyId } });
    await prisma.itemVariant.deleteMany({ where: { companyId: f.companyId } });
    await prisma.staff.deleteMany({ where: { companyId: f.companyId } });
    await prisma.staffRole.deleteMany({ where: { companyId: f.companyId } });
    await prisma.company.delete({ where: { id: f.companyId } });
  }
  await Promise.all([prisma.$disconnect(), loaderPrisma.$disconnect()]);
});
function data(f: Fixture, source = sourceId): ImportJobData {
  return { companyId: f.companyId, staffId: f.staffId, sourceId: source, filename: 'synthetic.xlsx', fingerprint: fingerprint(workbook), workbook: workbook.toString('base64') };
}
const upload = (token: string, content: Buffer, source = sourceId) => fetch(url + '/preview?' + new URLSearchParams({ sourceId: source, filename: 'synthetic.xlsx', confirmed: 'true' }), {
  method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/octet-stream' },
  body: new Uint8Array(content),
});
const progress = async () => {};
const noPreview = async () => undefined;

test('Excel upload rejects malformed archives, unauthenticated and operational accounts before queue access', async () => {
  validateWorkbook(workbook);
  assert.throws(() => validateWorkbook(Buffer.from('not a workbook')));
  assert.throws(() => validateWorkbook(Buffer.alloc(2 * 1024 * 1024 + 1)));
  assert.equal((await upload('invalid-token', workbook)).status, 401);
  assert.equal((await upload(showroom.token, workbook)).status, 403);
  assert.equal((await upload(admin.token, Buffer.from('not a workbook'))).status, 400);
  assert.equal((await upload(admin.token, workbook, '../unsafe')).status, 400);
  assert.equal((await fetch(url + '/preview-' + randomUUID() + '/report', { headers: { authorization: 'Bearer ' + showroom.token } })).status, 403);
});

test('preview is read-only, strips rate values, preserves duplicate and conversion warnings', async () => {
  const result = await processImportJob({ name: 'preview', data: data(admin), updateProgress: progress }, noPreview);
  assert.equal(result.summary.totalRows, 5);
  assert.equal(result.rows.filter(r => ['UNCHANGED_CANDIDATE','CORRECTION_PROPOSED'].includes(r.status)).length, 3);
  assert.equal(result.duplicateSummary.suspectedDuplicateRows, 2);
  assert.ok(result.rows.some(r => r.conversionStatus === 'PENDING_VERIFICATION'));
  assert.ok(result.rows.some(r => r.corrections.some(s => s.includes('BAGS -> BAG'))));
  assert.ok(!JSON.stringify(result).includes('-999'));
  assert.equal(await prisma.itemVariant.count({ where: { companyId: admin.companyId } }), 0);
  assert.equal(await prisma.importSource.count({ where: { companyId: admin.companyId } }), 0);
});

test('confirmed import keeps rows separate, skips invalid items, posts no stock and safely replays identical source', async () => {
  const source = data(admin);
  const request = { name: 'import', data: { ...source, workbook: undefined, previewId: 'preview-' + randomUUID() }, updateProgress: progress };
  await assert.rejects(processImportJob(request, async () => ({ data: data(otherAdmin), completed: true })), /Preview expired/);
  await assert.rejects(processImportJob(request, async () => ({ data: source, completed: false })), /Preview expired/);
  const lookup = async () => ({ data: source, completed: true });
  const result = await processImportJob(request, lookup);
  assert.equal(result.summary.totalRows, 5);
  assert.equal(result.rows.filter(r => ['LOADED','CORRECTED'].includes(r.status)).length, 3);
  assert.equal(await prisma.itemVariant.count({ where: { companyId: admin.companyId } }), 3);
  assert.equal(await prisma.itemVariant.count({ where: { companyId: otherAdmin.companyId } }), 0);
  assert.equal(await prisma.stockMovement.count({ where: { companyId: admin.companyId } }), 0);
  await processImportJob(request, lookup);
  assert.equal(await prisma.itemVariant.count({ where: { companyId: admin.companyId } }), 3);
  await prisma.importSource.updateMany({ where: { companyId: admin.companyId, sourceId }, data: { fingerprint: 'different' } });
  await assert.rejects(processImportJob({ name: 'preview', data: source, updateProgress: progress }, noPreview), /different workbook/);
});

test('revoked administrator cannot run queued imports', async () => {
  assert.equal(await canImport(otherAdmin), true);
  await prisma.staff.update({ where: { id: otherAdmin.staffId }, data: { isActive: false } });
  try {
    await assert.rejects(processImportJob({ name: 'preview', data: data(otherAdmin), updateProgress: progress }, noPreview), /active administrator/);
    assert.equal((await upload(otherAdmin.token, workbook)).status, 403);
  } finally { await prisma.staff.update({ where: { id: otherAdmin.staffId }, data: { isActive: true } }); }
});

if (runQueueTests) test('real Redis worker processes preview and confirmed import, rejects foreign access and duplicate confirmation', { timeout: 90000 }, async () => {
  const q = importQueue();
  const worker = startImportWorker();
  const headers = (token: string) => ({ authorization: 'Bearer ' + token, 'content-type': 'application/json' });
  const status = async (id: string) => {
    for (let i = 0; i < 120; i++) {
      const r = await fetch(url + '/' + id, { headers: headers(otherAdmin.token) });
      assert.equal(r.status, 200);
      const j = await r.json();
      if (j.status === 'failed') assert.fail(j.error);
      if (j.status === 'completed') return j;
      await new Promise(r => setTimeout(r, 250));
    }
    assert.fail('Job did not complete.');
  };
  try {
    await worker.waitUntilReady();
    // A unique test queue prevents any real deployment jobs from being touched.
    const sent = await upload(otherAdmin.token, workbook, 'QUEUE-TEST');
    assert.equal(sent.status, 202);
    const preview = (await sent.json()).id;
    assert.equal((await fetch(url + '/' + preview, { headers: headers(admin.token) })).status, 404);
    assert.equal((await fetch(url + '/' + preview + '/report', { headers: headers(admin.token) })).status, 404);
    assert.equal((await status(preview)).summary.totalRows, 5);
    const confirm = (token: string) => fetch(url + '/' + preview + '/confirm', { method: 'POST', headers: headers(token), body: JSON.stringify({ confirmed: true }) });
    assert.equal((await confirm(admin.token)).status, 404);
    const accepted = await confirm(otherAdmin.token);
    assert.equal(accepted.status, 202);
    const imported = (await accepted.json()).id;
    assert.equal((await (await confirm(otherAdmin.token)).json()).id, imported);
    const done = await status(imported);
    assert.equal(done.summary.totalImported, 3);
    assert.equal(done.summary.openingStockImported, 0);
    const report = await (await fetch(url + '/' + imported + '/report', { headers: headers(otherAdmin.token) })).json();
    assert.equal(report.rows.length, 5);
    assert.equal(await prisma.itemVariant.count({ where: { companyId: otherAdmin.companyId } }), 3);
    assert.equal(await prisma.stockMovement.count({ where: { companyId: otherAdmin.companyId } }), 0);
  } finally {
    await worker.close();
    // Only this randomly named, isolated test queue is obliterated.
    await q.obliterate({ force: true });
  }
});
