import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import './seconds-scrap-statement.css'

type StockRow = {
  siteId: string
  site: string
  locationId: string
  itemVariantId: string
  item: string
  category: string | null
  grade: 'SECONDS' | 'SCRAP'
  unit: string
  quantity: string
  originalCost: string | null
  costValue: string | null
  valuationStatus: 'DOCUMENTED' | 'PENDING_RECONCILIATION'
  reason: string
  approvedBy: string | null
  offcutId?: string
  lengthM?: string
  standardWeightKg?: string | null
  countPresent?: boolean | null
}
type Report = {
  company: { id: string; name: string }
  sites: { id: string; name: string; code: string }[]
  asOf: string
  currency: 'INR'
  rows: StockRow[]
  note: string
}
type Session = { token: string; companyId: string }

const apiBase = String(import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? 'http://127.0.0.1:4000' : '')).replace(/\/+$/, '')
const dateFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
})

function currentDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  return ['year', 'month', 'day'].map(field => parts.find(part => part.type === field)?.value).join('-')
}
class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  // Only the configured API origin is used. Never send the bearer token elsewhere.
  const url = new URL(apiBase + '/api' + path, window.location.origin)
  if (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Use HTTPS for a deployed API; HTTP is allowed only on the local development computer.')
  }
  const result = await fetch(url, { ...options, credentials: 'omit', cache: 'no-store', redirect: 'error' })
  let body: unknown
  try { body = await result.json() } catch {
    throw new HttpError(result.status, 'API returned an invalid response. Check the server URL and whether it is running.')
  }
  if (!result.ok) {
    const error = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : 'Request unsuccessful.'
    throw new HttpError(result.status, error)
  }
  return body as T
}

// Values arrive from the ledger API as exact decimal strings. Group and add
// with integers, not floating point. Round only the printed currency display.
function decimal(value: string, places: number) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error('Unexpected quantity or value.')
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > places) throw new Error('Unexpected decimal precision.')
  return BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, '0'))
}
function amount(value: bigint, places: number) {
  const scale = 10n ** BigInt(places)
  const fraction = (value % scale).toString().padStart(places, '0').replace(/0+$/, '')
  return (value / scale).toString() + (fraction ? '.' + fraction : '')
}
function rupees(value: string | null) {
  if (value === null) return 'Pending'
  const paise = (decimal(value, 19) + 5n * 10n ** 16n) / 10n ** 17n
  return '₹' + (paise / 100n).toLocaleString('en-IN') + '.' + (paise % 100n).toString().padStart(2, '0')
}
type SiteTotal = {
  site: string; siteId: string; known: bigint; unresolved: number; missing: number
  quantities: Map<string, bigint>
}
function totals(rows: StockRow[]) {
  const groups = new Map<string, SiteTotal>()
  for (const row of rows) {
    const group = groups.get(row.siteId) ?? { site: row.site, siteId: row.siteId, known: 0n, unresolved: 0, missing: 0, quantities: new Map<string, bigint>() }
    if (row.costValue !== null) group.known += decimal(row.costValue, 19)
    if (row.valuationStatus !== 'DOCUMENTED' || row.costValue === null) group.unresolved++
    if (row.countPresent === false) group.missing++
    group.quantities.set(row.unit, (group.quantities.get(row.unit) ?? 0n) + decimal(row.quantity, 12))
    groups.set(row.siteId, group)
  }
  return Array.from(groups.values()).sort((a, b) => a.site.localeCompare(b.site))
}
function labelReason(reason: string) {
  return /^[A-Z_]+$/.test(reason) ? reason.toLowerCase().replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) : reason
}
function message(error: unknown) {
  if (error instanceof TypeError) return 'Could not connect to the server. Check that the backend is running and the VITE_API_BASE_URL is correct.'
  return error instanceof Error ? error.message : 'An unexpected error occurred.'
}

// Dev-only preview: this is never presented as live or reconciled client stock.
function previewReport(): Report {
  const site = { id: 'preview-gp', name: 'Example showroom', code: 'GP' }
  const common = { siteId: site.id, site: site.name, locationId: 'preview-location', category: 'TILES' }
  return {
    company: { id: 'preview-company', name: 'Sample company — test data' },
    sites: [site],
    asOf: new Date().toISOString(), currency: 'INR',
    note: 'Illustrative data only. Not an inventory balance. Do not submit to the client or Accounts.',
    rows: [
      { ...common, itemVariantId: 'demo-a', item: 'Example tile 600 × 600', grade: 'SECONDS', unit: 'BOX',
        quantity: '14', originalCost: '8680', costValue: '4340', valuationStatus: 'DOCUMENTED', reason: 'BREAKAGE', approvedBy: 'Example supervisor' },
      { ...common, itemVariantId: 'demo-b', item: 'Example damaged tile', grade: 'SCRAP', unit: 'BOX',
        quantity: '4', originalCost: '1200', costValue: '0', valuationStatus: 'DOCUMENTED', reason: 'BREAKAGE', approvedBy: 'Example supervisor' },
      { ...common, itemVariantId: 'demo-c', item: 'Example uncosted tile', grade: 'SECONDS', unit: 'BOX',
        quantity: '2', originalCost: null, costValue: null, valuationStatus: 'PENDING_RECONCILIATION', reason: 'Receipt cost not verified', approvedBy: null },
    ],
  }
}

export default function SecondsScrapStatement({ sharedSession, onSignOut }: { sharedSession?: Session; onSignOut?: () => void } = {}) {
  const [companyId, setCompanyId] = useState('')
  const [employeeCode, setEmployeeCode] = useState('')
  const [password, setPassword] = useState('')
  const [session, setSession] = useState<Session | null>(sharedSession ?? null)
  const [report, setReport] = useState<Report | null>(null)
  const [date, setDate] = useState(currentDate)
  const [site, setSite] = useState('')
  const [category, setCategory] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  async function load(auth: Session, asOf: string) {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    setReport(null) // Never print a stale report while loading another date.
    try {
      const query = new URLSearchParams({ asOf })
      const data = await api<Report>('/seconds-scrap-statement?' + query.toString(), {
        headers: { authorization: 'Bearer ' + auth.token },
        signal: controller.signal,
      })
      if (!data.company || data.company.id !== auth.companyId || !Array.isArray(data.rows) || !Array.isArray(data.sites) || data.currency !== 'INR') {
        throw new Error('Unexpected report response. Confirm the updated backend is running.')
      }
      if (!controller.signal.aborted) {
        setReport(data)
        setSite('')
        setCategory('')
      }
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof HttpError && err.status === 401) { if (onSignOut) { onSignOut(); return }; setSession(null) }
      setError(message(err))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusy(true)
    setReport(null)
    try {
      const auth = await api<{ accessToken: string }>('/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ companyId: companyId.trim(), employeeCode: employeeCode.trim(), password }),
      })
      if (!auth.accessToken) throw new Error('Login did not return an access token.')
      const authenticated = { token: auth.accessToken, companyId: companyId.trim() }
      setPassword('')
      setSession(authenticated)
      setPreview(false)
      await load(authenticated, date)
    } catch (err) {
      setPassword('')
      setError(message(err))
      setBusy(false)
    }
  }
  function signOut() {
    pending.current?.abort()
    if (onSignOut) { onSignOut(); return }
    setSession(null); setReport(null); setPassword(''); setPreview(false)
    setError(''); setBusy(false); setSite(''); setCategory(''); setDate(currentDate())
  }
  function startPreview() {
    setSession(null); setPreview(true); setReport(previewReport())
    setDate(currentDate()); setSite(''); setCategory(''); setError('')
  }
  const categories = Array.from(new Set((report?.rows ?? []).map(row => row.category).filter((v): v is string => v !== null && v !== ''))).sort()
  const rows = (report?.rows ?? []).filter(row => (!site || row.siteId === site) && (!category || (category === '__uncategorized__' ? !row.category : row.category === category)))
    .sort((a, b) => a.site.localeCompare(b.site) || (a.category ?? '').localeCompare(b.category ?? '') || a.item.localeCompare(b.item) || a.grade.localeCompare(b.grade))
  const siteTotals = totals(rows)
  const awaitingCost = rows.filter(row => row.valuationStatus !== 'DOCUMENTED' || row.costValue === null).length
  const missing = rows.filter(row => row.countPresent === false).length
  const siteText = site ? report?.sites.find(s => s.id === site)?.name ?? site : 'All assigned sites'

  return (
    <main className="ss-page">
      <header className="ss-toolbar ss-no-print">
        <div>{!sharedSession && <a className="ss-back" href="/">← StockRoom</a>}<h1>Seconds &amp; scrap statement</h1></div>
        {(!sharedSession && (session || preview)) && <button className="ss-secondary" onClick={signOut}>{preview ? 'Exit preview' : 'Sign out'}</button>}
      </header>
      {!session && !preview && (
        <form className="ss-card ss-login ss-no-print" onSubmit={login}>
          <h2>Sign in</h2>
          <p>Use your company staff account to view stock assigned to you.</p>
          <label>Company ID<input value={companyId} onChange={e => setCompanyId(e.target.value)} autoComplete="organization" required /></label>
          <label>Employee code<input value={employeeCode} onChange={e => setEmployeeCode(e.target.value)} autoComplete="username" required /></label>
          <label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" required /></label>
          <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          {import.meta.env.DEV && <button type="button" className="ss-secondary" disabled={busy} onClick={startPreview}>Preview A4 layout with sample data</button>}
        </form>
      )}
      {(session || preview) && (
        <section className="ss-card ss-controls ss-no-print" aria-label="Statement filters">
          <label>As on date<input type="date" value={date} max={currentDate()} onChange={e => { setDate(e.target.value); setReport(null); setSite(''); setCategory('') }} disabled={busy || preview} required /></label>
          <label>Site<select value={site} onChange={e => setSite(e.target.value)} disabled={!report || busy}>
            <option value="">All assigned sites</option>
            {(report?.sites ?? []).map(s => <option value={s.id} key={s.id}>{s.name} ({s.code})</option>)}
          </select></label>
          <label>Category<select value={category} onChange={e => setCategory(e.target.value)} disabled={!report || busy}>
            <option value="">All categories</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
            {report?.rows.some(r => !r.category) && <option value="__uncategorized__">Not specified</option>}
          </select></label>
          <button disabled={!session || busy || !date} onClick={() => { if (session) void load(session, date) }}>{busy ? 'Loading…' : 'Load statement'}</button>
          <button className="ss-primary" disabled={!report || busy} onClick={() => window.print()}>Print / Save PDF</button>
        </section>
      )}
      {sharedSession && !report && !busy && !error && <p className="ss-no-print ss-card">Choose an as-on date and load the statement to view the report.</p>}
      {error && <div className="ss-error ss-no-print" role="alert">{error}</div>}
      {busy && <p className="ss-no-print" role="status">Loading report…</p>}
      {report && (
        <article className="ss-document" aria-label="Printable report">
          {preview && <div className="ss-preview">SAMPLE DATA — NOT A CLIENT STOCK STATEMENT</div>}
          <header className="ss-letterhead">
            <div className="ss-company">{report.company.name}</div>
            <div className="ss-company-id">Company ID: {report.company.id}</div>
            <h2>SECONDS AND SCRAP STATEMENT</h2>
          </header>
          <dl className="ss-meta">
            <div><dt>Site:</dt><dd>{siteText}</dd></div>
            <div><dt>As on:</dt><dd>{dateFormat.format(new Date(report.asOf))}</dd></div>
            <div><dt>Prepared for:</dt><dd>Accounts</dd></div>
            <div><dt>Category:</dt><dd>{category === '__uncategorized__' ? 'Not specified' : category || 'All categories'}</dd></div>
          </dl>
          {(awaitingCost > 0 || missing > 0) && <div className="ss-reconcile">
            {awaitingCost > 0 && <p>{awaitingCost} row(s) pending cost reconciliation. Known values are a partial subtotal, not the full valuation.</p>}
            {missing > 0 && <p>{missing} offcut(s) recorded as missing in the latest count. Physical reconciliation is required.</p>}
          </div>}
          <div className="ss-table-wrap">
            <table className="ss-table">
              <thead><tr><th>Sr.</th><th>Site / Item</th><th>Category</th><th>Grade</th><th>Qty</th><th>Unit</th><th>Cost value</th><th>Reason</th><th>Approved by</th></tr></thead>
              <tbody>
                {rows.map((r, i) => <tr key={JSON.stringify([r.siteId, r.locationId, r.itemVariantId, r.grade, r.unit, r.offcutId])}>
                  <td>{i + 1}</td>
                  <td><span className="ss-item">{r.item}</span><small>{r.site}</small>
                    {r.offcutId && <small>Offcut: {r.offcutId}{r.lengthM ? ' · ' + r.lengthM + ' m' : ''}{r.standardWeightKg ? ' · ' + r.standardWeightKg + ' kg standard' : ''}</small>}
                    {r.countPresent === false && <small className="ss-unresolved">Missing in count</small>}
                  </td>
                  <td>{r.category || 'Not specified'}</td>
                  <td><span className={'ss-grade ss-' + r.grade.toLowerCase()}>{r.grade === 'SECONDS' ? 'Seconds' : 'Scrap'}</span></td>
                  <td className="ss-number">{r.quantity}</td><td>{r.unit}</td>
                  <td className="ss-number">{rupees(r.costValue)}{(r.valuationStatus !== 'DOCUMENTED' || r.costValue === null) && <small className="ss-unresolved">Unverified</small>}</td>
                  <td>{labelReason(r.reason)}</td>
                  <td>{r.approvedBy ?? 'Not recorded'}</td>
                </tr>)}
                {rows.length === 0 && <tr><td colSpan={9} className="ss-empty">No seconds or scrap entries match the selected filters.</td></tr>}
              </tbody>
            </table>
          </div>
          <h3>Site-wise totals</h3>
          <div className="ss-table-wrap">
            <table className="ss-table ss-totals">
              <thead><tr><th>Site</th><th>Quantity by unit</th><th>Known cost value</th><th>Reconciliation</th></tr></thead>
              <tbody>
                {siteTotals.map(t => <tr key={t.siteId}>
                  <td>{t.site}</td>
                  <td>{Array.from(t.quantities).sort(([a], [b]) => a.localeCompare(b)).map(([unit, q]) => <div key={unit}>{amount(q, 12)} {unit}</div>)}</td>
                  <td className="ss-number">{rupees(amount(t.known, 19))}</td>
                  <td>{t.unresolved === 0 && t.missing === 0 ? 'Documented' : <>{t.unresolved > 0 ? t.unresolved + ' unresolved cost row(s)' : 'Costs documented'}{t.missing > 0 && <small>{t.missing} missing offcut(s)</small>}</>}</td>
                </tr>)}
                {siteTotals.length === 0 && <tr><td colSpan={4} className="ss-empty">No matching totals.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="ss-note">Seconds valued at 50% of documented cost; scrap at nil. Quantities of different units are not added together. Currency displays are rounded to two decimal places; totals use the full decimal values.</p>
          <p className="ss-note">{report.note}</p>
          <footer className="ss-signatures"><div>Prepared by</div><div>Checked by (Accounts)</div><div>Approved by</div></footer>
        </article>
      )}
    </main>
  )
}
