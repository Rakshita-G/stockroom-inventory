import { useState } from 'react'
import type { FormEvent } from 'react'
import { ItemSelect, Message, Panel } from './Common'
import { dateText, validQuantity } from './api'
import type { Item, Location, Session, Site } from './api'
import { useAction, useScopedRead } from './operations'
import './transfers.css'

type Grade = 'GOOD' | 'SECONDS' | 'SCRAP'
type TransferStatus = 'DRAFT' | 'DISPATCHED' | 'RECEIVED'
type Material = Item & { category: string | null }
type Context = { admin: boolean; yard: boolean; canDispatch: boolean; canReceive: boolean; siteIds: string[]; sites: Site[]; items: Material[] }
type Person = { name: string }
type Line = {
  id: string; itemVariantId: string; itemVariant: Material; grade: Grade; quantity: string; unit: string; baseQuantity: string; baseUnit: string
  dispatchedPieces: number | null; dispatchedWeightKg: string | null; receivedQuantity: string | null; receivedBaseQuantity: string | null
  receivedPieces: number | null; receivedWeightKg: string | null; shortageReason: string | null; weightReview: boolean
}
type Transfer = {
  id: string; status: TransferStatus; reference: string | null; originSiteId: string; destinationSiteId: string
  originSite: Site; destinationSite: Site; originLocation: Location; destinationLocation: Location
  createdAt: string; dispatchedAt: string | null; receivedAt: string | null; createdBy: Person; dispatchedBy: Person | null; receivedBy: Person | null
  truckNumber: string | null; driverName: string | null; loadedBy: string | null; weighbridgeSlip: string | null; receiptWeightEvidence: string | null
  requiresReview: boolean; closedAt: string | null; closedBy: Person | null; closureNote: string | null; lines: Line[]
}
type TransitBalance = { itemVariantId: string; itemCode: string; itemName: string; grade: Grade; baseUnit: string; originSiteId: string; destinationSiteId: string; quantity: string }
type Transit = { transfers: Transfer[]; balances: TransitBalance[] }
type DraftLine = { key: string; itemVariantId: string; grade: Grade; quantity: string; dispatchedPieces: string; dispatchedWeightKg: string }
type Arrival = { lineId: string; receivedQuantity: string; receivedPieces: string; receivedWeightKg: string; shortageReason: string }
const grades: Grade[] = ['GOOD', 'SECONDS', 'SCRAP']
const blank = (): DraftLine => ({ key: crypto.randomUUID(), itemVariantId: '', grade: 'GOOD', quantity: '', dispatchedPieces: '', dispatchedWeightKg: '' })
const isSteel = (item?: Material) => ['STEEL','STE'].includes(item?.category?.trim().toUpperCase() ?? '')
const measured = (line: Line) => line.dispatchedWeightKg !== null || isSteel(line.itemVariant)
const openReview = (t: Transfer) => t.requiresReview && !t.closedAt
const label = (t: Transfer) => openReview(t) ? 'Review required' : t.closedAt ? 'Review closed' : t.status === 'DISPATCHED' ? 'In transit' : t.status === 'DRAFT' ? 'Draft' : 'Received'
function Badge({ transfer }: { transfer: Transfer }) { return <span className={'sw-status ' + (openReview(transfer) || transfer.status === 'DISPATCHED' ? 'sw-amber' : transfer.status === 'RECEIVED' ? 'sw-green' : 'sw-neutral')}>{label(transfer)}</span> }
function GradeTag({ grade }: { grade: Grade }) { return <span className={'sw-grade sw-grade-' + grade.toLowerCase()}>{grade}</span> }
function positivePieces(s: string, zero = false) { return /^\d{1,9}$/.test(s.trim()) && (zero || Number(s) > 0) }
function decimalScaled(s: string) {
  const [w, f = ''] = s.trim().split('.')
  return BigInt(w) * 1_000_000_000_000n + BigInt(f.padEnd(12,'0'))
}
function siteLabel(s: Site) { return s.name + ' · ' + s.code }
function SelectSite({ label, sites, value, change }: { label: string; sites: Site[]; value: string; change: (v: string) => void }) {
  return <label>{label}<select aria-label={label} required value={value} onChange={e => change(e.target.value)}><option value="">Select site</option>{sites.map(s => <option key={s.id} value={s.id}>{siteLabel(s)}</option>)}</select></label>
}
function SelectLocation({ label, locations, value, change }: { label: string; locations: Location[]; value: string; change: (v: string) => void }) {
  return <label>{label}<select aria-label={label} required value={value} onChange={e => change(e.target.value)}><option value="">Select location</option>{locations.map(l => <option key={l.id} value={l.id}>{l.name} · {l.code}</option>)}</select></label>
}

function CreateTransfer({ context, session, onExpired, onSaved, onCancel }: { context: Context; session: Session; onExpired: () => void; onSaved: (t: Transfer) => void; onCancel: () => void }) {
  const action = useAction(session, onExpired)
  const origins = context.sites.filter(s => context.siteIds.includes(s.id))
  const [originId, setOrigin] = useState(origins[0]?.id ?? '')
  const [originLocationId, setOriginLocation] = useState(origins[0]?.locations[0]?.id ?? '')
  const [destinationId, setDestination] = useState('')
  const [destinationLocationId, setDestinationLocation] = useState('')
  const [reference, setReference] = useState('')
  const [truckNumber, setTruckNumber] = useState('')
  const [driverName, setDriverName] = useState('')
  const [loadedBy, setLoadedBy] = useState(session.catalog.staff.name)
  const [weighbridgeSlip, setSlip] = useState('')
  const [lines, setLines] = useState<DraftLine[]>([blank()])
  const hasSteel = lines.some(l => isSteel(context.items.find(i => i.id === l.itemVariantId)))
  function changeLine(key: string, update: Partial<DraftLine>) { setLines(old => old.map(l => l.key === key ? { ...l, ...update } : l)) }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (originId === destinationId && originLocationId === destinationLocationId) { action.setError('Choose different origin and destination locations.'); return }
    const keys = lines.map(l => l.itemVariantId + ':' + l.grade)
    if (new Set(keys).size !== keys.length) { action.setError('Each item and grade may appear only once.'); return }
    if (lines.some(l => !l.itemVariantId || !validQuantity(l.quantity) || (isSteel(context.items.find(i => i.id === l.itemVariantId)) && (!positivePieces(l.dispatchedPieces) || !validQuantity(l.dispatchedWeightKg))))) { action.setError('Enter valid positive quantities and verified steel measurements.'); return }
    const t = await action.run<Transfer>('/transfers', {
      originSiteId: originId, originLocationId, destinationSiteId: destinationId, destinationLocationId,
      reference: reference.trim(), truckNumber, driverName, loadedBy, weighbridgeSlip,
      lines: lines.map(l => ({ itemVariantId: l.itemVariantId, grade: l.grade, quantity: l.quantity.trim(), unit: context.items.find(i => i.id === l.itemVariantId)!.baseUnit,
        ...(isSteel(context.items.find(i => i.id === l.itemVariantId)) ? { dispatchedPieces: l.dispatchedPieces.trim(), dispatchedWeightKg: l.dispatchedWeightKg.trim() } : {}) })),
    })
    if (t) onSaved(t)
  }
  const origin = origins.find(s => s.id === originId)
  const destination = context.sites.find(s => s.id === destinationId)
  return <Panel title="Create transfer draft" detail="Saving a draft does not move stock. Dispatch is a separate confirmed action.">
    <Message error={action.error} />
    <form className="sw-form" onSubmit={submit}>
      <fieldset disabled={action.busy}>
        <div className="sw-transfer-route">
          <section><h3>From · dispatch location</h3><SelectSite label="Origin site" sites={origins} value={originId} change={v => { setOrigin(v); setOriginLocation(origins.find(s => s.id === v)?.locations[0]?.id ?? '') }} /><SelectLocation label="Origin location" locations={origin?.locations ?? []} value={originLocationId} change={setOriginLocation} /></section>
          <span className="sw-transfer-arrow" aria-hidden="true">→</span>
          <section><h3>To · receiving location</h3><SelectSite label="Destination site" sites={context.sites} value={destinationId} change={v => { setDestination(v); setDestinationLocation(context.sites.find(s => s.id === v)?.locations[0]?.id ?? '') }} /><SelectLocation label="Destination location" locations={destination?.locations ?? []} value={destinationLocationId} change={setDestinationLocation} /></section>
        </div>
        <div className="sw-form-grid">
          <label>Reference (optional)<input value={reference} maxLength={200} onChange={e => setReference(e.target.value)} placeholder="Transfer reference" /></label>
          <label>Truck number<input required value={truckNumber} maxLength={100} onChange={e => setTruckNumber(e.target.value)} /></label>
          <label>Driver name<input required value={driverName} maxLength={150} onChange={e => setDriverName(e.target.value)} /></label>
          <label>Loaded by<input required value={loadedBy} maxLength={150} onChange={e => setLoadedBy(e.target.value)} /></label>
          <label>Dispatch weighbridge slip {hasSteel ? '(required for steel)' : '(if applicable)'}<input required={hasSteel} value={weighbridgeSlip} maxLength={200} onChange={e => setSlip(e.target.value)} /></label>
        </div>
        <div className="sw-inline"><h3>Transfer items</h3><button type="button" className="sw-secondary" disabled={lines.length >= 100} onClick={() => setLines(old => [...old, blank()])}>+ Add item</button></div>
        {lines.map((line, index) => {
          const item = context.items.find(i => i.id === line.itemVariantId)
          const steelLine = isSteel(item)
          return <section className="sw-draft" key={line.key}>
            <div className="sw-inline"><strong>Item {index + 1}</strong><button type="button" className="sw-text-button" disabled={lines.length === 1} onClick={() => setLines(old => old.filter(l => l.key !== line.key))}>Remove</button></div>
            <ItemSelect label={'Item ' + (index + 1)} items={context.items} value={line.itemVariantId} onChange={v => changeLine(line.key, { itemVariantId: v, quantity: '', dispatchedPieces: '', dispatchedWeightKg: '' })} />
            <div className="sw-form-grid"><label>Grade<select value={line.grade} onChange={e => changeLine(line.key, { grade: e.target.value as Grade })}>{grades.map(g => <option key={g}>{g}</option>)}</select></label>
              <label>Quantity ({item?.baseUnit ?? 'base unit'})<input required inputMode="decimal" value={line.quantity} onChange={e => changeLine(line.key, { quantity: e.target.value })} placeholder="e.g. 10" /></label>
              {steelLine && <><label>Physical pieces<input required inputMode="numeric" value={line.dispatchedPieces} onChange={e => changeLine(line.key, { dispatchedPieces: e.target.value })} /></label><label>Verified weight out (kg)<input required inputMode="decimal" value={line.dispatchedWeightKg} onChange={e => changeLine(line.key, { dispatchedWeightKg: e.target.value })} /></label></>}
            </div>
            {steelLine && <p className="sw-muted">Record measured weight from the dispatch slip. Do not estimate from nominal weight.</p>}
          </section>
        })}
        <p className="sw-muted">Use an approved yard route. Direct showroom-to-showroom routing is not yet confirmed in the client brief.</p>
        <div className="sw-actions"><button type="button" className="sw-secondary" onClick={onCancel}>Cancel</button><button className="sw-primary" type="submit" disabled={!originId || !destinationId || !originLocationId || !destinationLocationId}>{action.busy ? 'Saving…' : 'Save draft'}</button></div>
      </fieldset>
    </form>
  </Panel>
}
function ReceiptForm({ transfer, session, onExpired, onSaved }: { transfer: Transfer; session: Session; onExpired: () => void; onSaved: (t: Transfer) => void }) {
  const action = useAction(session, onExpired)
  const [arrivals, setArrivals] = useState<Arrival[]>(() => transfer.lines.map(l => ({ lineId: l.id, receivedQuantity: '', receivedPieces: '', receivedWeightKg: '', shortageReason: '' })))
  const [evidence, setEvidence] = useState('')
  const [verified, setVerified] = useState(false)
  const hasSteel = transfer.lines.some(measured)
  function update(id: string, data: Partial<Arrival>) { setVerified(false); setArrivals(old => old.map(a => a.lineId === id ? { ...a, ...data } : a)) }
  async function submit(e: FormEvent) {
    e.preventDefault()
    for (const row of arrivals) {
      const line = transfer.lines.find(l => l.id === row.lineId)!
      if (!validQuantity(row.receivedQuantity, false) || decimalScaled(row.receivedQuantity) > decimalScaled(line.quantity)) { action.setError('Enter an actual quantity from zero up to the dispatched quantity. Reconcile excess separately.'); return }
      if (measured(line) && (!positivePieces(row.receivedPieces, true) || !validQuantity(row.receivedWeightKg, false))) { action.setError('Verified actual pieces and weight are required.'); return }
    }
    if (!verified) return
    const t = await action.run<Transfer>('/transfers/' + encodeURIComponent(transfer.id) + '/receive', { receiptWeightEvidence: evidence, lines: arrivals })
    if (t) onSaved(t)
  }
  return <Panel title="Record actual arrivals" detail="Only the confirmed quantity will enter destination stock. A shortfall is recorded separately, not added to available stock.">
    <Message error={action.error} />
    <form className="sw-form" onSubmit={submit}>
      <fieldset disabled={action.busy}>
        {hasSteel && <div className="sw-callout">Steel must have verified weight evidence from the destination. If it is not available, leave the transfer in transit; do not enter an estimate.</div>}
        {hasSteel && <label>Receipt weight evidence / slip reference<input required maxLength={200} value={evidence} onChange={e => { setEvidence(e.target.value); setVerified(false) }} /></label>}
        {transfer.lines.map(line => {
          const row = arrivals.find(a => a.lineId === line.id)!
          const different = validQuantity(row.receivedQuantity,false) && decimalScaled(row.receivedQuantity) !== decimalScaled(line.quantity)
          const measureDifferent = measured(line) && ((validQuantity(row.receivedWeightKg,false) && line.dispatchedWeightKg !== null && decimalScaled(row.receivedWeightKg) !== decimalScaled(line.dispatchedWeightKg)) || (positivePieces(row.receivedPieces,true) && Number(row.receivedPieces) !== line.dispatchedPieces))
          return <section key={line.id} className="sw-draft">
            <div className="sw-inline"><strong>{line.itemVariant.name} · {line.itemVariant.code} <GradeTag grade={line.grade} /></strong><span>Dispatched: <b>{line.quantity} {line.unit}</b></span></div>
            <div className="sw-form-grid"><label>Actual quantity ({line.unit})<input required inputMode="decimal" value={row.receivedQuantity} onChange={e => update(line.id, { receivedQuantity: e.target.value })} /></label>
              {measured(line) && <><label>Actual pieces (out: {line.dispatchedPieces ?? 'unknown'})<input required inputMode="numeric" value={row.receivedPieces} onChange={e => update(line.id, { receivedPieces: e.target.value })} /></label><label>Verified weight in (kg; out: {line.dispatchedWeightKg ?? 'unknown'})<input required inputMode="decimal" value={row.receivedWeightKg} onChange={e => update(line.id, { receivedWeightKg: e.target.value })} /></label></>}
              <label>Difference reason {different || measureDifferent ? '(required)' : '(if applicable)'}<input required={different || measureDifferent} maxLength={500} value={row.shortageReason} onChange={e => update(line.id, { shortageReason: e.target.value })} placeholder="Recorded reason for mismatch" /></label>
            </div>
          </section>
        })}
        <label className="sw-check"><input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} />I physically verified all quantities and understand this receipt can be posted only once.</label>
        <div className="sw-actions"><button type="submit" className="sw-primary" disabled={!verified || action.busy}>{action.busy ? 'Recording…' : 'Confirm receipt'}</button></div>
      </fieldset>
    </form>
  </Panel>
}
function TransferNote({ transfer: t, company }: { transfer: Transfer; company: string }) {
  return <article className="sw-transfer-note" aria-label="Printable yard transfer note">
    <header><h2>{company}</h2><h3>YARD TRANSFER NOTE</h3><p>{label(t)} · {t.status === 'DRAFT' ? 'Draft — not proof of dispatch' : 'Stock transfer record'}</p></header>
    <dl><div><dt>Note no.</dt><dd>{t.id}</dd></div><div><dt>Created</dt><dd>{dateText(t.createdAt)}</dd></div><div><dt>From</dt><dd>{t.originSite.name} / {t.originLocation.name}</dd></div><div><dt>To</dt><dd>{t.destinationSite.name} / {t.destinationLocation.name}</dd></div><div><dt>Truck</dt><dd>{t.truckNumber ?? 'Not recorded'}</dd></div><div><dt>Driver</dt><dd>{t.driverName ?? 'Not recorded'}</dd></div><div><dt>Weighbridge slip</dt><dd>{t.weighbridgeSlip ?? 'Not recorded'}</dd></div><div><dt>Reference</dt><dd>{t.reference ?? '—'}</dd></div><div><dt>Dispatched</dt><dd>{dateText(t.dispatchedAt)}</dd></div><div><dt>Received</dt><dd>{dateText(t.receivedAt)}</dd></div></dl>
    <table><thead><tr><th>Sr.</th><th>Item / grade</th><th>Unit</th><th>Qty out</th><th>Pieces out</th><th>Kg out</th><th>Qty in</th><th>Pieces / kg in</th><th>Remarks</th></tr></thead><tbody>{t.lines.map((l,i) => <tr key={l.id}><td>{i+1}</td><td>{l.itemVariant.name}<small>{l.itemVariant.code} · {l.grade}</small></td><td>{l.unit}</td><td>{l.quantity}</td><td>{l.dispatchedPieces ?? '—'}</td><td>{l.dispatchedWeightKg ?? '—'}</td><td>{l.receivedQuantity ?? '—'}</td><td>{l.receivedPieces ?? '—'} / {l.receivedWeightKg ?? '—'}</td><td>{l.shortageReason ?? ''}{l.weightReview && ' (Weight review)'}</td></tr>)}</tbody></table>
    {t.receiptWeightEvidence && <p>Receipt weight evidence: {t.receiptWeightEvidence}</p>}
    {t.requiresReview && <p>Discrepancy: {t.closedAt ? 'Closed by ' + (t.closedBy?.name ?? 'recorded staff') + ' — ' + (t.closureNote ?? '') : 'Open; reconciliation required.'}</p>}
    <p>Steel to be weighed out. Driver to hand the weighbridge slip to the receiving site.</p>
    <div className="sw-transfer-signatures"><div><strong>Loaded by</strong><span>{t.loadedBy ?? '________________'}</span><small>Name and signature</small></div><div><strong>Dispatched by</strong><span>{t.dispatchedBy?.name ?? '________________'}</span><small>Sender signature</small></div><div><strong>Received by</strong><span>{t.receivedBy?.name ?? '________________'}</span><small>Name, signature and stamp</small></div></div>
  </article>
}
function Detail({ t, context, session, onExpired, onSaved, back }: { t: Transfer; context: Context; session: Session; onExpired: () => void; onSaved: (t: Transfer) => void; back: () => void }) {
  const action = useAction(session, onExpired)
  const [dispatchConfirmed, setDispatch] = useState(false)
  const [closureNote, setClosure] = useState('')
  const [printOpen, setPrintOpen] = useState(false)
  const canDispatch = context.canDispatch && context.siteIds.includes(t.originSiteId)
  const canReceive = context.canReceive && context.siteIds.includes(t.destinationSiteId)
  const canClose = context.siteIds.includes(t.originSiteId) && (context.yard || (context.admin && !t.lines.some(l => l.weightReview)))
  async function dispatch() { const result = await action.run<Transfer>('/transfers/' + encodeURIComponent(t.id) + '/dispatch', {}); if (result) onSaved(result) }
  async function close(e: FormEvent) { e.preventDefault(); const result = await action.run<Transfer>('/transfers/' + encodeURIComponent(t.id) + '/close-review', { note: closureNote }); if (result) onSaved(result) }
  return <>
    <div className="sw-inline sw-transfer-detail-head"><button className="sw-secondary" onClick={back}>← Back to transfers</button><button className="sw-secondary" onClick={() => setPrintOpen(v => !v)}>{printOpen ? 'Hide transfer note' : 'View transfer note'}</button></div>
    <Panel title={t.reference || 'Transfer details'} detail={t.id}>
      <Message error={action.error} />
      <div className="sw-inline"><Badge transfer={t} /><span className="sw-muted">Created {dateText(t.createdAt)}</span></div>
      <div className="sw-transfer-route sw-transfer-route-display"><section><small>FROM</small><h3>{t.originSite.name}</h3><p>{t.originLocation.name}</p></section><span className="sw-transfer-arrow" aria-hidden="true">→</span><section><small>TO</small><h3>{t.destinationSite.name}</h3><p>{t.destinationLocation.name}</p></section></div>
      <div className="sw-transfer-stages">{(['DRAFT','DISPATCHED','RECEIVED'] as TransferStatus[]).map((s,i,all) => <div className={all.indexOf(t.status) >= i ? 'sw-transfer-done' : ''} key={s}><span>{all.indexOf(t.status) >= i ? '✓' : '○'}</span><strong>{['Draft created','Dispatched','Received'][i]}</strong><small>{dateText([t.createdAt,t.dispatchedAt,t.receivedAt][i])}</small></div>)}</div>
      <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Item</th><th>Grade</th><th>Dispatched qty</th><th>Actual received</th><th>Difference reason</th></tr></thead><tbody>{t.lines.map(l => <tr key={l.id}><td><strong>{l.itemVariant.name}</strong><span className="sw-code">{l.itemVariant.code}</span>{measured(l) && <span className="sw-code">Out: {l.dispatchedPieces ?? '—'} pcs / {l.dispatchedWeightKg ?? '—'} kg · In: {l.receivedPieces ?? '—'} pcs / {l.receivedWeightKg ?? '—'} kg</span>}</td><td><GradeTag grade={l.grade} /></td><td>{l.quantity} {l.unit}</td><td>{l.receivedQuantity === null ? (t.status === 'RECEIVED' ? 'Legacy: not recorded' : '—') : l.receivedQuantity + ' ' + l.unit}</td><td>{l.shortageReason || '—'}{l.weightReview && <span className="sw-code">Weight variance above 0.5%</span>}</td></tr>)}</tbody></table></div>
      <dl className="sw-transfer-meta"><div><dt>Truck</dt><dd>{t.truckNumber ?? 'Not recorded'}</dd></div><div><dt>Driver</dt><dd>{t.driverName ?? 'Not recorded'}</dd></div><div><dt>Loaded by</dt><dd>{t.loadedBy ?? 'Not recorded'}</dd></div><div><dt>Slip</dt><dd>{t.weighbridgeSlip ?? '—'}</dd></div></dl>
      {t.status === 'DRAFT' && canDispatch && <div className="sw-receipt sw-review"><p>Dispatch removes these quantities from the origin. They become in-transit stock, not destination stock.</p><label className="sw-check"><input type="checkbox" checked={dispatchConfirmed} onChange={e => setDispatch(e.target.checked)} />I confirm the listed stock has been loaded.</label><div className="sw-actions"><button className="sw-primary" disabled={!dispatchConfirmed || action.busy} onClick={() => void dispatch()}>{action.busy ? 'Dispatching…' : 'Confirm dispatch'}</button></div></div>}
      {t.status === 'DRAFT' && !canDispatch && <p className="sw-callout">An authorized sender assigned to the origin must dispatch.</p>}
      {t.status === 'DISPATCHED' && !canReceive && <p className="sw-callout">Awaiting an authorized receiver assigned to the destination.</p>}
      {openReview(t) && <div className="sw-receipt"><h3>Open discrepancy</h3><p>Only actual arrivals were credited. Closing documents the discrepancy without creating another stock movement.</p>{canClose ? <form className="sw-form" onSubmit={close}><label>Closure / supervisor note<input required maxLength={500} value={closureNote} onChange={e => setClosure(e.target.value)} /></label><div className="sw-actions"><button className="sw-primary" disabled={action.busy || !closureNote.trim()}>Close discrepancy</button></div></form> : <p className="sw-callout">An authorized origin supervisor must review this discrepancy{t.lines.some(l => l.weightReview) ? ' (steel weight variance above 0.5%)' : ''}.</p>}</div>}
      {t.closedAt && <p className="sw-message sw-success">Closed by {t.closedBy?.name}: {t.closureNote} · {dateText(t.closedAt)}</p>}
    </Panel>
    {t.status === 'DISPATCHED' && canReceive && <ReceiptForm transfer={t} session={session} onExpired={onExpired} onSaved={onSaved} />}
    {printOpen && <div className="sw-transfer-print-wrap"><div className="sw-actions sw-print-hide"><button className="sw-primary" onClick={() => window.print()}>Print / Save PDF</button></div><TransferNote transfer={t} company={session.catalog.company.name} /></div>}
  </>
}
export default function Transfers({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const context = useScopedRead<Context>('/transfers/context',session,onExpired)
  const list = useScopedRead<Transfer[]>('/transfers',session,onExpired)
  const transit = useScopedRead<Transit>('/stock-in-transit', session,onExpired)
  const [mode, setMode] = useState<'list' | 'create' | 'transit' | 'detail'>('list')
  const [selected, setSelected] = useState<Transfer | null>(null)
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [notice, setNotice] = useState('')
  const rows = list.data ?? []
  const visible = rows.filter(t => (filter === 'all' || (filter === 'review' ? openReview(t) : t.status === filter)) && [t.reference,t.id,t.originSite.name,t.destinationSite.name,...t.lines.map(l => l.itemVariant.name)].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  function reload() { context.reload(); list.reload(); transit.reload() }
  function open(t: Transfer) { setSelected(t); setMode('detail'); setNotice(''); }
  function saved(t: Transfer) { setSelected(t); setMode('detail'); setNotice('Transfer saved. Stock changes, if any, are recorded in the ledger.'); reload() }
  return <main className="sw-page sw-transfer-page">
    <div className="sw-heading sw-print-hide"><div><h1>Stock transfers</h1><p>Dispatch from one location, track goods in transit, and confirm arrivals.</p></div>{context.data?.canDispatch && context.data.siteIds.length > 0 && mode !== 'create' && <button className="sw-primary" onClick={() => {setMode('create');setNotice('')}}>+ New transfer</button>}</div>
    <div className="sw-tabs sw-print-hide"><button aria-pressed={mode === 'list'} onClick={() => { setMode('list'); reload(); setNotice('') }}>Transfer register</button><button aria-pressed={mode === 'transit'} onClick={() => { setMode('transit'); reload(); setNotice('') }}>In-transit stock</button>{mode === 'create' && <button aria-pressed>New draft</button>}{mode === 'detail' && <button aria-pressed>Transfer details</button>}</div>
    <Message error={context.error || (mode === 'list' ? list.error : mode === 'transit' ? transit.error : '')} notice={notice} />
    {context.loading && !context.data && <p role="status" className="sw-muted">Loading transfer permissions…</p>}
    {mode === 'create' && context.data && <CreateTransfer context={context.data} session={session} onExpired={onExpired} onSaved={saved} onCancel={() => setMode('list')} />}
    {mode === 'detail' && selected && context.data && <Detail key={selected.id + ':' + selected.status + ':' + selected.closedAt} t={selected} context={context.data} session={session} onExpired={onExpired} onSaved={saved} back={() => {setMode('list');setNotice('');reload()}} />}
    {mode === 'list' && <>
      <div className="sw-metrics sw-transfer-metrics"><div className="sw-metric"><span>Draft transfers</span><strong>{list.data ? rows.filter(t=>t.status==='DRAFT').length : '—'}</strong><small>Not yet dispatched</small></div><div className="sw-metric"><span>In-transit transfers</span><strong>{transit.data ? transit.data.transfers.length : '—'}</strong><small>Not available at either site</small></div><div className="sw-metric"><span>Open discrepancies</span><strong>{list.data ? rows.filter(openReview).length : '—'}</strong><small>Require documented review</small></div></div>
      <Panel title="Transfer register" detail="Latest 200 transfers at your assigned sites. Counts for drafts and discrepancies reflect this register.">
        <div className="sw-toolbar sw-wide-toolbar"><label>Find transfer<input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search reference, site, item or ID" /></label><label>Status<select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All statuses</option><option value="DRAFT">Draft</option><option value="DISPATCHED">In transit</option><option value="RECEIVED">Received</option><option value="review">Open discrepancies</option></select></label><button className="sw-secondary" onClick={reload}>Refresh</button></div>
        <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Transfer / date</th><th>From</th><th>To</th><th>Items</th><th>Status</th><th>Action</th></tr></thead><tbody>{visible.map(t => <tr key={t.id}><td><strong>{t.reference || t.id.slice(0,8)}</strong><span className="sw-code">{dateText(t.createdAt)}</span></td><td>{t.originSite.name}<span className="sw-code">{t.originLocation.name}</span></td><td>{t.destinationSite.name}<span className="sw-code">{t.destinationLocation.name}</span></td><td>{t.lines.length}</td><td><Badge transfer={t}/></td><td><button className="sw-text-button" onClick={() => open(t)}>View transfer →</button></td></tr>)}{!visible.length && <tr><td colSpan={6} className="sw-empty">{list.loading ? 'Loading transfers…' : list.error ? 'Could not load transfers.' : 'No matching transfers.'}</td></tr>}</tbody></table></div>
      </Panel></>}
    {mode === 'transit' && <Panel title="In-transit balances" detail="Stock currently dispatched but not received. Quantities are grouped by item, grade, route and base unit. Not added to either site balance.">
      <div className="sw-inline"><p className="sw-muted">Showing up to 500 dispatched transfers at assigned sites.</p><button className="sw-secondary" onClick={reload}>Refresh</button></div>
      <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Item</th><th>Grade</th><th>Route</th><th>In transit</th></tr></thead><tbody>{transit.data?.balances.map((b,i) => <tr key={i}><td><strong>{b.itemName}</strong><span className="sw-code">{b.itemCode}</span></td><td><GradeTag grade={b.grade}/></td><td>{transit.data?.transfers.find(t => t.originSiteId === b.originSiteId)?.originSite.name ?? b.originSiteId} → {transit.data?.transfers.find(t => t.destinationSiteId === b.destinationSiteId)?.destinationSite.name ?? b.destinationSiteId}</td><td className="sw-emphasis">{b.quantity} {b.baseUnit}</td></tr>)}{!transit.data?.balances.length && <tr><td colSpan={4} className="sw-empty">{transit.loading ? 'Loading in-transit stock…' : transit.error ? 'Could not load in-transit stock.' : 'No in-transit stock.'}</td></tr>}</tbody></table></div>
      {Boolean(transit.data?.transfers.length) && <><h3 className="sw-transfer-subtitle">Dispatched transfers</h3><div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Reference</th><th>Route</th><th>Dispatched</th><th>Action</th></tr></thead><tbody>{transit.data?.transfers.map(t => <tr key={t.id}><td>{t.reference || t.id.slice(0,8)}</td><td>{t.originSite.name} → {t.destinationSite.name}</td><td>{dateText(t.dispatchedAt)}</td><td><button className="sw-text-button" onClick={() => open(t)}>View transfer →</button></td></tr>)}</tbody></table></div></>}
    </Panel>}
  </main>
}
