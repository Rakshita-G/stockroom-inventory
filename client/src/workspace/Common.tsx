import { useState } from 'react'
import type { ReactNode } from 'react'
import type { Item } from './api'

export function Message({ error, notice }: { error?: string; notice?: string }) {
  return <>{error && <p className="sw-message sw-error" role="alert">{error}</p>}{notice && <p className="sw-message sw-success" role="status">{notice}</p>}</>
}
export function Status({ value }: { value: string }) {
  const color = ['RECEIVED', 'APPROVED', 'NO_DIFFERENCE', 'POSTED', 'ENABLED'].includes(value) ? 'green' : ['PENDING', 'PARTIALLY_RECEIVED', 'PENDING_APPROVAL', 'NOT_ENABLED'].includes(value) ? 'amber' : 'neutral'
  return <span className={'sw-status sw-' + color}>{value.replace(/_/g, ' ')}</span>
}
export function Pagination({ page, total, pageSize, change }: { page: number; total: number; pageSize: number; change: (n: number) => void }) {
  return <div className="sw-pagination"><span>{total === 0 ? '0 records' : `Page ${page} of ${Math.max(1, Math.ceil(total / pageSize))} · ${total} records`}</span><div><button type="button" className="sw-secondary" disabled={page === 1} onClick={() => change(page - 1)}>Previous</button><button type="button" className="sw-secondary" disabled={page * pageSize >= total} onClick={() => change(page + 1)}>Next</button></div></div>
}
export function ItemSelect({ items, value, onChange, label = 'Item' }: { items: Item[]; value: string; onChange: (id: string) => void; label?: string }) {
  const [search, setSearch] = useState('')
  const filtered = items.filter(i => i.id === value || (i.code + ' ' + i.name).toLowerCase().includes(search.trim().toLowerCase()))
  return <div className="sw-item-select">
    <label>Find {label.toLowerCase()}<input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name or code" /></label>
    <label>{label}<select aria-label={label} required value={value} onChange={e => onChange(e.target.value)}><option value="">Choose an item</option>{filtered.map(item => <option key={item.id} value={item.id}>{item.name} · {item.code}</option>)}</select></label>
  </div>
}
export function Panel({ title, children, detail }: { title: string; children: ReactNode; detail?: string }) {
  return <section className="sw-panel"><div className="sw-panel-title"><h2>{title}</h2>{detail && <p>{detail}</p>}</div>{children}</section>
}
