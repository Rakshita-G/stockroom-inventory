import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticate, type AuthenticatedRequest } from '../lib/auth.js';
import { canImport, importQueue, validateWorkbook, MAX_UPLOAD, sourcePattern, jobPattern, fingerprint, type ImportJobData } from '../lib/workspaceImport.js';

const router = Router();
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
router.use(authenticate);
router.use(async (req, res, next) => {
  try {
    if (!await canImport((req as AuthenticatedRequest).auth!)) return res.status(403).json({ error: 'Excel imports require an active administrator.' });
    next();
  } catch { return res.status(503).json({ error: 'Could not verify import authorization.' }); }
});
const actor = (req: Request) => (req as AuthenticatedRequest).auth!;
function failed(res: Response) {
  return res.status(503).json({ error: 'Import queue unavailable. Check Redis and the workspace import worker.' });
}
async function ownedJob(req: Request) {
  if (!jobPattern.test(req.params.id)) return undefined;
  const job = await importQueue().getJob(req.params.id);
  if (!job || job.data.companyId !== actor(req).companyId || (job.finishedOn && Date.now() - job.finishedOn > 24 * 60 * 60 * 1000)) return undefined;
  return job;
}
const unavailable = (res: Response) => res.status(404).json({ error: 'Import job not found or expired.' });

router.post('/preview', express.raw({ type: 'application/octet-stream', limit: MAX_UPLOAD, inflate: false }), async (req, res) => {
  const { sourceId, filename, confirmed } = req.query;
  if (typeof sourceId !== 'string' || !sourcePattern.test(sourceId) ||
      typeof filename !== 'string' || filename.length > 200 || !/^[^/\\\x00-\x1f]+\.xlsx$/i.test(filename) ||
      confirmed !== 'true' || !Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'Choose an authorized .xlsx file and a valid stable source ID.' });
  try { validateWorkbook(req.body); } catch (e) { return res.status(400).json({ error: e instanceof Error ? e.message : 'Invalid workbook.' }); }
  try {
    const q = importQueue();
    const counts = await q.getJobCounts('waiting', 'active', 'delayed');
    if (Object.values(counts).reduce((a, b) => a + b, 0) >= 25) return res.status(429).json({ error: 'Import queue is busy. Try again after current jobs finish.' });
    const { companyId, staffId } = actor(req);
    const jobId = 'preview-' + randomUUID();
    const data: ImportJobData = { companyId, staffId, sourceId, filename, fingerprint: fingerprint(req.body), workbook: req.body.toString('base64') };
    await q.add('preview', data, { jobId });
    return res.status(202).json({ id: jobId });
  } catch { return failed(res); }
});

router.post('/:id/confirm', async (req, res) => {
  if (req.body?.confirmed !== true) return res.status(400).json({ error: 'Explicit item-master import confirmation is required.' });
  try {
    const preview = await ownedJob(req);
    if (!preview || preview.name !== 'preview') return unavailable(res);
    if (await preview.getState() !== 'completed') return res.status(409).json({ error: 'Finish validation before importing.' });
    const summary = preview.returnvalue?.summary;
    if (!summary || Number(summary.unchangedCandidates ?? 0) + Number(summary.correctionProposed ?? 0) === 0) return res.status(409).json({ error: 'No eligible item records to import.' });
    const id = 'import-' + req.params.id.slice('preview-'.length);
    const q = importQueue();
    const { sourceId, filename, fingerprint: hash } = preview.data;
    const { companyId, staffId } = actor(req);
    await q.add('import', { companyId, staffId, sourceId, filename, fingerprint: hash, previewId: req.params.id }, { jobId: id });
    return res.status(202).json({ id });
  } catch { return failed(res); }
});

router.get('/:id', async (req, res) => {
  try {
    const job = await ownedJob(req);
    if (!job) return unavailable(res);
    const status = await job.getState();
    const result = status === 'completed' ? job.returnvalue : undefined;
    return res.json({ id: job.id, kind: job.name, status, progress: typeof job.progress === 'number' ? job.progress : 0,
      filename: job.data.filename, sourceId: job.data.sourceId, startedAt: new Date(job.timestamp).toISOString(),
      summary: result?.summary ?? null, duplicateSummary: result?.duplicateSummary ?? null,
      error: status === 'failed' ? (job.failedReason || 'Processing failed.') : null });
  } catch { return failed(res); }
});

router.get('/:id/report', async (req, res) => {
  try {
    const job = await ownedJob(req);
    if (!job) return unavailable(res);
    if (await job.getState() !== 'completed' || !job.returnvalue) return res.status(409).json({ error: 'The report is not ready.' });
    return res.json({ ...job.returnvalue, sourceId: job.data.sourceId, filename: job.data.filename, jobId: job.id, fingerprint: job.data.fingerprint });
  } catch { return failed(res); }
});

router.use((err: { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  return res.status(err.type === 'entity.too.large' ? 413 : 400).json({ error: 'Upload must be a valid uncompressed HTTP request of at most 2 MB.' });
});
export default router;
