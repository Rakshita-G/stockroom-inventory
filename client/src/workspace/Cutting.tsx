import { useState } from 'react'
import type { FormEvent } from 'react'
import type { RefName, Session } from './api'
import { dateText } from './api'
import { ItemSelect, Message, Pagination, Panel, Status } from './Common'
import { useSiteList } from './useSiteList'
import { filterString, formatScaled, lengthScaled, useAction, useScopedRead } from './operations'

type Profile = { id: string; material: 'TMT' | 'PIPE'; fullLengthM: string; standardKgPerM: string | null; approvalReference: string; createdAt: string }
type Context = { isCuttingYard: boolean; canConfigure: boolean; profile: Profile | null }
type Source = { location: RefName; itemVariant: RefName }
type Piece = { id: string; lengthM: string; standardWeightKg: string | null; grade: string; sellable: boolean; createdAt: string; observations: { present: boolean; note: string | null; createdAt: string }[];
  cuttingOperation: { id: string; reference: string; fullLengthM: string; sourceMovementId: string; sourceMovement: Source } }
type History = { id: string; reference: string; fullLengthM: string; cutLengthsM: string[]; issuedLengthM: string; remainderLengthM: string; remainderGrade: string | null; remainderNote: string | null; issuedWeightKg: string | null; remainderWeightKg: string | null; createdAt: string;
  sourceMovement: Source & { id: string; baseQuantity: string; baseUnit: string }; offcut: { id: string; sale: { reference: string; createdAt: string } | null } | null }
type CutResult = { cut: History & { offcut: { id: string; grade: string; lengthM: string } | null }; replayed: boolean }
type View = 'inventory' | 'cut' | 'history' | 'config'
type PieceAction = { row: Piece; kind: 'count' | 'sell' }
const tabs: { id: View; title: string }[] = [
  { id: 'inventory', title: 'Offcut inventory' }, { id: 'cut', title: 'Record cut' }, { id: 'history', title: 'Cutting history' }, { id: 'config', title: 'Configuration' },
]
const gradeLabel = (g: string) => g === 'GOOD' ? 'Good' : g === 'SECONDS' ? 'Seconds' : 'Scrap'
function pieceLabel(p: Piece) { return p.id }
function fmtWeight(v: string | null) { return v === null ? 'Not configured' : v + ' kg' }

export default function Cutting({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [view, setView] = useState<View>('inventory')
  const [siteId, setSiteId] = useState(session.catalog.sites[0]?.id ?? '')
  const [locationId, setLocationId] = useState('')
  const [itemId, setItemId] = useState('')
  const [grade, setGrade] = useState('')
  const [min, setMin] = useState('')
  const [appliedMin, setAppliedMin] = useState('')
  const [pieceAction, setPieceAction] = useState<PieceAction | null>(null)
  const [present, setPresent] = useState(true)
  const [pieceText, setPieceText] = useState('')
  const [lengths, setLengths] = useState([{ id: crypto.randomUUID(), value: '' }])
  const [condition, setCondition] = useState('')
  const [cutNote, setCutNote] = useState('')
  const [cutRef, setCutRef] = useState('')
  const [cutResult, setCutResult] = useState<CutResult | null>(null)
  const [material, setMaterial] = useState<'TMT' | 'PIPE'>('TMT')
  const [fullLength, setFullLength] = useState('12')
  const [weightRate, setWeightRate] = useState('')
  const [approvalRef, setApprovalRef] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const action = useAction(session, onExpired)
  const site = session.catalog.sites.find(s => s.id === siteId)
  const item = session.catalog.items.find(i => i.id === itemId)
  const commonFilter = filterString({ itemVariantId: itemId, locationId })
  const inventory = useSiteList<Piece>('/workspace/offcuts', view === 'inventory' ? siteId : '', session, onExpired, filterString({ itemVariantId: itemId, locationId, grade, minLengthM: appliedMin }))
  const history = useSiteList<History>('/workspace/cutting-history', view === 'history' ? siteId : '', session, onExpired, commonFilter)
  const context = useScopedRead<Context>(siteId ? '/workspace/cutting-context?' + filterString({ siteId, itemVariantId: itemId }) : '', session, onExpired)
  const profile = context.data?.profile
  const stock = useScopedRead<{ balances: { grade: string; unit: string; quantity: string }[] }>(view === 'cut' && itemId && siteId && locationId ? '/live-stock/snapshot?' + filterString({ siteId, locationId, itemVariantId: itemId }) : '', session, onExpired)
  const good = stock.data?.balances.find(b => b.grade === 'GOOD' && b.unit === item?.baseUnit)?.quantity ?? (stock.data ? '0' : '—')
  const parsed = lengths.map(l => lengthScaled(l.value))
  const sum = parsed.every(l => l !== null && l > 0n) ? parsed.reduce<bigint>((n,l) => n + (l ?? 0n), 0n) : null
  const full = profile ? lengthScaled(profile.fullLengthM) : null
  const remainder = full !== null && sum !== null && sum <= full ? full - sum : null
  const minimum = profile?.material === 'TMT' ? 1_000_000n : 500_000n
  const rate = profile?.standardKgPerM ? lengthScaled(profile.standardKgPerM) : null
  const expectedGrade = remainder === null || remainder === 0n ? '' : remainder < minimum ? 'SCRAP' : condition
  const validCut = Boolean(site && locationId && item && profile && context.data?.isCuttingYard && remainder !== null && cutRef.trim() &&
    (remainder === 0n || (remainder !== null && remainder < minimum) || (condition && (condition === 'GOOD' || cutNote.trim()))))
  function resetViews() {
    inventory.setPage(1); history.setPage(1); setPieceAction(null); setPieceText(''); setCutResult(null); setConfirmed(false); setLengths([{ id: crypto.randomUUID(), value: '' }]); setCutRef(''); setCondition(''); setCutNote(''); action.clear()
  }
  function changeView(next: View) { setView(next); setPieceAction(null); action.clear(); setCutResult(null) }
  function reload() { inventory.reload(); history.reload(); context.reload(); stock.reload() }
  async function recordCut(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!validCut || remainder === null || !profile) return
    const body = { siteId, locationId, itemVariantId: itemId, expectedProfileId: profile.id, cutLengthsM: parsed.map(v => formatScaled(v!)), reference: cutRef.trim(),
      ...(remainder > 0n && remainder >= minimum ? { remainderCondition: condition, ...(cutNote.trim() ? { remainderNote: cutNote.trim() } : {}) } : remainder > 0n && cutNote.trim() ? { remainderNote: cutNote.trim() } : {}),
    }
    const result = await action.run<CutResult>('/cutting-operations', body, { keyed: true })
    if (result) { setCutResult(result); setLengths([{ id: crypto.randomUUID(), value: '' }]); setCutRef(''); setCutNote(''); setCondition(''); action.setNotice(result.replayed ? 'Original cutting record recovered. No duplicate withdrawal.' : 'Cut recorded. The full piece was withdrawn once.'); reload() }
  }
  async function recordPiece(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!pieceAction) return
    const { kind, row } = pieceAction
    if (kind === 'sell' && (!row.sellable || !pieceText.trim())) return
    if (kind === 'count' && !present && !pieceText.trim()) return
    const result = await action.run('/offcuts/' + encodeURIComponent(row.id) + '/' + kind,
      kind === 'sell' ? { reference: pieceText.trim() } : { present, ...(pieceText.trim() ? { note: pieceText.trim() } : {}) }, { keyed: true })
    if (result) { action.setNotice(kind === 'sell' ? 'Offcut issued. No additional full-piece debit was posted.' : present ? 'Offcut observation recorded as present.' : 'Offcut marked missing and held from sale.'); setPieceAction(null); setPieceText(''); inventory.setPage(1); reload() }
  }
  async function configureProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!item || !confirmed || !context.data?.canConfigure) return
    const len = lengthScaled(fullLength)
    const kg = weightRate.trim() ? lengthScaled(weightRate) : null
    if (!len || len <= 0n || (weightRate.trim() && (!kg || kg <= 0n)) || ((material === 'TMT' || item.baseUnit.toUpperCase() === 'KG') && !kg)) { action.setError('Enter the approved positive length and required standard weight per metre.'); return }
    const result = await action.run('/cutting-profiles', { itemVariantId: item.id, material, fullLengthM: formatScaled(len), standardKgPerM: kg === null ? null : formatScaled(kg), approvalReference: approvalRef.trim() })
    if (result) { action.setNotice('Approved cutting profile recorded as a new version.'); setConfirmed(false); setApprovalRef(''); setWeightRate(''); context.reload() }
  }
  async function toggleYard() {
    if (!site || !context.data?.canConfigure) return
    const enabled = !context.data.isCuttingYard
    if (!window.confirm((enabled ? 'Enable cutting at ' : 'Disable new cutting at ') + site.name + '? Only use the client-authorized yard configuration.')) return
    const result = await action.run('/cutting-yards/' + encodeURIComponent(site.id), { enabled }, { method: 'PATCH' })
    if (result) { action.setNotice(enabled ? 'Cutting yard enabled.' : 'Cutting yard disabled. Existing history remains.'); context.reload() }
  }
  const list = view === 'history' ? history : inventory
  return <div className="sw-page">
    <div className="sw-heading"><div><h1>Cutting & offcuts</h1><p>Track one full piece, the issued lengths and every separately recorded remainder.</p></div><button type="button" className="sw-primary" disabled={!site || action.busy} onClick={() => changeView(view === 'cut' ? 'inventory' : 'cut')}>{view === 'cut' ? 'Offcut inventory' : '+ Record cut'}</button></div>
    <div className="sw-tabs" aria-label="Cutting sections">{tabs.filter(t => t.id !== 'config' || session.catalog.canPost).map(t => <button key={t.id} type="button" aria-pressed={view === t.id} disabled={action.busy} onClick={() => changeView(t.id)}>{t.title}</button>)}</div>
    <div className="sw-toolbar sw-wide-toolbar">
      <label>Assigned site<select aria-label="Assigned site" disabled={action.busy} value={siteId} onChange={e => { setSiteId(e.target.value); setLocationId(''); resetViews() }}><option value="">Choose site</option>{session.catalog.sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      {view !== 'config' && <label>Storage location<select aria-label="Storage location" disabled={action.busy} value={locationId} onChange={e => { setLocationId(e.target.value); resetViews() }}><option value="">{view === 'cut' ? 'Choose location' : 'All assigned locations'}</option>{site?.locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
      <button className="sw-secondary" disabled={!site || action.busy} onClick={reload}>Refresh</button>
    </div>
    <Message error={action.error || context.error || (view === 'cut' ? stock.error : view !== 'config' ? list.error : '')} notice={action.notice} />
    {!site ? <Panel title="Choose a site"><p className="sw-empty">No assigned site is available.</p></Panel> : <>
      <div className="sw-context"><span><strong>{site.name}</strong> · {context.loading ? 'Checking yard configuration…' : context.data?.isCuttingYard ? 'Cutting yard enabled' : 'Cutting yard not enabled'}</span><Status value={context.data?.isCuttingYard ? 'ENABLED' : 'NOT_ENABLED'} /></div>
      <div className="sw-panel sw-filter-panel"><fieldset className="sw-unfieldset" disabled={action.busy}><ItemSelect label="Material item" items={session.catalog.items} value={itemId} onChange={id => { setItemId(id); resetViews() }} />{view !== 'cut' && view !== 'config' && itemId && <button type="button" disabled={action.busy} className="sw-text-button" onClick={() => { setItemId(''); resetViews() }}>Clear item filter</button>}</fieldset></div>
      {view === 'inventory' && <Panel title="Offcut inventory" detail="Each row is one physical remainder. Only present GOOD pieces are sellable. Sold pieces remain in cutting history.">
        <div className="sw-toolbar sw-wide-toolbar"><label>Grade<select aria-label="Grade filter" value={grade} disabled={action.busy} onChange={e => { setGrade(e.target.value); resetViews() }}><option value="">All grades</option><option value="GOOD">Good</option><option value="SECONDS">Seconds</option><option value="SCRAP">Scrap</option></select></label>
          <label>Minimum length (m)<input value={min} inputMode="decimal" placeholder="Any length" disabled={action.busy} onChange={e => setMin(e.target.value)} /></label>
          <button className="sw-secondary" disabled={action.busy} onClick={() => { if (min.trim() && lengthScaled(min) === null) { action.setError('Use a valid length (up to six decimal places).'); return } resetViews(); setAppliedMin(min.trim()) }}>Apply length filter</button></div>
        <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Material / piece ID</th><th>Location</th><th>Length</th><th>Standard weight</th><th>Grade / condition</th><th>Source</th><th>Actions</th></tr></thead><tbody>
          {inventory.data?.rows.map(p => <tr key={p.id}><td><strong>{p.cuttingOperation.sourceMovement.itemVariant.name}</strong><small className="sw-code">{pieceLabel(p)}</small></td><td>{p.cuttingOperation.sourceMovement.location.name}</td><td className="sw-emphasis">{p.lengthM} m</td><td>{fmtWeight(p.standardWeightKg)}</td><td><span className={'sw-grade sw-grade-' + p.grade.toLowerCase()}>{gradeLabel(p.grade)}</span><small className="sw-code">{p.observations[0]?.present === false ? 'Missing · held' : p.sellable ? 'Available' : 'Not sellable as GOOD'}</small></td><td>{p.cuttingOperation.reference}<small className="sw-code">From {p.cuttingOperation.fullLengthM} m · {dateText(p.createdAt)}</small></td><td><div className="sw-table-actions"><button className="sw-text-button" disabled={action.busy} onClick={() => { setPieceAction({ row: p, kind: 'count' }); setPresent(true); setPieceText(''); action.clear() }}>Count</button>{p.sellable && <button className="sw-text-button" disabled={action.busy} onClick={() => { setPieceAction({ row: p, kind: 'sell' }); setPieceText(''); action.clear() }}>Issue / sell</button>}</div></td></tr>)}
          {!inventory.data?.rows.length && <tr><td colSpan={7} className="sw-empty">{inventory.loading ? 'Loading offcuts…' : inventory.error ? 'Offcuts could not be loaded.' : 'No unsold offcuts match these filters.'}</td></tr>}
        </tbody></table></div>
        {inventory.data && <Pagination page={inventory.page} total={inventory.data.total} pageSize={inventory.data.pageSize} change={n => { if (!action.busy) { setPieceAction(null); inventory.setPage(n) } }} />}
        {pieceAction && <form onSubmit={recordPiece} className="sw-form sw-detail"><fieldset disabled={action.busy}><h3>{pieceAction.kind === 'count' ? 'Record physical observation' : 'Issue whole offcut'}</h3><p>{pieceAction.row.cuttingOperation.sourceMovement.itemVariant.name} · {pieceAction.row.lengthM} m · {pieceAction.row.id}</p>
          {pieceAction.kind === 'count' ? <><label>Physical observation<select aria-label="Physical observation" value={present ? 'present' : 'missing'} onChange={e => setPresent(e.target.value === 'present')}><option value="present">Present</option><option value="missing">Missing</option></select></label><label>Observation note<input required={!present} maxLength={500} value={pieceText} onChange={e => setPieceText(e.target.value)} /></label><small className="sw-muted">A missing observation holds the piece from sale; it does not write stock off.</small></> : <><label>Delivery slip reference<input required maxLength={500} value={pieceText} onChange={e => setPieceText(e.target.value)} /></label><small className="sw-muted">This consumes the separate offcut only. The original full piece has already been withdrawn.</small></>}
          <div className="sw-actions"><button type="button" className="sw-secondary" onClick={() => setPieceAction(null)}>Cancel</button><button type="submit" className="sw-primary">{pieceAction.kind === 'count' ? 'Save observation' : 'Confirm offcut issue'}</button></div></fieldset></form>}
      </Panel>}
      {view === 'cut' && <Panel title="Withdraw and cut one full piece" detail="Uses the latest approved standard length and kg per metre; no measured offcut weight is accepted.">
        {item && profile ? <div className="sw-operation-metrics"><div><small>Approved full length</small><strong>{profile.fullLengthM} m</strong></div><div><small>Standard weight / metre</small><strong>{profile.standardKgPerM === null ? 'Not configured' : profile.standardKgPerM + ' kg'}</strong></div><div><small>GOOD stock at location</small><strong>{good} {item.baseUnit}</strong></div></div> : <p className="sw-callout">{context.loading ? 'Loading approved profile…' : item ? 'No approved cutting profile. An administrator must configure the client-approved standard first.' : 'Select the full-piece item to load its approved cutting profile.'}</p>}
        {profile && <p className="sw-muted sw-profile-note">{profile.material} · Minimum usable remainder {profile.material === 'TMT' ? '1' : '0.5'} m · Approval: {profile.approvalReference}</p>}
        {!context.data?.isCuttingYard && <p className="sw-callout">New cuts are blocked until the site is configured as a client-authorized cutting yard.</p>}
        <form className="sw-form" onSubmit={recordCut}><fieldset disabled={action.busy || !profile || !context.data?.isCuttingYard || !locationId}>
          <label>Cutting / delivery reference<input required maxLength={500} value={cutRef} onChange={e => setCutRef(e.target.value)} /></label>
          <div className="sw-draft"><strong>Issued lengths (metres)</strong>{lengths.map((l,i) => <div className="sw-length-row" key={l.id}><label>Length {i + 1}<input required inputMode="decimal" value={l.value} onChange={e => setLengths(old => old.map(x => x.id === l.id ? { ...x, value: e.target.value } : x))} /></label>{lengths.length > 1 && <button type="button" className="sw-text-button" onClick={() => setLengths(old => old.filter(x => x.id !== l.id))}>Remove</button>}</div>)}<button type="button" className="sw-secondary" disabled={lengths.length >= 100} onClick={() => setLengths(old => [...old, { id: crypto.randomUUID(), value: '' }])}>+ Add length</button></div>
          {sum !== null && full !== null && sum > full && <p className="sw-message sw-error" role="alert">Total issued length exceeds one full piece.</p>}
          {remainder !== null && <div className="sw-operation-metrics"><div><small>Total issued</small><strong>{formatScaled(sum!)} m</strong>{rate !== null && <small>{formatScaled(sum! * rate,12)} kg</small>}</div><div><small>Remainder</small><strong>{formatScaled(remainder)} m</strong>{rate !== null && <small>{formatScaled(remainder * rate,12)} kg</small>}</div><div><small>Remainder grade</small><strong>{expectedGrade || (remainder === 0n ? 'None' : 'Confirm condition')}</strong></div></div>}
          {remainder !== null && remainder > 0n && (remainder < minimum ? <p className="sw-callout">Below the confirmed minimum usable length. This remainder will be recorded as SCRAP.</p> : <label>Physical remainder condition<select aria-label="Physical remainder condition" required value={condition} onChange={e => setCondition(e.target.value)}><option value="">Confirm condition</option><option value="GOOD">Good – usable</option><option value="SECONDS">Seconds – damaged</option><option value="SCRAP">Scrap – unusable</option></select></label>)}
          {remainder !== null && remainder > 0n && <label>Remainder reason / note<input required={remainder >= minimum && !!condition && condition !== 'GOOD'} maxLength={500} value={cutNote} onChange={e => setCutNote(e.target.value)} /></label>}
          <div className="sw-actions"><button type="submit" className="sw-primary" disabled={!validCut}>{action.busy ? 'Posting…' : 'Post cutting operation'}</button></div>
        </fieldset></form>
        {cutResult && <div className="sw-detail sw-review"><h3>Recorded cutting result</h3><p>Issued {cutResult.cut.issuedLengthM} m · Remainder {cutResult.cut.remainderLengthM} m · Full piece withdrawn: {cutResult.cut.sourceMovement.baseQuantity} {cutResult.cut.sourceMovement.baseUnit}</p><p>{cutResult.cut.offcut ? 'Offcut ' + cutResult.cut.offcut.id + ' · ' + cutResult.cut.offcut.grade : 'No remainder created.'}</p><button className="sw-secondary" onClick={() => changeView('history')}>View cutting history</button></div>}
      </Panel>}
      {view === 'history' && <Panel title="Cutting history" detail="Trace the original ledger withdrawal, produced lengths and any subsequent offcut issue.">
        <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Reference / date</th><th>Material / location</th><th>Full piece withdrawal</th><th>Issued lengths</th><th>Remainder</th><th>Offcut / sale</th></tr></thead><tbody>
          {history.data?.rows.map(h => <tr key={h.id}><td><strong>{h.reference}</strong><small className="sw-code">{dateText(h.createdAt)}</small></td><td>{h.sourceMovement.itemVariant.name}<small className="sw-code">{h.sourceMovement.location.name}</small></td><td>{h.fullLengthM} m<small className="sw-code">{h.sourceMovement.baseQuantity} {h.sourceMovement.baseUnit} · {h.sourceMovement.id}</small></td><td>{h.cutLengthsM.join(' + ')} m<small className="sw-code">{h.issuedLengthM} m total{h.issuedWeightKg !== null && ' · ' + h.issuedWeightKg + ' kg'}</small></td><td>{h.remainderLengthM} m<small className="sw-code">{h.remainderGrade ?? 'None'}{h.remainderWeightKg !== null && ' · ' + h.remainderWeightKg + ' kg'}</small>{h.remainderNote && <small className="sw-code">{h.remainderNote}</small>}</td><td>{h.offcut ? <><small className="sw-code">{h.offcut.id}</small>{h.offcut.sale ? <><Status value="SOLD" /><small className="sw-code">{h.offcut.sale.reference}</small></> : 'Recorded'}</> : '—'}</td></tr>)}
          {!history.data?.rows.length && <tr><td colSpan={6} className="sw-empty">{history.loading ? 'Loading cutting history…' : history.error ? 'History could not be loaded.' : 'No cutting operations match these filters.'}</td></tr>}
        </tbody></table></div>{history.data && <Pagination page={history.page} total={history.data.total} pageSize={history.data.pageSize} change={n => { if (!action.busy) history.setPage(n) }} />}
      </Panel>}
      {view === 'config' && (context.data?.canConfigure ? <>
        <Panel title="Yard configuration" detail="Only enable actual client-authorized cutting yards."><div className="sw-inline"><strong>{site.name}</strong><button className="sw-secondary" disabled={action.busy} onClick={() => void toggleYard()}>{context.data.isCuttingYard ? 'Disable cutting yard' : 'Enable cutting yard'}</button></div></Panel>
        <Panel title="Approved standard profile" detail="Profiles are company item-specific and versioned. Existing cutting records retain the profile used.">{profile && <p className="sw-callout">Current: {profile.material} · {profile.fullLengthM} m · {profile.standardKgPerM ?? 'No weight'} kg/m · {profile.approvalReference}</p>}
          <form className="sw-form" onSubmit={configureProfile}><fieldset disabled={!item || action.busy}>
            <div className="sw-form-grid"><label>Material type<select aria-label="Material type" value={material} onChange={e => { const next = e.target.value as 'TMT' | 'PIPE'; setMaterial(next); setFullLength(next === 'TMT' ? '12' : '6'); setConfirmed(false) }}><option value="TMT">TMT</option><option value="PIPE">Pipe</option></select></label><label>Approved full length (m)<input required inputMode="decimal" value={fullLength} onChange={e => { setFullLength(e.target.value); setConfirmed(false) }} /></label></div>
            <div className="sw-form-grid"><label>Approved standard kg per metre<input required={material === 'TMT' || item?.baseUnit.toUpperCase() === 'KG'} inputMode="decimal" value={weightRate} onChange={e => { setWeightRate(e.target.value); setConfirmed(false) }} placeholder="From approved table" /></label><label>Approval reference<input required maxLength={500} value={approvalRef} onChange={e => { setApprovalRef(e.target.value); setConfirmed(false) }} placeholder="Document / written approval" /></label></div>
            <label className="sw-check"><input type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I verified these values against the client's approved standard table.</label>
            <div className="sw-actions"><button className="sw-primary" type="submit" disabled={!confirmed}>Record approved profile</button></div>
          </fieldset></form>
        </Panel></> : <Panel title="Configuration restricted"><p className="sw-empty">{context.loading ? 'Checking administrator access…' : 'Administrator access required.'}</p></Panel>)}
    </>}
  </div>
}
