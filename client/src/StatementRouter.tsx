import App from './App'
import { lazy, Suspense, useEffect } from 'react'

const SecondsScrapStatement = lazy(() => import('./SecondsScrapStatement'))
const LiveStock = lazy(() => import('./LiveStock'))

export default function StatementRouter() {
  const path = window.location.pathname.replace(/\/$/, '')
  useEffect(() => {
    const page = path === '/live-stock' ? 'Live stock'
      : path === '/seconds-scrap-statement' ? 'Seconds & scrap statement'
      : 'Inventory overview'
    document.title = page + ' | StockRoom'
  }, [path])

  if (path === '/live-stock') {
    return <Suspense fallback={<main>Loading live stock…</main>}><LiveStock /></Suspense>
  }
  if (path === '/seconds-scrap-statement') {
    return <Suspense fallback={<main>Loading statement…</main>}><SecondsScrapStatement /></Suspense>
  }
  return <App />
}
