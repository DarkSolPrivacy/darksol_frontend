import { useEffect, useState } from 'react'
import { ArrowUpRight, CircleHelp } from 'lucide-react'
import { PRIVACY_POOLS, SOON_CLUES, outsideSummary, privacyTiles, ruleRows } from './pool-privacy.js'


/** A "?" that shows what a figure means on hover or tap, so the page itself stays short. */
export function Hint({ text }) {
  return <button type="button" className="hint" aria-label={text} data-tooltip={text}><CircleHelp /></button>
}

// GET /api/pool-privacy for the dashboard's pool and range, every 30 s like the
// rest of the page. Null when the backend has no stats for it: then the section
// stays hidden instead of showing zeros. While another pool or range loads, the
// last stats stay on screen, marked stale, so switching tabs neither empties the
// page nor scrolls it; kept outside the component to survive a visit to NEAR CI.
let lastShown = null
function usePoolPrivacy(protocol, range) {
  const key = `${protocol}:${range}`
  const [shown, setShown] = useState(lastShown)
  useEffect(() => {
    if (!PRIVACY_POOLS.includes(protocol)) { setShown(null); return undefined }
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(`/api/pool-privacy?protocol=${protocol}&interval=${range.toLowerCase()}`, { signal: controller.signal })
        lastShown = response.ok ? { key, stats: await response.json() } : null
        setShown(lastShown)
      } catch (error) { if (error.name !== 'AbortError') setShown(null) }
    }
    load(); const timer = setInterval(load, 30_000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [protocol, range, key])
  return shown && { stats: shown.stats, stale: shown.key !== key }
}

// The top of a privacy view: `aside` (the bank & exchange ring) on the left, when
// it has data, beside the headline tiles.
function PrivacyTop({ aside, title, tiles }) {
  return <div className="privacyTop">
    {aside}
    <div className="privacyGives">
      <div className="sectionTitle"><h2>{title}</h2></div>
      <section className="activityMetrics privacyMetrics">{tiles.map(({ label, value, note: small, hint }) => <div className="metric" key={label}><p>{label}<Hint text={hint} /></p><strong>{value}</strong><small>{small}</small></div>)}</section>
    </div>
  </div>
}

export default function PoolPrivacy({ protocol, range, aside }) {
  const shown = usePoolPrivacy(protocol, range)
  if (!shown) return null
  const { stats, stale } = shown
  const rules = ruleRows(stats)
  const outside = outsideSummary(stats.outside24h)
  return <section className={`poolPrivacy${stale ? ' stale' : ''}`} aria-label="Pool privacy" aria-busy={stale}>
    <PrivacyTop aside={aside} title="What gives withdrawals away" tiles={privacyTiles(stats)} />
    <div className="analyticsRow">
      <section className="panel privacyRules">
        <div className="panelHead"><div><h2>Why one wallet stood out</h2><p>The rule that pointed to one wallet</p></div><a className="ghost" href="/trace">Trace one <ArrowUpRight /></a></div>
        {rules.length ? <div className="privacyBars">{rules.map(({ rule, name, count, width }) => <div className={rule} key={rule}><span>{name}</span><i><b style={{ width: `${width}%` }} /></i><strong>{count.toLocaleString('en-US')}</strong></div>)}</div> : <div className="empty smallEmpty">No strongest candidate in this window</div>}
      </section>
      <section className="panel privacyOutside">
        <div className="panelHead"><div><h2>Met outside the pool<Hint text="People often withdraw to a fresh wallet, then need SOL in it for fees. The easiest place to get it is their own deposit wallet. One small transfer between the two ties them together, however carefully the pool was used." /></h2><p>Recipients of the last 24 hours’ withdrawals</p></div></div>
        <div className="privacyHeadline"><strong>{outside.value}</strong><span>{outside.note}</span></div>
        {outside.parts.length > 0 && <ul className="privacyParts">{outside.parts.map(({ key, label, count }) => <li className={key} key={key}><span>{label}</span><b>{count.toLocaleString('en-US')}</b></li>)}</ul>}
      </section>
    </div>
    <p className="privacySoon"><span>Coming soon</span>{SOON_CLUES.map(({ title, text }) => <em key={title} data-tooltip={text} tabIndex={0}>{title}</em>)}</p>
  </section>
}

const CI_RULES = [
  ['same_account', 'Back to the same account'],
  ['value', 'Only entry of that dollar value'],
  ['exact_amount', 'Same token and amount'],
  ['solver_leg', 'Solver paid in the input token'],
  ['same_address', 'Withdrawn to the depositor’s wallet'],
]
const CI_SENDS = [['exact', 'now', 'Exact, now'], ['keep', '6h', 'Keep part, 6 h'], ['keep', '24h', 'Keep part, 24 h'], ['balance', 'now', 'From balance']]
const pct = (part, whole) => whole ? `${Math.round(100 * part / whole)}%` : '—'

/**
 * NEAR Confidential Intents on the analytics page (darksol-backend
 * docs/NEAR_CI.md): what the linker pairs over the CI Treasury's public flows,
 * and how often a typical DarkSol send would be traced. GET /api/near-ci/stats.
 */
// One request per page load, started when /analytics opens (loadNearCiStats),
// so the NEAR CI tab shows at once instead of emptying and scrolling the page.
// A failure retries on the next call.
let ciStats = null, ciRequest = null
export function loadNearCiStats() {
  ciRequest ??= fetch('/api/near-ci/stats').then((response) => (response.ok ? response.json() : Promise.reject(new Error('unavailable'))))
    .then((data) => (ciStats = data), (error) => { ciRequest = null; throw error })
  return ciRequest
}

export function NearCiPrivacy({ aside }) {
  const [stats, setStats] = useState(ciStats)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    loadNearCiStats().then((data) => { if (live) setStats(data) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [])
  if (!stats) return failed ? <section className="notice"><span>NEAR CI measurements are still loading; try again in a few minutes.</span></section> : null
  const days = Math.round((Date.parse(stats.window.to) - Date.parse(stats.window.from)) / 86_400_000)
  const max = Math.max(1, ...CI_RULES.map(([rule]) => stats.rules[rule] ?? 0))
  const tiles = [
    { label: 'Exit paired with its entry', value: pct(stats.paired, stats.considered), note: `${stats.paired.toLocaleString('en-US')} of ${stats.considered.toLocaleString('en-US')}`, hint: 'Exits where one public clue points to exactly one entry: the same account, a solver payment, the same amount, or the only entry of that dollar value in the 5 minutes before.' },
    { label: 'Back to the same account', value: pct(stats.rules.same_account, stats.considered), note: 'within 5 minutes', hint: 'The money came back out to the very account that put it in. For these swaps the confidential pool hid nothing.' },
    { label: 'Only look-alike nearby', value: pct(stats.rules.value, stats.considered), note: 'within 2% in dollars, 5 minutes', hint: 'No other entry of a similar dollar value in the 5 minutes before the exit, whatever the token.' },
    { label: 'User entries', value: stats.entries.toLocaleString('en-US'), note: `$${Math.round(stats.volumeUsd / 1e6).toLocaleString('en-US')}M in ${days} days`, hint: 'Deposits into the CI Treasury by accounts other than market makers.' },
  ]
  return <section className="poolPrivacy" aria-label="NEAR CI privacy">
    <PrivacyTop aside={aside} title="What gives NEAR CI swaps away" tiles={tiles} />
    <div className="analyticsRow">
      <section className="panel privacyRules">
        <div className="panelHead"><div><h2>Why one entry stood out</h2><p>The clue that paired an exit with its entry</p></div></div>
        <div className="privacyBars">{CI_RULES.map(([rule, name]) => <div className={rule} key={rule}><span>{name}</span><i><b style={{ width: `${Math.round(100 * (stats.rules[rule] ?? 0) / max)}%` }} /></i><strong>{(stats.rules[rule] ?? 0).toLocaleString('en-US')}</strong></div>)}</div>
      </section>
      <section className="panel privacyOutside">
        <div className="panelHead"><div><h2>A DarkSol send through it<Hint text="Simulated sends on the same data: a fresh 1Click account in and another out, the same token, as DarkSol sends. Traced means a clue above, or an observer who knows DarkSol's strategies, named the send's entry." /></h2><p>Share of simulated sends traced</p></div></div>
        <table className="ciSends"><thead><tr><th />{CI_SENDS.map(([, , label]) => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{stats.examples.map(({ asset, amount, cells }) => <tr key={asset}><th>{amount} {asset}</th>{CI_SENDS.map(([strategy, wait, label]) => {
            const cell = cells.find((one) => one.strategy === strategy && one.wait === wait)
            return <td key={label}>{cell?.sends ? pct(cell.traced, cell.sends) : '—'}</td>
          })}</tr>)}</tbody></table>
      </section>
    </div>
    <p className="privacyNote">Measured from the public flows of the CI Treasury on intents.near. CI hides who paid whom only from the public: 1Click, which runs the swaps, and the permissioned validators of NEAR’s private chain see every transfer.</p>
  </section>
}
