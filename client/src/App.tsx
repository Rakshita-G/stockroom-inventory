import './App.css'

const supportingWorkflows = [
  { name: 'Item master & imports', description: 'Excel loading, validation and duplicate detection.' },
  { name: 'Purchase receiving', description: 'Purchase orders, partial receipts and open quantities.' },
  { name: 'Stock counts', description: 'Physical counts and approval of adjustments.' },
  { name: 'Cutting & regrading', description: 'Offcut traceability, stock grades and approval rules.' },
]

function App() {
  return (
    <div className="sr-home">
      <aside className="sr-rail">
        <a className="sr-brand" href="/" aria-label="StockRoom home">
          <span className="sr-mark" aria-hidden="true"><i /><i /><i /><i /></span>
          <span><strong>StockRoom</strong><small>Inventory management</small></span>
        </a>
        <nav className="sr-nav" aria-label="Main navigation">
          <span className="sr-nav-label">Workspace</span>
          <a className="sr-current" href="/" aria-current="page"><span aria-hidden="true">⌂</span> Overview</a>
          <a href="/live-stock"><span aria-hidden="true">▤</span> Live stock</a>
          <a href="/seconds-scrap-statement"><span aria-hidden="true">▧</span> Seconds &amp; scrap</a>
          <span className="sr-nav-label sr-nav-spaced">Reference</span>
          <a href="#workflows"><span aria-hidden="true">≡</span> Inventory workflows</a>
        </nav>
        <div className="sr-rail-footer">
          <span className="sr-shield" aria-hidden="true">✓</span>
          <div><strong>Company-scoped access</strong><p>Sign in to a module to access your assigned inventory.</p></div>
        </div>
      </aside>

      <div className="sr-workspace">
        <header className="sr-topbar">
          <span>StockRoom <span className="sr-slash">/</span> <strong>Overview</strong></span>
          <a className="sr-top-link" href="/live-stock">Open inventory <span aria-hidden="true">→</span></a>
        </header>
        <main className="sr-content" id="main">
          <div className="sr-heading">
            <h1>Inventory overview</h1>
            <p>Monitor stock, review movements and prepare inventory reports.</p>
          </div>

          <section className="sr-hero" aria-labelledby="live-title">
            <div className="sr-hero-copy">
              <h2 id="live-title">Live stock dashboard</h2>
              <p>View stock balances by site, location and item. Track receipts and issues as they happen, with good stock, seconds, scrap and offcuts kept separate.</p>
              <a className="sr-primary" href="/live-stock">Open live stock <span aria-hidden="true">→</span></a>
              <small>Sign in with your assigned staff account.</small>
            </div>
            <div className="sr-stock-preview" aria-label="Stock categories available in the live stock dashboard">
              <div className="sr-preview-heading"><strong>Stock categories</strong><span>View by item</span></div>
              <div className="sr-preview-row"><i className="sr-grade-dot sr-green" /><div><strong>Good stock</strong><span>Available full pieces</span></div><span className="sr-preview-tag">Sellable</span></div>
              <div className="sr-preview-row"><i className="sr-grade-dot sr-amber" /><div><strong>Seconds</strong><span>Damaged, separately valued</span></div><span className="sr-preview-tag">Separate</span></div>
              <div className="sr-preview-row"><i className="sr-grade-dot sr-red" /><div><strong>Scrap</strong><span>Excluded from good stock</span></div><span className="sr-preview-tag">Excluded</span></div>
              <div className="sr-preview-row"><i className="sr-grade-dot sr-blue" /><div><strong>Offcuts</strong><span>Individual pieces and lengths</span></div><span className="sr-preview-tag">Separate</span></div>
              <div className="sr-preview-footer">Actual quantities appear after sign-in.</div>
            </div>
          </section>

          <section className="sr-report" aria-labelledby="report-title">
            <div className="sr-report-icon" aria-hidden="true"><span /><span /><span /><span /></div>
            <div className="sr-report-copy">
              <h2 id="report-title">Seconds &amp; scrap statement</h2>
              <p>Review damaged stock by date, site and category, with documented valuations and printable A4 output for authorized staff.</p>
            </div>
            <a href="/seconds-scrap-statement" className="sr-secondary">View statement <span aria-hidden="true">→</span></a>
          </section>

          <section className="sr-workflows" id="workflows" aria-labelledby="workflow-title">
            <div className="sr-section-heading">
              <h2 id="workflow-title">Other inventory workflows</h2>
              <p>Backend capabilities; dedicated screens are not available from this homepage yet.</p>
            </div>
            <div className="sr-grid">
              {supportingWorkflows.map((workflow) => (
                <article className="sr-workflow" key={workflow.name}>
                  <h3>{workflow.name}</h3>
                  <p>{workflow.description}</p>
                </article>
              ))}
            </div>
          </section>

        </main>
      </div>
    </div>
  )
}

export default App
