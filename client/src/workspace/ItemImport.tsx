import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Session } from './api'
import { ApiError, apiOrigin, dateText, errorText, request } from './api'
import { Message, Pagination } from './Common'

type Summary = Record<string, number>
type ImportRow = {
  rowNumber: number; itemCode: string; status: string; name: string; category: string; unit: string;
  corrections: string[]; issues: string[]; duplicateRows: number[]; conversionStatus: string; openingStockStatus: string
}
type Status = {
  id: string; kind: 'preview' | 'import'; status: string; progress: number; filename: string; sourceId: string;
  startedAt: string; summary: Summary | null; duplicateSummary: Summary | null; error: string | null
}
type Report = { mode: string; summary: Summary; duplicateSummary: Summary; rows: ImportRow[]; sourceId: string; filename: string; fingerprint: string; jobId: string }
const maxBytes = 2 * 1024 * 1024
const pageSize = 25
const human = (s: string) => s.replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase())
const jobIdPattern = /^(preview|import)-[0-9a-f-]{36}$/
function eligible(row: ImportRow) { return ['UNCHANGED_CANDIDATE', 'CORRECTION_PROPOSED', 'LOADED', 'CORRECTED'].includes(row.status) }

async function upload(file: File, sourceId: string, token: string) {
  const params = new URLSearchParams({ sourceId, filename: file.name, confirmed: 'true' })
  const res = await fetch(apiOrigin() + '/api/item-import/preview?' + params, {
    method: 'POST', body: file, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/octet-stream' },
    cache: 'no-store', credentials: 'omit', redirect: 'error',
  })
  let data: { id?: string; error?: string }
  try { data = await res.json() } catch { throw new ApiError(res.status, 'The backend did not return an upload response.') }
  if (!res.ok || typeof data.id !== 'string') throw new ApiError(res.status, data.error ?? 'Upload failed.')
  return data.id
}
function downloadReport(report: Report) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url; link.download = 'stockroom-' + report.jobId + '-report.json'; link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function savedJob(key: string) {
  try { const value = sessionStorage.getItem(key) ?? ''; return jobIdPattern.test(value) ? value : '' } catch { return '' }
}
export default function ItemImport({ session, onExpired, onImported }: { session: Session; onExpired: () => void; onImported: () => void }) {
  const storageKey = 'stockroom-import-job:' + session.catalog.company.id
  const [file, setFile] = useState<File | null>(null)
  const [sourceId, setSourceId] = useState('')
  const [authorized, setAuthorized] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [id, setId] = useState(() => savedJob(storageKey))
  const [resumeId, setResumeId] = useState('')
  const [job, setJob] = useState<Status | null>(null)
  const [report, setReport] = useState<Report | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(1)
  const imported = useRef('')
  const active = !!id && (!job || !['completed', 'failed'].includes(job.status))
  const sessionToken = session.token
  useEffect(() => {
    try { if (id) sessionStorage.setItem(storageKey, id); else sessionStorage.removeItem(storageKey) } catch { /* recovery ID is also shown on-screen */ }
    if (!id) return
    let cancelled = false
    let timer: number | undefined
    const controller = new AbortController()
    async function read() {
      try {
        const next = await request<Status>('/item-import/' + id, sessionToken, undefined, controller.signal)
        if (cancelled) return
        setJob(next); setError('')
        if (next.status === 'completed') {
          const nextReport = await request<Report>('/item-import/' + id + '/report', sessionToken, undefined, controller.signal)
          if (cancelled) return
          setReport(nextReport)
          if (next.kind === 'import' && imported.current !== id) { imported.current = id; onImported() }
        } else if (next.status !== 'failed') { timer = window.setTimeout(() => { void read() }, 1500) }
      } catch (e) {
        if (cancelled) return
        if (e instanceof ApiError && e.status === 401) onExpired()
        else { setJob(null); setReport(null); setError(errorText(e)) }
      }
    }
    void read()
    return () => { cancelled = true; controller.abort(); if (timer !== undefined) window.clearTimeout(timer) }
  }, [id, storageKey, sessionToken, revision, onExpired, onImported])
  function openJob(nextId: string) {
    setJob(null); setReport(null); setConfirmed(false); setPage(1); setSearch(''); setFilter('all'); setError(''); setId(nextId); setRevision(n => n + 1)
  }
  async function validate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || !file || !authorized) return
    setBusy(true); setError('')
    try { openJob(await upload(file, sourceId.trim(), sessionToken)) }
    catch (e) { if (e instanceof ApiError && e.status === 401) onExpired(); else setError(errorText(e)) }
    finally { setBusy(false) }
  }
  async function commit() {
    if (busy || !confirmed || job?.kind !== 'preview' || job.status !== 'completed') return
    setBusy(true); setError('')
    try {
      const result = await request<{id: string}>('/item-import/' + job.id + '/confirm', sessionToken, { confirmed: true })
      openJob(result.id)
    } catch (e) { if (e instanceof ApiError && e.status === 401) onExpired(); else setError(errorText(e)) }
    finally { setBusy(false) }
  }
  const filtered = useMemo(() => (report?.rows ?? []).filter(r => (
    (filter === 'all' || filter === 'eligible' && eligible(r) || filter === 'held' && !eligible(r) ||
    filter === 'duplicates' && r.duplicateRows.length > 0 || filter === 'conversion' && r.conversionStatus === 'PENDING_VERIFICATION') &&
    (!search.trim() || (r.rowNumber + ' ' + r.name + ' ' + r.category + ' ' + r.itemCode).toLowerCase().includes(search.trim().toLowerCase()))
  )), [report, filter, search])
  const summary = job?.summary
  const isPreview = job?.kind === 'preview'
  const eligibleCount = (summary?.unchangedCandidates ?? 0) + (summary?.correctionProposed ?? 0)
  const held = isPreview ? (summary?.skipCandidates ?? 0) + (summary?.requiresReview ?? 0) : summary?.skipped ?? 0
  return <div className="sw-page">
    <div className="sw-heading"><div><h1>Excel data import</h1><p>Validate an authorized item-master workbook and import eligible catalog records.</p></div></div>
    <div className="sw-import-steps" aria-label="Import steps">
      {['Upload workbook', 'Review validation', 'Import item master', 'Review report'].map((label, i) => <div key={label} className={(i === 0 || job?.kind === 'preview' && i === 1 || job?.kind === 'import' && i <= 2 || job?.kind === 'import' && job.status === 'completed') ? 'sw-step sw-step-active' : 'sw-step'}><span>{i + 1}</span><strong>{label}</strong></div>)}
    </div>
    <Message error={error || job?.error || undefined} />
    <section className="sw-panel">
      <div className="sw-panel-title"><h2>Workbook and source</h2><p>Use the existing KBM item-master format (.xlsx, up to 2 MB). A preview does not change stock or the item catalog.</p></div>
      <form onSubmit={validate} className="sw-import-form">
        <label className="sw-import-file"><span>Excel workbook</span><input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required disabled={busy || active} onChange={e => {
          const next = e.target.files?.[0] ?? null
          setAuthorized(false)
          if (next && (!/\.xlsx$/i.test(next.name) || next.size > maxBytes || next.size === 0)) { e.target.value = ''; setFile(null); setError('Choose a non-empty .xlsx workbook up to 2 MB.'); return }
          setFile(next); setError('')
        }} />{file && <small>{file.name} · {(file.size / 1024).toFixed(1)} KB</small>}</label>
        <label>Stable source ID<input required value={sourceId} disabled={busy || active} onChange={e => setSourceId(e.target.value)} placeholder="e.g. KBM_ITEMMASTER_17NOV" /><small>Use the same source ID for the identical workbook on every retry. Do not rename a source to bypass a conflict.</small></label>
        <label className="sw-import-confirm"><input type="checkbox" checked={authorized} required disabled={busy || active} onChange={e => setAuthorized(e.target.checked)} /> I am authorized to process this workbook for {session.catalog.company.name}.</label>
        <div className="sw-import-actions"><button className="sw-primary" type="submit" disabled={!file || !authorized || busy || active || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(sourceId.trim())}>{busy ? 'Submitting…' : 'Validate workbook'}</button></div>
      </form>
      <p className="sw-callout">Only eligible item master records can be loaded. Suspected duplicates remain separate. Unconfirmed conversions and opening stock remain pending; purchase rates are not loaded as receipt costs.</p>
      <div className="sw-import-resume"><label>Resume an import job<input value={resumeId} onChange={e => setResumeId(e.target.value)} placeholder="Paste preview or import job ID" /></label><button type="button" className="sw-secondary" disabled={busy || !jobIdPattern.test(resumeId.trim())} onClick={() => openJob(resumeId.trim())}>Open job</button></div>
    </section>
    {id && <section className="sw-panel">
      <div className="sw-panel-title sw-import-title"><div><h2>{job?.kind === 'import' ? 'Item master import' : 'Workbook validation'}</h2><p>{job?.filename ?? 'Looking up job'}{job && ' · ' + job.sourceId}</p></div><div className="sw-import-actions"><button type="button" className="sw-secondary" disabled={busy} onClick={() => setRevision(n => n + 1)}>Refresh status</button><button type="button" className="sw-secondary" disabled={busy} onClick={() => { openJob(''); setAuthorized(false) }}>Close job</button></div></div>
      <div className="sw-import-job"><span className={'sw-status ' + (job?.status === 'completed' ? 'sw-green' : job?.status === 'failed' ? 'sw-neutral' : 'sw-amber')}>{human(job?.status ?? 'checking')}</span><small className="sw-code">Job ID: {id}</small>{job && <small>{dateText(job.startedAt)}</small>}</div>
      {job && <><progress className="sw-import-progress" value={job.progress} max={100} aria-label="Import progress" /><p className="sw-muted">{job.progress}% complete{job.status === 'waiting' || job.status === 'delayed' ? ' · Waiting for the workspace import worker.' : ''}</p></>}
      {active && !error && <p className="sw-muted" role="status">Keep the worker running. Status updates automatically.</p>}
      {job?.status === 'failed' && <p className="sw-callout">If an import failed after processing began, some item records may already exist. Upload the identical workbook with the same source ID, validate, then retry. No opening stock is posted by this workflow.</p>}
      {summary && <div className="sw-metrics sw-import-metrics">
        <div className="sw-metric"><span>Workbook rows</span><strong>{summary.totalRows ?? 0}</strong></div>
        <div className="sw-metric"><span>{isPreview ? 'Eligible to import' : 'Eligible records loaded / already matched'}</span><strong>{isPreview ? eligibleCount : summary.totalImported ?? 0}</strong></div>
        <div className="sw-metric"><span>{isPreview ? 'Corrections proposed' : 'Corrected'}</span><strong>{isPreview ? summary.correctionProposed ?? 0 : summary.corrected ?? 0}</strong></div>
        <div className="sw-metric"><span>{isPreview ? 'Held for review' : 'Skipped'}</span><strong>{held}</strong></div>
        <div className="sw-metric"><span>Suspected duplicates</span><strong>{job?.duplicateSummary?.suspectedDuplicateRows ?? 0}</strong></div>
        <div className="sw-metric"><span>{isPreview ? 'Pending conversions' : 'Pending opening stock'}</span><strong>{isPreview ? summary.pendingConversionRows ?? 0 : summary.pendingOpeningStockRows ?? 0}</strong></div>
      </div>}
      {report && !isPreview && <p className="sw-callout">Item master processing completed. Opening stock imported: {summary?.openingStockImported ?? 0}. No stock was posted. Rows matching earlier imports are not duplicated. Download the report now. Completed jobs are retained for up to 24 hours, subject to the queue record limit.</p>}
    </section>}
    {report && <section className="sw-panel">
      <div className="sw-panel-title sw-import-title"><div><h2>{isPreview ? 'Validation results' : 'Import report'}</h2><p>Original row numbers, approved corrections and remaining review flags. Sensitive rate values are omitted.</p></div><button className="sw-secondary" type="button" onClick={() => downloadReport(report)}>Download JSON report</button></div>
      <div className="sw-import-filters"><label>Find row or item<input value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} placeholder="Name, code or row number" /></label><label>Show<select aria-label="Row status filter" value={filter} onChange={e => { setFilter(e.target.value); setPage(1) }}><option value="all">All rows</option><option value="eligible">{isPreview ? 'Eligible rows' : 'Imported / matched'}</option><option value="held">Held / skipped rows</option><option value="duplicates">Suspected duplicates</option><option value="conversion">Pending conversions</option></select></label></div>
      <div className="sw-table-scroll"><table className="sw-table sw-import-table"><thead><tr><th>Row</th><th>Item / category</th><th>Unit</th><th>Status</th><th>Review details</th></tr></thead><tbody>
        {filtered.slice((page - 1) * pageSize, page * pageSize).map(row => <tr key={row.rowNumber}><td>{row.rowNumber}</td><td><strong>{row.name || 'Missing item name'}</strong><small className="sw-code">{row.category || 'No category'}</small><small className="sw-code sw-import-code" title={row.itemCode}>{row.itemCode}</small></td><td>{row.unit || '—'}</td><td><span className={'sw-status ' + (eligible(row) ? 'sw-green' : 'sw-amber')}>{human(row.status)}</span>{row.duplicateRows.length > 0 && <small className="sw-code">Suspected duplicate</small>}{!isPreview && <small className="sw-code">Stock: {human(row.openingStockStatus)}</small>}</td><td>{[...row.corrections, ...row.issues].map((issue, i) => <div className="sw-import-issue" key={i}>{issue}</div>)}{row.duplicateRows.length > 0 && <small>Matching rows: {row.duplicateRows.slice(0, 20).join(', ')}{row.duplicateRows.length > 20 ? ' …' : ''}</small>}{row.corrections.length + row.issues.length === 0 && row.duplicateRows.length === 0 && 'No validation issues'}</td></tr>)}
        {filtered.length === 0 && <tr><td colSpan={5} className="sw-empty">No rows match these filters.</td></tr>}
      </tbody></table></div>
      <Pagination total={filtered.length} page={page} pageSize={pageSize} change={setPage} />
      {isPreview && <div className="sw-import-review"><h3>Confirm import</h3><p>{eligibleCount} eligible item rows will be processed. {held} blocked rows will be skipped. Opening stock movements: 0.</p><label className="sw-import-confirm"><input type="checkbox" disabled={busy || eligibleCount === 0} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I reviewed this preview and authorize item-master import only.</label><button className="sw-primary" type="button" disabled={busy || !confirmed || eligibleCount === 0} onClick={() => void commit()}>Import eligible records</button></div>}
    </section>}
  </div>
}
