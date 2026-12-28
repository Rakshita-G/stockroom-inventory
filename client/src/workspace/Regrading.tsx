import { useState } from 'react'
import type { FormEvent } from 'react'
import type { RefName, Session } from './api'
import { dateText, validQuantity } from './api'
import { ItemSelect, Message, Pagination, Panel, Status } from './Common'
import { useSiteList } from './useSiteList'
import { filterString, useAction } from './operations'

type Evidence = { id: string; itemVariantId: string; locationId: string; itemVariant: RefName; location: RefName; baseUnit: string; verifiedQuantity: string; remainingQuantity: string; createdAt: string; unitCost?: string; sourceReference?: string }
type RecordRow = { id: string; quantity: string; targetGrade: 'SECONDS' | 'SCRAP'; reason: string; note: string | null; createdAt: string; status: 'POSTED' | 'PENDING_APPROVAL'; requester: { name: string };
  costEvidence: { id: string; itemVariant: RefName; location: RefName; baseUnit: string; unitCost?: string; sourceReference?: string };
  originalCost?: string; posting: { approvalMode: string; createdAt: string; approvedBy: { name: string } } | null }
const reasons = ['BREAKAGE', 'WASTAGE_IN_CUTTING', 'MISCOUNT', 'FOUND', 'SAMPLE', 'THEFT_SUSPECTED', 'OTHER']
function costText(value?: string) { return value === undefined ? '—' : '₹' + value }
function labelReason(reason: string) { return reason.replace(/_/g, ' ') }

export default function Regrading({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [siteId, setSiteId] = useState(session.catalog.sites[0]?.id ?? '')
  const [locationId, setLocationId] = useState('')
  const [itemId, setItemId] = useState('')
  const [view, setView] = useState<'evidence' | 'register'>('evidence')
  const [newEvidence, setNewEvidence] = useState(false)
  const [sourceRef, setSourceRef] = useState('')
  const [unitCost, setUnitCost] = useState('')
  const [verifiedQty, setVerifiedQty] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [chosen, setChosen] = useState<Evidence | null>(null)
  const [qty, setQty] = useState('')
  const [target, setTarget] = useState<'SECONDS' | 'SCRAP'>('SECONDS')
  const [reason, setReason] = useState('BREAKAGE')
  const [note, setNote] = useState('')
  const [review, setReview] = useState<RecordRow | null>(null)
  const action = useAction(session, onExpired)
  const admin = session.catalog.canPost
  const site = session.catalog.sites.find(s => s.id === siteId)
  const item = session.catalog.items.find(i => i.id === itemId)
  const filters = filterString({ itemVariantId: itemId, locationId })
  const evidence = useSiteList<Evidence>('/workspace/regrade-evidence', view === 'evidence' ? siteId : '', session, onExpired, filters)
  const register = useSiteList<RecordRow>('/workspace/regrade-register', view === 'register' ? siteId : '', session, onExpired, filters)
  function clearSelection() { setNewEvidence(false); setChosen(null); setReview(null); setConfirmed(false); setSourceRef(''); setUnitCost(''); setVerifiedQty(''); setQty(''); setNote(''); action.clear() }
  function changeFilter() { clearSelection(); evidence.setPage(1); register.setPage(1) }
  function showView(next: 'evidence' | 'register') { setView(next); clearSelection() }
  function refresh() { evidence.reload(); register.reload() }
  async function recordEvidence(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!admin || !siteId || !locationId || !itemId || !confirmed || !sourceRef.trim()) return
    if (!validQuantity(verifiedQty) || !/^\d{1,12}(?:\.\d{1,6})?$/.test(unitCost.trim()) || !/[1-9]/.test(unitCost)) {
      action.setError('Enter positive verified quantity and documented unit cost (up to six decimal places).'); return
    }
    const result = await action.run('/regrade-cost-evidence', { siteId, locationId, itemVariantId: itemId, sourceReference: sourceRef.trim(), unitCost: unitCost.trim(), verifiedQuantity: verifiedQty.trim() })
    if (result) { setNewEvidence(false); setSourceRef(''); setUnitCost(''); setVerifiedQty(''); setConfirmed(false); evidence.setPage(1); refresh(); action.setNotice('Receipt evidence recorded. The stock ledger is unchanged.') }
  }
  async function submitRegrade(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!chosen || !validQuantity(qty) || (reason === 'OTHER' && !note.trim())) { action.setError('Enter a positive quantity and the required reason.'); return }
    const result = await action.run<{ status: string; replayed: boolean }>('/regrade-requests', { costEvidenceId: chosen.id, quantity: qty.trim(), targetGrade: target, reason, ...(note.trim() ? { note: note.trim() } : {}) }, { keyed: true })
    if (result) {
      setChosen(null); setQty(''); setNote(''); setView('register'); register.setPage(1); refresh()
      action.setNotice(result.status === 'POSTED' ? 'Regrade posted. GOOD stock was debited and the selected grade credited.' : 'Regrade submitted for administrator approval. Stock remains unchanged until posting.')
    }
  }
  async function approve() {
    if (!admin || !review || review.status !== 'PENDING_APPROVAL') return
    const result = await action.run('/regrade-requests/' + encodeURIComponent(review.id) + '/approve', {})
    if (result) { setReview(null); refresh(); action.setNotice('Regrade approved. Matching ledger entries are posted once.') }
  }
  return <div className="sw-page">
    <div className="sw-heading"><div><h1>Stock regrading</h1><p>Move damaged stock from GOOD to SECONDS or SCRAP with documented evidence and approval.</p></div>{admin && <button className="sw-primary" disabled={action.busy || !site} onClick={() => { const next = !newEvidence || view !== 'evidence'; showView('evidence'); setNewEvidence(next) }}>{newEvidence ? 'Close evidence form' : '+ Record receipt evidence'}</button>}</div>
    <div className="sw-tabs" aria-label="Regrading sections"><button aria-pressed={view === 'evidence'} disabled={action.busy} onClick={() => showView('evidence')}>Verified receipt evidence</button><button aria-pressed={view === 'register'} disabled={action.busy} onClick={() => showView('register')}>Regrade register</button></div>
    <div className="sw-toolbar sw-wide-toolbar"><label>Assigned site<select aria-label="Assigned site" value={siteId} disabled={action.busy} onChange={e => { setSiteId(e.target.value); setLocationId(''); changeFilter() }}><option value="">Choose site</option>{session.catalog.sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label><label>Storage location<select aria-label="Storage location" value={locationId} disabled={action.busy} onChange={e => { setLocationId(e.target.value); if (newEvidence) { setConfirmed(false); evidence.setPage(1) } else changeFilter() }}><option value="">All assigned locations</option>{site?.locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label><button className="sw-secondary" disabled={action.busy || !site} onClick={refresh}>Refresh</button></div>
    <Message error={action.error || (view === 'evidence' ? evidence.error : register.error)} notice={action.notice} />
    {!site ? <Panel title="Choose a site"><p className="sw-empty">No assigned site is available.</p></Panel> : <>
      <div className="sw-panel sw-filter-panel"><fieldset className="sw-unfieldset" disabled={action.busy}><ItemSelect label="Item" items={session.catalog.items} value={itemId} onChange={id => { setItemId(id); if (newEvidence) { setConfirmed(false); evidence.setPage(1) } else changeFilter() }} />{itemId && <button type="button" className="sw-text-button" onClick={() => { setItemId(''); if (newEvidence) setConfirmed(false); else changeFilter() }}>Clear item filter</button>}</fieldset></div>
      {view === 'evidence' && <>
        {newEvidence && admin && <Panel title="Record verified receipt evidence" detail="Authorized administrators only. Use the actual receipt or invoice line and its documented cost, not an estimate.">
          <p className="sw-callout">{item && locationId ? item.name + ' · ' + (site.locations.find(l => l.id === locationId)?.name ?? '') + ' · Base unit ' + item.baseUnit : 'Select the specific item and storage location above before recording evidence.'}</p>
          <form className="sw-form" onSubmit={recordEvidence}><fieldset disabled={action.busy || !item || !locationId}>
            <label>Receipt / invoice line reference<input required maxLength={500} placeholder="Document number and line" value={sourceRef} onChange={e => { setSourceRef(e.target.value); setConfirmed(false) }} /></label>
            <div className="sw-form-grid"><label>Verified quantity ({item?.baseUnit || 'base unit'})<input required inputMode="decimal" value={verifiedQty} onChange={e => { setVerifiedQty(e.target.value); setConfirmed(false) }} /></label><label>Documented cost per {item?.baseUnit || 'base unit'} (INR)<input required inputMode="decimal" value={unitCost} onChange={e => { setUnitCost(e.target.value); setConfirmed(false) }} /></label></div>
            <label className="sw-check"><input type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I have checked the original receipt and authorized cost information.</label>
            <small className="sw-muted">This records receipt evidence only. Actual client cost reconciliation remains pending until approved real records are available.</small>
            <div className="sw-actions"><button type="button" className="sw-secondary" onClick={() => setNewEvidence(false)}>Cancel</button><button type="submit" className="sw-primary" disabled={!confirmed}>Save verified evidence</button></div>
          </fieldset></form>
        </Panel>}
        <Panel title="Receipt evidence register" detail={admin ? 'Select an evidence row to regrade stock. Remaining quantity excludes only posted regrades; pending requests are not reservations.' : 'Choose an authorized evidence record by item, location and date. Purchase costs and document references are restricted.'}>
          <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Item / location</th><th>Evidence ID / date</th><th>Verified quantity</th><th>Remaining quantity</th>{admin && <><th>Cost per unit</th><th>Document reference</th></>}<th>Action</th></tr></thead><tbody>
            {evidence.data?.rows.map(r => <tr key={r.id}><td><strong>{r.itemVariant.name}</strong><small className="sw-code">{r.itemVariant.code} · {r.location.name}</small></td><td><small className="sw-code">{r.id}</small><small className="sw-code">{dateText(r.createdAt)}</small></td><td>{r.verifiedQuantity} {r.baseUnit}</td><td className="sw-emphasis">{r.remainingQuantity} {r.baseUnit}</td>{admin && <><td>{costText(r.unitCost)}</td><td>{r.sourceReference ?? '—'}</td></>}<td><button className="sw-text-button" disabled={action.busy || !validQuantity(r.remainingQuantity)} onClick={() => { setChosen(r); setQty(''); setNote(''); setTarget('SECONDS'); setReason('BREAKAGE'); action.clear() }}>Request regrade</button></td></tr>)}
            {!evidence.data?.rows.length && <tr><td colSpan={admin ? 7 : 5} className="sw-empty">{evidence.loading ? 'Loading receipt evidence…' : evidence.error ? 'Evidence could not be loaded.' : 'No verified receipt evidence matches these filters.'}</td></tr>}
          </tbody></table></div>
          {evidence.data && <Pagination page={evidence.page} total={evidence.data.total} pageSize={evidence.data.pageSize} change={n => { if (!action.busy) { setChosen(null); evidence.setPage(n) } }} />}
          {chosen && <form className="sw-detail sw-form" onSubmit={submitRegrade}><fieldset disabled={action.busy}><h3>Request stock regrade</h3><p>{chosen.itemVariant.name} · {chosen.location.name} · Remaining evidence {chosen.remainingQuantity} {chosen.baseUnit}</p>
            <div className="sw-form-grid"><label>Regrade quantity ({chosen.baseUnit})<input required inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} /></label><label>Target grade<select aria-label="Target grade" value={target} onChange={e => setTarget(e.target.value as 'SECONDS' | 'SCRAP')}><option value="SECONDS">Seconds</option><option value="SCRAP">Scrap</option></select></label></div>
            <label>Reason<select aria-label="Reason" value={reason} onChange={e => setReason(e.target.value)}>{reasons.map(r => <option key={r} value={r}>{labelReason(r)}</option>)}</select></label>
            <label>Physical observation / note<input required={reason === 'OTHER'} maxLength={500} value={note} onChange={e => setNote(e.target.value)} placeholder="Do not include cost or confidential receipt details" /></label>
            <p className="sw-muted">The backend determines whether posting is permitted immediately or requires administrator approval. Available stock and documented quantity are checked on posting.</p>
            <div className="sw-actions"><button type="button" className="sw-secondary" onClick={() => setChosen(null)}>Cancel</button><button type="submit" className="sw-primary">Submit regrade</button></div>
          </fieldset></form>}
        </Panel>
      </>}
      {view === 'register' && <Panel title="Regrade register" detail="Pending requests have not changed stock. Posted requests have both matching ledger entries.">
        <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Item / location</th><th>Grade / quantity</th><th>Reason</th><th>Requester</th><th>Status</th>{admin && <th>Documented original cost</th>}<th>Approval / action</th></tr></thead><tbody>
          {register.data?.rows.map(r => <tr key={r.id}><td><strong>{r.costEvidence.itemVariant.name}</strong><small className="sw-code">{r.costEvidence.location.name} · {r.id}</small></td><td><span className={'sw-grade sw-grade-' + r.targetGrade.toLowerCase()}>{r.targetGrade}</span><small className="sw-code">{r.quantity} {r.costEvidence.baseUnit}</small></td><td>{labelReason(r.reason)}{r.note && <small className="sw-code">{r.note}</small>}</td><td>{r.requester.name}<small className="sw-code">{dateText(r.createdAt)}</small></td><td><Status value={r.status} /></td>{admin && <td>{costText(r.originalCost)}<small className="sw-code">{r.costEvidence.sourceReference ?? ''}</small></td>}<td>{r.posting ? <>{r.posting.approvedBy.name}<small className="sw-code">{r.posting.approvalMode} · {dateText(r.posting.createdAt)}</small></> : admin ? <button className="sw-text-button" disabled={action.busy} onClick={() => { setReview(r); action.clear() }}>Review approval</button> : 'Awaiting administrator'}</td></tr>)}
          {!register.data?.rows.length && <tr><td colSpan={admin ? 7 : 6} className="sw-empty">{register.loading ? 'Loading requests…' : register.error ? 'Requests could not be loaded.' : 'No regrade requests match these filters.'}</td></tr>}
        </tbody></table></div>
        {register.data && <Pagination page={register.page} total={register.data.total} pageSize={register.data.pageSize} change={n => { if (!action.busy) { setReview(null); register.setPage(n) } }} />}
        {review && admin && <div className="sw-detail sw-review"><h3>Approve regrade</h3><p>{review.costEvidence.itemVariant.name} · {review.costEvidence.location.name}</p><p>Debit GOOD and credit {review.targetGrade}: <strong>{review.quantity} {review.costEvidence.baseUnit}</strong>.</p><p>Original documented cost: <strong>{costText(review.originalCost)}</strong> · {labelReason(review.reason)}</p><p className="sw-muted">Approval checks remaining GOOD stock and receipt quantity again. The ledger posts both legs together or neither.</p>
          <div className="sw-actions"><button className="sw-secondary" disabled={action.busy} onClick={() => setReview(null)}>Cancel</button><button className="sw-primary" disabled={action.busy} onClick={() => void approve()}>Approve and post regrade</button></div></div>}
      </Panel>}
    </>}
  </div>
}
