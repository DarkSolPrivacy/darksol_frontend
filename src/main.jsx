import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ArrowLeftRight, ArrowRight, ArrowUpRight, BadgePercent, BookOpen, Check, ChevronDown, CircleAlert, Clock3, Copy, Database, ExternalLink, Home, Link2, LogOut, Menu, Plus, ScanSearch, Shield, ShieldCheck, ShieldX, SlidersHorizontal, Wallet, X } from 'lucide-react'
import './styles.css'
import PaymentLinks, { PAUSED, POOLS, PoolPicker, PoolSort, forgetAccess, poolHint, rankPools, shieldToSelf, uncollectedTotals } from './payment-links.jsx'
import { PAYMENT_ASSETS, cloakMinimum } from './payment-assets.js'
import PaymentCheckout from './payment-checkout.jsx'
import TracePage from './traceability.jsx'
import PoolPrivacy, { NearCiPrivacy, loadNearCiStats } from './pool-privacy.jsx'
import { PRIVACY_POOLS } from './pool-privacy.js'
import ProblemRing from './problem-ring.jsx'
import { dropCampaignTags, recordPageView } from './page-views.js'
import { failureReason, markCohortSent, sessionCohort, syncNoTrackPreference, track } from './product-events.js'
import { noWalletLinks, reportSessionStarted, useWalletSession } from './wallet-session.js'
import { sanitizeAmount, sanitizeSolanaAddress, validateTransfer } from './transfer-validation.js'
import { swapEligibility } from './swap-routes.js'
import { usdText, useUsdPrices } from './token-price.js'
import { BRIDGE_CHAINS, bridgeChain, bridgeEligibility, sanitizeBridgeAddress, validateBridgeAddress } from './bridge-routes.js'
import {
  LOGOS as PROTOCOL_LOGOS, PROTOCOLS, PROVIDER_CAPABILITIES, listProtocols, resolveProtocolId,
} from '../protocols/registry.js'
import { TOKEN_DECIMALS, withdrawalFor } from '../protocols/shared/units.js'
import { NO_SOL_MESSAGE, explainFailure } from '../protocols/shared/network.js'
import { loadBrowserAdapter } from '../protocols/browser.js'
import { cancelScheduled, loadScheduled, saveScheduled, scheduledStatus } from './scheduled-send.js'
import { CONFIDENTIAL_POOLS, allWeak, bucketFor, formatWaitDuration, measuredPrivacy, sendOptions, shieldMoreOffer, simulationRequest, weakOffer, withSimulation } from './send-options.js'
import { useSimulation } from './use-privacy-analysis.js'
import { START, awaitsWallet, nextProgress } from './send-progress.js'
import { claimNewVisitorCount, isNewVisitor, loadPending, loadSettings, markVisited, savePending, saveSettings, scheduledReadyAt } from './send-settings.js'
import { preloadRoute } from './preload.js'
import { MeasuredSummary, PendingPayments, PrivateHint, PrivateOptions, SendSettings, ShieldMore, tokenText } from './private-options.jsx'
import { shieldPoolList } from './shield-pools.js'

// The pool selector used to hardcode which ids sit under which heading, and the
// bridge picker named privacycash directly. Both follow the manifests now.
const SOLANA_POOL_IDS = listProtocols({ chain: 'solana' }).map(({ id }) => id)
// Pools on /analytics: every one but Curvy, which the page no longer shows, some under shorter names.
const ANALYTICS_IDS = Object.keys(PROTOCOLS).filter((id) => id !== 'curvy')
const ANALYTICS_NAMES = { nearci: 'NEAR CI' }
const analyticsLabel = (id) => ANALYTICS_NAMES[id] ?? poolLabel(id)
const BRIDGE_PROTOCOL_ID = listProtocols({ capability: 'bridge' })[0]?.id || null
const SINGLE_RECIPIENT_IDS = listProtocols().filter(({ recipients }) => !recipients.multi).map(({ id }) => id)
const SHIELDED_POOL_IDS = listProtocols().filter(({ modules }) => modules.shieldedBalance).map(({ id }) => id)
const FROM_SHIELDED_IDS = SHIELDED_POOL_IDS.filter((id) => PROTOCOLS[id].send.fromShielded)
// With "Confidential transactions" on in the send settings, the send page also
// reads and pays from the confidential pools' balances (NEAR Confidential
// Intents). They are not live pools, so no other page lists them.
const CONFIDENTIAL_SHIELDED_IDS = [...SHIELDED_POOL_IDS, ...CONFIDENTIAL_POOLS.filter((id) => PROTOCOLS[id].modules.shieldedBalance)]
const CONFIDENTIAL_FROM_SHIELDED_IDS = CONFIDENTIAL_SHIELDED_IDS.filter((id) => PROTOCOLS[id].send.fromShielded)
const sourceName = (source) => source === 'links' ? 'Payment links' : PROTOCOLS[source]?.name || source
// A pool as people know it ("Privacy Cash", "Cloak"), not its manifest id.
const poolLabel = (id) => POOLS.find((pool) => pool.id === id)?.name ?? PROTOCOLS[id]?.name ?? id
// The last shielded reading per wallet address, shared by the wallet panel and
// the send form, so either shows it at once while a fresh read runs underneath.
const shieldedCache = new Map()

const optionModeOf = (option) => option.kind === 'later' ? 'later' : option.kind === 'balance' ? 'use' : option.kept > 0n ? 'keep' : 'standard'
const optionWaitOf = (option) => {
  if (option.kind === 'balance') return 'balance'
  if (['now', '6h', '12h', '24h'].includes(option.wait)) return option.wait
  const s = Number(option.waitSeconds)
  if (!Number.isFinite(s) || s <= 0) return 'now'
  return s <= 21_600 ? '6h' : s <= 43_200 ? '12h' : '24h'
}
const SESSION_PAGE = { home: 'home', analytics: 'analytics', payments: 'payment_links', checkout: 'pay', trace: 'trace' }

// Each pool's shielded balance for `wallet`: { state: loading | ready | locked |
// error, balances, spendable }, per pool id. Locked means the pool needs a
// signature: reading never asks the wallet to sign, reveal() does.
function useShieldedPools(wallet, active = true, ids = SHIELDED_POOL_IDS) {
  const address = wallet?.address
  const [state, setState] = useState({ address: null, pools: {} })
  const [status, setStatus] = useState('')
  const [round, setRound] = useState(0)
  const scan = useRef(null)
  const pools = state.address === address ? state.pools : shieldedCache.get(address) ?? {}

  useEffect(() => { if (state.address) shieldedCache.set(state.address, state.pools) }, [state])

  // Merges `next` into pool `id`'s entry, unless the scan it belongs to was dropped.
  function settle(id, signal, next) {
    if (signal.aborted) return
    setState((current) => {
      const base = current.address === address ? current.pools : shieldedCache.get(address) ?? {}
      return { address, pools: { ...base, [id]: { ...base[id], ...next } } }
    })
  }

  // Settles once the read ends, never rejecting.
  function read(id, prompt, signal) {
    settle(id, signal, { state: 'loading' })
    return loadBrowserAdapter(id)
      .then(async (adapter) => {
        const result = await adapter.shieldedBalances({ provider: wallet.provider, prompt, signal,
          onStatus: (message) => { if (!signal.aborted) setStatus(`${sourceName(id)} · ${message}`) } })
        // plan(asset, amounts): how a payment of these amounts would go out, when the pool can say.
        return result && { ...result, plan: adapter.planShieldedSend && ((asset, amounts) => adapter.planShieldedSend(result, asset, amounts)) }
      })
      .then((result) => settle(id, signal, result ? { state: 'ready', ...result } : { state: 'locked', balances: undefined, spendable: undefined, plan: undefined }),
        () => settle(id, signal, { state: 'error' }))
      .finally(() => { if (!signal.aborted) setStatus('') })
  }

  useEffect(() => {
    if (!active || !address) return undefined
    const controller = new AbortController()
    scan.current = controller
    for (const id of ids) read(id, false, controller.signal)
    return () => controller.abort()
  }, [active, address, round, ids])

  // Each pool asks the wallet to sign its own message: one prompt at a time,
  // then the reads (a first scan can take minutes) run side by side. A pool
  // whose signature was declined reads as locked again.
  const reveal = async () => {
    const { signal } = scan.current
    const closed = ids.filter((item) => ['locked', 'error'].includes(pools[item]?.state))
    if (closed.length) track('send_action', { action: 'shielded_balance_revealed', cohort: sessionCohort().cohort })
    for (const id of closed) settle(id, signal, { state: 'loading' })
    for (const id of closed) {
      const adapter = await loadBrowserAdapter(id).catch(() => null)
      if (!adapter?.unlockShielded) { await read(id, true, signal); continue }
      setStatus(`${sourceName(id)} · Approve the message in your wallet…`)
      await adapter.unlockShielded({ provider: wallet.provider }).catch(() => {})
      if (!signal.aborted) read(id, false, signal)
    }
  }
  // Reads the notes a pool's first scan skipped (Privacy Cash reads recent notes
  // first), then the balance again. A payment started meanwhile stops it.
  const rescan = async (id) => {
    const adapter = await loadBrowserAdapter(id).catch(() => null)
    if (!adapter?.rescanShielded) return
    const { signal } = scan.current
    setStatus(`${sourceName(id)} · Reading all notes…`)
    await adapter.rescanShielded({ provider: wallet.provider, onStatus: (message) => { if (!signal.aborted) setStatus(`${sourceName(id)} · ${message}`) } }).catch(() => {})
    if (signal.aborted) return
    setStatus('')
    shieldedCache.delete(address)
    setRound((value) => value + 1)
  }
  return { pools, status, reveal, rescan, refresh: () => setRound((value) => value + 1) }
}

// A pool whose first read of a tree covers its recent notes only says so, and
// offers the full read (protocols/privacycash/recent-scan.js).
function RecentNotesHint({ entry, assets, onRescan, busy, className }) {
  const recent = (entry?.state === 'ready' && entry.recent) || []
  if (!recent.some((asset) => assets.includes(asset))) return null
  return <p className={className}>Privacy Cash balance read from the pool’s last 100,000 notes. An older deposit is not counted yet.
    <button type="button" onClick={onRescan} disabled={busy}>Scan all notes</button></p>
}

// A route runs in the browser only if the protocol ships the module for it and
// declares that capability as actually executing, not merely documented.
function browserCanRun(protocolId, capability) {
  const manifest = protocolId ? PROTOCOLS[protocolId] : null
  if (!manifest) return false
  const module = capability === 'bridge' ? manifest.modules.bridge : manifest.modules.browser
  return Boolean(module && manifest[capability]?.execution === 'sdk')
}

const ASSETS = ['USDC', 'SOL', 'USDT']
// Bridging is offered as a fourth destination choice rather than a separate mode,
// so the amount and asset the user already entered carry straight over.
const BRIDGE_OPTION = 'BRIDGE'
const DESTINATION_OPTIONS = [...ASSETS, BRIDGE_OPTION]
const LOGOS = {
  assets: {
    USDC: { src: '/logos/usdc.svg', source: 'https://www.circle.com/pressroom' },
    SOL: { src: '/logos/sol.svg', source: 'https://solana.com/branding' },
    USDT: { src: '/logos/usdt.svg', source: 'https://tether.to/en/media/' },
  },
  protocols: PROTOCOL_LOGOS,
}
// Every state but pending and sent leaves the deposit shielded, so each offers Send now.
const DELIVERY_TEXT = {
  sent: 'Transfer delivered',
  failed: 'Delivery failed · funds are still shielded',
  expired: 'Delivery window passed · funds are still shielded',
  cancelled: 'Delivery cancelled · funds are still shielded',
  unknown: 'Delivery status unavailable · Send now checks the chain first',
}
const EMPTY_ASSETS = { USDC: 0, SOL: 0, USDT: 0 }
const EMPTY = { buckets: [], totals: { deposits: EMPTY_ASSETS, withdrawals: EMPTY_ASSETS, swapIn: EMPTY_ASSETS, swapOut: EMPTY_ASSETS, poolSize: EMPTY_ASSETS, count: 0, counts: { byAsset: EMPTY_ASSETS } }, poolState: { balances: EMPTY_ASSETS, usd: EMPTY_ASSETS, totalUsd: 0 }, externalFlows: {}, activity: { txCount: 0, uniqueAmounts: 0, amountDistribution: [], recentVolume: {}, timeDistribution: [] }, recent: [] }
const PRIVACY_TARGETS = [
  { value: 'balanced', label: 'Balanced', score: 60 },
  { value: 'high', label: 'High', score: 75 },
  { value: 'maximum', label: 'Maximum', score: 90 },
]
const SUB_SCORE_LABELS = {
  depth: 'Pool depth', cover: 'Relevant cover', similarity: 'Similar-size flows',
  temporal: 'Temporal diversity', activity: 'Recent activity', uniqueness: 'Amount uniqueness',
  swapActivity: 'Swap activity', strategy: 'Withdrawal strategy',
}
const WINDOW_LABELS = { '1H': '5 minute units', '6H': '15 minute units', '1D': '1 hour units', '30D': '1 day units', '90D': '1 day units' }
const FLOW_TYPES = [
  ['deposits', 'Deposits', '#F0F0F0', 'Deposit', undefined], ['withdrawals', 'Withdrawals', '#3E3E3E', 'Withdraw', '8 4'],
  ['swapIn', 'Swap in', '#A0A0A0', 'SwapIn', '2 3'], ['swapOut', 'Swap out', '#666666', 'SwapOut', '12 5 2 5'],
]
// NEAR Confidential Intents: transfers into and out of its Treasury; a solver's are swap legs.
const CI_FLOW_LABELS = { deposits: 'Entries', withdrawals: 'Exits', swapIn: 'Solver in', swapOut: 'Solver out' }
const CI_FLOW_TYPES = FLOW_TYPES.map(([key, , ...rest]) => [key, CI_FLOW_LABELS[key], ...rest])
const CI_TYPE_NAMES = { deposit: 'entry', withdraw: 'exit', swap_in: 'solver in', swap_out: 'solver out' }
const RANGES = ['90D', '30D', '1D', '6H', '1H']
// The nearci collector's history starts on 2026-09-29, so CI has no 90-day range.
const CI_RANGES = RANGES.slice(1)
const compact = (number, max = 2) => Intl.NumberFormat('en-US', { notation: Math.abs(number || 0) >= 10000 ? 'compact' : 'standard', maximumFractionDigits: max }).format(number || 0)
const money = (number) => Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: Math.abs(number || 0) >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 2 }).format(number || 0)
// A token amount at the precision it is paid in: SOL to 5 places, stablecoins to cents unless dust.
const tokenDigits = (value, asset) => asset === 'SOL' ? 5 : Math.abs(value) < 0.01 ? 4 : 2
const tokenFigure = (value, asset) => `${compact(value, tokenDigits(value, asset))} ${asset}`
// Dust (Umbra sees 1-lamport deposits) at its significant digits rather than rounded to 0.
const flowAmount = (value, asset) => {
  const size = Math.abs(value || 0)
  return size > 0 && size < (asset === 'SOL' ? 0.0001 : 0.01)
    ? Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 }).format(value)
    : compact(value, tokenDigits(value, asset))
}
const short = (value) => value?.length > 12 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value || 'unknown'
const finite = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null
const pickNumber = (...values) => values.map(finite).find((value) => value !== null) ?? null
const scoreText = (value) => finite(value) === null ? '—' : `${Math.round(Number(value))}/100`
const bandClass = (value) => String(value || '').toLowerCase().replace(/\s+/g, '-')
const displayBand = (value) => value ? String(value).replaceAll('_', ' ').toUpperCase() : 'UNAVAILABLE'
// The band as a word in a sentence-case UI: "VERY_HIGH" reads "Very high".
const bandLabel = (value) => { const text = displayBand(value).toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1) }
const explanationText = (entry) => typeof entry === 'string' ? entry : entry?.text || entry?.message || entry?.label
const explanationTone = (entry, text) => entry && typeof entry === 'object' ? entry.type || entry.tone || entry.impact : String(text).trim().startsWith('-') ? 'negative' : 'positive'
const formatMetricMoney = (value) => finite(value) === null ? 'Unavailable' : money(Number(value))
const formatPercent = (value) => finite(value) === null ? 'Unavailable' : `${compact(Number(value) * 100, Number(value) < .001 ? 3 : 2)}%`
const rawTokenAmount = (value, asset) => {
  const text = String(value ?? '').trim()
  // "5." is 5 while the decimals are still being typed.
  if (!/^\d+(?:\.\d*)?$/.test(text)) return null
  const decimals = TOKEN_DECIMALS[asset]
  const [whole, fraction = ''] = text.split('.')
  if (fraction.length > decimals) return null
  return BigInt(whole) * (10n ** BigInt(decimals)) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0')
}
const rawTokenText = (raw, asset) => {
  const decimals = TOKEN_DECIMALS[asset]
  const scale = 10n ** BigInt(decimals)
  const whole = raw / scale
  const fraction = String(raw % scale).padStart(decimals, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : String(whole)
}

function formatDuration(value) {
  if (value === null || value === undefined || value === '') return 'Not enough activity to estimate'
  if (typeof value === 'string') return value
  if (typeof value === 'object' && finite(value.seconds) === null && value.display) return value.display
  const seconds = finite(typeof value === 'object' ? value.seconds : value)
  if (seconds === null || seconds < 0) return 'Not enough activity to estimate'
  if (seconds === 0) return 'Now'
  if (seconds >= 7 * 86400) return '> 7 days'
  if (seconds < 60) return `< 1 min`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `~${minutes} min`
  const hours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  if (hours < 24) return `~${hours}h${remainder ? ` ${remainder}m` : ''}`
  const days = Math.floor(hours / 24)
  return `~${days}d ${hours % 24}h`
}

function providerKey(item) {
  return resolveProtocolId(item?.provider || item?.protocol || '')
}

// Why a pool cannot pay `amounts` (one per recipient, base units) of `asset` from
// the wallet's shielded balance, or null. A pool that can plan the payment decides
// with its own rules (several withdrawals, a minimum per withdrawal).
function fromShieldedReason(entry, asset, amounts, protocol) {
  if (!entry || entry.state === 'loading') return 'Reading your shielded balance…'
  if (entry.state === 'locked') return 'Reveal your shielded balance to pay from it.'
  if (entry.state === 'error') return 'Your shielded balance could not be read.'
  const available = BigInt(entry.spendable?.[asset] ?? 0n)
  if (!available) return PROTOCOLS[protocol]?.send.localNotes ? `No shielded ${asset} in this pool saved in this browser.` : `No shielded ${asset} in this pool.`
  if (!amounts) return null
  const fits = entry.plan ? entry.plan(asset, amounts) : amounts.reduce((sum, value) => sum + value, 0n) <= available
  if (fits) return null
  const minimum = entry.terms?.[asset]?.minimum
  return `Your shielded ${asset} here can pay at most ${rawTokenText(available, asset)}${minimum ? `, in withdrawals of at least ${rawTokenText(minimum, asset)}` : ''}.`
}

// `shield` is null for a plain send, or { mode: 'keep' | 'use', pools, amounts }:
// keep deposits more than it sends, use pays `amounts` from the shielded balance.
function normalizeEstimate(item, strategy, inputAsset, outputAsset, bridge, delayed = false, shield = null) {
  const protocol = providerKey(item)
  const configured = PROVIDER_CAPABILITIES[protocol] || {}
  // A swap keeps part shielded or pays from shielded funds by its own route's rules.
  const swapping = !bridge && inputAsset !== outputAsset
  const shielding = (swapping ? PROTOCOLS[protocol]?.swap : PROTOCOLS[protocol]?.send) || {}
  const shieldBlocked = !shield ? null
    : shield.mode === 'keep' ? (shielding.keepShielded ? null : `Keeping part of a ${swapping ? 'swap' : 'send'} shielded is not supported by this provider.`)
      : shielding.fromShielded ? fromShieldedReason(shield.pools[protocol], inputAsset, shield.amounts, protocol) : `Paying ${swapping ? 'a swap ' : ''}from shielded funds is not supported by this provider.`
  const poolMetrics = item?.poolMetrics || {}
  const capabilities = { ...configured, ...(item?.capabilities || {}) }
  // A server response must not widen a protocol past what its manifest declares.
  if (!configured.supportsMultiRecipient) capabilities.supportsMultiRecipient = false
  if (!configured.supportsDeadline) capabilities.supportsDeadline = false
  const deadlineBlocked = delayed && !capabilities.supportsDeadline
  const depositBlocked = shield?.mode !== 'use' && PROTOCOLS[protocol]?.depositsPaused
  // A bridge is ranked on its own route table: the swap table would report the
  // wrong answer, since bridging leaves Solana entirely.
  const route = bridge ? bridgeEligibility(protocol, inputAsset, bridge.chainId, bridge.token)
    : inputAsset && outputAsset ? swapEligibility(protocol, inputAsset, outputAsset) : { available: true }
  const capabilityBlocked = strategy === 'multiple' && !capabilities.supportsMultiRecipient
  const routeBlocked = bridge ? !route.available : inputAsset !== outputAsset && !route.available
  const subScores = item?.subScores || item?.subscores || {
    depth: item?.depthScore, cover: item?.coverScore, similarity: item?.similarityScore,
    temporal: item?.temporalScore, activity: item?.activityScore, uniqueness: item?.uniquenessScore,
  }
  return {
    ...item,
    protocol,
    protocolName: PROTOCOLS[protocol]?.name || item?.protocolName || item?.providerName || item?.provider || item?.protocol || 'Unknown pool',
    available: item?.available !== false && item?.eligible !== false && !capabilityBlocked && !routeBlocked && !deadlineBlocked && !shieldBlocked && !depositBlocked,
    unavailableReason: capabilityBlocked
      ? 'Multiple-recipient withdrawal is not currently supported by this provider.'
      : deadlineBlocked ? 'A delivery deadline is not supported by this provider.'
      : shieldBlocked ? shieldBlocked
      : depositBlocked ? depositBlocked
      : routeBlocked ? route.reason
      : item?.unavailableReason || item?.ineligibleReason || item?.reason,
    capabilities,
    score: pickNumber(item?.score, item?.privacyScore, item?.planScore),
    band: item?.band || item?.privacy || item?.planBand,
    confidence: item?.confidence && typeof item.confidence === 'object' ? item.confidence.band : item?.confidence || item?.estimatedTimeToTarget?.confidence?.band,
    confidenceDetails: item?.confidence && typeof item.confidence === 'object' ? item.confidence : item?.estimatedTimeToTarget?.confidence,
    subScores,
    poolMetrics: {
      ...poolMetrics,
      tvl: pickNumber(poolMetrics.tvl, poolMetrics.tvlUsd, item?.poolTvlUsd),
      externalVolume24h: pickNumber(poolMetrics.externalVolume24h, poolMetrics.volume24hUsd, item?.volume24hUsd),
      externalVolume1h: pickNumber(poolMetrics.externalVolume1h, poolMetrics.volume1hUsd, item?.volume1hUsd),
      recentTransactionCount: pickNumber(poolMetrics.recentTransactionCount, poolMetrics.recentTxCount, item?.recentTransactions),
    },
    similarFlowCount: pickNumber(item?.similarFlowCount, item?.similarSizeFlows),
    weightedSimilarFlowCount: pickNumber(item?.weightedSimilarFlowCount),
    projectedScore: pickNumber(item?.projectedScore, item?.estimatedTimeToTarget?.projectedScore),
    coordinationPenalty: pickNumber(item?.coordinationPenalty, item?.coordinationPenalty?.total),
    coordinationRisk: item?.coordinationRisk || item?.coordinationPenalty?.band,
    executionLatency: item?.executionLatency || ((item?.executionLatencyP50 !== undefined || item?.executionLatencyP95 !== undefined)
      ? { p50: item.executionLatencyP50, p95: item.executionLatencyP95 }
      : null),
    receiverEstimates: Array.isArray(item?.receiverEstimates) ? item.receiverEstimates : [],
    explanations: Array.isArray(item?.explanations) ? item.explanations : [],
    timeline: Array.isArray(item?.timeline) ? item.timeline : Array.isArray(item?.estimatedTimeToTarget?.timeline) ? item.estimatedTimeToTarget.timeline : [],
    // What a swap delivers and where each fee goes. Swaps only: a send's one pool
    // fee is the estimated fee already, and a bridge's cross-chain fees are the relayer's to quote.
    settlement: !bridge && inputAsset !== outputAsset && item?.settlement?.available ? item.settlement : null,
  }
}

function feeDisplay(fee, asset) {
  if (!fee) return { primary: 'Unavailable', secondary: '' }
  if (typeof fee === 'number') return { primary: money(fee), secondary: '' }
  if (typeof fee === 'string') return { primary: fee, secondary: '' }
  const usd = pickNumber(fee.usd, fee.estimatedUsd, fee.totalUsd)
  const native = pickNumber(fee.native, fee.amount, fee.total)
  return {
    primary: usd === null ? (native === null ? 'Unavailable' : `${compact(native, 6)} ${fee.asset || asset}`) : money(usd),
    secondary: usd !== null && native !== null ? `${compact(native, 6)} ${fee.asset || asset}` : fee.detail || '',
  }
}

function bucketLabel(timestamp, range) {
  const date = new Date(timestamp * 1000)
  if (range === '30D' || range === '90D') return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })
}

function age(timestamp) {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - timestamp)
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

function Metric({ label, value, note }) {
  return <div className="metric"><p>{label}</p><strong>{value}</strong>{note && <small>{note}</small>}</div>
}

function EstimateTimeline({ timeline, targetScore }) {
  if (!timeline?.length) return null
  const points = timeline.slice(0, 6)
  return <div className="estimateTimeline" aria-label="Estimated privacy over time">
    <div className="timelineTrack" />
    {points.map((point, index) => {
      const seconds = pickNumber(point.seconds, point.timeSeconds, point.offsetSeconds, finite(point.minutes) !== null ? Number(point.minutes) * 60 : null)
      const pointScore = pickNumber(point.score, point.privacyScore)
      return <div className="timelinePoint" key={`${seconds}-${index}`}>
        <i className={pointScore !== null && pointScore >= targetScore ? 'crossed' : ''} />
        <span>{index === 0 ? 'Now' : formatDuration(seconds)}</span><b>{pointScore === null ? '—' : Math.round(pointScore)}</b>
      </div>
    })}
  </div>
}

function ReceiverBreakdown({ receivers, asset, targetLabel }) {
  if (!receivers?.length) return null
  return <div className="receiverResults"><p>Receiver privacy</p>{receivers.map((receiver, index) => {
    const receiverEstimate = receiver.estimate || receiver
    const receiverScore = pickNumber(receiver.score, receiver.privacyScore, receiverEstimate.score, receiverEstimate.privacyScore)
    const receiverBand = receiver.band || receiver.privacy || receiverEstimate.band || receiverEstimate.privacy
    const receiverAmount = pickNumber(receiver.amount, receiver.receiverAmount)
    const receiverWait = receiver.recommendedWait ?? receiver.estimatedTimeToTarget ?? receiver.estimatedTimeToHigh
    return <div key={receiver.id || index}><span>#{index + 1} <b>{receiverAmount === null ? '—' : compact(receiverAmount, 6)} {receiver.asset || asset}</b></span><span className={bandClass(receiverBand)}>{scoreText(receiverScore)} {displayBand(receiverBand)}</span><em>{targetLabel}: {formatDuration(receiverWait)}</em></div>
  })}</div>
}

function AssetLogo({ asset }) {
  const logo = LOGOS.assets[asset]
  // Bridge destinations reach into tokens this dashboard holds no mark for
  // (ETH, DAI, BNB, POL, BTC), so those fall back to a lettered badge.
  if (!logo) return <span className="assetLogo" aria-hidden="true">{String(asset || '?').slice(0, 1)}</span>
  return <img className="assetLogo" src={logo.src} alt="" aria-hidden="true" />
}

function ProtocolLogo({ protocol, name }) {
  const key = providerKey({ protocol }) || 'unknown'
  const logo = LOGOS.protocols[key]
  return logo
    ? <img className="protocolLogo" src={logo.src} alt={name} title={name} />
    : <span className="protocolLogo fallback" role="img" aria-label={name} title={name}>{String(name || '?').slice(0, 1)}</span>
}

// The eclipse mark is generated by scripts/eclipse-mark.mjs.
function EclipseLogo() {
  return <div className="brandLockup" aria-label="DarkSol">
    <img className="eclipseMark" src="/logo.svg" alt="" aria-hidden="true" />
    <span>DARKSOL<small>Private routing</small></span>
  </div>
}

function MobileBar({ onOpen }) {
  return <div className="mobileBar"><button className="mobile" type="button" aria-label="Open navigation" aria-controls="primaryNav" onClick={onOpen}><Menu /></button><EclipseLogo /></div>
}

const xLink = <a className="xLink" href="https://x.com/DarkSolapp" onClick={() => track('social_clicked', { network: 'x' })} target="_blank" rel="noopener noreferrer" aria-label="DarkSol on X" title="X"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg></a>
const githubLink = <a className="xLink githubLink" href="https://github.com/DarkSolPrivacy/darksol_frontend" onClick={() => track('social_clicked', { network: 'github' })} target="_blank" rel="noopener noreferrer" aria-label="DarkSol on GitHub" title="GitHub"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" /></svg></a>
const telegramLink = <a className="xLink telegramLink" href="https://t.me/darksolapp" onClick={() => track('social_clicked', { network: 'telegram' })} target="_blank" rel="noopener noreferrer" aria-label="DarkSol on Telegram" title="Telegram"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" /></svg></a>

function Sidebar({ open, view, onToggle, onHome, onPaymentLinks, onTrace, onAnalytics, onClose }) {
  return <aside id="primaryNav"><div className="sideTop"><EclipseLogo /><button className="sidebarToggle" type="button" aria-label={open ? 'Collapse navigation' : 'Expand navigation'} onClick={onToggle}><Menu /></button><button className="drawerClose" type="button" aria-label="Close navigation" onClick={onClose}><X /></button></div><nav><a className={view === 'home' ? 'active' : ''} href="/" onClick={onHome}><Home /><span>Private transfer</span></a><a className={view === 'payments' ? 'active' : ''} href="/payment-links" aria-label="Payment links" onClick={onPaymentLinks}><Link2 /><span>Payment links</span></a><a className={view === 'trace' ? 'active' : ''} href="/trace" onClick={onTrace}><ScanSearch /><span>Trace</span></a><a className={view === 'analytics' ? 'analyticsNav active' : 'analyticsNav'} href="/analytics" onClick={onAnalytics}><Database /><span>Analytics</span><ArrowUpRight className="navArrow" /></a><a href="/docs/" aria-label="Documentation"><BookOpen /><span>Docs</span><ArrowUpRight className="navArrow" /></a></nav><div className="sideBottom"><p>DarkSol private routing</p><code>v1.0 / MAINNET</code><div className="socialLinks">{xLink}{telegramLink}{githubLink}</div></div></aside>
}

function PlanCard({ estimate, asset, strategy, targetLabel, targetScore, selected, suggested, onSelect, onOpenProtocol }) {
  const metrics = estimate.poolMetrics || {}
  const fee = feeDisplay(estimate.fee || estimate.estimatedFee, asset)
  const targetWait = estimate.recommendedWait ?? estimate.estimatedTimeToTarget
  const coordinationPenalty = pickNumber(estimate.coordinationPenalty)
  const unavailable = !estimate.available
  const selection = { ...estimate, _plan: { asset, amount: estimate.planAmount, strategy, targetLabel, targetScore } }
  return <article className={`rankCard planCard panel ${selected ? 'winner selectedPool' : 'alternativePool'} ${unavailable ? 'unavailable' : ''}`}>
    <div className="rankTop"><div><small>{unavailable ? 'UNAVAILABLE' : selected ? (suggested ? 'RECOMMENDED' : 'SELECTED') : suggested ? 'RECOMMENDED' : 'ALTERNATIVE'}</small><div className="protocolTitle"><ProtocolLogo protocol={estimate.protocol} name={estimate.protocolName} /><h2>{estimate.protocolName}</h2></div><div className="capabilityLine"><span>{estimate.capabilities?.network || 'Solana'}</span>{estimate.swapRoute && <span>{estimate.swapRoute.inputAsset} -&gt; {estimate.swapRoute.outputAsset} via {estimate.swapRoute.aggregator}</span>}</div></div><div className={`privacy ${bandClass(estimate.band)}`}><span>ESTIMATED PRIVACY</span><strong>{displayBand(estimate.band)}</strong><em>{scoreText(estimate.score)}</em></div></div>
    {unavailable ? <div className="unavailableBody"><ShieldX /><h3>Unavailable for this strategy</h3><p>{estimate.unavailableReason || 'This provider cannot evaluate the selected transfer strategy.'}</p><small>Provider capability, not a privacy-score penalty.</small></div> : <>
      <div className="cardSection"><p>CURRENT POOL</p><dl><div><dt>TVL</dt><dd>{formatMetricMoney(metrics.tvl)}</dd></div><div><dt>24h external volume</dt><dd>{formatMetricMoney(metrics.externalVolume24h)}</dd></div><div><dt>1h external volume</dt><dd>{formatMetricMoney(metrics.externalVolume1h)}</dd></div><div><dt>Recent transactions</dt><dd>{finite(metrics.recentTransactionCount) === null ? 'Unavailable' : compact(metrics.recentTransactionCount, 0)}</dd></div></dl></div>
      <div className="cardColumns"><div className="cardSection"><p>TRANSFER IMPACT</p><dl><div><dt>Pool share</dt><dd>{formatPercent(estimate.poolShare)}</dd></div><div><dt>Similar-size flows</dt><dd>{finite(estimate.similarFlowCount) === null ? 'Unavailable' : compact(estimate.similarFlowCount, 0)}</dd></div></dl></div>
      <div className="cardSection timingSection"><p>TIMING</p><dl><div><dt>If exiting now</dt><dd>{scoreText(estimate.score)} <small>{displayBand(estimate.band)}</small></dd></div><div><dt>{targetLabel} target</dt><dd>{formatDuration(targetWait)}</dd></div><div><dt>High privacy estimate</dt><dd>{formatDuration(estimate.estimatedTimeToHigh)}</dd></div><div><dt>Very high estimate</dt><dd>{formatDuration(estimate.estimatedTimeToVeryHigh)}</dd></div></dl></div></div>
      {strategy === 'multiple' && <ReceiverBreakdown receivers={estimate.receiverEstimates} asset={asset} targetLabel={targetLabel} />}
      {strategy === 'multiple' && <div className="coordination"><span>COORDINATION RISK</span><b className={bandClass(estimate.coordinationRisk)}>{displayBand(estimate.coordinationRisk || 'Unavailable')}</b><small>{coordinationPenalty === null ? 'Penalty unavailable' : `−${compact(coordinationPenalty, 1)} score points`}</small></div>}
      <EstimateTimeline timeline={estimate.timeline} targetScore={targetScore} />
      <div className="executionRow privacyWaitOnly"><div><span>RECOMMENDED PRIVACY WAIT</span><b>{formatDuration(targetWait)}</b></div></div>
      <div className="feeRow"><span>ESTIMATED FEE</span><strong>{fee.primary}</strong><small>{fee.secondary}</small></div>
      <footer className="cardFoot"><span>Historical activity does not guarantee future anonymity.</span><div>{!selected && !unavailable && <button className="selectPool" onClick={() => onSelect(estimate.protocol)}>Select</button>}<button onClick={() => onOpenProtocol(estimate.protocol, selection)}>View analytics <ArrowUpRight /></button></div></footer>
    </>}
  </article>
}

// The best route in one line under the form: pool, privacy, fee and timing.
function RouteSummary({ estimate, asset, delayMinutes, stale }) {
  const fee = feeDisplay(estimate.fee || estimate.estimatedFee, asset)
  return <div className={`routeSummary${stale ? ' stale' : ''}`} aria-label="Best route">
    <span className="routeSummaryPool"><ProtocolLogo protocol={estimate.protocol} name={poolLabel(estimate.protocol)} /><b>{poolLabel(estimate.protocol)}</b></span>
    <span className={`routeSummaryPrivacy ${bandClass(estimate.band)}`}><ShieldCheck />{bandLabel(estimate.band)} privacy</span>
    {fee.primary !== 'Unavailable' && <span><BadgePercent />{fee.primary} fee</span>}
    <span><Clock3 />{delayMinutes ? `Arrives within ${delayMinutes} min` : 'Sends right away'}</span>
  </div>
}

// The number in a planner message ("9,145 notes make up the set…"), for the
// explanations whose figure the estimate does not carry on its own.
const messageNumber = (entry) => finite(String(explanationText(entry) ?? '').match(/[\d,]+(?:\.\d+)?/)?.[0]?.replaceAll(',', ''))

/**
 * The planner's explanations as short plain sentences, from the estimate's own
 * figures where it has them. Timing comes from the delay chosen here, which the
 * planner is not told about. One the page has no wording for keeps the planner's text.
 */
function plainReasons(estimate, delayMinutes) {
  const reasons = []
  for (const entry of estimate.explanations) {
    const metric = entry?.metric
    const negative = entry?.impact === 'negative'
    const similar = finite(estimate.similarFlowCount)
    const times = finite(estimate.poolShare) ? 1 / estimate.poolShare : null
    if (metric === 'no cover') reasons.push({ tone: 'negative', text: 'The pool holds less than you are sending, so the withdrawal can be matched to your deposit' })
    else if (metric === 'anonymity set') {
      const notes = messageNumber(entry)
      if (notes !== null) reasons.push({ tone: negative ? 'negative' : 'positive', text: negative ? `Only ${compact(notes, 0)} notes in the pool to hide among` : `Hidden among ${compact(notes, 0)} notes in the pool` })
    } else if (metric === 'pool depth' && times !== null) {
      reasons.push(times >= 10 ? { tone: negative ? 'negative' : 'positive', text: `The pool is ${compact(times, 0)}× bigger than your transfer` }
        : { tone: 'negative', text: `Your transfer is ${formatPercent(estimate.poolShare)} of the pool, so it stands out` })
    } else if (metric === 'relevant cover') {
      // Pool depth already says the pool dwarfs the transfer; only a lack of traffic adds something.
      if (negative) reasons.push({ tone: 'negative', text: 'Little recent traffic in the pool to blend into' })
    } else if (metric === 'similar-size flows' && similar !== null) {
      reasons.push(similar === 0 ? { tone: 'negative', text: 'No recent transfers of this size, so yours stands out' }
        : { tone: negative ? 'negative' : 'positive', text: `${compact(similar, 0)} recent transfers of a similar size hide yours` })
    } else if (metric === 'time separation') {
      reasons.push(delayMinutes ? { tone: 'positive', text: `Arrives up to ${delayMinutes} min after your deposit, so timing is harder to match` }
        : { tone: 'negative', text: 'Sent right away, so its timing can point back to your deposit', delay: true })
    } else if (metric !== 'swap activity' && explanationText(entry)) reasons.push({ tone: negative ? 'negative' : 'neutral', text: explanationText(entry) })
  }
  return reasons
}

function RouteDetails({ estimate, alternatives, asset, amount, delayMinutes, onDelay, open, onToggle }) {
  const planAmount = finite(amount)
  const reasons = plainReasons(estimate, delayMinutes)
  // Every pool scored for this transfer, the chosen one first.
  const pools = [estimate, ...alternatives]
  return <section className={`routeDetails ${open ? 'open' : ''}`}>
    <button type="button" className="routeDetailsToggle" aria-expanded={open} onClick={onToggle}>Details <ChevronDown /></button>
    {open && <div className="routeDetailsBody panel">
      <div className="routeDetailsHead">
        <h3>Why {poolLabel(estimate.protocol)}{planAmount === null ? '' : ` for ${compact(planAmount, 6)} ${asset}`}</h3>
        <div className={`privacy ${bandClass(estimate.band)}`}><strong>{bandLabel(estimate.band)}</strong><em>{scoreText(estimate.score)}</em></div>
      </div>
      <div className="routeCompare" aria-label="Privacy score per pool">
        {pools.map((item) => <div className={item === estimate ? 'chosen' : ''} key={item.protocol}>
          <ProtocolLogo protocol={item.protocol} name={poolLabel(item.protocol)} /><span>{poolLabel(item.protocol)}</span>
          {item.available && finite(item.score) !== null
            ? <><i className={bandClass(item.band)}><b style={{ width: `${Math.max(2, Math.min(100, item.score))}%` }} /></i><strong>{Math.round(item.score)}</strong></>
            : <small>{item.unavailableReason || 'Not available for this transfer'}</small>}
        </div>)}
      </div>
      {reasons.length > 0 && <ul className="routeReasons">
        {reasons.map((reason) => <li className={reason.tone} key={reason.text}>{reason.tone === 'negative' ? <CircleAlert /> : <Check />}<span>{reason.text}</span>
          {reason.delay && onDelay && <button type="button" className="ghost" onClick={onDelay}><Clock3 />Add delay</button>}</li>)}
      </ul>}
      {estimate.settlement && <details className="settlement">
        <summary>Where the fees go <ChevronDown /></summary>
        <div className="settlementOutput"><span>Recipient receives</span><b>≈ {tokenFigure(estimate.settlement.output.amount, estimate.settlement.output.asset)}{finite(estimate.settlement.output.usd) !== null && <small>{money(estimate.settlement.output.usd)}</small>}</b></div>
        {estimate.settlement.extra && <div className="settlementOutput"><span>Plus SOL for fees</span><b>≈ {tokenFigure(estimate.settlement.extra.amount, 'SOL')}{finite(estimate.settlement.extra.usd) !== null && <small>{money(estimate.settlement.extra.usd)}</small>}</b></div>}
        {estimate.settlement.fees.map((item, index) => <div key={index}><span>{item.label}</span><em>{item.to}{item.fromWallet ? ' · from wallet SOL' : ''}</em><b>{tokenFigure(item.amount, item.asset)}{finite(item.usd) !== null && <small>{item.usd > 0 && item.usd < 0.005 ? '<$0.01' : money(item.usd)}</small>}</b></div>)}
      </details>}
      <p className="estimateDisclaimer">This is an estimate, not a guarantee of anonymity.</p>
    </div>}
  </section>
}

const DEMO_AMOUNTS = { USDC: '100', USDT: '100', SOL: '1' }

function PrivacyHome({ walletSession, settings }) {
  const { wallet, connecting, connectWallet: connectSession } = walletSession
  const [newVisitor, setNewVisitor] = useState(isNewVisitor)
  const amountInputRef = useRef(null)
  const [asset, setAsset] = useState('USDC')
  const [destinationAsset, setDestinationAsset] = useState('USDC')
  const prices = useUsdPrices(ASSETS)
  const [amount, setAmount] = useState('')
  const [receiverAmounts, setReceiverAmounts] = useState([''])
  const [recipientAddresses, setRecipientAddresses] = useState([''])
  const [assetMenuOpen, setAssetMenuOpen] = useState(false)
  const [destinationMenuOpen, setDestinationMenuOpen] = useState(false)
  const [bridgeChainId, setBridgeChainId] = useState(BRIDGE_CHAINS[0].id)
  const [bridgeToken, setBridgeToken] = useState(BRIDGE_CHAINS[0].tokens[0])
  const [privacyTarget, setPrivacyTarget] = useState('balanced')
  const [comparison, setComparison] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendStatus, setSendStatus] = useState('')
  // The send button's progress bar (send-progress.js); adapters report through reportStatus.
  const [sendProgress, setSendProgress] = useState(null)
  const reportStatus = (text, hint) => { setSendStatus(text); setSendProgress((bar) => nextProgress(bar, text, hint)) }
  const [sendError, setSendError] = useState('')
  const [receipt, setReceipt] = useState(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [sendAttempted, setSendAttempted] = useState(false)
  const [selectedProtocol, setSelectedProtocol] = useState(null)
  const [walletBalance, setWalletBalance] = useState(null)
  const [balanceLoading, setBalanceLoading] = useState(false)
  // The private options (src/send-options.js): the quote they rank with, the
  // one picked, and the payments whose deposit waits to be sent.
  const [quote, setQuote] = useState(null)
  const [chosenOptionId, setChosenOptionId] = useState(null)
  const [shieldMore, setShieldMore] = useState(false)
  const [pending, setPending] = useState(loadPending)
  const [clock, setClock] = useState(Date.now)
  // off: deposit and send it all. keep: deposit the amount, send part of it and
  // leave the rest in the wallet's shielded balance. shield: deposit it all and
  // send nothing. use: pay from that balance.
  const [shieldMode, setShieldMode] = useState('off')
  const [keepAmount, setKeepAmount] = useState('')
  const [shieldMenuOpen, setShieldMenuOpen] = useState(false)
  const [shieldPool, setShieldPool] = useState((POOLS.find((item) => !PAUSED[item.id]) ?? POOLS[0]).id)
  const [shieldSort, setShieldSort] = useState('fees')
  const summary = usePoolSummary()
  // A delayed delivery outlives this page: it is reloaded from localStorage.
  const [scheduled, setScheduled] = useState(loadScheduled)
  // The SOL-for-fees question askForGas puts to the user, while it is open.
  const [gasOffer, setGasOffer] = useState(null)
  const requestSequence = useRef(0)
  const balanceSequence = useRef(0)
  const receiverCount = receiverAmounts.length
  const strategy = receiverCount > 1 ? 'multiple' : 'single'
  const isBridge = destinationAsset === BRIDGE_OPTION
  const isSwap = !isBridge && asset !== destinationAsset
  const selectedBridgeChain = bridgeChain(bridgeChainId)
  const bridgeRoute = isBridge ? bridgeEligibility(BRIDGE_PROTOCOL_ID, asset, bridgeChainId, bridgeToken) : null
  // Shielding applies to a send or a swap (which has nothing to shield only); a bridge always sends everything.
  const activeShield = isBridge || (isSwap && shieldMode === 'shield') ? 'off' : shieldMode
  const keeping = activeShield === 'keep'
  const shieldOnly = activeShield === 'shield'
  const payingShielded = activeShield === 'use'
  // What the product counters call this action (src/product-events.js).
  const actionKind = isBridge ? 'bridge' : isSwap ? 'swap' : 'send'
  const actionMode = { off: 'standard', keep: 'keep', shield: 'shield', use: 'use' }[activeShield]
  // A send, to one recipient or several, keeping part shielded, paying from
  // shielded funds or neither, picks from the measured private options.
  const optionsMode = !isSwap && !isBridge && !shieldOnly
  const fromShieldedIds = settings.confidential ? CONFIDENTIAL_FROM_SHIELDED_IDS : FROM_SHIELDED_IDS
  const shielded = useShieldedPools(wallet, payingShielded || optionsMode, settings.confidential ? CONFIDENTIAL_SHIELDED_IDS : SHIELDED_POOL_IDS)
  // Delayed delivery held a proof made right after the deposit, whose root points
  // straight back to it, so it is no longer offered. A payment that waits is
  // proved when it is sent (pending payments below).
  const deadlineMinutes = 0

  const total = finite(amount)
  const totalRaw = rawTokenAmount(amount, asset)
  // An empty keep amount counts as nothing kept until one is typed.
  const keepRaw = !keeping ? 0n : keepAmount.trim() ? rawTokenAmount(keepAmount, asset) : 0n
  // What leaves the pool for the recipients: the amount, less what stays shielded.
  const sentRaw = totalRaw === null || keepRaw === null ? null : totalRaw - keepRaw
  // Without a trailing dot, so "5." shows, plans and sends as "5".
  const sentAmount = keeping ? (sentRaw !== null && sentRaw > 0n ? rawTokenText(sentRaw, asset) : '') : amount.replace(/\.$/, '')
  const plannedAmounts = strategy === 'multiple' ? receiverAmounts.map((value) => value.replace(/\.$/, '')) : [sentAmount]
  const demoText = DEMO_AMOUNTS[asset] ?? '100'
  const demoActive = newVisitor && !wallet && optionsMode && activeShield === 'off' && receiverCount === 1 && !amount.trim()
  const demoRaw = demoActive ? rawTokenAmount(demoText, asset) : null
  const optionRaw = demoActive ? demoRaw : sentRaw
  // The amount the options measure: what is sent (or the example amount for new visitors), or for shield only all of it.
  const simRaw = shieldOnly ? totalRaw : optionRaw
  const simKey = !isSwap && !isBridge && simRaw > 0n && (!keeping || (totalRaw > simRaw))
    ? JSON.stringify(simulationRequest({ asset, raw: simRaw, settings, deposit: keeping ? totalRaw : null, recipients: receiverCount })) : null
  const sim = useSimulation(simKey, !isSwap && !isBridge ? asset : null)
  const keepError = !keeping ? '' : keepRaw === null ? 'Enter a valid amount to keep shielded'
    : !keepRaw ? 'Enter how much to keep shielded' : sentRaw !== null && sentRaw <= 0n ? 'Keep less than the full amount' : ''
  const receiverRaws = receiverAmounts.map((value) => rawTokenAmount(value, asset))
  const receiverTotalRaw = receiverRaws.every((value) => value !== null) ? receiverRaws.reduce((sum, value) => sum + value, 0n) : null
  const receiverTotal = receiverTotalRaw === null ? null : Number(rawTokenText(receiverTotalRaw, asset))
  const remainingRaw = sentRaw === null || receiverTotalRaw === null ? null : sentRaw - receiverTotalRaw
  const remaining = remainingRaw === null ? null : Number(rawTokenText(remainingRaw < 0n ? -remainingRaw : remainingRaw, asset)) * (remainingRaw < 0n ? -1 : 1)
  const amountsMatch = sentRaw !== null && receiverTotalRaw === sentRaw
  const receiversValid = receiverRaws.every((value) => value !== null && value > 0n) && amountsMatch
  const formValid = shieldOnly ? totalRaw > 0n : sentRaw !== null && sentRaw > 0n && receiversValid && !keepError
  // The most one withdrawal can pay from the shielded balance, in the pool holding the most.
  const shieldedSpendable = fromShieldedIds.map((id) => shielded.pools[id]).filter((entry) => entry?.state === 'ready')
    .reduce((best, entry) => { const value = BigInt(entry.spendable?.[asset] ?? 0n); return value > best ? value : best }, 0n)
  const shieldedLocked = fromShieldedIds.some((id) => ['locked', 'error'].includes(shielded.pools[id]?.state))
  const shieldedReading = fromShieldedIds.some((id) => !shielded.pools[id] || shielded.pools[id].state === 'loading')
  // What each pool that pays from a shielded balance can pay of this asset; a pool not read yet is left out.
  // A pool that plans its withdrawals (Privacy Cash: a minimum per withdrawal) counts nothing when it cannot pay these amounts.
  const shieldedByPool = Object.fromEntries(fromShieldedIds.filter((id) => shielded.pools[id]?.state === 'ready').map((id) => {
    const entry = shielded.pools[id]
    const plannable = !entry.plan || !receiversValid || Boolean(entry.plan(asset, receiverRaws))
    return [id, plannable ? BigInt(entry.spendable?.[asset] ?? 0n) : 0n]
  }))
  const selectedTarget = PRIVACY_TARGETS.find((target) => target.value === privacyTarget) || PRIVACY_TARGETS[0]
  const transferValidation = validateTransfer({
    asset,
    amount: sentAmount,
    recipients: receiverAmounts.map((receiverAmount, index) => ({ address: recipientAddresses[index], amount: receiverAmount })),
    senderAddress: wallet?.address,
  })
  // A bridge always has a single recipient on another chain, so the Solana address
  // and split-amount rules in `validateTransfer` do not apply to it. The relayer's
  // own minimum is enforced later, against its live config.
  const bridgeAddress = isBridge ? validateBridgeAddress(recipientAddresses[0], bridgeChainId) : null
  const bridgeValidation = !isBridge ? null
    : !bridgeRoute?.available ? { valid: false, error: bridgeRoute?.reason || 'This bridge route is unavailable' }
      : !transferValidation.total.valid ? { valid: false, error: transferValidation.total.error }
        : !bridgeAddress.valid ? { valid: false, error: bridgeAddress.error }
          : { valid: true, total: transferValidation.total, recipient: bridgeAddress.sanitized }
  // Shield only has no recipients: just the amount.
  const activeValidation = isBridge ? bridgeValidation
    : shieldOnly ? { valid: transferValidation.total.valid, error: transferValidation.total.error, total: transferValidation.total, rows: [] } : transferValidation
  // The planner only scores the private Solana leg. For a bridge that leg is a
  // same-asset withdrawal, so it is planned as a transfer rather than a swap and
  // the 'BRIDGE' sentinel never reaches the API.
  const plannedDestinationAsset = isBridge ? asset : destinationAsset

  useEffect(() => {
    if (totalRaw > 0n) track('amount_entered', { where: 'send', cohort: sessionCohort().cohort }, { once: true })
  }, [totalRaw])

  useEffect(() => {
    setReceipt(null); setSendError(''); setSendStatus(''); setSendAttempted(false)
  }, [wallet])

  useEffect(() => {
    if (!wallet && claimNewVisitorCount()) track('new_visitor', {}, { once: true })
  }, [])

  useEffect(() => {
    if (wallet) { markVisited(); setNewVisitor(false) }
  }, [wallet])

  function recordInteraction() {
    if (!newVisitor) return
    markVisited()
    setNewVisitor(false)
    setShieldMore(false)
    setChosenOptionId(null)
  }

  useEffect(() => saveScheduled(scheduled), [scheduled])
  // A step running far past its usual time (a service slow to answer, a slow
  // machine) gets a note, so it never reads as a frozen page. Not while the
  // wallet waits on the user.
  const [stalledStatus, setStalledStatus] = useState('')
  // Each payment's bar starts empty.
  useEffect(() => { if (!sending) { setSendProgress(null); setStalledStatus('') } }, [sending])
  useEffect(() => {
    if (!sending || !sendStatus || awaitsWallet(sendStatus)) return
    const timer = setTimeout(() => setStalledStatus(sendStatus), Math.max(30, 3 * (sendProgress?.seconds ?? 10)) * 1000)
    return () => clearTimeout(timer)
  }, [sending, sendStatus])
  useEffect(() => savePending(pending), [pending])

  // One token's quote for every size at once, by size bucket. The options show from it at once.
  useEffect(() => {
    if (isSwap || isBridge) return undefined
    const controller = new AbortController()
    fetch(`/api/privacy-quote?asset=${asset}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => setQuote(data?.asset === asset ? data : null), () => {})
    return () => controller.abort()
  }, [asset, isSwap, isBridge])

  // A new amount or token starts from the suggestion again.
  useEffect(() => setChosenOptionId(null), [asset, sentAmount, receiverCount, shieldMode])

  // The pending payments' progress, and a notification when one is ready while this page is open.
  useEffect(() => {
    if (!pending.length) return undefined
    const timer = setInterval(() => setClock(Date.now()), 30_000)
    const notes = settings.remind && typeof Notification !== 'undefined' && Notification.permission === 'granted'
      ? pending.filter((item) => item.readyAt > Date.now()).map((item) => setTimeout(() => {
        try { new Notification('Your payment is ready', { body: `${tokenText(BigInt(item.baseUnits), item.asset)} ${item.asset} · one tap to send` }) } catch {}
        setClock(Date.now())
      }, item.readyAt - Date.now()))
      : []
    return () => { clearInterval(timer); notes.forEach(clearTimeout) }
  }, [pending, settings.remind])

  const pendingId = scheduled?.status === 'pending' ? scheduled.id : null
  useEffect(() => {
    if (!pendingId) return undefined
    let live = true
    const poll = () => scheduledStatus(pendingId)
      .then((next) => { if (live && next.status !== 'pending') setScheduled((job) => job?.id === pendingId ? { ...job, ...next } : job) })
      .catch(() => {})
    poll()
    const timer = setInterval(poll, 15_000)
    return () => { live = false; clearInterval(timer) }
  }, [pendingId])

  useEffect(() => {
    const requestId = ++balanceSequence.current
    setWalletBalance(null)
    if (!wallet?.address) { setBalanceLoading(false); return }
    setBalanceLoading(true)
    import('./wallet-balance.js')
      .then(({ getWalletAssetBalance }) => getWalletAssetBalance(wallet.address, asset))
      .then((balance) => { if (requestId === balanceSequence.current) setWalletBalance(balance) })
      .catch(() => { if (requestId === balanceSequence.current) setWalletBalance(null) })
      .finally(() => { if (requestId === balanceSequence.current) setBalanceLoading(false) })
  }, [wallet?.address, asset])

  async function requestPlan(payload, signal) {
    const requestId = ++requestSequence.current
    setLoading(true)
    try {
      const response = await fetch('/api/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal })
      const result = await response.json()
      if (!response.ok) throw new Error(result.detail || result.error || 'Privacy plan failed')
      if (requestId === requestSequence.current) { setComparison(result); setError(''); setDirty(false) }
    } catch (requestError) {
      if (requestError.name !== 'AbortError' && requestId === requestSequence.current) setError(explainFailure(requestError.message))
    } finally {
      if (requestId === requestSequence.current) setLoading(false)
    }
  }

  function calculate() {
    if (!formValid) return
    requestPlan({
      asset,
      destinationAsset: plannedDestinationAsset,
      amount: sentAmount,
      strategy,
      receiverAmounts: plannedAmounts,
      privacyTarget,
    })
  }

  useEffect(() => {
    requestSequence.current += 1
    setError('')
    // A shield-only deposit leaves the pool for no one, so there is nothing to score.
    if (!formValid || shieldOnly || optionsMode) { setLoading(false); return undefined }
    const controller = new AbortController()
    setLoading(true)
    // Scored on what leaves the pool: a kept part never reaches a recipient.
    const timeout = setTimeout(() => requestPlan({
      asset,
      destinationAsset: plannedDestinationAsset,
      amount: sentAmount,
      strategy,
      receiverAmounts: plannedAmounts,
      privacyTarget,
    }, controller.signal), 350)
    return () => { clearTimeout(timeout); controller.abort() }
  }, [asset, plannedDestinationAsset, sentAmount, strategy, receiverAmounts, privacyTarget, formValid, shieldOnly, optionsMode])

  // `raw` split across `count` recipients, the last taking the remainder.
  const shares = (raw, count) => {
    const shareRaw = raw / BigInt(count)
    return Array.from({ length: count }, (_, index) => rawTokenText(index === count - 1 ? raw - shareRaw * BigInt(count - 1) : shareRaw, asset))
  }
  // a − b in the current asset, floored at zero; '' while either is not an amount.
  const minus = (a, b) => {
    const left = rawTokenAmount(a, asset)
    const right = b.trim() ? rawTokenAmount(b, asset) : 0n
    return left === null || right === null ? '' : rawTokenText(left > right ? left - right : 0n, asset)
  }

  function splitEvenly(count = receiverCount) {
    if (sentRaw === null || sentRaw <= 0n) return setReceiverAmounts(Array.from({ length: count }, () => ''))
    setReceiverAmounts(shares(sentRaw, count)); setDirty(true)
  }

  // Fills the amount with `raw`; recipients split what is not kept shielded.
  function useMaximum(raw) {
    if (raw === undefined || raw === null || raw <= 0n) return
    recordInteraction()
    const kept = keeping && keepRaw !== null && keepRaw < raw ? keepRaw : 0n
    setAmount(rawTokenText(raw, asset)); setReceiverAmounts(shares(raw - kept, receiverCount)); setDirty(true); setReceipt(null)
  }

  function chooseShield(mode) {
    setShieldMode(mode); setShieldMenuOpen(false); setReceipt(null); setDirty(true)
    if (mode !== 'keep') setKeepAmount('')
    if (receiverCount === 1) setReceiverAmounts([mode === 'keep' ? minus(amount, keepAmount) : amount])
  }

  function addReceiver() {
    track('send_action', { action: 'multi_recipient', cohort: sessionCohort().cohort })
    splitEvenly(receiverCount + 1)
    setRecipientAddresses((current) => [...current, ''])
  }

  function removeReceiver(index) {
    if (receiverCount === 1) return
    const next = receiverAmounts.filter((_, receiverIndex) => receiverIndex !== index)
    const nextRaws = next.map((value) => rawTokenAmount(value, asset))
    if (sentRaw !== null && nextRaws.every((value) => value !== null)) {
      const nextTotal = nextRaws.reduce((sum, value) => sum + value, 0n)
      if (sentRaw >= nextTotal) next[next.length - 1] = rawTokenText(nextRaws[nextRaws.length - 1] + sentRaw - nextTotal, asset)
    }
    setReceiverAmounts(next); setDirty(true)
    setRecipientAddresses((current) => current.filter((_, receiverIndex) => receiverIndex !== index))
  }

  async function connectWallet() {
    setSendError('')
    try { await connectSession() }
    catch (error) { setSendError(explainFailure(error instanceof Error ? error.message : String(error))) }
  }

  // A recipient holding too little SOL to move what it receives is offered SOL
  // for network fees. On a send, PrivacyCash withdraws it after the payment: the
  // one pool that can pay it from shielded SOL, and any route can use it. A swap
  // paid in SOL carries it in its own deposit instead. Not with a delay, which
  // an immediate SOL withdrawal to the same address would give away. Resolves to
  // null when the user backs out, {} for no SOL, else { indexes, units, net, source }.
  async function askForGas(kind) {
    if (shieldOnly || deadlineMinutes || !(kind === 'send' ? asset !== 'SOL' : kind === 'swap' && asset === 'SOL')) return {}
    // A PrivacyCash swap wallet already leaves the recipient the rest of its SOL reserve.
    if (kind === 'swap' && PROTOCOLS[recommended?.protocol]?.swap?.swapWallet) return {}
    const rows = transferValidation.rows
    let indexes, walletLamports, withdrawal, reserve
    try {
      setSendStatus('Checking the recipient…')
      const { solBalances, RECIPIENT_SOL_FLOOR, SOL_FEE_RESERVE } = await import('./wallet-balance.js')
      const lamports = await solBalances([...rows.map((row) => row.address.sanitized), wallet.address])
      walletLamports = lamports.pop()
      indexes = rows.map((_, index) => index).filter((index) => lamports[index] < RECIPIENT_SOL_FLOOR)
      if (!indexes.length) return {}
      reserve = SOL_FEE_RESERVE
      const { solWithdrawalFee } = await loadBrowserAdapter(kind === 'swap' ? recommended.protocol : 'privacycash')
      if (!solWithdrawalFee) return {}
      withdrawal = await solWithdrawalFee()
    } catch { return {} } // the check never holds up the payment
    finally { setSendStatus('') }
    const count = BigInt(indexes.length)
    // Privacy Cash sends it. While its deposits are paused, only its shielded SOL can.
    const pcSol = shielded.pools.privacycash
    const pcPaused = kind === 'send' && Boolean(PAUSED.privacycash)
    if (pcPaused && !(pcSol?.state === 'ready' && BigInt(pcSol.spendable?.SOL ?? 0n) > 0n)) return {}
    const shieldedSol = payingShielded || pcPaused ? pcSol : null
    const quote = (net) => {
      const units = withdrawalFor(net, withdrawal.fee, withdrawal.minimum)
      // A swap paid from shielded SOL takes the SOL for fees from the same notes.
      const source = kind === 'swap' ? (payingShielded ? 'swapShielded' : 'swap') : shieldedSol?.plan?.('SOL', indexes.map(() => units)) ? 'shielded' : pcPaused ? 'paused' : 'wallet'
      const needs = ['shielded', 'swapShielded', 'paused'].includes(source) ? 0n : units * count + (kind === 'swap' ? (keeping ? totalRaw : activeValidation.total.baseUnits) : 0n) + reserve
      return { units, total: units * count, fee: withdrawal.fee(units) * count, source, needs }
    }
    return new Promise((resolve) => setGasOffer({
      addresses: indexes.map((index) => rows[index].address.sanitized), asset: destinationAsset, verb: kind === 'swap' ? 'Swap' : 'Send', walletLamports, quote,
      resolve: (choice) => { setGasOffer(null); resolve(choice?.units ? { ...choice, indexes } : choice) },
    }))
  }

  // PrivacyCash sends each chosen recipient its SOL once the payment has landed,
  // so this failing never undoes the payment.
  async function sendGas({ indexes, units, source }) {
    setSendStatus('Sending SOL for fees…')
    try {
      const { execute } = await loadBrowserAdapter('privacycash')
      const recipients = indexes.map((index) => ({ publicKey: transferValidation.rows[index].address.publicKey, baseUnits: units }))
      const sent = await execute({ kind: 'send', provider: wallet.provider, asset: 'SOL', recipients, totalBaseUnits: units * BigInt(recipients.length), source, onStatus: reportStatus })
      return { gas: sent.withdrawals.at(-1) }
    } catch (error) { return { gasError: error instanceof Error ? error.message : String(error) } }
  }

  // A payment that went through empties its amounts, so the options give way to
  // the confirmation below the card, which stays until the next edit. The
  // addresses stay.
  function clearSentAmounts() {
    setAmount(''); setReceiverAmounts((values) => values.map(() => '')); setKeepAmount(''); setSendAttempted(false)
  }

  // A wallet with no SOL has no account on Solana, so the first transaction it
  // pays is refused, after it may already have signed an unlock message or
  // waited out a proof. One balance read says so first; a failed read says nothing.
  async function walletHasNoSol() {
    try {
      const { solBalances } = await import('./wallet-balance.js')
      return (await solBalances([wallet.address]))[0] === 0n
    } catch { return false }
  }

  async function sendTransfer() {
    setSendAttempted(true); setSendError('')
    if (submitted) return setSendError(receipt.depositSignature ? 'This deposit was already submitted. Do not send it again.' : 'This payment was already sent. Do not send it again.')
    setReceipt(null)
    if (!wallet) return connectWallet()
    if (!activeValidation.valid) return setSendError(activeValidation.error)
    const kind = isBridge ? 'bridge' : isSwap ? 'swap' : 'send'
    if (!browserCanRun(recommended?.protocol, kind)) {
      return setSendError('This recommended route is not enabled for browser execution yet')
    }
    if (scheduledBlocks) return setSendError('Finish or dismiss the delayed delivery above first.')
    const stats = { kind, mode: actionMode, protocol: recommended?.protocol, wait: payingShielded ? 'balance' : 'now', cohort: sessionCohort().cohort }
    track('send_started', stats)
    setSending(true)
    try {
      // Paying from a shielded balance, the relayer pays the fees.
      if (!payingShielded && await walletHasNoSol()) throw new Error(NO_SOL_MESSAGE)
      const gas = await askForGas(kind)
      if (!gas) return track('send_failed', { ...stats, stage: 'deposit', reason: 'cancelled' })
      // One dispatch for every protocol and every capability. The adapter is
      // still a lazy chunk, so no privacy SDK reaches the entry bundle.
      const { execute } = shieldOnly && shieldViaLinks
        ? { execute: () => shieldToSelf({ wallet, protocol: recommended.protocol, asset, amount: rawTokenText(totalRaw, asset), onStatus: reportStatus }) }
        : await loadBrowserAdapter(recommended.protocol)
      const result = await execute({
        kind,
        provider: wallet.provider,
        asset,
        inputAsset: asset,
        outputAsset: destinationAsset,
        chainId: bridgeChainId,
        outputToken: bridgeToken,
        recipient: isBridge ? activeValidation.recipient : transferValidation.rows[0]?.address.publicKey,
        recipients: (shieldOnly ? [] : transferValidation.rows).map((row) => ({ publicKey: row.address.publicKey, baseUnits: row.amount.baseUnits })),
        // Keeping part shielded deposits the full amount; the recipients take the rest.
        totalBaseUnits: keeping ? totalRaw : activeValidation.total.baseUnits,
        source: payingShielded ? 'shielded' : 'wallet',
        delayMinutes: kind === 'send' ? deadlineMinutes : 0,
        // SOL for fees a swap paid in SOL carries in its own deposit.
        gasBaseUnits: kind === 'swap' ? gas.units : undefined,
        onStatus: reportStatus,
      })
      if (gas.units) {
        if (kind === 'send') Object.assign(result, await sendGas(gas))
        result.gasText = `${rawTokenText(gas.net, 'SOL')} SOL${gas.indexes.length > 1 ? ' each' : ''}`
      }
      // The shielded balance changed; the next read must not start from the old figure.
      if (keeping || shieldOnly || payingShielded || kind === 'swap' || gas.units) { shieldedCache.delete(wallet.address); shielded.refresh() }
      setReceipt({ ...result, kept: keeping ? `${rawTokenText(keepRaw, asset)} ${asset}` : null, shielded: shieldOnly ? `${rawTokenText(totalRaw, asset)} ${asset}` : null }); setSendStatus(shieldOnly ? 'Shielded' : 'Sent')
      clearSentAmounts()
      markCohortSent()
      track('send_completed', { ...stats, recipients: kind === 'send' && !shieldOnly && receiverCount > 1 ? 'many' : 'one' })
    } catch (transferError) {
      track('send_failed', { ...stats, stage: payingShielded || transferError?.receipt?.depositSignature ? 'withdrawal' : 'deposit', reason: failureReason(transferError) })
      if (transferError?.receipt) setReceipt(transferError.receipt)
      const message = transferError instanceof Error ? transferError.message : String(transferError)
      setSendError(explainFailure(message)); setSendStatus('')
    } finally { setSending(false) }
  }

  // Sends the chosen private option to every recipient. Later deposits now and
  // leaves the payment pending; it goes out from the shielded balance when the
  // user taps Send. Now deposits the option's deposit (more when keeping part shielded).
  async function sendOption(option) {
    setSendAttempted(true); setSendError('')
    if (submitted) return setSendError('This payment was already submitted. Do not send it again.')
    setReceipt(null)
    if (!wallet) return connectWallet()
    if (!activeValidation.valid) return setSendError(activeValidation.error)
    const stats = { kind: 'send', mode: optionModeOf(option), protocol: option.protocol, wait: optionWaitOf(option), cohort: sessionCohort().cohort }
    const recipients = transferValidation.rows.length > 1 ? 'many' : 'one'
    track('send_started', stats)
    setSending(true)
    try {
      const rows = transferValidation.rows
      if (option.kind !== 'balance' && await walletHasNoSol()) throw new Error(NO_SOL_MESSAGE)
      const { execute } = await loadBrowserAdapter(option.protocol)
      if (option.kind === 'later') {
        const result = await execute({ kind: 'send', provider: wallet.provider, asset, recipients: [], totalBaseUnits: option.deposit, source: 'wallet', onStatus: reportStatus })
        const created = Date.now()
        const { waitSeconds, readyAt } = scheduledReadyAt(created, option.waitSeconds)
        // `exact`: a suggested top-up, whose fee comes out of what stays shielded.
        const item = { id: crypto.randomUUID(), protocol: option.protocol, asset, recipient: rows[0].address.sanitized, baseUnits: String(activeValidation.total.baseUnits),
          recipients: rows.map((row) => ({ address: row.address.sanitized, baseUnits: String(row.amount.baseUnits) })), ...(option.exact && { exact: true }),
          deposit: String(option.deposit), depositSignature: result.depositSignature, owner: wallet.address, createdAt: created,
          targetWaitSeconds: option.waitSeconds, waitSeconds, readyAt }
        setPending((items) => [...items, item])
        if (settings.remind && typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {})
        shieldedCache.delete(wallet.address); shielded.refresh()
        setReceipt({ ...result, pending: item }); setSendStatus('')
        clearSentAmounts()
        markCohortSent()
        track('send_completed', { ...stats, recipients })
        return
      }
      const gas = await askForGas('send')
      if (!gas) return track('send_failed', { ...stats, stage: 'deposit', reason: 'cancelled' })
      const fromBalance = option.kind === 'balance'
      const result = await execute({
        kind: 'send', provider: wallet.provider, asset, recipient: rows[0].address.publicKey,
        // A suggested top-up pays the recipient exactly the amount typed (`net`).
        recipients: rows.map((row) => ({ publicKey: row.address.publicKey, baseUnits: row.amount.baseUnits, ...(option.exact && { net: true }) })),
        totalBaseUnits: fromBalance ? activeValidation.total.baseUnits : option.deposit, source: fromBalance ? 'shielded' : 'wallet', onStatus: reportStatus,
      })
      if (gas.units) {
        Object.assign(result, await sendGas(gas))
        result.gasText = `${rawTokenText(gas.net, 'SOL')} SOL${gas.indexes.length > 1 ? ' each' : ''}`
      }
      if (fromBalance || option.kept > 0n || gas.units) { shieldedCache.delete(wallet.address); shielded.refresh() }
      setReceipt({ ...result, kept: option.kept > 0n ? `${rawTokenText(option.kept, asset)} ${asset}` : null }); setSendStatus('Sent')
      clearSentAmounts()
      markCohortSent()
      track('send_completed', { ...stats, recipients })
    } catch (transferError) {
      track('send_failed', { ...stats, stage: option.kind === 'balance' || transferError?.receipt?.depositSignature ? 'withdrawal' : 'deposit', reason: failureReason(transferError) })
      if (transferError?.receipt) setReceipt(transferError.receipt)
      setSendError(explainFailure(transferError instanceof Error ? transferError.message : String(transferError))); setSendStatus('')
    } finally { setSending(false) }
  }

  // A pending payment goes out from the shielded balance its deposit went into,
  // proved now, so its proof's root is no older than the send.
  async function sendPending(item) {
    setSendError('')
    if (!wallet) return connectWallet()
    if (wallet.address !== item.owner) return setSendError(`Connect ${short(item.owner)}, the wallet that made this deposit`)
    // Payments saved before several recipients could wait name one.
    const parts = item.recipients ?? [{ address: item.recipient, baseUnits: item.baseUnits }]
    const text = (units) => rawTokenText(BigInt(units), item.asset)
    const check = validateTransfer({ asset: item.asset, amount: text(item.baseUnits), recipients: parts.map((part) => ({ address: part.address, amount: text(part.baseUnits) })), senderAddress: wallet.address })
    if (!check.valid) return setSendError(check.error)
    const stats = { kind: 'send', mode: 'later_send', protocol: item.protocol, wait: 'balance', cohort: sessionCohort().cohort }
    track('send_started', stats)
    setSending(true)
    try {
      const { execute } = await loadBrowserAdapter(item.protocol)
      const result = await execute({ kind: 'send', provider: wallet.provider, asset: item.asset, recipient: check.rows[0].address.publicKey,
        recipients: check.rows.map((row) => ({ publicKey: row.address.publicKey, baseUnits: row.amount.baseUnits, ...(item.exact && { net: true }) })), totalBaseUnits: check.total.baseUnits, source: 'shielded', onStatus: reportStatus })
      setPending((items) => items.filter((entry) => entry.id !== item.id))
      shieldedCache.delete(wallet.address); shielded.refresh()
      setReceipt(result); setSendStatus('Sent')
      markCohortSent()
      track('send_completed', { ...stats, recipients: parts.length > 1 ? 'many' : 'one' })
    } catch (error) {
      track('send_failed', { ...stats, stage: 'withdrawal', reason: failureReason(error) })
      if (error?.receipt) setReceipt(error.receipt)
      setSendError(explainFailure(error instanceof Error ? error.message : String(error))); setSendStatus('')
    } finally { setSending(false) }
  }

  // Dropping a pending payment leaves its deposit in the shielded balance.
  const keepPending = (item) => setPending((items) => items.filter((entry) => entry.id !== item.id))

  async function deliverNow() {
    setSendError('')
    if (!wallet) return connectWallet()
    if (wallet.address !== scheduled.owner) return setSendError(`Connect ${short(scheduled.owner)}, the wallet that made this deposit`)
    setSending(true)
    try {
      const { sendScheduledNow } = await loadBrowserAdapter(scheduled.protocol)
      const result = await sendScheduledNow({ provider: wallet.provider, job: scheduled, onStatus: reportStatus })
      setScheduled((job) => ({ ...job, status: 'sent', signature: result.tx || undefined }))
    } catch (deliveryError) {
      setSendError(explainFailure(deliveryError instanceof Error ? deliveryError.message : String(deliveryError)))
    } finally { setSending(false); setSendStatus('') }
  }

  async function cancelDelivery() {
    const { id } = scheduled
    const update = (next) => setScheduled((job) => job?.id === id ? { ...job, ...next } : job)
    if (await cancelScheduled(id).catch(() => false)) return update({ status: 'cancelled' })
    // Refused: already sending or done, so show where it got to.
    scheduledStatus(id).then(update).catch(() => {})
  }

  const rankings = useMemo(() => {
    if (!comparison) return []
    const bridge = isBridge ? { chainId: bridgeChainId, token: bridgeToken } : null
    const amounts = receiverAmounts.map((value) => rawTokenAmount(value, asset))
    const shield = activeShield === 'off' ? null : { mode: activeShield, pools: shielded.pools, amounts: amounts.every((value) => value !== null && value > 0n) ? amounts : null }
    const normalized = (comparison.rankings || []).map((item) => normalizeEstimate(item, strategy, asset, destinationAsset, bridge, deadlineMinutes > 0, shield))
      // A swap smaller than its route can run (Umbra v2 holds part of the SOL back for its swap wallet's fees) is not offered.
      .map((item) => {
        const minimum = isSwap && PROTOCOLS[item.protocol]?.swap?.minimumInput
        return minimum && item.available && !(Number(comparison.amount) > minimum)
          ? { ...item, available: false, unavailableReason: `${poolLabel(item.protocol)} swaps more than ${minimum} ${asset}.` } : item
      })
    if (strategy === 'multiple') {
      for (const id of SINGLE_RECIPIENT_IDS) {
        if (normalized.some((item) => item.protocol === id)) continue
        normalized.push(normalizeEstimate({ protocol: id, protocolName: PROTOCOLS[id].name, available: false, unavailableReason: 'Multiple-recipient withdrawal is not currently supported by this provider.', capabilities: PROVIDER_CAPABILITIES[id] }, strategy, asset, destinationAsset, bridge))
      }
    }
    return normalized
  }, [comparison, strategy, asset, destinationAsset, isSwap, isBridge, bridgeChainId, bridgeToken, deadlineMinutes, activeShield, shielded.pools, receiverAmounts])
  const suggestedProtocol = rankings.find((item) => item.available)?.protocol
  const selectedIsAvailable = rankings.some((item) => item.available && item.protocol === selectedProtocol)
  const activeProtocol = selectedIsAvailable ? selectedProtocol : suggestedProtocol
  const resultTargetScore = pickNumber(comparison?.targetScore, selectedTarget.score) || selectedTarget.score
  const resultAsset = comparison?.asset || asset
  const resultAmount = pickNumber(comparison?.amount, total)
  // Shield only skips the planner: the pool is the one picked from the list.
  const availableShieldPools = shieldPoolList(settings.confidential === true)
  const activeShieldPool = availableShieldPools.some((item) => item.id === shieldPool)
    ? shieldPool
    : (availableShieldPools.find((item) => !PAUSED[item.id]) ?? availableShieldPools[0]).id
  const shieldBlocked = { ...PAUSED, ...(totalRaw > 0n && totalRaw < PAYMENT_ASSETS[asset].cloakMin ? { cloakc: `Needs at least ${cloakMinimum(asset)}` } : {}) }
  const shieldPools = rankPools({ pools: availableShieldPools, asset, amount: total, prices, summary, sort: shieldSort, unavailable: shieldBlocked })
  // A pool whose kept notes would live in this browser only (Cloak) shields as a
  // payment link paid to yourself, which the wallet signature recovers anywhere.
  const shieldViaLinks = !PROTOCOLS[activeShieldPool].send.keepShielded || Boolean(PROTOCOLS[activeShieldPool].send.localNotes)
  const recommended = shieldOnly ? (!shieldBlocked[activeShieldPool] && { protocol: activeShieldPool, protocolName: PROTOCOLS[activeShieldPool].name, available: true }) || null
    : rankings.find((item) => item.available && item.protocol === activeProtocol)
  const alternatives = rankings.filter((item) => item.protocol !== activeProtocol)
  // The measured options for a send, once the quote covers this token; until
  // then (or for a swap or bridge) the planner's route stands. Keeping part
  // shielded fixes the deposit; several recipients are measured as a split.
  // The quote with this exact amount's simulated cells in place of its bucket's,
  // once they arrive for it. Without a quote, the simulation alone.
  const quoteWith = (data) => {
    const base = quote?.asset === asset ? quote : null
    if (!data) return base
    const bucket = !base?.buckets?.length ? 'exact'
      : prices[asset] > 0 ? bucketFor(Number(rawTokenText(simRaw, asset)) * prices[asset], base.buckets) : null
    return withSimulation(base, data, bucket)
  }
  const amountQuote = useMemo(() => quoteWith(sim?.data), [sim, quote, asset, prices, simRaw])
  const optionInput = { asset, raw: optionRaw, prices, settings, canRun: (protocol) => browserCanRun(protocol, 'send'),
    recipients: receiverCount, deposit: keeping ? totalRaw : null, paused: PAUSED, shielded: shieldedByPool, balanceOnly: payingShielded }
  // Two sets: the send as typed (deposit only what is sent), and with a common
  // deposit above it, the rest kept shielded. The second is offered, never forced.
  const [plainResult, moreResult] = useMemo(() => {
    if (!(optionsMode && !keepError && optionRaw > 0n && amountQuote)) return [null, null]
    const run = (topUp) => sendOptions({ ...optionInput, quote: amountQuote, topUp })
    return [run(false), keeping || payingShielded ? null : run(true)]
  // optionInput is rebuilt every render; shieldedByPool in it follows shielded.pools, asset and the recipients' amounts.
  }, [optionsMode, keepError, optionRaw, amountQuote, asset, prices, settings, shielded.pools, receiverAmounts, receiverCount, keeping, payingShielded, totalRaw])
  // Every option below 2 of 5: the suggestion looks further, for the option
  // closest to what was typed that reaches it. First past the settings' longest
  // wait. All waits are already in the same prepared table.
  const weak = allWeak(plainResult) && !keeping
  const wideKey = weak && simKey && plainResult.settings.maxWait !== '24h' ? JSON.stringify({ ...JSON.parse(simKey), maxWait: '24h' }) : null
  const wideSim = useSimulation(wideKey)
  const wideQuote = useMemo(() => !wideKey ? amountQuote : wideSim && (wideSim.data ? quoteWith(wideSim.data) : amountQuote),
    [wideKey, wideSim, amountQuote])
  const further = useMemo(() => weak && wideQuote ? weakOffer(plainResult, { ...optionInput, quote: wideQuote }) : null, [weak, plainResult, wideQuote])
  // Resolve the prepared table before offering a top-up. Once loaded, every
  // amount and wait is a local lookup, including an explicit coverage miss.
  const measuredHere = !simKey || Boolean(sim)
  const moreOffer = !measuredHere || (weak && !wideQuote) ? null : further?.option ?? shieldMoreOffer(plainResult, moreResult)
  const moreOn = shieldMore && Boolean(moreOffer)
  const optionResult = moreOn ? { ...(further?.result ?? moreResult), suggested: moreOffer, reason: 'privacy' } : plainResult
  const toggleMore = (on) => {
    setShieldMore(on); setChosenOptionId(null)
    const cohort = sessionCohort().cohort
    track('send_action', { action: 'shield_more', cohort })
    const target = on ? moreOffer : plainResult?.suggested
    if (target) track('option_selected', { protocol: target.protocol, mode: optionModeOf(target), wait: optionWaitOf(target), level: String(target.level), cohort })
  }
  const chosenOption = optionResult?.options.find((option) => option.id === chosenOptionId && option.executable) ?? optionResult?.suggested ?? null
  // The pool whose shielded balance the hint below the options scores.
  const hintPool = optionResult?.balanceHint?.protocol
  // Shield only and paying from shielded funds show their measured privacy in the pool they go through.
  // Paying from shielded funds has no planner pick until a balance is read; the pool the hint scores stands in.
  const manualProtocol = shieldOnly ? activeShieldPool : recommended?.protocol ?? (payingShielded ? hintPool ?? fromShieldedIds[0] : null)
  const measured = useMemo(() => {
    if (chosenOption || isSwap || isBridge || !amountQuote || !manualProtocol) return null
    const measure = (kind, raw, deposit) => measuredPrivacy({ quote: amountQuote, protocol: manualProtocol, asset, raw: raw ?? 0n, prices, kind, deposit })
    const pool = poolLabel(manualProtocol)
    const fee = recommended && feeDisplay(recommended.fee || recommended.estimatedFee, asset).primary
    const via = fee && fee !== 'Unavailable' ? `Fee ${fee} · ${pool}` : pool
    if (shieldOnly) {
      const later = measure('balance', totalRaw)
      return later ? { privacy: later, title: 'Nothing is sent now', detail: `Paying from it later scores like this · ${pool}` }
        : { privacy: null, title: 'Nothing is sent now', detail: `Stays in your private balance · ${pool}` }
    }
    if (payingShielded) {
      const privacy = measure('balance', sentRaw)
      return privacy && { privacy, title: 'Sends now from shielded', detail: via }
    }
    return null
  }, [chosenOption, isSwap, isBridge, amountQuote, manualProtocol, asset, prices, recommended, shieldOnly, payingShielded, totalRaw, sentRaw])
  const optionAction = !chosenOption ? '' : chosenOption.kind === 'later' ? `Deposit ${tokenText(chosenOption.deposit, asset)} ${asset} · send in ${formatWaitDuration(chosenOption.waitSeconds)}`
    : chosenOption.kind === 'balance' ? `Send ${sentAmount} ${asset} from shielded` : `Send ${sentAmount} ${asset} now`
  const browserExecutable = browserCanRun(recommended?.protocol, isBridge ? 'bridge' : isSwap ? 'swap' : 'send')
  // The first route a visitor stays on for two seconds, once per page load: ready, or why not.
  const quoteResult = !formValid || loading ? null : chosenOption ? 'ready' : !recommended ? 'no_route'
    : recommended.band === 'NOT PRIVATE' ? 'not_private' : !browserExecutable ? 'unsupported' : 'ready'
  const quoteBest = optionResult?.suggested ?? chosenOption
  const quoteLevel = quoteBest ? String(quoteBest.level) : measured?.privacy ? String(measured.privacy.level) : undefined
  const quoteWait = quoteBest ? optionWaitOf(quoteBest) : quoteResult === 'ready' ? (payingShielded ? 'balance' : 'now') : undefined
  useEffect(() => {
    if (!quoteResult) return undefined
    const timer = setTimeout(() => track('quote_shown', {
      kind: actionKind, result: quoteResult, cohort: sessionCohort().cohort,
      ...(quoteLevel !== undefined && { best_level: quoteLevel }),
      ...(quoteWait !== undefined && { wait: quoteWait }),
    }, { once: true }), 2000)
    return () => clearTimeout(timer)
  }, [quoteResult, actionKind, quoteLevel, quoteWait])
  // Any deposit consolidates the wallet's notes, including the one a queued proof
  // spends, and would replace the job whose Send now the user still needs. So the
  // same pool stays off limits until the delivery lands or is dismissed. A swap
  // deposits its output too.
  const scheduledBlocks = Boolean(scheduled) && scheduled.status !== 'sent' && scheduled.protocol === recommended?.protocol
    && (scheduled.asset === asset || (isSwap && scheduled.asset === destinationAsset))
  const actionVerb = isBridge ? 'Bridge' : isSwap ? (payingShielded ? 'Swap from shielded' : 'Swap') : payingShielded ? 'Send from shielded' : shieldOnly ? 'Shield' : 'Send'
  // The button names what happens and through which pool: "Send 100 USDC via Privacy Cash".
  const plainSend = !isSwap && !isBridge && (activeShield === 'off' || keeping) && sentAmount
  const actionLabel = !recommended ? actionVerb
    : plainSend ? `Send ${sentAmount} ${asset} via ${poolLabel(recommended.protocol)}` : `${actionVerb} via ${poolLabel(recommended.protocol)}`
  const actionProgress = isBridge ? 'Bridging...' : isSwap ? 'Swapping...' : shieldOnly ? 'Shielding...' : 'Sending...'
  // While a payment runs the button fills as its steps go by, and pulses while the wallet waits on the user.
  const bar = sendProgress ?? START
  const progressProps = sending ? { className: 'progressing', 'data-waiting': awaitsWallet(sendStatus) ? '' : undefined } : {}
  const progressFill = sending && <span className="sendProgress" aria-hidden="true" style={{ width: `${(bar.to * 100).toFixed(1)}%`, transitionDuration: `${bar.seconds}s` }} />
  // A payment from the shielded balance has no deposit signature, only withdrawals.
  const submitted = Boolean(receipt?.depositSignature || receipt?.withdrawals?.length)
  // A shielded payment larger than two notes goes out as several withdrawals, each with the pool's fixed fee.
  const payingPool = chosenOption?.protocol ?? recommended?.protocol
  // The selected route's SDK and proving files load while the form is being
  // finished (src/preload.js): for that pool only, once a wallet is connected
  // and the form is valid, and never while a payment runs. The selection can
  // change as the quote and the simulation arrive, so it has to hold for a
  // moment first: a pool picked in passing downloads nothing.
  const preloadPool = wallet && formValid && !sending && !loading ? payingPool ?? null : null
  useEffect(() => {
    if (!preloadPool) return undefined
    const timer = setTimeout(() => { preloadRoute(preloadPool, { load: loadBrowserAdapter, provider: wallet.provider }) }, 1500)
    return () => clearTimeout(timer)
  }, [preloadPool])
  const shieldedSplit = payingShielded && payingPool && receiversValid ? shielded.pools[payingPool]?.plan?.(asset, receiverRaws) : null
  // What the recipient should get after every fee on the recommended route.
  const swapOutput = isSwap ? recommended?.settlement?.output : null
  // Paying from shielded funds starts with the signature that reads the balance,
  // unless a pool already read can pay it.
  const revealFirst = Boolean(wallet) && payingShielded && shieldedLocked && !shieldedReading && !recommended
  // A pool still reading holds the button only while no pool can pay yet.
  const awaitingShielded = payingShielded && shieldedReading && !recommended
  // Cloak's kept notes are saved in this browser only (its manifest's localNotes).
  const localNotes = (protocol) => Boolean(PROTOCOLS[protocol]?.send.localNotes)
  const keepsLocally = demoActive ? false
    : chosenOption ? localNotes(chosenOption.protocol) && (chosenOption.kept > 0n || chosenOption.kind === 'later')
      : keeping && localNotes(recommended?.protocol)
  const shieldLabel = payingShielded ? 'Paying from shielded funds' : shieldOnly ? 'Shielding only' : keeping ? (keepRaw ? `Keeping ${rawTokenText(keepRaw, asset)} ${asset} shielded` : 'Keeping part shielded') : 'Shielding'
  const verb = isSwap ? 'swap' : 'send'
  const shieldOptions = [
    ['off', `${isSwap ? 'Swap' : 'Send'} everything`, `Deposit and ${verb} the full amount`],
    ['keep', 'Keep part shielded', `${isSwap ? 'Swap' : 'Send'} some, leave the rest in your private balance`],
    ...isSwap ? [] : [['shield', 'Shield only', 'Deposit it all into your private balance, send nothing']],
    ['use', 'Use shielded funds', !wallet ? 'Pay from your private balance'
      : shieldedReading && payingShielded ? 'Reading your private balance…'
        : shieldedSpendable > 0n ? `${rawTokenText(shieldedSpendable, asset)} ${asset} available${shieldedLocked ? ' · sign to read more' : ''}`
          : shieldedLocked || !fromShieldedIds.some((id) => shielded.pools[id]) ? 'Pay from your private balance · sign to read it'
            : `0 ${asset} available`],
  ]

  // Shield and add-recipient sit at the end of the first address row.
  const recipientActions = !isBridge && <div className="recipientActions">
    <button type="button" className={`shieldControl${activeShield !== 'off' ? ' on' : ''}`} aria-haspopup="menu" aria-expanded={shieldMenuOpen} aria-label={shieldLabel} data-tooltip={shieldLabel}
      onClick={() => setShieldMenuOpen(!shieldMenuOpen)}><Shield /></button>
    {shieldMenuOpen && <div className="shieldMenu" role="menu" aria-label="Shielding">{shieldOptions.map(([mode, label, detail]) =>
      <button type="button" role="menuitemradio" aria-checked={shieldMode === mode} key={mode} onClick={() => chooseShield(mode)}>
        <span><b>{label}</b><small>{detail}</small></span>{shieldMode === mode && <Check className="shieldOptionCheck" aria-hidden="true" />}
      </button>)}</div>}
    {!shieldOnly && !isSwap && <button type="button" className="addReceiver" aria-label="Add receiver" data-tooltip="Add recipient" onClick={addReceiver}><Plus /></button>}
  </div>

  return <div className="homePage">
    <header><h1>{isBridge ? 'Bridge privately' : isSwap ? 'Swap privately' : shieldOnly ? 'Shield privately' : 'Send privately'}</h1></header>
    <PendingPayments items={pending} now={clock} onSend={sendPending} onKeep={keepPending} sending={sending} />
    <section className="sendCard panel">
      <div className={`amountRow${payingShielded ? ' fromShielded' : ''}`}>
        <span className="amountUsd">{usdText(amount, prices[asset])}</span>
        <input ref={amountInputRef} aria-label="Amount" type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={amount} onChange={(event) => { recordInteraction(); const nextAmount = sanitizeAmount(event.target.value); setAmount(nextAmount); if (receiverCount === 1) setReceiverAmounts([keeping ? minus(nextAmount, keepAmount) : nextAmount]); setDirty(true); setReceipt(null) }} />
        {wallet && (payingShielded
          ? <button type="button" className="walletMax shieldedMax" onClick={() => shieldedLocked ? shielded.reveal() : useMaximum(shieldedSpendable)} disabled={shieldedReading || (!shieldedLocked && !shieldedSpendable)}
            title={shieldedLocked ? 'Sign a message to read your shielded balance' : 'The most your shielded balance can pay'}>
            <ShieldCheck />{shieldedReading ? 'Shielded …' : shieldedLocked ? 'Reveal shielded' : `Shielded ${rawTokenText(shieldedSpendable, asset)}`}</button>
          : <button type="button" className="walletMax" onClick={() => useMaximum(walletBalance?.spendableRaw)} disabled={balanceLoading || !walletBalance?.spendableRaw} title={asset === 'SOL' ? 'Network fee reserve already deducted' : 'Use wallet balance'}>MAX {balanceLoading ? '…' : walletBalance ? rawTokenText(walletBalance.spendableRaw, asset) : '—'}</button>)}
        <div className="amountAssets">
          <div className="assetPicker">
            <button type="button" aria-haspopup="listbox" aria-expanded={assetMenuOpen} onClick={() => setAssetMenuOpen(!assetMenuOpen)}><AssetLogo asset={asset} /><b>{asset}</b><ChevronDown /></button>
            {assetMenuOpen && <div className="assetMenu" role="listbox">{ASSETS.map((item) => <button type="button" role="option" aria-selected={asset === item} onClick={() => { if (item !== asset && !isBridge && item !== destinationAsset && !isSwap) track('send_action', { action: 'swap', cohort: sessionCohort().cohort }); setAsset(item); setAssetMenuOpen(false); if (item !== destinationAsset && receiverCount > 1) { setReceiverAmounts([amount]); setRecipientAddresses([recipientAddresses[0] || '']) } setDirty(true); setReceipt(null) }} key={item}><AssetLogo asset={item} />{item}</button>)}</div>}
          </div>
          <ArrowRight className="amountAssetsArrow" aria-hidden="true" />
          <div className="assetPicker">
            <button type="button" aria-label="Destination asset" aria-haspopup="listbox" aria-expanded={destinationMenuOpen} onClick={() => setDestinationMenuOpen(!destinationMenuOpen)}>
              <AssetLogo asset={isBridge ? bridgeToken : destinationAsset} /><b>{isBridge ? bridgeToken : destinationAsset}</b>
              {isBridge && <small className="chainTag">{selectedBridgeChain?.label}</small>}<ChevronDown />
            </button>
            {destinationMenuOpen && <div className="assetMenu destinationAssetMenu" role="listbox">{DESTINATION_OPTIONS.map((item) => <button type="button" role="option" aria-selected={item === BRIDGE_OPTION ? isBridge : destinationAsset === item} onClick={() => { if (item === BRIDGE_OPTION && !isBridge) track('send_action', { action: 'bridge', cohort: sessionCohort().cohort }); else if (item !== BRIDGE_OPTION && item !== asset && item !== destinationAsset) track('send_action', { action: 'swap', cohort: sessionCohort().cohort }); setDestinationAsset(item); setDestinationMenuOpen(false); if (item !== asset && receiverCount > 1) { setReceiverAmounts([amount]); setRecipientAddresses([recipientAddresses[0] || '']) } if (item === BRIDGE_OPTION || isBridge) { setReceiverAmounts([amount]); setRecipientAddresses(['']) } setDirty(true); setReceipt(null) }} key={item}>{item === BRIDGE_OPTION ? <><span className="assetLogo bridgeMark" aria-hidden="true"><ArrowUpRight /></span>Bridge</> : <><AssetLogo asset={item} />{item}</>}</button>)}</div>}
          </div>
          {!isBridge && <button type="button" className="flipAssets" aria-label="Reverse swap assets" onClick={() => { setAsset(destinationAsset); setDestinationAsset(asset); setAssetMenuOpen(false); setDestinationMenuOpen(false); setDirty(true); setReceipt(null) }}><ArrowLeftRight /></button>}
        </div>
      </div>
      {isBridge && <div className="bridgePanel">
        <div className="bridgeChains" role="tablist" aria-label="Destination chain">
          {BRIDGE_CHAINS.map((chain) => <button type="button" role="tab" key={chain.id} aria-selected={chain.id === bridgeChainId} title={chain.name}
            onClick={() => { setBridgeChainId(chain.id); if (!chain.tokens.includes(bridgeToken)) setBridgeToken(chain.tokens[0]); setRecipientAddresses(['']); setDirty(true); setReceipt(null) }}>{chain.label}</button>)}
        </div>
        <div className="bridgeTokens" role="listbox" aria-label="Destination token">
          {(selectedBridgeChain?.tokens || []).map((token) => <button type="button" role="option" key={token} aria-selected={token === bridgeToken}
            onClick={() => { setBridgeToken(token); setDirty(true); setReceipt(null) }}><AssetLogo asset={token} />{token}</button>)}
        </div>
      </div>}
      <div className="recipientRows">
        {shieldOnly && <div className="recipientHead">
          <span id="shieldPoolLabel">Shield into</span>
          <PoolSort sort={shieldSort} onSort={setShieldSort} />
          {recipientActions}
        </div>}
        {shieldOnly && <PoolPicker pools={shieldPools.pools} value={activeShieldPool} onChange={(id) => { if (id !== activeShieldPool) { track('protocol_selected', { protocol: id, where: 'shield' }); track('option_selected', { protocol: id, mode: 'shield', wait: 'now', cohort: sessionCohort().cohort }) } setShieldPool(id) }} asset={asset} amountValid={totalRaw > 0n} sort={shieldSort} summary={summary} disabled={sending} labelledBy="shieldPoolLabel" />}
        {!shieldOnly && receiverAmounts.map((value, index) => <div className={`recipientRow ${totalRaw > 0n && !(recipientAddresses[index] || '').trim() ? 'needsAddress' : ''}`} key={index}><div className="recipientFields"><input className="recipientAddress" aria-label={`Receiver ${index + 1} address`} autoComplete="off" spellCheck="false" placeholder={isBridge ? `${selectedBridgeChain?.name} ${bridgeToken} receiving address` : isSwap ? `${destinationAsset} receiving address` : 'Receiving address'} value={recipientAddresses[index] || ''} onChange={(event) => { const next = [...recipientAddresses]; next[index] = isBridge ? sanitizeBridgeAddress(event.target.value) : sanitizeSolanaAddress(event.target.value); setRecipientAddresses(next); setReceipt(null) }} />{isBridge ? <div className="recipientSwapAsset"><small>{selectedBridgeChain?.name}</small><AssetLogo asset={bridgeToken} /><b>{bridgeToken}</b></div> : isSwap ? <div className="recipientSwapAsset"><small>Receives{swapOutput ? ` ≈ ${compact(swapOutput.amount, tokenDigits(swapOutput.amount, swapOutput.asset))}` : ''}</small><AssetLogo asset={destinationAsset} /><b>{destinationAsset}</b></div> : <div><input className="recipientAmount" aria-label={`Receiver ${index + 1} amount`} type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={value} onChange={(event) => { recordInteraction(); const next = [...receiverAmounts]; next[index] = sanitizeAmount(event.target.value); setReceiverAmounts(next); setDirty(true); setReceipt(null) }} /><b>{asset}</b></div>}</div>{index === 0 && recipientActions}{receiverCount > 1 && <button type="button" aria-label={`Remove receiver ${index + 1}`} onClick={() => removeReceiver(index)}><X /></button>}</div>)}
        {keeping && <div className="recipientRow keepRow">
          <span aria-hidden="true"><ShieldCheck /></span>
          <div className="recipientFields">
            <div className="keepLabel"><b>Keep shielded</b><small>Stays in your private balance</small></div>
            <div><input className="recipientAmount" aria-label="Amount to keep shielded" type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={keepAmount} autoFocus
              onChange={(event) => { const next = sanitizeAmount(event.target.value); setKeepAmount(next); if (receiverCount === 1) setReceiverAmounts([minus(amount, next)]); setDirty(true); setReceipt(null) }} /><b>{asset}</b></div>
          </div>
          <button type="button" aria-label="Stop keeping part shielded" onClick={() => chooseShield('off')}><X /></button>
        </div>}
      </div>
      {shieldOnly && <p className="paymentPoolHint shieldPoolHint" role="status">{poolHint(shieldSort, summary, shieldPools.volumeAvailable, 'Estimated fee to withdraw it later. Shielding costs only network fees.')}
        {shieldViaLinks && ' Cloak keeps it as a paid payment link, collected from Payment links.'}
        {!shieldViaLinks && !PROTOCOLS[activeShieldPool].send.fromShielded && ` ${poolLabel(activeShieldPool)} keeps it in its own private balance; DarkSol cannot pay from it yet.`}</p>}
      {(sendAttempted || amount) && (keepError || (!activeValidation.valid && activeValidation.error !== 'Enter an address')) && <div className="splitStatus">{keepError || (!isBridge && !shieldOnly && !receiversValid && remaining !== null ? `${compact(Math.abs(remaining), 9)} ${asset} ${remaining > 0 ? 'left' : 'over'}` : activeValidation.error)}
        {keeping && sentRaw === 0n && <> · <button type="button" onClick={() => chooseShield('shield')}>Shield it all instead</button></>}</div>}
      {keeping && !keepError && sentRaw > 0n && <div className="keepSummary"><span>{isSwap ? 'Swap' : 'Send'} <b>{rawTokenText(sentRaw, asset)} {asset}</b></span><span><ShieldCheck />Keep <b>{rawTokenText(keepRaw, asset)} {asset}</b> shielded</span></div>}
      {shieldedSplit && shieldedSplit.withdrawals > receiverCount && <div className="keepSummary">
        <span>Goes out as <b>{shieldedSplit.withdrawals}</b> private withdrawals{receiverCount === 1 ? ' to this address' : ''}, no extra approvals</span>
        <span>≈ <b>{rawTokenText(shieldedSplit.fee, asset)} {asset}</b> in pool fees</span></div>}
      {moreOffer && !chosenOption && <ShieldMore option={moreOffer} asset={asset} on={moreOn} onToggle={toggleMore} />}
      {chosenOption ? <PrivateOptions result={optionResult} chosen={chosenOption} onChoose={(id) => {
        const option = optionResult?.options.find((item) => item.id === id)
        if (!demoActive && option && option.id !== chosenOption?.id) {
          if (option.protocol !== chosenOption?.protocol) track('protocol_selected', { protocol: option.protocol, where: 'send' })
          track('option_selected', { protocol: option.protocol, mode: optionModeOf(option), wait: optionWaitOf(option), level: String(option.level), cohort: sessionCohort().cohort })
        }
        setChosenOptionId(id)
      }} asset={asset}
        demo={demoActive ? `${demoText} ${asset}` : null}
        onEnterAmount={demoActive ? () => amountInputRef.current?.focus() : null}
        more={moreOffer && { option: moreOffer, base: plainResult?.suggested, on: moreOn, onToggle: toggleMore }} />
        : measured ? <MeasuredSummary {...measured} onAction={() => chooseShield('off')} />
        : recommended && !shieldOnly && <RouteSummary estimate={recommended} asset={resultAsset} delayMinutes={deadlineMinutes} stale={loading} />}
      {/* No measured option yet (several recipients before the quote measures splits): still say what a shielded balance would score. */}
      {!chosenOption && !measured && optionResult?.balanceHint && <PrivateHint result={optionResult} prefix="" canReveal={Boolean(wallet) && ['locked', 'error'].includes(shielded.pools[hintPool]?.state)} onReveal={shielded.reveal} />}
      {(payingShielded || chosenOption?.kind === 'balance') && payingPool === 'privacycash'
        && <RecentNotesHint className="privHint" entry={shielded.pools.privacycash} assets={[asset]} onRescan={() => shielded.rescan('privacycash')} busy={sending || Boolean(shielded.status)} />}
      {keepsLocally && <p className="privHint">Cloak saves what stays shielded in this browser only. Pay from it here before clearing this site’s data.</p>}
      <div className="sendAction">
        <div className="actionArea">{demoActive
          ? <button type="button" onClick={connectWallet} disabled={sending || connecting}>{connecting ? 'Connecting…' : <><Wallet /> Connect wallet</>}</button>
          : chosenOption
          ? <button type="button" {...progressProps} onClick={() => sendOption(chosenOption)} disabled={sending || connecting || Boolean(wallet && (submitted || !activeValidation.valid))}>{progressFill}{connecting ? 'Connecting…' : sending ? <span className="sendLabel">{sendStatus || 'Sending...'}</span> : !wallet ? <><Wallet /> Connect wallet</> : submitted ? 'Submitted' : optionAction} {!sending && wallet && !submitted && <ArrowRight />}</button>
          : revealFirst
          ? <button type="button" onClick={shielded.reveal} disabled={sending}><ShieldCheck /> Reveal shielded balance</button>
          : <button type="button" {...progressProps} onClick={sendTransfer} disabled={sending || connecting || Boolean(wallet && (submitted || scheduledBlocks || !formValid || !activeValidation.valid || loading || !recommended || recommended.band === 'NOT PRIVATE' || !browserExecutable))}>{progressFill}{connecting ? 'Connecting…' : sending ? <span className="sendLabel">{sendStatus || actionProgress}</span> : !wallet ? <><Wallet /> Connect wallet</> : submitted ? 'Submitted' : awaitingShielded ? 'Reading shielded balance…' : loading ? 'Finding route...' : scheduledBlocks ? 'Delivery pending' : recommended?.band === 'NOT PRIVATE' ? 'Not private' : !browserExecutable ? 'View route details' : actionLabel} {!sending && wallet && !submitted && !scheduledBlocks && recommended?.band !== 'NOT PRIVATE' && browserExecutable && <ArrowRight />}</button>}</div>
      </div>
      {sending && (bar.note || stalledStatus === sendStatus) && <p className="sendNote" role="status">{bar.note || 'This step is taking longer than usual. It is still working: keep this tab open.'}</p>}
    </section>
    {error && <section className="notice error"><CircleAlert /><span>{error}</span></section>}
    {!chosenOption && !measured && recommended && !shieldOnly && <RouteDetails estimate={recommended} alternatives={alternatives} asset={resultAsset} amount={resultAmount} delayMinutes={deadlineMinutes}
      onDelay={null} open={detailsOpen} onToggle={() => { if (!detailsOpen) track('route_details_opened', {}, { once: true }); setDetailsOpen(!detailsOpen) }} />}
    {(sendError || receipt) && <section className={`transferResult ${sendError ? 'error' : ''}`}>{sendError ? <CircleAlert /> : <Check />}<span>{sendError || (isBridge ? 'Bridge submitted' : isSwap ? `Swap submitted${receipt?.kept ? ` · ${receipt.kept} kept shielded` : ''}` : receipt?.pending ? `Deposited · ${tokenText(BigInt(receipt.pending.baseUnits), receipt.pending.asset)} ${receipt.pending.asset} is ready to send ${new Date(receipt.pending.readyAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}` : receipt?.shielded ? `${receipt.shielded} ${receipt.viaLinks ? 'shielded · collect it from Payment links' : 'is now in your private balance'}` : receipt?.kept ? `Transfer complete · ${receipt.kept} kept shielded`
        : !receipt?.depositSignature && receipt?.withdrawals?.length > 1 ? `Transfer complete · sent in ${receipt.withdrawals.length} private withdrawals` : 'Transfer complete')}{!sendError && receipt?.gas && ` · ${receipt.gasText} for fees sent`}</span>{(receipt?.withdrawals?.at(-1)?.tx || receipt?.depositSignature) && <a href={`https://solscan.io/tx/${receipt.withdrawals.at(-1)?.tx || receipt.depositSignature}`} target="_blank" rel="noreferrer">View transaction <ExternalLink /></a>}</section>}
    {receipt?.gasError && <section className="notice error"><CircleAlert /><span>The SOL for fees was not sent: {receipt.gasError}</span></section>}
    {scheduled && <section className="transferResult delivery">{scheduled.status === 'sent' ? <Check /> : <Clock3 />}<span>{scheduled.status === 'pending' ? `Deposit confirmed · arrives by ${new Date(scheduled.sendBy).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} · you can close this page` : DELIVERY_TEXT[scheduled.status]}</span>
      <a href={`https://solscan.io/tx/${scheduled.signature || scheduled.depositSignature}`} target="_blank" rel="noreferrer">{scheduled.signature ? 'View transfer' : 'View deposit'} <ExternalLink /></a>
      {scheduled.status === 'pending' ? <button type="button" onClick={cancelDelivery}>Cancel</button> : scheduled.status !== 'sent' && <button type="button" onClick={deliverNow} disabled={sending}>Send now</button>}
      {scheduled.status !== 'pending' && <button type="button" aria-label="Dismiss" onClick={() => setScheduled(null)} disabled={sending}><X /></button>}</section>}
    <GasDialog offer={gasOffer} />
  </div>
}

// Why routing matters. It names no pool and quotes no figure: what gives a
// withdrawal away is how a pool is used, and that holds for every pool.

const GAS_DEFAULT = '0.005'
const GAS_SOURCE = {
  shielded: 'Your shielded SOL · no approval',
  wallet: 'Your wallet · one more approval',
  swap: 'This swap’s deposit · no second deposit',
  swapShielded: 'Your shielded SOL, after the swap',
  paused: 'Privacy Cash deposits are paused',
}

// Asked before paying a recipient that holds too little SOL to move what it gets.
// Cancel backs out of the payment; the offer's quote prices each amount.
function GasDialog({ offer }) {
  const dialog = useRef(null)
  const [amount, setAmount] = useState(GAS_DEFAULT)
  useEffect(() => {
    if (!offer) { dialog.current?.close(); return }
    setAmount(GAS_DEFAULT)
    dialog.current?.showModal()
  }, [offer])
  const net = rawTokenAmount(amount, 'SOL')
  const quote = offer && net > 0n ? offer.quote(net) : null
  const lacking = quote && quote.needs > offer.walletLamports
  const many = offer?.addresses.length > 1
  return <dialog className="paymentDialog gasDialog" ref={dialog} aria-labelledby="gasTitle" onClose={() => offer?.resolve(null)}>
    {offer && <>
      <h3 id="gasTitle">{many ? `${offer.addresses.length} addresses have no SOL` : 'This address has no SOL'}</h3>
      <p>{many ? 'They' : <code>{short(offer.addresses[0])}</code>} can receive {offer.asset} but can’t move or swap it without SOL for network fees. Send {many ? 'them' : 'it'} some SOL privately with this payment?</p>
      <label className="paymentFieldLabel" htmlFor="gasAmount">{many ? 'SOL each address gets' : 'SOL that arrives'}</label>
      <div className="gasAmount"><input id="gasAmount" type="text" inputMode="decimal" autoComplete="off" value={amount} onChange={(event) => setAmount(sanitizeAmount(event.target.value))} autoFocus /><b>SOL</b></div>
      {quote && <dl className="gasQuote">
        <div><dt>You pay</dt><dd>{rawTokenText(quote.total, 'SOL')} SOL</dd></div>
        <div><dt>Pool fee</dt><dd>{rawTokenText(quote.fee, 'SOL')} SOL</dd></div>
        <div><dt>From</dt><dd>{GAS_SOURCE[quote.source]}</dd></div>
      </dl>}
      {quote?.source === 'paused' ? <p className="paymentError">Privacy Cash deposits are paused, and your shielded Privacy Cash SOL can’t cover this amount.</p>
        : lacking ? <p className="paymentError">Your wallet holds {rawTokenText(offer.walletLamports, 'SOL')} SOL; this needs about {rawTokenText(quote.needs, 'SOL')} SOL with network fees.</p>
        : quote?.source === 'wallet' && <p className="gasNote">A fresh SOL deposit withdrawn seconds later makes this payment easier to trace back to your wallet. Shielded SOL leaves no such trail.</p>}
      <div className="paymentDialogActions">
        <button className="ghost" type="button" onClick={() => offer.resolve({})}>{offer.verb} without SOL</button>
        <button className="paymentPrimary gasConfirm" type="button" disabled={!quote || lacking || quote.source === 'paused'} onClick={() => offer.resolve({ ...quote, net })}>Add SOL</button>
      </div>
    </>}
  </dialog>
}

// Once per browser, on the first wallet connect. The flag holds no address and never leaves this browser.
const ONBOARDED_KEY = 'darksol:onboarded:v2'
// Each step lights up the real control it explains; a step whose control is not
// on screen (swap and bridge have no shield, delay or add buttons) is skipped.
const TOUR = [
  { target: '.sendAction', title: 'The best fit for you', example: true,
    body: 'For the amount you type, we measure how often each pool’s payments get traced, show it as 1 to 5 bars, and pick the best. Waiting before the payment goes out often adds bars.' },
  { target: '.shieldControl', title: 'Keep part shielded', body: 'Send only part of your deposit and keep the rest private, so the two amounts don’t match.' },
  { target: '.addReceiver', title: 'Several recipients', body: 'Split one payment between several addresses, so no single withdrawal matches your deposit.' },
]
const TOUR_GAP = 12

// The options list a 100 USDC send shows, with made-up numbers: Privacy Cash
// reaches 5 of 5 after a ~45 min optimal wait (3 now), Umbra v2 4 and Cloak 2.
const tourOption = (protocol, wait, waitSeconds, level, feeUsd) => ({
  id: `${protocol}:${wait}`, protocol, kind: wait === 'now' ? 'now' : 'later', wait, waitSeconds,
  level, score: level * 20 - 5, feeUsd, deposit: 100_000_000n, receives: 100_000_000n - BigInt(feeUsd * 1e6), kept: 0n, executable: true,
})
const TOUR_BEST = tourOption('privacycash', '45m', 2_700, 5, 0.42)
const TOUR_UMBRA = tourOption('umbrav2', 'now', 0, 4, 0.18)
const TOUR_RESULT = { suggested: TOUR_BEST, reason: 'privacy', fastest: TOUR_UMBRA,
  options: [TOUR_BEST, tourOption('privacycash', 'now', 0, 3, 0.42), TOUR_UMBRA, tourOption('cloakc', 'now', 0, 2, 0.31)] }

function TourExample() {
  return <div className="tourExample" aria-hidden="true" inert>
    <PrivateOptions result={TOUR_RESULT} chosen={TOUR_BEST} onChoose={() => {}} asset="USDC" />
  </div>
}

function Onboarding({ wallet, ready }) {
  const dialog = useRef(null)
  const card = useRef(null)
  const [seen, setSeen] = useState(() => { try { return localStorage.getItem(ONBOARDED_KEY) === '1' } catch { return false } })
  const [steps, setSteps] = useState([])
  const [step, setStep] = useState(0)
  const [rect, setRect] = useState(null)
  const current = steps[step]

  useEffect(() => {
    if (!wallet || !ready || seen || dialog.current?.open) return
    const present = TOUR.filter((item) => document.querySelector(item.target))
    if (!present.length) return
    setSteps(present); setStep(0); dialog.current?.showModal()
    track('onboarding_shown', {}, { once: true })
  }, [wallet, ready, seen])

  // Keep the spotlight on its control through scrolling and resizing.
  useEffect(() => {
    if (!current) return undefined
    const element = document.querySelector(current.target)
    element?.scrollIntoView({ block: 'center' })
    const measure = () => { const box = element?.getBoundingClientRect(); setRect(box ? { top: box.top, left: box.left, width: box.width, height: box.height } : null) }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    // The card renders once the spotlight is measured, so focus it a frame later.
    const frame = requestAnimationFrame(() => card.current?.querySelector('.paymentPrimary')?.focus())
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true) }
  }, [current])

  // Any close counts, so Escape or Skip ends it for good.
  function finish() {
    setSeen(true); setSteps([]); setRect(null)
    try { localStorage.setItem(ONBOARDED_KEY, '1') } catch {}
  }
  const last = step === steps.length - 1
  // Below the control, or above it when it sits in the lower half of the screen,
  // and lined up with whichever of its edges is nearer the middle.
  const below = rect && rect.top + rect.height / 2 < window.innerHeight / 2
  const width = Math.min(320, window.innerWidth - 32)
  const edge = rect && (rect.left + rect.width / 2 > window.innerWidth / 2 ? rect.left + rect.width - width : rect.left)
  const place = rect && {
    left: Math.max(16, Math.min(edge, window.innerWidth - width - 16)), width,
    ...(below ? { top: rect.top + rect.height + TOUR_GAP } : { bottom: window.innerHeight - rect.top + TOUR_GAP }),
  }
  return <dialog className="tour" ref={dialog} aria-labelledby="tourTitle" onClose={finish}>
    {rect && <div className="tourSpotlight" style={{ top: rect.top - 6, left: rect.left - 6, width: rect.width + 12, height: rect.height + 12 }} />}
    {current && place && <div className="tourCard" ref={card} style={place}>
      <span className="tourCount">{step + 1} of {steps.length}</span>
      <h3 id="tourTitle">{current.title}</h3>
      <p>{current.body}</p>
      {current.example && <TourExample />}
      <div className="tourFoot">
        <button className="ghost" type="button" onClick={() => dialog.current.close()}>Skip</button>
        <div>
          {step > 0 && <button className="ghost" type="button" onClick={() => setStep(step - 1)}>Back</button>}
          <button className="paymentPrimary" type="button" onClick={() => last ? dialog.current.close() : setStep(step + 1)}>{last ? 'Got it' : 'Next'}</button>
        </div>
      </div>
    </div>}
  </dialog>
}

function EstimateAnalytics({ estimate }) {
  if (!estimate) return null
  const rawScores = estimate.subScores || {}
  const scoreEntries = [
    ['depth', pickNumber(rawScores.depth, rawScores.depthScore, estimate.depthScore)],
    ['cover', pickNumber(rawScores.cover, rawScores.coverScore, estimate.coverScore)],
    ['similarity', pickNumber(rawScores.similarity, rawScores.similarityScore, estimate.similarityScore)],
    ['temporal', pickNumber(rawScores.temporal, rawScores.temporalScore, estimate.temporalScore)],
    ['activity', pickNumber(rawScores.activity, rawScores.activityScore, estimate.activityScore)],
    ['uniqueness', pickNumber(rawScores.uniqueness, rawScores.uniquenessScore, estimate.uniquenessScore)],
  ].filter(([, value]) => value !== null)
  const plan = estimate._plan || {}
  return <section className="estimateAnalytics">
    <div className="sectionTitle"><h2>Why this transfer received its score</h2><span>{plan.amount !== null && plan.amount !== undefined ? `${compact(plan.amount, 6)} ${plan.asset}` : ''}</span></div>
    <div className="estimateOverview panel"><div className={`estimateScore ${bandClass(estimate.band)}`}><span>Estimated privacy</span><strong>{bandLabel(estimate.band)}</strong><b>{scoreText(estimate.score)}</b></div><div className="estimateFacts"><div><span>Pool share</span><b>{formatPercent(estimate.poolShare)}</b></div><div><span>Similar-size flows</span><b>{finite(estimate.similarFlowCount) === null ? 'Unavailable' : compact(estimate.similarFlowCount, 0)}</b></div><div><span>{plan.targetLabel || 'Target'} wait</span><b>{formatDuration(estimate.recommendedWait ?? estimate.estimatedTimeToTarget)}</b></div></div></div>
    <div className="explainGrid">
      <section className="panel subScores"><div className="panelHead"><div><h2>Score components</h2><p>Independent signals</p></div></div>{scoreEntries.length ? <div className="scoreBars">{scoreEntries.map(([key, value]) => <div key={key}><span>{SUB_SCORE_LABELS[key] || key}</span><i><b style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></i><strong>{Math.round(value)}</strong></div>)}</div> : <div className="empty smallEmpty">Sub-scores unavailable</div>}</section>
      <section className="panel explanationPanel"><div className="panelHead"><div><h2>Explanation</h2><p>Evidence behind the estimate</p></div></div>{estimate.explanations?.length ? <ul>{estimate.explanations.map((entry, index) => { const text = explanationText(entry); const tone = explanationTone(entry, text); return <li className={tone} key={index}><i>{tone === 'negative' || tone === 'risk' ? '−' : '+'}</i><span>{text}</span></li> })}</ul> : <div className="empty smallEmpty">No explanation was returned for this estimate.</div>}</section>
    </div>
    {plan.strategy === 'multiple' && <section className="panel selectedReceivers"><ReceiverBreakdown receivers={estimate.receiverEstimates} asset={plan.asset} targetLabel={plan.targetLabel || 'Target'} /><div className="coordination"><span>Plan coordination risk</span><b className={bandClass(estimate.coordinationRisk)}>{bandLabel(estimate.coordinationRisk || 'Unavailable')}</b><small>{finite(estimate.coordinationPenalty) === null ? 'Penalty unavailable' : `−${compact(estimate.coordinationPenalty, 1)} score points`}</small></div></section>}
    <section className="panel selectedTimeline"><div><h2>Estimated privacy wait</h2><p>Expected score based on recent activity</p></div><EstimateTimeline timeline={estimate.timeline} targetScore={plan.targetScore || 75} /></section>
    <p className="estimateDisclaimer detailDisclaimer">This is an estimate, not a guarantee of anonymity. Historical activity does not guarantee future anonymity or unlinkability.</p>
  </section>
}

function FlowTooltip({ active, payload, label, token }) {
  if (!active || !payload?.length) return null
  return <div className="tip"><small>{label} UTC</small>{payload.map((entry) => <b key={entry.dataKey} style={{ color: entry.color }}>{entry.name}: {compact(entry.value)} {token}</b>)}</div>
}

// Deposits reach the pool along a few distinct paths, the pool mixes them, and
// withdrawals leave along unrelated paths that fade before they end: the
// diagram is the privacy claim itself. The pool's area follows the selected
// share of all-protocol TVL, and dots travel at the selected pools' inflow and
// outflow event rates, so an idle pool is visibly still.
function LiquidityFlow({ selectedTvl, totalTvl, inflowEvents, outflowEvents }) {
  const canvasRef = useRef(null)
  // The figures refresh every 30 seconds. Reading them through a ref retargets
  // the running drawing instead of tearing it down and starting again.
  const figures = useRef(null)
  const redraw = useRef(null)
  useLayoutEffect(() => {
    figures.current = { selectedTvl, totalTvl, inflowEvents, outflowEvents }
    redraw.current?.()
  }, [selectedTvl, totalTvl, inflowEvents, outflowEvents])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const context = canvas.getContext('2d')
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const accent = getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#FFC53D'
    // Seeded, so the paths are identical on every visit.
    let seed = 20260925
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const inflows = Array.from({ length: 9 }, (_, index) => ({ y: (index + .5) / 9 + (random() - .5) * .05, bend: .4 + random() * .2 }))
    const outflows = Array.from({ length: 24 }, (_, index) => {
      const position = (index + .5) / 24 + (random() - .5) * .03
      return { angle: (position - .5) * 1.95, y: position, bend: .25 + random() * .4 }
    })
    const pointAlpha = Array.from({ length: 340 }, () => .1 + random() * .24)
    const particles = []
    let width, height
    let visible = true; let frame = 0
    const start = performance.now()
    let nextIn = start + 500; let nextOut = start + 1300

    const bezier = (c, t) => {
      const u = 1 - t
      return [u * u * u * c[0] + 3 * u * u * t * c[2] + 3 * u * t * t * c[4] + t * t * t * c[6],
        u * u * u * c[1] + 3 * u * u * t * c[3] + 3 * u * t * t * c[5] + t * t * t * c[7]]
    }
    // Inflows start past the left edge and arrive at the pool radially.
    const inflowPath = ({ y, bend }, cx, cy, r) => {
      const angle = Math.PI + (.5 - y) * 1.7
      const dx = Math.cos(angle); const dy = Math.sin(angle)
      const endX = cx + dx * r; const endY = cy + dy * r
      const startX = -16; const startY = height * (.06 + y * .88)
      return [startX, startY, startX + (endX - startX) * bend, startY, endX + dx * r * .9, endY + dy * r * .9, endX, endY]
    }
    // Withdrawals leave the right side radially and fan out past the right edge.
    const outflowPath = ({ angle, y, bend }, cx, cy, r) => {
      const dx = Math.cos(angle); const dy = Math.sin(angle)
      const startX = cx + dx * r; const startY = cy + dy * r
      const endX = width + 16; const endY = height * (-.12 + y * 1.24)
      return [startX, startY, startX + dx * r * .8, startY + dy * r * .8, endX - (endX - startX) * bend, endY, endX, endY]
    }
    const line = (c, rgb, stops) => {
      const gradient = context.createLinearGradient(c[0], c[1], c[6], c[7])
      for (const [offset, alpha] of stops) gradient.addColorStop(offset, `rgba(${rgb},${alpha})`)
      context.strokeStyle = gradient
      context.beginPath(); context.moveTo(c[0], c[1]); context.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]); context.stroke()
    }
    const draw = (now) => {
      const { selectedTvl: selected, totalTvl: total } = figures.current
      const maxRadius = Math.min(height * .34, width * .2)
      const share = total > 0 ? Math.min(1, Math.max(0, selected / total)) : 0
      // Show the full outline while loading, then draw the measured share directly.
      const r = selected === null ? maxRadius : maxRadius * (.16 + .84 * Math.sqrt(share))
      const cx = width / 2; const cy = height / 2
      const inPaths = inflows.map((flow) => inflowPath(flow, cx, cy, r))
      const outPaths = outflows.map((flow) => outflowPath(flow, cx, cy, r))
      context.clearRect(0, 0, width, height)
      context.lineWidth = 1
      inPaths.forEach((c) => line(c, '237,237,237', [[0, 0], [.55, .1], [1, .22]]))
      context.lineWidth = .8
      outPaths.forEach((c) => line(c, '150,150,150', [[0, .17], [.5, .055], [1, 0]]))
      // The pool keeps a constant point density, so a smaller pool holds fewer points.
      const count = Math.max(48, Math.round(pointAlpha.length * Math.min(1, (r / maxRadius) ** 2)))
      for (let index = 0; index < count; index += 1) {
        const distance = r * (.62 + .35 * Math.sqrt((index + .5) / count))
        const angle = index * 2.39996
        context.fillStyle = `rgba(237,237,237,${pointAlpha[index]})`
        context.fillRect(cx + Math.cos(angle) * distance - .6, cy + Math.sin(angle) * distance - .6, 1.2, 1.2)
      }
      context.globalAlpha = .5
      context.strokeStyle = accent
      context.lineWidth = 1
      context.beginPath(); context.arc(cx, cy, r, 0, Math.PI * 2); context.stroke()
      context.globalAlpha = 1
      for (let index = particles.length - 1; index >= 0; index -= 1) {
        const particle = particles[index]
        const progress = (now - particle.born) / particle.life
        if (progress >= 1) { particles.splice(index, 1); continue }
        const inbound = particle.kind === 'in'
        const eased = inbound ? progress * progress * (3 - 2 * progress) : 1 - (1 - progress) ** 2
        const [x, y] = bezier(inbound ? inPaths[particle.path] : outPaths[particle.path], eased)
        const alpha = inbound ? Math.min(1, progress * 6, (1 - progress) * 8) : (1 - progress) ** 1.4
        context.fillStyle = inbound ? `rgba(237,237,237,${alpha * .95})` : `rgba(165,165,165,${alpha * .9})`
        context.beginPath(); context.arc(x, y, inbound ? 1.6 : 1.4, 0, Math.PI * 2); context.fill()
      }
    }

    const spawn = (now) => {
      const { inflowEvents: inbound, outflowEvents: outbound } = figures.current
      // More events, shorter gaps: a busy pool streams, an idle one stays still.
      const gap = (events) => Math.min(5200, Math.max(420, 5200 / Math.sqrt(1 + events))) * (.65 + Math.random() * .7)
      if (inbound > 0 && now >= nextIn) {
        particles.push({ kind: 'in', path: Math.floor(Math.random() * inflows.length), born: now, life: 2600 + Math.random() * 1000 })
        nextIn = now + gap(inbound)
      }
      if (outbound > 0 && now >= nextOut) {
        particles.push({ kind: 'out', path: Math.floor(Math.random() * outflows.length), born: now, life: 3600 + Math.random() * 1400 })
        nextOut = now + gap(outbound)
      }
    }
    const loop = (now) => {
      if (visible && !document.hidden) { spawn(now); draw(now) }
      frame = requestAnimationFrame(loop)
    }
    redraw.current = () => draw(performance.now())
    const resize = () => {
      const bounds = canvas.getBoundingClientRect()
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      width = Math.max(1, bounds.width); height = Math.max(1, bounds.height)
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      redraw.current()
    }
    resize()
    const resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(canvas)
    // Nothing is drawn while the hero is scrolled out of view.
    const intersection = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting })
    intersection.observe(canvas)
    if (!reducedMotion) frame = requestAnimationFrame(loop)
    return () => { redraw.current = null; cancelAnimationFrame(frame); resizeObserver.disconnect(); intersection.disconnect() }
    // Built once. Every figure the drawing reads comes from `figures`.
  }, [])

  return <canvas ref={canvasRef} className="flowCanvas" role="img" aria-label={selectedTvl === null ? 'Loading pool TVL' : `${money(selectedTvl)} selected TVL, normalized against ${money(totalTvl)} across all protocols`} />
}

// Module scope, not component state. App swaps whole trees when the route
// changes, so PrivacyHome unmounts the moment /analytics opens and anything it
// held in useState is discarded - which is why returning home used to show
// "Loading" again for numbers the browser had already fetched. Keeping the
// summary out here means a remount renders what is already known, and however
// many components subscribe, they share one request and one poll.
const POOL_SUMMARY_TTL = 30_000
const poolSummary = { state: { loading: true, pools: [], error: '' }, listeners: new Set(), fetchedAt: 0, timer: null, inflight: null }

function loadPoolSummary() {
  if (poolSummary.inflight) return poolSummary.inflight
  const publish = (state) => {
    poolSummary.state = state
    poolSummary.fetchedAt = Date.now()
    for (const listener of poolSummary.listeners) listener()
  }
  poolSummary.inflight = fetch('/api/summary')
    .then(async (response) => {
      if (!response.ok) throw new Error('Pool summary request failed')
      const result = await response.json()
      publish({ loading: false, pools: result.pools || [], error: '' })
    })
    // A refresh that fails keeps the figures already on screen; only the first
    // attempt has nothing better to show, and it shows zeroes rather than a
    // permanent "Loading".
    .catch((error) => publish({ ...poolSummary.state, loading: false, error: error.message }))
    .finally(() => { poolSummary.inflight = null })
  return poolSummary.inflight
}

function subscribePoolSummary(listener) {
  poolSummary.listeners.add(listener)
  if (!poolSummary.timer) poolSummary.timer = setInterval(loadPoolSummary, POOL_SUMMARY_TTL)
  return () => {
    poolSummary.listeners.delete(listener)
    // Nothing is watching, so stop polling until something is again.
    if (!poolSummary.listeners.size) { clearInterval(poolSummary.timer); poolSummary.timer = null }
  }
}

// Pool chips and protocol tabs: Privacy Cash and Cloak first, then the rest by
// live TVL, biggest first. Until the summary lands every other pool reads 0 and
// the sort is stable, so the manifest order shows through.
const FIRST_POOLS = ['privacycash', 'cloakc']
function poolOrder(ids, pools) {
  const tvl = (id) => pools.find((pool) => pool.protocol === id)?.tvl || 0
  const first = (id) => (FIRST_POOLS.includes(id) ? FIRST_POOLS.indexOf(id) : FIRST_POOLS.length)
  return [...ids].sort((a, b) => first(a) - first(b) || tvl(b) - tvl(a))
}

function usePoolSummary() {
  const state = useSyncExternalStore(subscribePoolSummary, () => poolSummary.state)
  useEffect(() => { if (Date.now() - poolSummary.fetchedAt > POOL_SUMMARY_TTL) loadPoolSummary() }, [])
  return state
}

function LiquidityUniverse() {
  // /api/summary already values every pool in USD, so nothing is derived here
  // beyond adding up the pools the visitor has selected.
  const summary = usePoolSummary()
  const [selectedPools, setSelectedPools] = useState(SOLANA_POOL_IDS)
  const unavailable = summary.error && !summary.pools.length
  const status = summary.loading ? 'Loading…' : unavailable ? 'Unavailable' : ''
  const amountText = (value) => status || money(value)

  const included = summary.pools.filter((pool) => selectedPools.includes(pool.protocol))
  const totalTvl = summary.pools.reduce((sum, pool) => sum + (SOLANA_POOL_IDS.includes(pool.protocol) ? pool.tvl : 0), 0)
  const selectedTvl = included.reduce((sum, pool) => sum + pool.tvl, 0)
  const inflow = included.reduce((sum, pool) => sum + pool.inflow, 0); const outflow = included.reduce((sum, pool) => sum + pool.outflow, 0)
  const inflowEvents = included.reduce((sum, pool) => sum + pool.inflowEvents, 0); const outflowEvents = included.reduce((sum, pool) => sum + pool.outflowEvents, 0)
  const togglePool = (id) => setSelectedPools((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])
  const poolButton = (id) => { const pool = summary.pools.find((item) => item.protocol === id); const active = selectedPools.includes(id); return <button type="button" className={active ? 'selected' : ''} aria-pressed={active} onClick={() => togglePool(id)} key={id}><ProtocolLogo protocol={id} name={analyticsLabel(id)} /><span>{analyticsLabel(id)}<small>{amountText(pool?.tvl || 0)}</small></span><i /></button> }
  return <section className="liquidityUniverse" aria-label="Privacy pool liquidity and capital flow">
    <div className="universeCopy"><h2>Live private liquidity</h2><p>Anyone can see money go into a privacy pool. What keeps a withdrawal private is how many others it could have come from.</p><div className="universeLegend"><span className="in"><i /> Inflow {amountText(inflow)}</span><span className="out"><i /> Withdrawals {amountText(outflow)}</span></div></div>
    <div className="liquidityVisual">
      {!unavailable && <LiquidityFlow selectedTvl={summary.loading ? null : selectedTvl} totalTvl={totalTvl} inflowEvents={inflowEvents} outflowEvents={outflowEvents} />}
      <div className="tvlReadout"><span>TVL</span><strong>{amountText(selectedTvl)}</strong><small>{selectedPools.length ? poolOrder(selectedPools, summary.pools).map(analyticsLabel).join(' + ') : 'No pools selected'}</small></div>
    </div>
    <div className="poolSelector"><div className="poolGroup"><small>Solana native</small><div>{poolOrder(SOLANA_POOL_IDS, summary.pools).map(poolButton)}</div></div></div>
  </section>
}

const RECENT_SHOWN = 7
const MORE_PAGE = 20

// The newest flows from the analytics response, then older pages from
// /api/activity on demand, each continuing after the last row shown. Rows are
// merged by id, so a refresh that brings new flows in at the top never repeats one.
function RecentActivity({ analytics, loading, protocol }) {
  const ci = protocol === 'nearci'
  const [older, setOlder] = useState([])
  const [more, setMore] = useState('idle') // idle | loading | end | error
  const seen = new Set()
  const rows = [...analytics.recent.slice(0, RECENT_SHOWN), ...older].filter(({ id }) => !seen.has(id) && seen.add(id))
  async function loadMore() {
    const last = rows.at(-1)
    if (!last) return
    setMore('loading')
    try {
      const response = await fetch(`/api/activity?protocol=${protocol}&before=${last.timestamp}&beforeId=${encodeURIComponent(last.id)}&limit=${MORE_PAGE}`)
      const result = await response.json()
      if (!response.ok) throw new Error(result.detail || 'Activity request failed')
      // Keep every row on screen, not just the older pages: a refresh can push
      // a head row past RECENT_SHOWN, and it must not drop out of the list.
      setOlder([...rows, ...result.flows])
      setMore(result.flows.length < MORE_PAGE ? 'end' : 'idle')
    } catch { setMore('error') }
  }
  return <section className="panel recent"><div className="panelHead"><div><h2>Recent activity</h2><p>Latest external flows</p></div><a className="ghost" href={analytics.explorerAccount || `https://solscan.io/account/${analytics.programId || ''}`} target="_blank" rel="noreferrer">{analytics.chain === 'near' ? 'NearBlocks' : 'Solscan'} <ArrowUpRight /></a></div><div className="table"><div className="tr th"><span>Time</span><span>Participant</span><span>Type</span><span>Amount</span><span>Transaction</span></div>{!rows.length && <div className="empty">{loading ? 'Loading stored data…' : 'No external flows in this window'}</div>}{rows.map((flow) => <div className="tr" key={flow.id}><span>{age(flow.timestamp)}</span><code>{short(flow.participant)}</code><span className={`direction ${flow.flowType}`}><i />{ci ? CI_TYPE_NAMES[flow.flowType] : flow.flowType.replace('_', ' ')}</span><b>{flowAmount(flow.amount, flow.asset)} {flow.asset}{flow.counterAsset ? ` → ${flow.counterAsset}` : ''}{ci && flow.network ? <small className="flowNetwork"> {flow.network}</small> : null}</b><a className="tx" href={`${analytics.explorerTransaction || 'https://solscan.io/tx/'}${flow.signature}`} target="_blank" rel="noreferrer">{short(flow.signature)} <ExternalLink /></a></div>)}</div>
    {rows.length >= RECENT_SHOWN && more !== 'end' && <div className="loadMore"><button type="button" className="ghost" onClick={loadMore} disabled={more === 'loading'}>{more === 'loading' ? 'Loading…' : more === 'error' ? 'Could not load, try again' : 'Load more'}</button></div>}
  </section>
}

function ProtocolDashboard({ protocol, selectedEstimate, onSelectProtocol, onLaunchApp }) {
  const poolSizes = usePoolSummary()
  useEffect(() => { loadNearCiStats().catch(() => {}) }, [])
  const [range, setRange] = useState('30D')
  const [token, setToken] = useState('USDC')
  // Privacy leads; the flow charts are for whoever wants the raw activity.
  // NEAR Confidential Intents is measured by the backend's `nearci` service,
  // which also builds its Activity view: the CI Treasury's flows and balances.
  const ci = protocol === 'nearci'
  const traced = PRIVACY_POOLS.includes(protocol) || ci
  const [tab, setTab] = useState('privacy')
  const view = traced ? tab : 'activity'
  const ranges = ci ? CI_RANGES : RANGES
  const shownRange = ranges.includes(range) ? range : '30D'
  const flowTypes = ci ? CI_FLOW_TYPES : FLOW_TYPES
  // CI's privacy view reads its own endpoint, so its flows load only for Activity.
  const wantsFlows = !ci || view === 'activity'
  const [analytics, setAnalytics] = useState(EMPTY)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!wantsFlows) { setAnalytics(EMPTY); setError(''); setLoading(false); return undefined }
    const controller = new AbortController()
    async function load() {
      setLoading(true)
      try {
        const response = await fetch(`/api/analytics?protocol=${protocol}&interval=${shownRange.toLowerCase()}`, { signal: controller.signal })
        const result = await response.json()
        if (!response.ok) throw new Error(result.detail || 'Analytics request failed')
        setAnalytics(result); setError('')
      } catch (requestError) { if (requestError.name !== 'AbortError') setError(requestError.message) }
      finally { setLoading(false) }
    }
    load(); const timer = setInterval(load, 30_000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [protocol, shownRange, wantsFlows])

  const data = useMemo(() => analytics.buckets.map((bucket) => ({ ...bucket, name: bucketLabel(bucket.timestamp, shownRange) })), [analytics.buckets, shownRange])
  const state = analytics.poolState || EMPTY.poolState
  const activity = analytics.activity || EMPTY.activity
  // Muted amber marks one bar per histogram: the most common flow size, and the
  // hour it is now, so the current point in the daily cycle is readable.
  const amountBuckets = activity.amountDistribution || []
  const hourBuckets = activity.timeDistribution || []
  const peakCount = Math.max(0, ...amountBuckets.map((bucket) => bucket.count))
  const utcHour = new Date().getUTCHours()
  const problems = <ProblemRing protocol={protocol} name={analyticsLabel(protocol)} />

  return <div className="protocolPage">
    <header className="analyticsHeader"><div><h1>Pool privacy</h1></div><div className="analyticsActions"><a className="ghost launchApp" href="/" onClick={onLaunchApp}>Send privately <ArrowUpRight /></a></div></header>
    <LiquidityUniverse />
    <div className="analyticsProtocolTabs" aria-label="Analytics project">{poolOrder(ANALYTICS_IDS, poolSizes.pools).map((id) => <button type="button" className={protocol === id ? 'on' : ''} onClick={() => { if (id !== protocol) track('protocol_selected', { protocol: id, where: 'analytics' }); onSelectProtocol(id) }} key={id}><ProtocolLogo protocol={id} name={analyticsLabel(id)} /><span>{analyticsLabel(id)}</span></button>)}</div>
    <div className="analyticsToolbar">
      <div className="viewTabs" role="tablist" aria-label="View">
        <button type="button" role="tab" aria-selected={view === 'privacy'} disabled={!traced} onClick={() => setTab('privacy')}>Privacy{!traced && <em>Soon</em>}</button>
        <button type="button" role="tab" aria-selected={view === 'activity'} onClick={() => setTab('activity')}>Activity</button>
      </div>
      {wantsFlows && <div className="ranges">{ranges.map((item) => <button className={shownRange === item ? 'on' : ''} onClick={() => setRange(item)} key={item}>{item}</button>)}</div>}
    </div>
    {error && <section className="notice error"><CircleAlert /><b className="indexState error">Error</b><span>{error}</span></section>}
    <EstimateAnalytics estimate={selectedEstimate} />

    {view === 'privacy' ? (ci ? <NearCiPrivacy aside={problems} /> : <PoolPrivacy protocol={protocol} range={range} aside={problems} />) : <>
    <div className="sectionTitle"><h2>{ci ? <>Treasury balances <small>SOL, USDC and USDT on every chain</small></> : 'Current balances'}</h2><strong>{money(state.totalUsd)} TVL</strong></div>
    <section className="poolGrid">{ASSETS.map((asset) => <Metric key={asset} label={`${asset} balance`} value={`${compact(state.balances?.[asset], asset === 'SOL' ? 4 : 2)} ${asset}`} note={money(state.usd?.[asset])} />)}</section>

    <section className="panel chartPanel">
      <div className="panelHead"><div><h2>External flow</h2></div><div className="controls"><div className="tokenTabs">{ASSETS.map((item) => <button className={token === item ? 'on' : ''} onClick={() => setToken(item)} key={item}>{item}</button>)}</div></div></div>
      <div className="flowSummary">{flowTypes.map(([key, label, color]) => <div key={key}><i style={{ background: color }} /><span>{label}</span><b>{compact(analytics.externalFlows?.[key]?.[token], token === 'SOL' ? 4 : 2)} {token}</b></div>)}<small>{WINDOW_LABELS[shownRange]}</small></div>
      <div className="chart"><ResponsiveContainer><AreaChart data={data}><CartesianGrid vertical={false} stroke="#1A1A1A" /><XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill:'#6E6E6E', fontSize:11 }} interval={shownRange === '90D' ? 14 : shownRange === '30D' ? 4 : 3} /><YAxis yAxisId="flow" axisLine={false} tickLine={false} tick={{ fill:'#6E6E6E', fontSize:11 }} tickFormatter={compact} width={64} /><YAxis yAxisId="pool" orientation="right" axisLine={false} tickLine={false} tick={{ fill:'var(--accent-muted)', fontSize:11 }} tickFormatter={compact} width={64} /><Tooltip content={<FlowTooltip token={token} />} />{flowTypes.map(([key, label, color, suffix, dash]) => <Area key={key} yAxisId="flow" type="monotone" dataKey={`${token}${suffix}`} name={label} stroke={color} strokeDasharray={dash} fill="transparent" strokeWidth={key === 'deposits' ? 1.75 : 1.4} />)}<Line yAxisId="pool" type="monotone" dataKey={`${token}Pool`} name="Pool balance" stroke="var(--accent)" strokeWidth={2} dot={false} /></AreaChart></ResponsiveContainer></div>
    </section>

    <div className="sectionTitle activityTitle"><h2>Behavior inside this window</h2><span>{analytics.flowMethod}</span></div>
    <section className="activityMetrics"><Metric label="Transactions" value={compact(activity.txCount, 0)} /><Metric label="Unique amounts" value={compact(activity.uniqueAmounts, 0)} /><Metric label="1h recent volume" value={formatMetricMoney(activity.recentVolume?.oneHourUsd)} /><Metric label="24h recent volume" value={formatMetricMoney(activity.recentVolume?.twentyFourHoursUsd)} /></section>
    <div className="analyticsRow">
      <section className="panel distribution"><div className="panelHead"><div><h2>Amount distribution</h2><p>External flows by USD size</p></div></div>{activity.usdValuationComplete === false ? <div className="empty smallEmpty">Stored USD prices are unavailable for part of this window.</div> : <div className="smallChart"><ResponsiveContainer><BarChart data={amountBuckets}><CartesianGrid vertical={false} stroke="#1A1A1A" /><XAxis dataKey="label" tick={{ fill:'#6E6E6E', fontSize:10 }} axisLine={false} tickLine={false} /><YAxis tick={{ fill:'#6E6E6E', fontSize:10 }} axisLine={false} tickLine={false} /><Bar dataKey="count" radius={[2,2,0,0]}>{amountBuckets.map((bucket) => <Cell key={bucket.label} fill={bucket.count === peakCount ? 'var(--accent-muted)' : '#4A4A4A'} />)}</Bar></BarChart></ResponsiveContainer></div>}</section>
      <section className="panel distribution"><div className="panelHead"><div><h2>Time distribution</h2><p>Transactions by UTC hour, current hour marked</p></div></div><div className="smallChart"><ResponsiveContainer><BarChart data={hourBuckets}><XAxis dataKey="hour" tick={{ fill:'#6E6E6E', fontSize:10 }} axisLine={false} tickLine={false} interval={3} /><YAxis hide /><Bar dataKey="count" radius={[2,2,0,0]}>{hourBuckets.map((bucket) => <Cell key={bucket.hour} fill={bucket.hour === utcHour ? 'var(--accent-muted)' : '#4A4A4A'} />)}</Bar></BarChart></ResponsiveContainer></div></section>
    </div>

    <RecentActivity key={`${protocol}:${shownRange}`} analytics={analytics} loading={loading} protocol={protocol} />
    </>}
  </div>
}

function PaymentLinksPage({ walletSession }) {
  const summary = usePoolSummary()
  return <PaymentLinks summary={summary} walletSession={walletSession} />
}

// Opens when Connect finds more than one installed wallet, or none: then a phone
// opens this page inside a wallet app, a computer gets where to install one.
function WalletPicker({ picker }) {
  const dialog = useRef(null)
  useEffect(() => { picker ? dialog.current?.showModal() : dialog.current?.close() }, [picker])
  const none = picker && !picker.options.length ? noWalletLinks(window.location.href, navigator.userAgent, navigator.maxTouchPoints) : null
  return <dialog className="paymentDialog walletPicker" ref={dialog} aria-labelledby="walletPickerTitle" onClose={() => picker?.resolve(null)}>
    {picker && <>
      <h3 id="walletPickerTitle">{none ? 'No Solana wallet found' : 'Connect a wallet'}</h3>
      {none && <p>{none.phone ? 'On a phone, DarkSol connects from inside your wallet app.' : 'Install a wallet extension, then reload this page.'}</p>}
      <div className="walletChoices">{none
        ? none.links.map((link) => <a key={link.name} className="ghost" href={link.href} {...(!none.phone && { target: '_blank', rel: 'noopener noreferrer' })}>
          {none.phone ? `Open in ${link.name}` : `Install ${link.name}`}
        </a>)
        : picker.options.map((option) => <button key={option.name} className="ghost" type="button" onClick={() => picker.resolve(option)}>
          {option.icon && <img src={option.icon} alt="" />}{option.name}
        </button>)}</div>
      <div className="paymentDialogActions"><button className="ghost" type="button" onClick={() => dialog.current.close()}>{none ? 'Close' : 'Cancel'}</button></div>
    </>}
  </dialog>
}

// Mounted only while the drawer is open, so balances and prices load on demand.
function WalletPanel({ wallet, confidential = false, onClose, onDisconnect, onPaymentLinks }) {
  const prices = useUsdPrices(ASSETS)
  // A missing asset is still loading; null means its balance could not be read.
  const [balances, setBalances] = useState({})
  const [copied, setCopied] = useState(false)
  const shieldedIds = confidential ? CONFIDENTIAL_SHIELDED_IDS : SHIELDED_POOL_IDS
  const { pools, status: scanStatus, reveal, rescan } = useShieldedPools(wallet, true, shieldedIds)
  // Paid payment links not collected yet; locked without a saved merchant credential.
  const [links, setLinks] = useState({ state: 'loading' })

  useEffect(() => {
    let live = true
    import('./wallet-balance.js').then(({ getWalletAssetBalance }) => ASSETS.forEach((asset) => getWalletAssetBalance(wallet.address, asset)
      .then((balance) => Number(rawTokenText(balance.raw, asset)), () => null)
      .then((value) => { if (live) setBalances((current) => ({ ...current, [asset]: value })) })))
    return () => { live = false }
  }, [wallet.address])

  useEffect(() => {
    const controller = new AbortController()
    setLinks({ state: 'loading' })
    uncollectedTotals(wallet.address, controller.signal).then(
      (totals) => { if (!controller.signal.aborted) setLinks(totals ? { state: 'ready', balances: totals } : { state: 'locked' }) },
      () => { if (!controller.signal.aborted) setLinks({ state: 'error' }) })
    return () => controller.abort()
  }, [wallet.address])

  const visiblePools = Object.fromEntries(shieldedIds.filter((id) => pools[id]).map((id) => [id, pools[id]]))
  const shielded = { ...visiblePools, links }
  const locked = shieldedIds.filter((id) => pools[id]?.state === 'locked')
  const failed = shieldedIds.filter((id) => pools[id]?.state === 'error')
  const retryable = [...locked, ...failed]
  const scanning = Object.values(shielded).some((entry) => entry.state === 'loading')
  const shieldedRows = ASSETS.map((asset) => {
    const sources = Object.entries(shielded).filter(([, entry]) => entry.balances?.[asset] > 0n)
    const raw = sources.reduce((sum, [, entry]) => sum + BigInt(entry.balances[asset]), 0n)
    return { asset, amount: Number(rawTokenText(raw, asset)), sources: sources.map(([source]) => source) }
  }).filter((row) => row.amount > 0)
  const uncollected = ASSETS.filter((asset) => shielded.links?.balances?.[asset] > 0n)
    .map((asset) => `${compact(Number(rawTokenText(BigInt(shielded.links.balances[asset]), asset)), 6)} ${asset}`)

  const usdOf = (asset, amount) => amount === 0 ? 0 : amount != null && prices[asset] ? amount * prices[asset] : null
  const loaded = ASSETS.every((asset) => balances[asset] !== undefined)
  const publicRows = ASSETS.filter((asset) => balances[asset] !== 0 && balances[asset] !== undefined)
  const publicValues = ASSETS.map((asset) => usdOf(asset, balances[asset]))
  const publicTotal = loaded && !publicValues.includes(null) ? publicValues.reduce((sum, value) => sum + value, 0) : null
  const shieldedValues = shieldedRows.map((row) => usdOf(row.asset, row.amount))
  const shieldedTotal = shieldedValues.includes(null) ? null : shieldedValues.reduce((sum, value) => sum + value, 0)

  async function copy() {
    try { await navigator.clipboard.writeText(wallet.address); setCopied(true); setTimeout(() => setCopied(false), 1500) }
    catch { /* The full address is in the title and on Solscan. */ }
  }

  return <div className="walletPanel">
    <div className="walletPanelHead">
      {wallet.icon ? <img src={wallet.icon} alt="" /> : <span className="walletIcon"><Wallet /></span>}
      <div><strong>{wallet.name || 'Wallet'}</strong>
        <span className="walletAddress"><code title={wallet.address}>{short(wallet.address)}</code>
          <button type="button" title="Copy address" aria-label={copied ? 'Address copied' : 'Copy address'} onClick={copy}>{copied ? <Check /> : <Copy />}</button>
          <a href={`https://solscan.io/account/${wallet.address}`} target="_blank" rel="noreferrer" title="View on Solscan" aria-label="View on Solscan"><ExternalLink /></a></span></div>
      <button type="button" className="walletPanelClose" aria-label="Close wallet" onClick={onClose}><X /></button>
    </div>

    <div className="walletTotal">
      <p className="eyebrow">Total balance</p>
      <strong>{publicTotal !== null ? money(publicTotal + (shieldedTotal ?? 0)) : loaded ? '—' : <span className="shimmerText">$0.00</span>}</strong>
      <div className="walletSplit">
        <span><i className="public" />Public {publicTotal !== null ? money(publicTotal) : loaded ? '—' : '…'}</span>
        <span><i className="shielded" />Shielded {scanning && !shieldedRows.length ? '…' : shieldedTotal === null ? '—' : money(shieldedTotal)}</span>
      </div>
    </div>

    <section className="walletSection">
      <h4>Wallet</h4>
      {!loaded && !publicRows.length ? <div className="walletSkeleton"><i /><i /></div>
        : publicRows.length ? <ul className="walletTokens">{publicRows.map((asset) => <li key={asset}><AssetLogo asset={asset} />
          <span>{asset}<small>{balances[asset] === null ? 'Unavailable' : compact(balances[asset], 6)}</small></span>
          <b>{usdOf(asset, balances[asset]) === null ? '—' : money(usdOf(asset, balances[asset]))}</b></li>)}</ul>
          : <p className="walletEmpty">No SOL, USDC or USDT in this wallet.</p>}
    </section>

    <section className="walletSection">
      <h4>Shielded{scanning && <span className="walletScanning" aria-label="Reading shielded balances" />}
        {retryable.length > 0 && !scanning && <button type="button" className="walletReveal" onClick={reveal}>
          {locked.length ? 'Reveal' : 'Retry'}</button>}</h4>
      {shieldedRows.length > 0 && <ul className="walletTokens">{shieldedRows.map((row) => <li key={row.asset}><AssetLogo asset={row.asset} />
        <span>{row.asset}<small>{compact(row.amount, 6)} · {row.sources.map(sourceName).join(', ')}</small></span>
        <b>{usdOf(row.asset, row.amount) === null ? '—' : money(usdOf(row.asset, row.amount))}</b></li>)}</ul>}
      {scanStatus && <p className="walletStatus">{scanStatus}</p>}
      <RecentNotesHint className="walletEmpty walletRecent" entry={pools.privacycash} assets={ASSETS} onRescan={() => rescan('privacycash')} busy={scanning || Boolean(scanStatus)} />
      {!scanning && locked.length > 0 && <p className="walletEmpty">Reveal signs a message to read your {locked.map(sourceName).join(' and ')} balance. Nothing is sent on-chain.</p>}
      {!scanning && failed.length > 0 && <p className="walletEmpty">Could not read your {failed.map(sourceName).join(' and ')} balance.</p>}
      {!scanning && !shieldedRows.length && !retryable.length && <p className="walletEmpty">No shielded funds.</p>}
      {uncollected.length > 0 && <a className="walletCollect" href="/payment-links" onClick={onPaymentLinks}>
        <span><b>{uncollected.join(' + ')}</b> from payment links is ready to collect</span><ArrowRight /></a>}
    </section>

    <button type="button" className="walletDisconnect" onClick={onDisconnect}><LogOut />Disconnect</button>
  </div>
}

// The wallet's one control on every page but analytics: connect, see balances, disconnect.
// `children`: page actions shown left of the wallet button (the send settings on the home page).
function WalletMenu({ walletSession, confidential = false, onPaymentLinks, children }) {
  const { wallet, connecting, connectWallet, disconnectWallet } = walletSession
  const drawer = useRef(null)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { open && wallet ? drawer.current?.showModal() : drawer.current?.close() }, [open, wallet])
  useEffect(() => {
    if (!error) return undefined
    const timer = setTimeout(() => setError(''), 6000)
    return () => clearTimeout(timer)
  }, [error])
  async function press() {
    setError('')
    if (wallet) return setOpen(true)
    try { await connectWallet() } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }
  function disconnect() {
    // The merchant credential is kept in this browser until Disconnect.
    forgetAccess(wallet.address)
    setOpen(false)
    disconnectWallet()
  }
  return <div className="walletMenu">
    {children}
    <button type="button" className={`walletButton${wallet ? ' connected' : ''}`} aria-haspopup={wallet ? 'dialog' : undefined} disabled={connecting} onClick={press}>
      {wallet ? <>{wallet.icon ? <img src={wallet.icon} alt="" /> : <Wallet />}<span>{short(wallet.address)}</span><ChevronDown /></>
        : <><Wallet /><span>{connecting ? 'Connecting…' : 'Connect wallet'}</span></>}
    </button>
    {error && <p className="walletMenuError" role="alert">{error}</p>}
    <dialog className="walletDrawer" ref={drawer} aria-label="Wallet" onClose={() => setOpen(false)}
      onClick={(event) => { if (event.target === event.currentTarget) drawer.current.close() }}>
      {open && wallet && <WalletPanel wallet={wallet} confidential={confidential} onClose={() => drawer.current.close()} onDisconnect={disconnect}
        onPaymentLinks={(event) => { drawer.current.close(); onPaymentLinks(event) }} />}
    </dialog>
  </div>
}

function App() {
  const walletSession = useWalletSession()
  const walletPicker = <WalletPicker picker={walletSession.picker} />
  const getPage = () => window.location.pathname.startsWith('/pay/') ? 'checkout' : /^\/trace(\/|$)/.test(window.location.pathname) ? 'trace' : ({ '/analytics': 'analytics', '/payment-links': 'payments' }[window.location.pathname.replace(/\/+$/, '')] || 'home')
  const [view, setView] = useState(getPage)
  // The path as well as the view: going from one trace to another keeps view 'trace'.
  const [path, setPath] = useState(() => window.location.pathname)
  const lastViewedPath = useRef(path)
  useEffect(() => {
    // The initial document was counted by middleware; only count route changes.
    if (lastViewedPath.current === path) return
    lastViewedPath.current = path
    recordPageView(path)
  }, [path])
  useEffect(() => {
    syncNoTrackPreference()
    dropCampaignTags()
  }, [])
  useEffect(() => {
    if (!walletSession.restoreSettled) return
    reportSessionStarted(SESSION_PAGE[view] ?? 'home', Boolean(walletSession.wallet))
  }, [walletSession.restoreSettled])
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  // The send settings live here so the top bar can open them beside the wallet.
  const [sendSettings, setSendSettings] = useState(loadSettings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => saveSettings(sendSettings), [sendSettings])
  const [protocol, setProtocol] = useState('privacycash')
  const [selectedEstimate, setSelectedEstimate] = useState(null)
  useEffect(() => {
    if (getPage() === 'analytics' && window.location.search) window.history.replaceState({}, '', '/analytics')
    const syncLocation = () => { setView(getPage()); setPath(window.location.pathname) }
    window.addEventListener('popstate', syncLocation)
    return () => window.removeEventListener('popstate', syncLocation)
  }, [])
  useEffect(() => {
    const isAnalytics = view === 'analytics'
    if (view === 'checkout') {
      document.title = 'Private checkout - DarkSol'
      document.querySelector('meta[name="description"]')?.setAttribute('content', 'Pay a private DarkSol invoice on Solana.')
      return
    }
    document.title = isAnalytics ? 'Pool privacy – DarkSol' : view === 'payments' ? 'Payment links – DarkSol' : view === 'trace' ? 'Trace a withdrawal – DarkSol' : 'DarkSol – Send privately on Solana'
    const description = isAnalytics
      ? 'How often withdrawals from Solana privacy pools point to one wallet, and the live flows of each pool.'
      : view === 'payments' ? 'Create private payment links and track your invoices with DarkSol.'
      : view === 'trace' ? 'See which wallets could have funded a Privacy Cash or Cloak withdrawal: the strongest, probable and possible candidates.'
      : 'DarkSol compares Solana privacy pools and sends through the pool and timing that keep you hidden. Check whether any withdrawal can be traced, for free.'
    document.querySelector('meta[name="description"]')?.setAttribute('content', description)
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', `https://darksol.app${isAnalytics ? '/analytics' : view === 'payments' ? '/payment-links' : view === 'trace' ? '/trace' : '/'}`)
  }, [view])
  useEffect(() => {
    if (!drawerOpen) return
    const closeOnEscape = (event) => { if (event.key === 'Escape') setDrawerOpen(false) }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', closeOnEscape)
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener('keydown', closeOnEscape) }
  }, [drawerOpen])
  function navigate(to, state = {}) { window.history.pushState(state, '', to); setView(getPage()); setPath(window.location.pathname) }
  function openAnalytics(id = protocol) { setProtocol(id); setSelectedEstimate(null); if (view !== 'analytics') navigate('/analytics') }
  function closeDrawer() { setDrawerOpen(false) }
  function launchApp(event) { event.preventDefault(); closeDrawer(); navigate('/') }
  function openHome(event) { event.preventDefault(); closeDrawer(); navigate('/') }
  function openPaymentLinks(event) { event.preventDefault(); closeDrawer(); navigate('/payment-links') }
  function openTrace(event) { event.preventDefault(); closeDrawer(); navigate('/trace') }
  function openAnalyticsPage(event) { event.preventDefault(); closeDrawer(); openAnalytics(protocol) }
  const walletMenu = <WalletMenu walletSession={walletSession} confidential={sendSettings.confidential === true} onPaymentLinks={openPaymentLinks}>
    {view === 'home' && <button type="button" className="walletButton topSettings" aria-label="Send settings" aria-haspopup="dialog" onClick={() => { track('send_action', { action: 'settings', cohort: sessionCohort().cohort }); setSettingsOpen(true) }}><SlidersHorizontal /></button>}
  </WalletMenu>
  const mobileNav = <>
    <MobileBar onOpen={() => setDrawerOpen(true)} />
    <Sidebar open={sidebarOpen} view={view} onToggle={() => setSidebarOpen(!sidebarOpen)} onHome={openHome} onPaymentLinks={openPaymentLinks} onTrace={openTrace} onAnalytics={openAnalyticsPage} onClose={closeDrawer} />
    {drawerOpen && <button className="drawerScrim" type="button" aria-label="Close navigation" onClick={closeDrawer} />}
  </>
  if (view === 'analytics') return <div className={`analyticsApp${drawerOpen ? ' drawerOpen' : ''}`}>{mobileNav}<main className="analyticsMain"><ProtocolDashboard protocol={protocol} selectedEstimate={selectedEstimate} onSelectProtocol={openAnalytics} onLaunchApp={launchApp} /><footer className="socialFoot">{xLink}{telegramLink}{githubLink}</footer></main>{walletPicker}</div>
  if (view === 'checkout') return <div className={`app ${sidebarOpen ? 'sidebarOpen' : 'sidebarClosed'}${drawerOpen ? ' drawerOpen' : ''}`}>{mobileNav}<main><PaymentCheckout key={path} paymentId={path.split('/')[2] || ''} walletSession={walletSession} /></main>{walletMenu}{walletPicker}</div>
  return <div className={`app ${sidebarOpen ? 'sidebarOpen' : 'sidebarClosed'}${drawerOpen ? ' drawerOpen' : ''}`}>{mobileNav}<main>{view === 'payments' ? <PaymentLinksPage walletSession={walletSession} />
    // Not decoded: a hash or wallet address is plain base58, and a malformed escape would throw. TracePage parses it before any request.
    : view === 'trace' ? <TracePage key={path} signature={path.split('/')[2] || ''} walletSession={walletSession} onTrace={(target, opts) => { track('send_action', { action: 'trace_submitted', cohort: sessionCohort().cohort }); navigate(`/trace/${target}`, opts?.fromWallet ? { fromWallet: opts.fromWallet } : {}) }} onSend={() => { track('send_action', { action: 'trace_to_send', cohort: sessionCohort().cohort }); navigate('/') }} />
    : <PrivacyHome walletSession={walletSession} settings={sendSettings} />}</main>{walletMenu}{walletPicker}
    <SendSettings open={settingsOpen} settings={sendSettings} onChange={setSendSettings} onClose={() => setSettingsOpen(false)} /><Onboarding wallet={walletSession.wallet} ready={view === 'home'} /></div>
}

createRoot(document.getElementById('root')).render(<App />)
