export type Location = { id: string; name: string; code: string }
export type Site = { id: string; name: string; code: string; locations: Location[] }
export type Item = { id: string; code: string; name: string; baseUnit: string }
export type Catalog = {
  company: { id: string; name: string }
  staff: { name: string; role: string }
  canPost: boolean
  sites: Site[]
  items: Item[]
}
export type Session = { token: string; catalog: Catalog; expiresAt: number }
export type List<T> = { total: number; page: number; pageSize: number; rows: T[] }
export type RefName = { name: string; code: string }
export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export function apiOrigin() {
  const url = new URL(String(import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? 'http://127.0.0.1:4000' : window.location.origin)))
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Configure VITE_API_BASE_URL with an HTTPS API origin (local HTTP is allowed).')
  }
  return url.origin
}

export async function request<T>(path: string, token?: string, body?: unknown, signal?: AbortSignal, method: 'POST' | 'PATCH' = 'POST'): Promise<T> {
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Invalid API path.')
  const res = await fetch(apiOrigin() + '/api' + path, {
    method: body === undefined ? 'GET' : method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal, cache: 'no-store', credentials: 'omit', redirect: 'error',
  })
  let data: unknown
  try { data = await res.json() } catch { throw new ApiError(res.status, 'API did not return JSON. Check the backend connection.') }
  if (!res.ok) {
    const msg = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : 'The request failed.'
    throw new ApiError(res.status, msg)
  }
  return data as T
}
export function errorText(error: unknown) {
  return error instanceof TypeError ? 'Could not reach the backend. Check the server and network.' : error instanceof Error ? error.message : 'Something went wrong.'
}
export function validQuantity(value: string, positive = true) {
  return /^\d{1,12}(?:\.\d{1,12})?$/.test(value.trim()) && (!positive || /[1-9]/.test(value))
}
export function dateText(value: string | null) {
  return value ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(value)) : '—'
}
