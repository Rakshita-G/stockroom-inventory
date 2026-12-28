import { useEffect, useRef, useState } from 'react'
import { ApiError, errorText, request } from './api'
import type { Session } from './api'

export function filterString(fields: Record<string, string>) {
  return new URLSearchParams(Object.entries(fields).filter(([,v]) => v !== '')).toString()
}
export function useScopedRead<T>(path: string, session: Session, onExpired: () => void) {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{ path: string; revision: number; data: T | null; error: string } | null>(null)
  useEffect(() => {
    if (!path) return
    const ctrl = new AbortController()
    void request<T>(path, session.token, undefined, ctrl.signal).then(data => {
      if (!ctrl.signal.aborted) setState({ path, revision, data, error: '' })
    }).catch((error: unknown) => {
      if (ctrl.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) { onExpired(); return }
      setState({ path, revision, data: null, error: errorText(error) })
    })
    return () => ctrl.abort()
  }, [path, session.token, revision, onExpired])
  const current = state?.path === path && state.revision === revision ? state : null
  return { data: current?.data ?? null, error: current?.error ?? '', loading: Boolean(path && !current), reload: () => setRevision(n => n + 1) }
}

export function useAction(session: Session, onExpired: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const active = useRef(false)
  // Retain the key on a failed response. Retrying the exact same operation
  // in this workspace session cannot create a second ledger mutation.
  const retry = useRef(new Map<string, string>())
  async function run<T>(path: string, body: Record<string, unknown>, options: { keyed?: boolean; method?: 'POST' | 'PATCH' } = {}): Promise<T | null> {
    if (active.current) return null
    active.current = true; setBusy(true); setError(''); setNotice('')
    const signature = JSON.stringify([path, body])
    const key = retry.current.get(signature) ?? crypto.randomUUID()
    if (options.keyed) retry.current.set(signature, key)
    try {
      const result = await request<T>(path, session.token, options.keyed ? { ...body, idempotencyKey: key } : body, undefined, options.method)
      retry.current.delete(signature)
      return result
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpired()
      else setError(errorText(e))
      return null
    } finally { active.current = false; setBusy(false) }
  }
  return { busy, error, notice, setError, setNotice, run, clear: () => { setError(''); setNotice('') } }
}

export function lengthScaled(value: string): bigint | null {
  const s = value.trim()
  if (!/^\d{1,6}(?:\.\d{1,6})?$/.test(s)) return null
  const [w, f = ''] = s.split('.')
  return BigInt(w) * 1_000_000n + BigInt(f.padEnd(6, '0'))
}
export function formatScaled(value: bigint, places = 6) {
  const n = value < 0n ? -value : value
  const scale = 10n ** BigInt(places)
  const f = (n % scale).toString().padStart(places, '0').replace(/0+$/, '')
  return (value < 0n ? '-' : '') + (n / scale).toString() + (f ? '.' + f : '')
}
