import App from './App'
import { lazy, Suspense } from 'react'

const SecondsScrapStatement = lazy(() => import('./SecondsScrapStatement'))

// Add one standalone route without changing the current application or its styles.
export default function StatementRouter() {
  if (window.location.pathname.replace(/\/$/, '') === '/seconds-scrap-statement') {
    return <Suspense fallback={<main>Loading statement…</main>}><SecondsScrapStatement /></Suspense>
  }

  return (
    <>
      <div style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 20 }}>
        <a href="/seconds-scrap-statement" style={{
          display: 'inline-block', padding: '10px 16px', borderRadius: 8,
          color: '#fff', background: '#174d42', fontWeight: 600,
          fontSize: 14, textDecoration: 'none',
        }}>
          Seconds &amp; scrap statement
        </a>
      </div>
      <App />
    </>
  )
}
