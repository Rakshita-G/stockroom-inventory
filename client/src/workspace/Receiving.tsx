import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, dateText, errorText, request, validQuantity } from './api'
import type { RefName, Session } from './api'
import { ItemSelect, Message, Pagination, Panel, Status } from './Common'
import { useSiteList } from './useSiteList'

type Line = { id: string; itemVariantId: string; itemVariant: RefName; orderedQuantity: string; receivedQuantity: string; openQuantity: string; unit: string }
type Order = { id: string; orderNumber: string; supplierName: string | null; status: string; createdAt: string; lines: Line[] }
type DraftLine = { key: string; itemVariantId: string; orderedQuantity: string; unit: string }
const blank = (): DraftLine => ({ key: crypto.randomUUID(), itemVariantId: '', orderedQuantity: '', unit: '' })

export default function Receiving({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [siteId, setSiteId] = useState(session.catalog.sites[0]?.id ?? '')
  const site = session.catalog.sites.find(s => s.id === siteId)
  const list = useSiteList<Order>('/workspace/purchase-orders', siteId, session, onExpired)
  const [creating, setCreating] = useState(false)
  const [orderNumber, setOrderNumber] = useState('')
  const [supplier, setSupplier] = useState('')
  const [lines, setLines] = useState<DraftLine[]>(() => [blank()])
  const [expanded, setExpanded] = useState('')
  const [receiptLine, setReceiptLine] = useState('')
  const [locationId, setLocationId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const retryRef = useRef<{ signature: string; key: string } | null>(null)
  const expandedOrder = list.data?.rows.find(o => o.id === expanded)
  const line = expandedOrder?.lines.find(l => l.id === receiptLine)
  function failed(e: unknown) {
    if (e instanceof ApiError && e.status === 401) onExpired()
    else setError(errorText(e))
  }
  function updateLine(key: string, data: Partial<DraftLine>) { setLines(previous => previous.map(l => l.key === key ? { ...l, ...data } : l)) }
  function changeSite(id: string) {
    setSiteId(id); list.setPage(1); setExpanded(''); setReceiptLine(''); setLocationId(''); setNotice(''); setError(''); setCreating(false); retryRef.current = null
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || !siteId) return
    if (!orderNumber.trim() || lines.some(l => !l.itemVariantId || !l.unit.trim() || !validQuantity(l.orderedQuantity))) {
      setError('Complete the order number and all item lines with valid positive quantities.'); return
    }
    setBusy(true); setError(''); setNotice('')
    try {
      await request<Order>('/purchase-orders', session.token, { siteId, orderNumber: orderNumber.trim(), supplierName: supplier.trim(),
        lines: lines.map(l => ({ itemVariantId: l.itemVariantId, unit: l.unit.trim(), orderedQuantity: l.orderedQuantity.trim() })),
      })
      setNotice('Purchase order created.'); setOrderNumber(''); setSupplier(''); setLines([blank()]); setCreating(false); setExpanded(''); list.setPage(1); list.reload()
    } catch (e) { failed(e) } finally { setBusy(false) }
  }
  async function receive(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!expandedOrder || !line || !locationId || busy) return
    if (!validQuantity(quantity)) { setError('Enter a positive received quantity.'); return }
    setBusy(true); setError(''); setNotice('')
    const body = { purchaseOrderLineId: line.id, locationId, quantity: quantity.trim(), reference: reference.trim() }
    const signature = JSON.stringify([expandedOrder.id, body])
    if (retryRef.current?.signature !== signature) retryRef.current = { signature, key: crypto.randomUUID() }
    try {
      await request('/purchase-orders/' + encodeURIComponent(expandedOrder.id) + '/receipts', session.token, { ...body, idempotencyKey: retryRef.current.key })
      retryRef.current = null
      setQuantity(''); setReference(''); setReceiptLine(''); setNotice('Receipt posted. Stock and order balances have been updated.'); list.reload()
    } catch (e) { failed(e) } finally { setBusy(false) }
  }
  return <div className="sw-page">
    <div className="sw-heading"><div><h1>Purchase receiving</h1><p>Manage purchase orders, record partial or full receipts and review open quantities.</p></div><button className="sw-primary" disabled={!site || !session.catalog.items.length || busy} onClick={() => { setCreating(!creating); setError(''); setNotice('') }}>{creating ? 'Close form' : '+ New purchase order'}</button></div>
    <div className="sw-toolbar"><label>Assigned site<select value={siteId} disabled={busy} onChange={e => changeSite(e.target.value)}><option value="">Select site</option>{session.catalog.sites.map(s => <option key={s.id} value={s.id}>{s.name} · {s.code}</option>)}</select></label><button className="sw-secondary" disabled={!site || busy || list.loading} onClick={list.reload}>Refresh orders</button></div>
    <Message error={error || list.error} notice={notice} />
    {!site && <p className="sw-empty">No assigned site is available. Ask the administrator to assign your site.</p>}
    {creating && site && <Panel title="New purchase order" detail={'Receiving site: ' + site.name}>
      <form onSubmit={create} className="sw-form">
        <fieldset disabled={busy}>
          <div className="sw-form-grid"><label>Purchase order number<input required value={orderNumber} onChange={e => setOrderNumber(e.target.value)} placeholder="e.g. PO-2026-001" /></label><label>Supplier name<input value={supplier} onChange={e => setSupplier(e.target.value)} placeholder="Optional" /></label></div>
          {lines.map((draft, i) => <div className="sw-draft" key={draft.key}>
            <div className="sw-inline"><strong>Order line {i + 1}</strong>{lines.length > 1 && <button type="button" className="sw-text-button" onClick={() => setLines(old => old.filter(l => l.key !== draft.key))}>Remove line</button>}</div>
            <ItemSelect label={'Item (line ' + (i + 1) + ')'} items={session.catalog.items} value={draft.itemVariantId} onChange={id => updateLine(draft.key, { itemVariantId: id, unit: session.catalog.items.find(x => x.id === id)?.baseUnit ?? '' })} />
            <div className="sw-form-grid"><label>Ordered quantity<input required inputMode="decimal" value={draft.orderedQuantity} onChange={e => updateLine(draft.key, { orderedQuantity: e.target.value })} /></label><label>Order unit<input required value={draft.unit} onChange={e => updateLine(draft.key, { unit: e.target.value })} /></label></div>
          </div>)}
          <small className="sw-muted">Use the item base unit or an existing approved conversion. The server validates quantities and units.</small>
          <div className="sw-actions"><button type="button" className="sw-secondary" onClick={() => setLines(old => [...old, blank()])}>+ Add item line</button><button className="sw-primary" type="submit">{busy ? 'Saving…' : 'Create purchase order'}</button></div>
        </fieldset>
      </form>
    </Panel>}
    {site && <Panel title="Purchase orders" detail="Select an order below to view each line or record a receipt.">
      <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Order number</th><th>Supplier</th><th>Created</th><th>Lines</th><th>Status</th><th>Action</th></tr></thead><tbody>
        {list.data?.rows.map(order => <tr key={order.id}><td className="sw-emphasis">{order.orderNumber}</td><td>{order.supplierName || 'Not specified'}</td><td>{dateText(order.createdAt)}</td><td>{order.lines.length}</td><td><Status value={order.status} /></td><td><button className="sw-text-button" disabled={busy} onClick={() => { setExpanded(order.id); setReceiptLine(''); setError(''); setNotice('') }}>View order</button></td></tr>)}
        {!list.data?.rows.length && <tr><td colSpan={6} className="sw-empty">{list.loading ? 'Loading purchase orders…' : list.error ? 'Orders could not be loaded.' : 'No purchase orders at this site.'}</td></tr>}
      </tbody></table></div>
      {list.data && <Pagination page={list.page} total={list.data.total} pageSize={list.data.pageSize} change={n => { setExpanded(''); setReceiptLine(''); list.setPage(n) }} />}
      {expandedOrder && <div className="sw-detail">
        <div className="sw-inline"><div><h3>{expandedOrder.orderNumber}</h3><p className="sw-muted">Receive against an individual order line.</p></div><button type="button" className="sw-text-button" onClick={() => { setExpanded(''); setReceiptLine('') }} disabled={busy}>Close details</button></div>
        <div className="sw-table-scroll"><table className="sw-table"><thead><tr><th>Item</th><th>Ordered</th><th>Received</th><th>Open</th><th>Action</th></tr></thead><tbody>
          {expandedOrder.lines.map(l => <tr key={l.id}><td><strong>{l.itemVariant.name}</strong><small className="sw-code">{l.itemVariant.code}</small></td><td>{l.orderedQuantity} {l.unit}</td><td>{l.receivedQuantity} {l.unit}</td><td className="sw-emphasis">{l.openQuantity} {l.unit}</td><td><button className="sw-text-button" disabled={busy || !/[1-9]/.test(l.openQuantity) || !site.locations.length} onClick={() => { setReceiptLine(l.id); setLocationId(site.locations[0]?.id ?? ''); setQuantity(''); setReference(''); setError(''); setNotice('') }}>Record receipt</button></td></tr>)}
        </tbody></table></div>
        {line && <form className="sw-form sw-receipt" onSubmit={receive}><fieldset disabled={busy}>
          <h3>Receive {line.itemVariant.name}</h3><p className="sw-muted">Open quantity: {line.openQuantity} {line.unit}. The server rejects over-receipts.</p>
          <div className="sw-form-grid"><label>Storage location<select required value={locationId} onChange={e => setLocationId(e.target.value)}><option value="">Location</option>{site.locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label><label>Received quantity ({line.unit})<input value={quantity} required inputMode="decimal" onChange={e => setQuantity(e.target.value)} /></label></div>
          <label>Receipt reference<input value={reference} onChange={e => setReference(e.target.value)} placeholder="Optional delivery note reference" /></label>
          <div className="sw-actions"><button type="button" className="sw-secondary" onClick={() => setReceiptLine('')}>Cancel</button><button className="sw-primary" type="submit">{busy ? 'Posting…' : 'Post receipt'}</button></div>
        </fieldset></form>}
      </div>}
    </Panel>}
  </div>
}
