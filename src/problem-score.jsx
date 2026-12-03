import { useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { LOGOS } from '../protocols/registry.js'
import { Hint } from './pool-privacy.jsx'

const SUPPORT_BOT = 'https://t.me/darksolapp_bot'
const ABOUT = 'Banks and exchanges asking about, returning or closing accounts over money from this pool, from Reddit and support tickets. The logo glows when we looked and found nothing, gathers dust as reports pile up, and stays grey until someone has looked. Point at a platform for its reports.'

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

const at = (deg, radius) => [C + radius * Math.sin(deg * Math.PI / 180), C - radius * Math.cos(deg * Math.PI / 180)].map((n) => n.toFixed(2))
const sector = (from, to) => `M${at(from, OUTER)} A${OUTER} ${OUTER} 0 0 1 ${at(to, OUTER)} L${at(to, INNER)} A${INNER} ${INNER} 0 0 0 ${at(from, INNER)}Z`

// One request per page load, shared by every pool's ring; a failure retries on the next mount.
let cached = null, request = null
function useProblemScores() {
  const [scores, setScores] = useState(cached)
  useEffect(() => {
    let live = true
    request ??= fetch('/api/problem-scores').then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data) => (cached = data), () => (request = null))
    request.then((data) => { if (live && data) setScores(data) })
    return () => { live = false }
  }, [])
  return scores
}

function sliceStats(platforms, key) {
  const entries = key === 'other' ? Object.entries(platforms).filter(([id]) => !SLICES.some(([slice]) => slice === id)) : [[key, platforms[key]]]
  return entries.reduce((sum, [, stats]) => ({ incidents: sum.incidents + (stats?.incidents ?? 0), fine: sum.fine + (stats?.fine ?? 0) }), { incidents: 0, fine: 0 })
}
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
function words({ incidents, fine }, days) {
  if (!incidents && !fine) return 'No reports'
  return [incidents && plural(incidents, 'incident', 'incidents'), fine && `${plural(fine, 'person says', 'people say')} all good`].filter(Boolean).join(', ') + ` in the last ${days} days`
}
const SUMMARY = { none: 'not checked yet', good: 'no problems found', bad: 'problems reported' }

/**
 * Where the pool's money ran into trouble (darksol-backend docs/PROBLEM_REPORTS.md):
 * a ring of banks and exchanges around the pool's logo. The logo glows with no
 * problems found, gathers dust as they pile up, and stays grey before anyone looked.
 */
export default function ProblemScore({ protocol, name }) {
  const scores = useProblemScores()
  const [active, setActive] = useState(null)
  const pool = scores?.protocols?.[protocol]
  if (!pool) return null
  const logo = LOGOS[protocol]?.src
  const days = scores.windowDays
  const shown = active && sliceStats(pool.platforms, active)
  const label = active && SLICES.find(([key]) => key === active)[1]
  return <section className="problemScore" aria-label="Bank and exchange problems">
    <div className="sectionTitle"><h2>Bank &amp; exchange problems<Hint text={ABOUT} /></h2><a className="ghost" href={SUPPORT_BOT} target="_blank" rel="noreferrer">Report <ArrowUpRight /></a></div>
    <div className="panel problemRing">
      <div className="problemFigure" onMouseLeave={() => setActive(null)}>
        <svg viewBox="0 0 240 240">
          {SLICES.map(([key, title], index) => {
            const stats = sliceStats(pool.platforms, key), [x, y] = at(index * 60 + 30, MID).map(Number)
            return <g key={key} className={`slice${active === key ? ' on' : ''}${stats.incidents ? ' bad' : stats.fine ? ' good' : ''}`} tabIndex={0}
              role="img" aria-label={`${title}: ${words(stats, days)}`}
              onMouseEnter={() => setActive(key)} onFocus={() => setActive(key)} onBlur={() => setActive(null)} onClick={() => setActive(key)}>
              <path className="sector" d={sector(index * 60 + GAP, index * 60 + 60 - GAP)} />
              {MARKS[key] ? <svg x={x - 13} y={y - 13} width="26" height="26" viewBox="0 0 24 24"><path className="mark" d={MARKS[key]} /></svg>
                : <text x={x} y={y}>{title}</text>}
            </g>
          })}
        </svg>
        <div className={`ringCenter ${pool.state}`} role="img" aria-label={`${name}: ${SUMMARY[pool.state]}, ${words(pool, days).toLowerCase()}`}>
          {active ? <p className="ringNote"><b>{label}</b>
            {!shown.incidents && !shown.fine && <span>No reports</span>}
            {shown.incidents > 0 && <strong>{plural(shown.incidents, 'incident', 'incidents')}</strong>}
            {shown.fine > 0 && <span className="fine">{plural(shown.fine, 'person says', 'people say')} all good</span>}
            {shown.incidents + shown.fine > 0 && <small>last {days} days</small>}</p>
            : <span className="poolMark">
              {logo ? <img src={logo} alt="" /> : <em>{name.slice(0, 1)}</em>}
              {pool.state === 'bad' && logo && <i className="dust" style={{ opacity: (0.35 + 0.65 * pool.score / 100).toFixed(2), maskImage: `url(${logo})`, WebkitMaskImage: `url(${logo})` }} />}
            </span>}
        </div>
      </div>
    </div>
  </section>
}
