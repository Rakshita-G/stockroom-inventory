import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { Queue, Worker, type Job } from 'bullmq';
import { redisConnection } from '../config/redis.js';
import { prisma } from './prisma.js';
import { generateImportReport } from '../services/importReport.service.js';
import { importExcelItems } from '../services/excelDatabaseImport.service.js';
import { generateItemCode } from '../services/itemCode.service.js';

export const MAX_UPLOAD = 2 * 1024 * 1024;
export function queueName() {
  // Avoid processing test jobs in a worker connected to a different database.
  const url = new URL(process.env.DATABASE_URL ?? '');
  const database = JSON.stringify([url.hostname, url.port || '5432', url.pathname, url.searchParams.get('schema') ?? 'public']);
  const suffix = process.env.WORKSPACE_IMPORT_TEST_NAMESPACE ?? '';
  if (suffix && (url.pathname !== '/stockroom_schema_test' || !/^[a-z0-9-]{1,80}$/.test(suffix))) throw new Error('Invalid test queue namespace.');
  return 'workspace-item-import-' + createHash('sha256').update(database + suffix).digest('hex').slice(0, 24);
}
export const sourcePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
export const jobPattern = /^(preview|import)-[0-9a-f-]{36}$/;
const retention = { age: 24 * 60 * 60, count: 100 };
type Credentials = { companyId: string; staffId: string };
export type ImportJobData = Credentials & { sourceId: string; filename: string; fingerprint: string; workbook?: string; previewId?: string };
export type JobName = 'preview' | 'import';
export type JobResult = Awaited<ReturnType<typeof processImportJob>>;
let queue: Queue<ImportJobData> | undefined;

export function importQueue() {
  if (!queue) {
    queue = new Queue<ImportJobData>(queueName(), {
      connection: { ...redisConnection, maxRetriesPerRequest: 1, enableOfflineQueue: false },
      defaultJobOptions: { attempts: 1, removeOnComplete: retention, removeOnFail: retention },
    });
    queue.on('error', () => { /* API reports Redis unavailability without leaking connection details. */ });
  }
  return queue;
}

export async function canImport({ companyId, staffId }: Credentials) {
  const actor = await prisma.staff.findFirst({
    where: { companyId, id: staffId, isActive: true },
    select: { role: { select: { name: true } } },
  });
  return !!actor && ['admin', 'administrator'].includes(actor.role.name.trim().toLowerCase());
}
export const fingerprint = (content: Buffer) => createHash('sha256').update(content).digest('hex');

// Bound both compressed and expanded content before the existing Excel parser.
// Reject encrypted/ZIP64/multidisk archives and inconsistent local/central entries.
export function validateWorkbook(content: Buffer) {
  const invalid = () => { throw new Error('Choose a valid, non-encrypted .xlsx workbook (maximum 2 MB, 32 MB expanded).'); };
  if (content.length < 22 || content.length > MAX_UPLOAD || content.readUInt32LE(0) !== 0x04034b50) return invalid();
  let end = content.length - 22;
  const min = Math.max(0, content.length - 65557);
  while (end >= min && content.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < min || content.readUInt16LE(end + 4) || content.readUInt16LE(end + 6) ||
      end + 22 + content.readUInt16LE(end + 20) !== content.length) return invalid();
  const count = content.readUInt16LE(end + 10);
  const start = content.readUInt32LE(end + 16);
  const size = content.readUInt32LE(end + 12);
  if (!count || count > 512 || count !== content.readUInt16LE(end + 8) || start + size !== end) return invalid();
  let pos = start, expanded = 0;
  const names = new Set<string>();
  const ranges: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || content.readUInt32LE(pos) !== 0x02014b50) return invalid();
    const flags = content.readUInt16LE(pos + 8), method = content.readUInt16LE(pos + 10);
    const packed = content.readUInt32LE(pos + 20), unpacked = content.readUInt32LE(pos + 24);
    const n = content.readUInt16LE(pos + 28), ext = content.readUInt16LE(pos + 30), comment = content.readUInt16LE(pos + 32);
    const local = content.readUInt32LE(pos + 42);
    if (flags & 1 || ![0, 8].includes(method) || pos + 46 + n + ext + comment > end ||
        content.readUInt16LE(pos + 34) !== 0 || local + 30 > start ||
        content.readUInt32LE(local) !== 0x04034b50 || content.readUInt16LE(local + 6) !== flags ||
        content.readUInt16LE(local + 8) !== method) return invalid();
    const localName = content.readUInt16LE(local + 26), localExtra = content.readUInt16LE(local + 28);
    const name = content.subarray(pos + 46, pos + 46 + n).toString('utf8');
    const offset = local + 30 + localName + localExtra;
    if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || names.has(name) ||
        offset + packed > start || localName !== n || !content.subarray(local + 30, local + 30 + n).equals(content.subarray(pos + 46, pos + 46 + n))) return invalid();
    if (!(flags & 8) && (content.readUInt32LE(local + 18) !== packed || content.readUInt32LE(local + 22) !== unpacked)) return invalid();
    if (ranges.some(([a, b]) => local < b && offset + packed > a)) return invalid();
    ranges.push([local, offset + packed]);
    expanded += unpacked;
    if (expanded > 32 * 1024 * 1024) return invalid();
    try {
      const data = content.subarray(offset, offset + packed);
      const actual = method === 8 ? inflateRawSync(data, { maxOutputLength: Math.max(1, unpacked) }).length : data.length;
      if (actual !== unpacked) return invalid();
    } catch { return invalid(); }
    names.add(name);
    pos += 46 + n + ext + comment;
  }
  if (pos !== end || !names.has('[Content_Types].xml') || !names.has('xl/workbook.xml') || !names.has('xl/worksheets/sheet1.xml')) return invalid();
}

// The import route never publishes the raw workbook, prices, supplier names,
// original row payloads or arbitrary parser/DB errors.
type Report = Awaited<ReturnType<typeof generateImportReport>> | Awaited<ReturnType<typeof importExcelItems>>;
export function safeImportReport(result: Report, sourceId: string) {
  return {
    mode: result.mode, summary: result.summary, duplicateSummary: result.duplicateSummary,
    rows: result.report.map(row => ({
      rowNumber: row.rowNumber, itemCode: generateItemCode(sourceId, row.rowNumber),
      status: row.status, name: String(row.normalized.itemName ?? '').slice(0, 300),
      category: String(row.normalized.category ?? '').slice(0, 100),
      unit: String(row.normalized.unit ?? '').slice(0, 40),
      corrections: row.corrections.map(s => s.slice(0, 300)),
      issues: [...row.errors, ...row.warnings, ...row.pendingReasons,
        ...('reasons' in row ? row.reasons : []), ...('openingStockReasons' in row ? row.openingStockReasons : [])]
        .map(s => s.split('. Original value:')[0].slice(0, 300)).filter((s, i, all) => all.indexOf(s) === i),
      duplicateRows: row.suspectedDuplicate?.matchingRowNumbers ?? [],
      conversionStatus: row.conversionStatus,
      openingStockStatus: 'openingStockStatus' in row ? row.openingStockStatus : 'NOT_POSTED',
    })),
  };
}
export async function processImportJob(job: Pick<Job<ImportJobData>, 'name' | 'data' | 'updateProgress'>, previewLookup: (id: string) => Promise<{data: ImportJobData; completed: boolean} | undefined>) {
  const data = job.data;
  if (!['preview', 'import'].includes(job.name) || !sourcePattern.test(data.sourceId) ||
      !await canImport(data)) throw new Error('An active administrator is required.');
  await job.updateProgress(10);
  const reviewed = job.name === 'import' ? await previewLookup(data.previewId ?? '') : undefined;
  const original = job.name === 'preview' ? data : reviewed?.completed ? reviewed.data : undefined;
  if (!original || original.companyId !== data.companyId || original.sourceId !== data.sourceId ||
      original.fingerprint !== data.fingerprint || !original.workbook) throw new Error('Preview expired. Upload the same workbook again.');
  const content = Buffer.from(original.workbook, 'base64');
  validateWorkbook(content);
  if (fingerprint(content) !== data.fingerprint) throw new Error('Workbook fingerprint mismatch.');
  const prior = await prisma.importSource.findUnique({ where: { companyId_sourceId: { companyId: data.companyId, sourceId: data.sourceId } } });
  if (prior && prior.fingerprint !== data.fingerprint) throw new Error('This source ID is already registered with different workbook contents.');
  let preview: Awaited<ReturnType<typeof generateImportReport>>;
  try { preview = await generateImportReport(content); } catch (e) {
    const message = e instanceof Error ? e.message : '';
    if (/^Missing column: [A-Z_]+$/.test(message)) throw new Error(message);
    throw new Error('Could not read the workbook. Check the required headers and Excel format.');
  }
  if (preview.report.length === 0 || preview.report.length > 15000) throw new Error('Workbook must contain 1 to 15,000 item rows.');
  await job.updateProgress(45);
  if (job.name === 'import' && !await canImport(data)) throw new Error('An active administrator is required.');
  const report = job.name === 'preview' ? preview : await importExcelItems(data.companyId, data.sourceId, content);
  await job.updateProgress(100);
  return safeImportReport(report, data.sourceId);
}

export function startImportWorker() {
  const worker = new Worker<ImportJobData>(queueName(), async job => {
    try {
      return await processImportJob(job, async id => {
        const preview = jobPattern.test(id) ? await importQueue().getJob(id) : undefined;
        if (!preview || preview.name !== 'preview' || (preview.finishedOn && Date.now() - preview.finishedOn > 24 * 60 * 60 * 1000) || await preview.getState() !== 'completed') return undefined;
        return { data: preview.data, completed: true };
      });
    } catch (e) {
      // Do not print parser errors, workbook contents or DB details.
      const message = e instanceof Error ? e.message : '';
      if (/^(An active administrator|Preview expired|Workbook fingerprint|This source ID|Missing column: [A-Z_]+$|Could not read the workbook|Workbook must contain|Choose a valid)/.test(message)) throw new Error(message);
      throw new Error('Import processing failed. Some item records may already exist. Retry the identical source and workbook; no opening stock was posted.');
    }
  }, { connection: redisConnection, concurrency: 1 });
  worker.on('error', () => console.error('Workspace import worker connection error.'));
  worker.on('failed', job => console.error('Workspace import job failed:', job?.id));
  return worker;
}
export async function closeImportQueue() {
  if (queue) { await queue.close(); queue = undefined; }
}
