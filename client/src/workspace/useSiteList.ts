import { useEffect, useState } from 'react'
import { request, errorText, ApiError } from './api'
import type { List, Session } from './api'

export function useSiteList<T>(endpoint: string, siteId: string, session: Session, onExpired: () => void, filters = '') {
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{ siteId: string; filters: string; page: number; revision: number; data: List<T> | null; error: string } | null>(null)
  useEffect(() => {
    if (!siteId) return
    const controller = new AbortController()
    const query = new URLSearchParams(filters)
    query.set('siteId', siteId); query.set('page', String(page))
    void request<List<T>>(endpoint + '?' + query.toString(), session.token, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ siteId, filters, page, revision, data, error: '' })
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) { onExpired(); return }
      setState({ siteId, filters, page, revision, data: null, error: errorText(error) })
    })
    return () => controller.abort()
  }, [endpoint, session.token, siteId, filters, page, revision, onExpired])
  const current = state?.siteId === siteId && state.filters === filters && state.page === page && state.revision === revision ? state : null
  return { page, setPage, data: current?.data ?? null, error: current?.error ?? '', loading: Boolean(siteId && !current), reload: () => setRevision(n => n + 1) }
}
