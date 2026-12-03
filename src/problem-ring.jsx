import { useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { LOGOS } from '../protocols/registry.js'

const SUPPORT_BOT = 'https://t.me/darksolapp_bot'

// Monochrome marks from Simple Icons (CC0), on a 24×24 grid. Bridge has none there.
const MARKS = {
  revolut: 'M20.9133 6.9566C20.9133 3.1208 17.7898 0 13.9503 0H2.424v3.8605h10.9782c1.7376 0 3.177 1.3651 3.2087 3.043.016.84-.2994 1.633-.8878 2.2324-.5886.5998-1.375.9303-2.2144.9303H9.2322a.2756.2756 0 0 0-.2755.2752v3.431c0 .0585.018.1142.052.1612L16.2646 24h5.3114l-7.2727-10.094c3.6625-.1838 6.61-3.2612 6.61-6.9494zM6.8943 5.9229H2.424V24h4.4704z',
  wise: 'M6.488 7.469 0 15.05h11.585l1.301-3.576H7.922l3.033-3.507.01-.092L8.993 4.48h8.873l-6.878 18.925h4.706L24 .595H2.543l3.945 6.874Z',
  n26: 'M0 3.803v1.195h7.436V3.803H0zM12.69 7.29c-2.034 0-3.038 1.252-3.038 2.684 0 .234.027.468.092.728l1.393.135a3.697 3.697 0 0 1-.09-.793c0-1.072.71-1.586 1.598-1.586.866 0 1.507.485 1.507 1.652 0 1.186-.58 1.995-1.464 2.88-.925.923-2.4 2.027-3.112 2.534v1.092h6.135v-1.195h-4.168c.695-.48 1.69-1.279 2.133-1.72.502-.503 1.931-1.794 1.931-3.636 0-1.903-1.24-2.775-2.918-2.775zm8.34 0c-1.976 0-3.454 1.517-3.454 4.916 0 3.017 1.233 4.508 3.356 4.508 1.754 0 3.068-1.198 3.068-3.172 0-1.542-.823-3.066-2.793-3.066-1.1 0-1.884.51-2.281 1.263 0-1.78.62-3.33 2.094-3.33.937 0 1.309.538 1.507 1.422l1.366-.271c-.321-1.527-1.292-2.27-2.864-2.27zM.075 7.389v9.228h1.33v-6.312c0-.56-.013-.898-.039-1.223h.026c.136.372.298.699.539 1.123l3.732 6.412h1.69V7.39H6.04v6.31c0 .56.013.898.04 1.223h-.028a7.252 7.252 0 0 0-.537-1.123L1.783 7.389H.076zm20.817 4.185c1.114 0 1.744.822 1.744 1.992 0 1.256-.717 2.034-1.701 2.034-1.09 0-1.843-1.001-1.973-2.329.33-1.133 1.063-1.697 1.93-1.697zM0 19.008v1.19h7.436v-1.19H0z',
  binance: 'M16.624 13.9202l2.7175 2.7154-7.353 7.353-7.353-7.352 2.7175-2.7164 4.6355 4.6595 4.6356-4.6595zm4.6366-4.6366L24 12l-2.7154 2.7164L18.5682 12l2.6924-2.7164zm-9.272.001l2.7163 2.6914-2.7164 2.7174v-.001L9.2721 12l2.7164-2.7154zm-9.2722-.001L5.4088 12l-2.6914 2.6924L0 12l2.7164-2.7164zM11.9885.0115l7.353 7.329-2.7174 2.7154-4.6356-4.6356-4.6355 4.6595-2.7174-2.7154 7.353-7.353z',
}
// Clockwise from 12 o'clock, 60° each; every other platform is Others.
const SLICES = [['other', 'Others'], ['revolut', 'Revolut'], ['binance', 'Binance'], ['n26', 'N26'], ['bridge', 'Bridge'], ['wise', 'Wise']]
const C = 120, OUTER = 116, INNER = 70, MID = (OUTER + INNER) / 2, GAP = 1.2

const rad = (deg) => deg * Math.PI / 180
const at = (deg, radius) => [C + radius * Math.sin(rad(deg)), C - radius * Math.cos(rad(deg))].map((n) => n.toFixed(2))
const sector = (from, to) => `M${at(from, OUTER)} A${OUTER} ${OUTER} 0 0 1 ${at(to, OUTER)} L${at(to, INNER)} A${INNER} ${INNER} 0 0 0 ${at(from, INNER)}Z`

// One request per page load, shared by every pool's ring; a failure retries on the next mount.
let cached = null, request = null
function useProblemReports() {
  const [reports, setReports] = useState(cached)
  useEffect(() => {
    let live = true
    request ??= fetch('/api/problem-reports').then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data) => (cached = data), () => (request = null))
    request.then((data) => { if (live && data) setReports(data) })
    return () => { live = false }
  }, [])
  return reports
}

const incidentsOf = (platforms, key) => (key === 'other'
  ? Object.entries(platforms).reduce((sum, [id, count]) => sum + (SLICES.some(([slice]) => slice === id) ? 0 : count), 0)
  : platforms[key] ?? 0)
const words = (count) => (count ? `${count} ${count === 1 ? 'incident' : 'incidents'} recently` : 'No incidents')

/**
 * Where the pool's money ran into trouble (darksol-backend docs/PROBLEM_REPORTS.md):
 * a ring of banks and exchanges around the pool's glowing logo. Pointing at a
 * platform lights it and shows its count in a box beside it.
 */
export default function ProblemRing({ protocol, name }) {
  const reports = useProblemReports()
  const [active, setActive] = useState(null)
  const pool = reports?.protocols?.[protocol]
  if (!pool) return null
  const logo = LOGOS[protocol]?.src
  const index = SLICES.findIndex(([key]) => key === active)
  const shown = index >= 0 && incidentsOf(pool.platforms, active)
  // The box sits just outside the ring, pushed away from it along the slice's middle.
  const angle = rad(index * 60 + 30), [bx, by] = at(index * 60 + 30, OUTER + 8).map(Number)
  return <section className="problemRing" aria-label="Bank and exchange problems">
    <div className="sectionTitle"><h2>Bank &amp; exchange problems</h2></div>
    <div className="ringArea">
      <div className="problemFigure" onMouseLeave={() => setActive(null)}>
        <svg viewBox="0 0 240 240">
          {SLICES.map(([key, title], slice) => {
            const count = incidentsOf(pool.platforms, key), [x, y] = at(slice * 60 + 30, MID).map(Number)
            return <g key={key} className={`slice${active === key ? ' on' : ''}${count ? ' hit' : ''}`} tabIndex={0} role="img" aria-label={`${title}: ${words(count)}`}
              onMouseEnter={() => setActive(key)} onFocus={() => setActive(key)} onBlur={() => setActive(null)} onClick={() => setActive(key)}>
              <path className="sector" d={sector(slice * 60 + GAP, slice * 60 + 60 - GAP)} />
              {MARKS[key] ? <svg x={x - 13} y={y - 13} width="26" height="26" viewBox="0 0 24 24"><path className="mark" d={MARKS[key]} /></svg>
                : <text x={x} y={y}>{title}</text>}
            </g>
          })}
        </svg>
        <span className="poolMark" role="img" aria-label={`${name}: ${words(pool.incidents).toLowerCase()}`}>
          {logo ? <><img className="glow" src={logo} alt="" /><img src={logo} alt="" /></> : <em>{name.slice(0, 1)}</em>}
        </span>
        {index >= 0 && <p className="ringBox" aria-hidden="true" style={{ '--x': `${bx / 2.4}%`, '--y': `${by / 2.4}%`,
          '--dx': `${-50 + 50 * Math.sin(angle)}%`, '--dy': `${-50 - 50 * Math.cos(angle)}%` }}>
          <b>{SLICES[index][1]}</b>{shown ? <strong>{words(shown)}</strong> : <span>No incidents</span>}</p>}
      </div>
    </div>
    <a className="ringReport" href={SUPPORT_BOT} target="_blank" rel="noreferrer">Report <ArrowUpRight /></a>
  </section>
}
