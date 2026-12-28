import { useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, dateText, errorText, request, validQuantity } from './api'
import type { RefName, Session } from './api'
import { ItemSelect, Message, Pagination, Panel, Status } from './Common'
import { useSiteList } from './useSiteList'

type Count = { id: string; grade: string; countedQuantity: string; systemQuantity: string; difference: string; unit: string; status: string; createdAt: string; approvedAt: string | null; itemVariant: RefName; location: RefName; actor: { name: string }; approvedBy: { name: string } | null }

export default function Counts({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [siteId, setSiteId] = useState(session.catalog.sites[0]?.id ?? '')
  const [locationId, setLocationId] = useState(session.catalog.sites[0]?.locations[0]?.id ?? '')
  const [itemId, setItemId] = useState('')
  const [grade, setGrade] = useState('GOOD')
  const [quantity, setQuantity] = useState('')
  const [editing, setEditing] = useState(false)
  const [approval, setApproval] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const site = session.catalog.sites.find(s => s.id === siteId)
  const item = session.catalog.items.find(i => i.id === itemId)
  const list = useSiteList<Count>('/workspace/stock-counts', siteId, session, onExpired)
  const selected = list.data?.rows.find(c => c.id === approval)
  function failed(e: unknown) {
    if (e instanceof ApiError && e.status === 401) onExpired()
    else setError(errorText(e))
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || !item || !site || !locationId) return
    if (!validQuantity(quantity, false)) { setError('Enter a non-negative counted quantity.'); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const count = await request<Count>('/stock-counts', session.token, { siteId, locationId, itemVariantId: item.id, countedQuantity: quantity.trim(), unit: item.baseUnit, grade })
      setNotice(count.status === 'NO_DIFFERENCE' ? 'Count recorded. No difference requires approval.' : 'Count recorded. Review and approve the adjustment separately.')
      setEditing(false); setQuantity(''); list.setPage(1); list.reload()
    } catch (e) { failed(e) } finally { setBusy(false) }
  }
  async function approve() {
    if (!selected || selected.status !== 'PENDING' || busy || !session.catalog.canPost) return
    setBusy(true); setError(''); setNotice('')
    try {
      await request('/stock-counts/' + encodeURIComponent(selected.id) + '/approve', session.token, {})
      setNotice('Count approved and adjustment posted to the stock ledger.'); setApproval(''); list.reload()
    } catch (e) { failed(e) } finally { setBusy(false) }
  }
  return <div className="sw-page">
    <div className="sw-heading"><div><h1>Stock counts</h1><p>Record physical quantities by stock grade and review discrepancies before posting adjustments.</p></div><button className="sw-primary" disabled={!site?.locations.length || !session.catalog.items.length || busy} onClick={() => { setEditing(!editing); setError(''); setNotice('') }}>{editing ? 'Close form' : '+ Record count'}</button></div>
    <div className="sw-toolbar"><label>Assigned site<select value={siteId} disabled={busy} onChange={e => {
      const s = session.catalog.sites.find(x => x.id === e.target.value)
      setSiteId(e.target.value); setLocationId(s?.locations[0]?.id ?? ''); setEditing(false); setApproval(''); setNotice(''); setError(''); list.setPage(1)
    }}><option value="">Select site</option>{session.catalog.sites.map(s => <option key={s.id} value={s.id}>{s.name} · {s.code}</option>)}</select></label><button className="sw-secondary" disabled={!site || busy || list.loading} onClick={list.reload}>Refresh counts</button></div>
    <Message error={error || list.error} notice={notice} />
    {!site && <p className="sw-empty">No assigned site is available.</p>}
    {editing && site && <Panel title="Record physical stock" detail="Use the physical count for the selected grade only.">
      <form className="sw-form" onSubmit={create}><fieldset disabled={busy}>
        <div className="sw-form-grid"><label>Location<select required value={locationId} onChange={e => setLocationId(e.target.value)}><option value="">Choose location</option>{site.locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label><label>Grade<select value={grade} onChange={e => setGrade(e.target.value)}><option value="GOOD">Good stock</option><option value="SECONDS">Seconds</option><option value="SCRAP">Scrap</option></select></label></div>
        <ItemSelect items={session.catalog.items} value={itemId} onChange={setItemId} />
        <label>Physical quantity{item ? ' (' + item.baseUnit + ')' : ''}<input required inputMode="decimal" placeholder="Enter physical count (0 is valid)" value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
        <div className="sw-actions"><button type="button" className="sw-secondary" onClick={() => setEditing(false)}>Cancel</button><button className="sw-primary" type="submit" disabled={!item || !locationId}>{busy ? 'Saving…' : 'Save count'}</button></div>
      </fieldset></form>
    </Panel>}
    {site && <Panel title="Count register" detail={session.catalog.canPost ? 'Review pending counts before approving a ledger adjustment.' : 'Administrators can review and approve discrepancies from this screen.'}>
      <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Item / location</th><th>Grade</th><th>System</th><th>Physical</th><th>Difference</th><th>Status</th><th>Recorded by</th><th>Action</th></tr></thead><tbody>
        {list.data?.rows.map(c => <tr key={c.id}><td><strong>{c.itemVariant.name}</strong><small className="sw-code">{c.itemVariant.code} · {c.location.name}</small></td><td>{c.grade}</td><td>{c.systemQuantity} {c.unit}</td><td>{c.countedQuantity} {c.unit}</td><td className="sw-emphasis">{c.difference} {c.unit}</td><td><Status value={c.status} /></td><td>{c.actor.name}<small className="sw-code">{dateText(c.createdAt)}</small>{c.approvedBy && <small className="sw-code">Approved: {c.approvedBy.name}</small>}</td><td>{c.status === 'PENDING' && c.grade !== 'UNCLASSIFIED' && session.catalog.canPost ? <button disabled={busy} className="sw-text-button" onClick={() => { setApproval(c.id); setError(''); setNotice('') }}>Review</button> : '—'}</td></tr>)}
        {!list.data?.rows.length && <tr><td colSpan={8} className="sw-empty">{list.loading ? 'Loading counts…' : list.error ? 'Counts could not be loaded.' : 'No counts recorded at this site.'}</td></tr>}
      </tbody></table></div>
      {list.data && <Pagination page={list.page} total={list.data.total} pageSize={list.data.pageSize} change={n => { setApproval(''); list.setPage(n) }} />}
      {selected && selected.status === 'PENDING' && <div className="sw-detail sw-review">
        <h3>Review adjustment for {selected.itemVariant.name}</h3>
        <p>System quantity: <strong>{selected.systemQuantity} {selected.unit}</strong> · Counted: <strong>{selected.countedQuantity} {selected.unit}</strong> · Adjustment: <strong>{selected.difference} {selected.unit}</strong></p>
        <p className="sw-muted">Approval will post an immutable adjustment against {selected.grade}. The backend rejects stale counts.</p>
        <div className="sw-actions"><button className="sw-secondary" disabled={busy} onClick={() => setApproval('')}>Cancel</button><button className="sw-primary" disabled={busy} onClick={() => void approve()}>{busy ? 'Approving…' : 'Approve and post adjustment'}</button></div>
      </div>}
    </Panel>}
  </div>
}
