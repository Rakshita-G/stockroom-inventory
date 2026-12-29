import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import type { FormEvent, MouseEvent } from 'react'
import { errorText, request } from './workspace/api'
import type { Catalog, Session } from './workspace/api'
import { Message } from './workspace/Common'
import './workspace/workspace.css'

const LiveStock = lazy(() => import('./LiveStock'))
const Statement = lazy(() => import('./SecondsScrapStatement'))
const Receiving = lazy(() => import('./workspace/Receiving'))
const Counts = lazy(() => import('./workspace/Counts'))
const Cutting = lazy(() => import('./workspace/Cutting'))
const Regrading = lazy(() => import('./workspace/Regrading'))
const ItemImport = lazy(() => import('./workspace/ItemImport'))
const Transfers = lazy(() => import('./workspace/Transfers'))
const routes = [
  { path: '/', title: 'Overview', icon: '⌂' },
  { path: '/live-stock', title: 'Live stock', icon: '▤' },
  { path: '/purchase-receiving', title: 'Purchase receiving', icon: '⇄' },
  { path: '/stock-transfers', title: 'Stock transfers', icon: '↔' },
  { path: '/stock-counts', title: 'Stock counts', icon: '✓' },
  { path: '/cutting-offcuts', title: 'Cutting & offcuts', icon: '✂︎' },
  { path: '/stock-regrading', title: 'Stock regrading', icon: '◫' },
  { path: '/item-import', title: 'Excel data import', icon: '⇧', restricted: true },
  { path: '/seconds-scrap-statement', title: 'Seconds & scrap', icon: '▧', restricted: true },
]
function locationPath() { return window.location.pathname.replace(/\/$/, '') || '/' }
function Brand() {
  return <div className="sw-brand"><span className="sw-mark" aria-hidden="true"><i /><i /><i /><i /></span><div><strong>StockRoom</strong><small>Inventory management</small></div></div>
}
function Login({ onLogin, reason }: { onLogin: (session: Session) => void; reason: string }) {
  const [companyId, setCompanyId] = useState('')
  const [employeeCode, setEmployeeCode] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try {
      const auth = await request<{ accessToken: string; expiresIn: number }>('/auth/login', undefined, { companyId: companyId.trim(), employeeCode: employeeCode.trim(), password })
      if (!auth.accessToken || !Number.isFinite(auth.expiresIn) || auth.expiresIn <= 0) throw new Error('Invalid login response.')
      const catalog = await request<Catalog>('/live-stock/catalog', auth.accessToken)
      if (catalog.company.id !== companyId.trim()) throw new Error('Unexpected company in login response.')
      onLogin({ token: auth.accessToken, catalog, expiresAt: Date.now() + auth.expiresIn * 1000 })
    } catch (e) { setError(errorText(e)) } finally { setPassword(''); setBusy(false) }
  }
  return <div className="sw-shell sw-login-layout">
    <div className="sw-login-side">
      <Brand />
      <div className="sw-login-main">
        <h1>Your inventory,<br />in one place.</h1>
        <p>Track incoming goods, live stock, physical counts and inventory reports across your assigned sites.</p>
        <div className="sw-login-graphic" aria-hidden="true">
          <div className="sw-graphic-cell"><span className="sw-graphic-symbol">▤</span><strong>Stock balances</strong><small>By grade and location</small></div>
          <div className="sw-graphic-cell"><span className="sw-graphic-symbol">⇄</span><strong>Receiving</strong><small>Order to receipt</small></div>
          <div className="sw-graphic-cell"><span className="sw-graphic-symbol">✓</span><strong>Stock counts</strong><small>Physical reconciliation</small></div>
        </div>
      </div>
      <p className="sw-login-foot">Company-scoped access · Staff authorization</p>
    </div>
    <main className="sw-login-form-area">
      <form className="sw-login-form" onSubmit={login}>
        <h2>Sign in to StockRoom</h2>
        <p>Use your assigned company and staff credentials.</p>
        <Message error={error || reason} />
        <label>Company ID<input required value={companyId} onChange={e => setCompanyId(e.target.value)} placeholder="Enter your company ID" autoComplete="organization" disabled={busy} /></label>
        <label>Employee code<input required value={employeeCode} onChange={e => setEmployeeCode(e.target.value)} placeholder="Enter employee code" autoComplete="username" disabled={busy} /></label>
        <label>Password<input required type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Enter password" autoComplete="current-password" disabled={busy} /></label>
        <button className="sw-primary" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'} <span aria-hidden="true">→</span></button>
        <small className="sw-muted">Contact your administrator if you need access.</small>
      </form>
    </main>
  </div>
}
function Overview({ session, navigate }: { session: Session; navigate: (e: MouseEvent<HTMLAnchorElement>, path: string) => void }) {
  const catalog = session.catalog
  const cards = [
    { path: '/live-stock', title: 'Live stock', icon: '▤', description: 'Search stock by site and item. View real-time balances and recent ledger movements.' },
    { path: '/purchase-receiving', title: 'Purchase receiving', icon: '⇄', description: 'Create purchase orders and record partial or full receipts against ordered quantities.' },
    { path: '/stock-transfers', title: 'Stock transfers', icon: '↔', description: 'Dispatch stock, track in-transit goods and confirm actual arrivals with discrepancy review.' },
    { path: '/stock-counts', title: 'Stock counts', icon: '✓', description: 'Record physical stock by grade and review discrepancies before adjustments.' },
    { path: '/cutting-offcuts', title: 'Cutting & offcuts', icon: '✂︎', description: 'Cut full pieces, track individual remainders, count and issue usable offcuts.' },
    { path: '/stock-regrading', title: 'Stock regrading', icon: '◫', description: 'Record documented grade changes and review pending approvals.' },
    ...(catalog.canPost ? [{ path: '/item-import', title: 'Excel data import', icon: '⇧', description: 'Validate an authorized workbook, import eligible catalog items and review row-level reports.' }] : []),
    ...(catalog.canPost ? [{ path: '/seconds-scrap-statement', title: 'Seconds & scrap statement', icon: '▧', description: 'Review documented valuations and print the authorized statement.' }] : []),
  ]
  return <div className="sw-page">
    <div className="sw-heading"><div><h1>Inventory overview</h1><p>Welcome, {catalog.staff.name}. Choose a workflow to manage your inventory.</p></div></div>
    <section className="sw-overview-banner">
      <div><h2>{catalog.company.name}</h2><p>Your assigned inventory workspace</p></div>
      <a className="sw-light-button" href="/live-stock" onClick={e => navigate(e, '/live-stock')}>Open live stock <span aria-hidden="true">→</span></a>
    </section>
    <section className="sw-metrics" aria-label="Catalog summary">
      <div className="sw-metric"><span>Assigned sites</span><strong>{catalog.sites.length}</strong><small>Sites you can access</small></div>
      <div className="sw-metric"><span>Storage locations</span><strong>{catalog.sites.reduce((n,s) => n + s.locations.length, 0)}</strong><small>Across assigned sites</small></div>
      <div className="sw-metric"><span>Active item variants</span><strong>{catalog.items.length.toLocaleString('en-IN')}</strong><small>Company item catalog</small></div>
    </section>
    <h2 className="sw-section-heading">Inventory workflows</h2>
    <div className="sw-card-grid">{cards.map(card => <a key={card.path} href={card.path} className="sw-module" onClick={e => navigate(e, card.path)}>
      <span className="sw-module-icon" aria-hidden="true">{card.icon}</span><h3>{card.title}</h3><p>{card.description}</p><strong>Open workspace <span aria-hidden="true">→</span></strong>
    </a>)}</div>
  </div>
}
export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [path, setPath] = useState(locationPath)
  const [reason, setReason] = useState('')
  const signOut = useCallback(() => { setSession(null); setReason('') }, [])
  const expired = useCallback(() => { setSession(null); setReason('Your session has expired. Please sign in again.') }, [])
  useEffect(() => {
    const pop = () => setPath(locationPath())
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [])
  useEffect(() => {
    if (!session) return
    const timer = window.setTimeout(expired, Math.max(0, session.expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [session, expired])
  const token = session?.token
  const refreshCatalog = useCallback(() => {
    if (!token) return
    void request<Catalog>('/live-stock/catalog', token).then(catalog => {
      setSession(previous => previous?.token === token ? { ...previous, catalog } : previous)
    }).catch(() => { /* A new login will refresh the catalog if the network is unavailable. */ })
  }, [token])
  const active = routes.find(r => r.path === path)
  useEffect(() => { document.title = (session ? active?.title ?? 'Page not found' : 'Sign in') + ' | StockRoom' }, [session, active])
  function navigate(e: MouseEvent<HTMLAnchorElement>, next: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    e.preventDefault()
    if (path !== next) { window.history.pushState(null, '', next); setPath(next); window.scrollTo(0, 0) }
  }
  if (!session) return <Login reason={reason} onLogin={s => { setReason(''); setSession(s) }} />
  let content
  if (path === '/') content = <Overview session={session} navigate={navigate} />
  else if (path === '/live-stock') content = <LiveStock sharedSession={session} onSignOut={signOut} />
  else if (path === '/purchase-receiving') content = <Receiving session={session} onExpired={expired} />
  else if (path === '/stock-transfers') content = <Transfers session={session} onExpired={expired} />
  else if (path === '/stock-counts') content = <Counts session={session} onExpired={expired} />
  else if (path === '/cutting-offcuts') content = <Cutting session={session} onExpired={expired} />
  else if (path === '/stock-regrading') content = <Regrading session={session} onExpired={expired} />
  else if (path === '/item-import' && session.catalog.canPost) content = <ItemImport session={session} onExpired={expired} onImported={refreshCatalog} />
  else if (path === '/seconds-scrap-statement' && session.catalog.canPost) content = <Statement sharedSession={{ token: session.token, companyId: session.catalog.company.id }} onSignOut={expired} />
  else content = <div className="sw-page"><h1>{active ? 'Access restricted' : 'Page not found'}</h1><p>{active ? 'This workspace requires an authorized administrator account.' : 'Choose an available workflow from the navigation.'}</p><a href="/" onClick={e => navigate(e, '/')}>Back to overview</a></div>
  return <div className="sw-shell sw-layout">
    <aside className="sw-rail"><Brand /><nav aria-label="Main navigation">{routes.filter(r => !r.restricted || session.catalog.canPost).map(route => <a key={route.path} href={route.path} aria-current={route.path === path ? 'page' : undefined} onClick={e => navigate(e, route.path)}><span aria-hidden="true">{route.icon}</span>{route.title}</a>)}</nav><div className="sw-rail-footer"><strong>{session.catalog.company.name}</strong><span>Company-scoped inventory</span></div></aside>
    <div className="sw-main"><header className="sw-top"><div className="sw-breadcrumb"><span>StockRoom</span><span aria-hidden="true">/</span><strong>{active?.title ?? 'Workspace'}</strong></div><div className="sw-user"><div className="sw-avatar" aria-hidden="true">{session.catalog.staff.name.trim().slice(0, 1).toUpperCase()}</div><div><strong>{session.catalog.staff.name}</strong><small>{session.catalog.staff.role}</small></div><button className="sw-secondary" onClick={signOut}>Sign out</button></div></header>
      <Suspense fallback={<div className="sw-page" role="status">Loading workspace…</div>}>{content}</Suspense>
    </div>
  </div>
}
