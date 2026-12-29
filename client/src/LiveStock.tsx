import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { io } from 'socket.io-client'
import './live-stock.css'

type Location = { id: string; name: string; code: string }
type Site = { id: string; name: string; code: string; locations: Location[] }
type Item = { id: string; code: string; name: string; baseUnit: string }
type Catalog = {
  company: { id: string; name: string }
  staff: { name: string; role: string }
  canPost: boolean
  sites: Site[]
  items: Item[]
}
type Session = { token: string; catalog: Catalog }
type Grade = 'GOOD' | 'SECONDS' | 'SCRAP'
type Snapshot = {
  companyId: string; siteId: string; locationId: string; itemVariantId: string
  item: Item
  balances: { grade: Grade; unit: string; quantity: string }[]
  offcuts: { id: string; grade: Grade; lengthM: string; standardWeightKg: string | null; sellable: boolean; missing: boolean }[]
  recent: { id: string; grade: Grade; movementType: string; baseQuantity: string; baseUnit: string; createdAt: string }[]
}
type Connection = 'Connecting' | 'Live' | 'Reconnecting' | 'Offline'

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
function apiOrigin() {
  const configured = String(import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? 'http://127.0.0.1:4000' : window.location.origin))
  const url = new URL(configured)
  if (url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use an HTTPS API origin outside local development.')
  }
  if (url.pathname !== '/' || url.search || url.hash) throw new Error('Set VITE_API_BASE_URL to the API origin, without a path.')
  return url.origin
}
async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(apiOrigin() + '/api' + path, {
    ...options, credentials: 'omit', cache: 'no-store', redirect: 'error',
  })
  let data: unknown
  try { data = await res.json() } catch {
    throw new HttpError(res.status, 'The API did not return a valid response.')
  }
  if (!res.ok) throw new HttpError(res.status,
    data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : 'Request failed.')
  return data as T
}
function headers(token: string) {
  return { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
}
function errorMessage(e: unknown) {
  if (e instanceof TypeError) return 'Could not reach the API. Check that the backend is running.'
  return e instanceof Error ? e.message : 'Something went wrong.'
}
const gradeLabels: Record<Grade, string> = { GOOD: 'Good stock', SECONDS: 'Seconds', SCRAP: 'Scrap' }
const grades: Grade[] = ['GOOD', 'SECONDS', 'SCRAP']
const clock = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' })

export default function LiveStock({ sharedSession, onSignOut }: { sharedSession?: Session; onSignOut?: () => void } = {}) {
  const [companyId, setCompanyId] = useState('')
  const [employeeCode, setEmployeeCode] = useState('')
  const [password, setPassword] = useState('')
  const [session, setSession] = useState<Session | null>(sharedSession ?? null)
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginError, setLoginError] = useState('')
  const [siteId, setSiteId] = useState(sharedSession?.catalog.sites[0]?.id ?? '')
  const [locationId, setLocationId] = useState(sharedSession?.catalog.sites[0]?.locations[0]?.id ?? '')
  const [itemId, setItemId] = useState(sharedSession?.catalog.items[0]?.id ?? '')
  const [search, setSearch] = useState('')
  const [revision, setRevision] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [readError, setReadError] = useState('')
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [connection, setConnection] = useState<Connection>('Connecting')
  const [movement, setMovement] = useState<'RECEIPT' | 'ISSUE'>('RECEIPT')
  const [quantity, setQuantity] = useState('')
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState('')
  const [notice, setNotice] = useState('')
  const retryKey = useRef<{ signature: string; key: string } | null>(null)
  const activeSite = useRef('')
  const token = session?.token
  const currentSession = useRef<string | undefined>(undefined)
  useEffect(() => { activeSite.current = siteId }, [siteId])
  useEffect(() => { currentSession.current = token; return () => { currentSession.current = undefined } }, [token])

  function signOut() {
    currentSession.current = undefined
    if (onSignOut) { onSignOut(); return }
    setSession(null); setSnapshot(null); setReadError(''); setPassword('')
    setSiteId(''); setLocationId(''); setItemId(''); setSearch(''); setUpdatedAt(null)
    setConnection('Connecting'); setNotice(''); setPostError(''); setQuantity(''); setPosting(false)
    retryKey.current = null
  }
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoginBusy(true); setLoginError('')
    try {
      const login = await api<{ accessToken: string }>('/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ companyId: companyId.trim(), employeeCode: employeeCode.trim(), password }),
      })
      const catalog = await api<Catalog>('/live-stock/catalog', { headers: headers(login.accessToken) })
      setSession({ token: login.accessToken, catalog })
      setSiteId(catalog.sites[0]?.id ?? '')
      setLocationId(catalog.sites[0]?.locations[0]?.id ?? '')
      setItemId(catalog.items[0]?.id ?? '')
      setPassword('')
    } catch (e) { setLoginError(errorMessage(e)); setPassword('') }
    finally { setLoginBusy(false) }
  }

  // The websocket carries invalidation messages, not balances. Every tab
  // reads its own authenticated, transactionally consistent snapshot.
  useEffect(() => {
    if (!token) return
    const socket = io(apiOrigin(), { auth: { token }, autoConnect: false })
    socket.on('connect', () => setConnection('Connecting'))
    socket.on('stock:ready', (status: { live: boolean }) => {
      setConnection(status.live ? 'Live' : 'Reconnecting')
      setRevision(n => n + 1)
    })
    socket.on('stock:changed', (change: { siteId: string }) => {
      if (change.siteId === activeSite.current) setRevision(n => n + 1)
    })
    socket.on('disconnect', () => {
      setConnection(socket.active ? 'Reconnecting' : 'Offline')
      setRevision(n => n + 1)
    })
    socket.on('connect_error', () => {
      setConnection(socket.active ? 'Reconnecting' : 'Offline')
      setRevision(n => n + 1)
    })
    socket.connect()
    // Recovery if a notification is lost during a network reconnect;
    // normal live updates are pushed immediately via Socket.io.
    const fallback = window.setInterval(() => setRevision(n => n + 1), 20_000)
    return () => { window.clearInterval(fallback); socket.removeAllListeners(); socket.disconnect() }
  }, [token])

  useEffect(() => {
    if (!token || !siteId || !locationId || !itemId) return
    const controller = new AbortController()
    const query = new URLSearchParams({ siteId, locationId, itemVariantId: itemId })
    void api<Snapshot>('/live-stock/snapshot?' + query.toString(), {
      headers: headers(token), signal: controller.signal,
    }).then(data => {
      if (!controller.signal.aborted) {
        setSnapshot(data); setUpdatedAt(new Date()); setReadError('')
      }
    }).catch((e: unknown) => {
      if (!controller.signal.aborted) {
        setReadError(errorMessage(e))
        // Do not keep displaying a snapshot if authorization has expired.
        if (e instanceof HttpError && [401, 403, 404].includes(e.status)) {
          setSnapshot(null)
          setUpdatedAt(null)
        }
      }
    })
    return () => controller.abort()
  }, [token, siteId, locationId, itemId, revision])

  const site = session?.catalog.sites.find(s => s.id === siteId)
  const item = session?.catalog.items.find(i => i.id === itemId)
  const view = snapshot?.siteId === siteId && snapshot.locationId === locationId && snapshot.itemVariantId === itemId ? snapshot : null
  const items = session?.catalog.items.filter(i =>
    i.id === itemId || (i.code + ' ' + i.name).toLowerCase().includes(search.trim().toLowerCase())) ?? []

  async function postMovement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token || !session?.catalog.canPost || !site || !item || !locationId || posting) return
    const text = quantity.trim()
    if (!/^\d{1,12}(?:\.\d{1,12})?$/.test(text) || !/[1-9]/.test(text)) {
      setPostError('Enter a positive quantity with up to 12 decimal places.'); return
    }
    setPosting(true); setNotice(''); setPostError('')
    const signed = movement === 'ISSUE' ? '-' + text : text
    const body = { siteId, locationId, itemVariantId: item.id, movementType: movement, grade: 'GOOD', quantity: signed, unit: item.baseUnit }
    const signature = JSON.stringify(body)
    if (retryKey.current?.signature !== signature) retryKey.current = { signature, key: crypto.randomUUID() }
    try {
      await api('/stock-movements', {
        method: 'POST', headers: headers(token),
        body: JSON.stringify({ ...body, idempotencyKey: retryKey.current.key }),
      })
      if (currentSession.current === token) {
        retryKey.current = null
        setQuantity('')
        setNotice('Movement posted successfully.')
        setRevision(n => n + 1)
      }
    } catch (e) {
      if (currentSession.current === token) setPostError(errorMessage(e))
    } finally { if (currentSession.current === token) setPosting(false) }
  }

  if (!session) return (
    <main className="live-stock-page live-signin-page">
      <a className="live-back" href="/">← StockRoom</a>
      <div className="live-signin">
        <h1>Live stock</h1>
        <p>Sign in to view authenticated inventory.</p>
        <form className="live-form" onSubmit={signIn}>
          <label>Company ID<input value={companyId} onChange={e => setCompanyId(e.target.value)} required autoComplete="organization" /></label>
          <label>Employee code<input value={employeeCode} onChange={e => setEmployeeCode(e.target.value)} required autoComplete="username" /></label>
          <label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" /></label>
          {loginError && <p className="live-error" role="alert">{loginError}</p>}
          <button className="live-primary" disabled={loginBusy} type="submit">{loginBusy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </div>
    </main>
  )

  return (
    <main className="live-stock-page">
      <header className="live-header">
        <div>{!sharedSession && <a className="live-back" href="/">← StockRoom</a>}<h1>Live stock</h1><p>{session.catalog.company.name} · {session.catalog.staff.name}</p></div>
        <div className="live-header-actions"><span className={'live-status ' + (connection === 'Live' ? 'live-status-ok' : '')} role="status"><span className="live-dot" />{connection}</span>{!sharedSession && <button className="live-secondary" onClick={signOut}>Sign out</button>}</div>
      </header>
      <section className="live-panel live-filters" aria-label="Select stock">
        <label>Site<select value={siteId} disabled={posting} onChange={e => {
          const next = session.catalog.sites.find(x => x.id === e.target.value)
          setSiteId(e.target.value); setLocationId(next?.locations[0]?.id ?? '')
        }}><option value="" disabled>Select site</option>{session.catalog.sites.map(s => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}</select></label>
        <label>Location<select value={locationId} disabled={posting} onChange={e => setLocationId(e.target.value)}><option value="" disabled>Select location</option>{site?.locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label>Find item<input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search code or name" /></label>
        <label>Item<select value={itemId} disabled={posting} onChange={e => setItemId(e.target.value)}><option value="" disabled>Select item</option>{items.map(i => <option key={i.id} value={i.id}>{i.code} · {i.name}</option>)}</select></label>
      </section>
      {!site || !locationId || !item ? <p className="live-empty">No stock selection. An administrator must assign a site, location and item.</p> : <>
        <section className="live-item-heading">
          <div><h2>{item.name}</h2><p>{item.code} · {site.name} · {site.locations.find(l => l.id === locationId)?.name}</p></div>
          <div className="live-updated">{view && updatedAt ? 'Updated ' + clock.format(updatedAt) + ' IST' : 'Loading stock…'}</div>
        </section>
        {readError && <p className="live-error" role="alert">{readError} {view ? 'Showing the last successful snapshot.' : ''}</p>}
        {connection !== 'Live' && <p className="live-warning">Live connection unavailable. The page will retry and refresh the snapshot automatically.</p>}
        <section className="live-stats" aria-label="Stock by grade" aria-live="polite">
          {grades.map(grade => {
            const balances = view?.balances.filter(b => b.grade === grade) ?? []
            return <article className={'live-stat live-stat-' + grade.toLowerCase()} key={grade}>
              <span>{gradeLabels[grade]}</span>
              {view ? (balances.length > 0 ? balances.map(b => <div className="live-number" key={b.unit}>{b.quantity} <small>{b.unit}</small></div>) : <div className="live-number">0 <small>{item.baseUnit}</small></div>) : <div className="live-number">—</div>}
              <p>{grade === 'GOOD' ? 'Available full-piece stock' : grade === 'SECONDS' ? 'Not included in good stock' : 'Not sellable as good stock'}</p>
            </article>
          })}
        </section>
        <div className="live-grid">
          <section className="live-panel">
            <h2>Recent movements</h2>
            <div className="live-table-wrap"><table className="live-table"><thead><tr><th>Movement</th><th>Grade</th><th>Quantity</th><th>Time</th></tr></thead>
            <tbody>{view?.recent.length ? view.recent.map(row => <tr key={row.id}><td>{row.movementType.replace(/_/g, ' ')}</td><td>{row.grade}</td><td className="live-qty">{row.baseQuantity} {row.baseUnit}</td><td>{clock.format(new Date(row.createdAt))}</td></tr>) : <tr><td colSpan={4} className="live-empty">{view ? 'No movements yet.' : 'Loading movements…'}</td></tr>}</tbody></table></div>
          </section>
          {session.catalog.canPost && <section className="live-panel live-entry">
            <h2>Post a stock movement</h2>
            <p className="live-muted">Direct ledger entry for the selected item. Use the receiving workflow for purchase orders.</p>
            <form className="live-form" onSubmit={postMovement}>
              <label>Movement<select value={movement} onChange={e => setMovement(e.target.value as 'RECEIPT' | 'ISSUE')} disabled={posting}><option value="RECEIPT">Receipt (+)</option><option value="ISSUE">Issue (−)</option></select></label>
              <label>Quantity ({item.baseUnit})<input type="text" inputMode="decimal" pattern="[0-9]+(\.[0-9]+)?" value={quantity} onChange={e => setQuantity(e.target.value)} placeholder="e.g. 5" required disabled={posting} /></label>
              <p className="live-muted">Grade: GOOD</p>
              {postError && <p className="live-error" role="alert">{postError}</p>}
              {notice && <p className="live-success" role="status">{notice}</p>}
              <button className="live-primary" type="submit" disabled={posting || !view}>{posting ? 'Posting…' : 'Post movement'}</button>
            </form>
          </section>}
        </div>
        <section className="live-panel live-offcuts">
          <h2>Offcuts <span className="live-count">{view?.offcuts.length ?? '—'}</span></h2>
          <p className="live-muted">Separate physical pieces; their quantities are never added to full-piece stock.</p>
          <div className="live-table-wrap"><table className="live-table"><thead><tr><th>Offcut ID</th><th>Grade</th><th>Length</th><th>Standard weight</th><th>Status</th></tr></thead>
            <tbody>{view?.offcuts.length ? view.offcuts.map(row => <tr key={row.id}><td className="live-id">{row.id}</td><td>{row.grade}</td><td>{row.lengthM} m</td><td>{row.standardWeightKg === null ? '—' : row.standardWeightKg + ' kg'}</td><td>{row.missing ? 'Missing — reconcile' : row.sellable ? 'Available' : 'Not good stock'}</td></tr>) : <tr><td colSpan={5} className="live-empty">{view ? 'No unsold offcuts.' : 'Loading offcuts…'}</td></tr>}</tbody></table></div>
        </section>
      </>}
    </main>
  )
}
