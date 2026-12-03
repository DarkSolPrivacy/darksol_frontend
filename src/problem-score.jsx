import { useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Hint } from './pool-privacy.jsx'

const SUPPORT_BOT = 'https://t.me/darksolapp_bot'
const ABOUT = 'Banks and exchanges like Revolut asking about, returning or closing accounts over money from this pool. Higher means more, more serious and more recent reports.'

// GET /api/problem-scores once per visit: reports are reviewed by hand, a few a
// week. Null until it answers, so the ring stays hidden rather than showing 0.
function useProblemScores() {
  const [scores, setScores] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/problem-scores', { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then(setScores, () => {})
    return () => controller.abort()
  }, [])
  return scores
}

const level = (score) => (score < 25 ? 'low' : score < 60 ? 'mid' : 'high')
function detail({ reports, platforms }, days) {
  if (!reports) return `No verified reports in the last ${days} days.`
  return `${reports} verified report${reports === 1 ? '' : 's'} in the last ${days} days: ${platforms.map(({ name, count }) => `${name} ${count}`).join(', ')}.`
}

/** The protocol's 0–100 bank and exchange problem score (darksol-backend docs/PROBLEM_REPORTS.md). */
export default function ProblemScore({ protocol }) {
  const scores = useProblemScores()
  const stats = scores?.protocols?.[protocol]
  if (!stats) return null
  const { score } = stats
  return <section className={`panel problemScore ${level(score)}`} aria-label="Bank and exchange problems">
    <svg viewBox="0 0 64 64" role="img" aria-label={`Problem score ${score} of 100`}>
      <circle className="track" cx="32" cy="32" r="28" />
      {score > 0 && <circle className="value" cx="32" cy="32" r="28" pathLength="100" strokeDasharray={`${score} 100`} transform="rotate(-90 32 32)" />}
      <text x="32" y="32">{score}</text>
    </svg>
    <h2>Bank &amp; exchange problems<Hint text={`${ABOUT} ${detail(stats, scores.windowDays)}`} /></h2>
    <a className="ghost" href={SUPPORT_BOT} target="_blank" rel="noreferrer">Report <ArrowUpRight /></a>
  </section>
}
