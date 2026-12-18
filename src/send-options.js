// The ways to send this amount privately, and the one we suggest. Each option's
// privacy is measured, not scored: the share of DarkSol sends like it that our
// tracer linked to the sender. Covered exact amounts use the public prepared
// /api/privacy-analysis table (darksol-backend docs/PRIVACY_ANALYSIS.md).
// Uncovered amounts, unavailable tables and unsupported pools use the
// amount's size bucket in GET /api/privacy-quote (docs/PRIVACY_QUOTE.md), good
// to about ±10. Pure: the page passes in the quote (merged by withSimulation),
// prices, shielded balances and settings.
//
// Ranking. value = privacy − k × fee as a % of the payment, so a fee that is a
// big share of a small payment counts for more. Privacy shows as a 5-step
// meter, and options on the same step of value are a tie: the cheaper one wins,
// then the sooner one.
import { PROTOCOLS } from '../protocols/registry.js'
import { TOKEN_DECIMALS, withdrawalFor } from '../protocols/shared/units.js'
import { PAYMENT_ASSETS } from './payment-assets.js'

export const QUOTE_POOLS = Object.freeze(['privacycash', 'cloakc', 'umbrav2'])
// Ranked only when the user turns on "Confidential transactions" in settings,
// off by default, and not shown at all until then: NEAR Confidential
// Intents hides a payment from the public but not from 1Click or the validators
// of NEAR's private chain (protocols/nearci/manifest.js). Off also spares its
// simulation, which the server then skips (simulationRequest).
export const CONFIDENTIAL_POOLS = Object.freeze(['nearci'])
// A cell with fewer sends says too little to offer the option.
export const MIN_SENDS = 10
export const WAIT_JITTER = 0.10
export const MIN_JITTERED_WAIT = 300
export const MAX_JITTERED_WAIT = 86_400
export const MAX_WAIT_SECONDS = Object.freeze({ now: 0, '1h': 3_600, '6h': 21_600, '12h': 43_200, '24h': 86_400 })
export const WAITS = Object.freeze({
  now: 0,
  '10m': 600,
  '20m': 1_200,
  '30m': 1_800,
  '45m': 2_700,
  '1h': 3_600,
  '1.5h': 5_400,
  '2h': 7_200,
  '3h': 10_800,
  '4h': 14_400,
  '6h': 21_600,
  '9h': 32_400,
  '12h': 43_200,
  '18h': 64_800,
  '24h': 86_400,
})
// "Really private": the step a send must reach to be offered as the fastest private one.
export const PRIVATE_LEVEL = 4
// Below this step on every option the suggestion looks further (weakOffer).
export const WEAK_LEVEL = 2
// k per priority. Fees ranks on the fee alone, privacy breaking ties.
const WEIGHT = { auto: 1.5, privacy: 0.5, time: 1.5 }

export function parseWaitSeconds(wait) {
  if (typeof wait === 'number' && Number.isFinite(wait) && wait >= 0) return wait
  if (wait === 'now') return 0
  if (typeof wait !== 'string') return null
  if (Object.hasOwn(WAITS, wait)) return WAITS[wait]
  const match = /^(\d+(?:\.\d+)?)(s|m|h)$/.exec(wait)
  if (!match) return null
  const value = Number(match[1])
  const unit = match[2] === 'h' ? 3_600 : match[2] === 'm' ? 60 : 1
  return Math.round(value * unit)
}

export function cellWaitSeconds(cell) {
  if (!cell) return null
  if (cell.wait === 'now') return 0
  if (typeof cell.waitSeconds === 'number' && Number.isFinite(cell.waitSeconds) && cell.waitSeconds >= 0) return cell.waitSeconds
  return parseWaitSeconds(cell.wait)
}

export function jitterWindowSeconds(waitSeconds) {
  if (!(waitSeconds > 0)) return { min: 0, max: 0 }
  const clamp = (seconds) => Math.min(MAX_JITTERED_WAIT, Math.max(MIN_JITTERED_WAIT, Math.round(seconds)))
  return { min: clamp(waitSeconds * (1 - WAIT_JITTER)), max: clamp(waitSeconds * (1 + WAIT_JITTER)) }
}

/** Human-readable approximate duration for a dynamic wait: "~20 min", "~1 h 30 m", "~6 h". */
export function formatWaitDuration(waitSeconds) {
  if (!(waitSeconds > 0)) return 'Now'
  const totalMinutes = Math.round(waitSeconds / 60)
  if (totalMinutes < 60) return `~${totalMinutes} min`
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  return mins ? `~${hours} h ${mins} m` : `~${hours} h`
}

const exactDuration = (seconds) => {
  const totalMinutes = Math.round(seconds / 60)
  if (totalMinutes < 60) return `${totalMinutes} min`
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  return mins ? `${hours} h ${mins} m` : `${hours} h`
}

/** Subtle ±10% jitter window label: "±5 m", "±18 m", "±1 h 12 m", or "21 h 36 m–24 h" when capped at 24 h. */
export function formatJitterSpread(waitSeconds) {
  if (!(waitSeconds > 0)) return ''
  const { min, max } = jitterWindowSeconds(waitSeconds)
  if (max <= waitSeconds && min < waitSeconds) return `${exactDuration(min)}–${exactDuration(max)}`
  const deltaMin = Math.max(1, Math.round(((waitSeconds - min) + (max - waitSeconds)) / 120))
  if (deltaMin < 60) return `±${deltaMin} m`
  const h = Math.floor(deltaMin / 60)
  const m = deltaMin % 60
  return m ? `±${h} h ${m} m` : `±${h} h`
}

export function jitterTooltip(waitSeconds) {
  if (!(waitSeconds > 0)) return ''
  const { min, max } = jitterWindowSeconds(waitSeconds)
  return `Randomized ±10% timing (${exactDuration(min)}–${exactDuration(max)}) to avoid fixed-interval fingerprints`
}

export const DEFAULT_SETTINGS = Object.freeze({
  mode: 'auto', priority: 'privacy', maxWait: '24h', keepNothing: false, remind: true, confidential: false,
  pools: Object.freeze({ privacycash: true, cloakc: true, umbrav2: true }),
})

/**
 * What the ranking uses: Auto is privacy first, a day's wait and every pool; the
 * switches always apply. The confidential pools follow their own switch in
 * either mode, whatever an older stored `pools` says.
 */
export function effectiveSettings(settings = DEFAULT_SETTINGS) {
  const base = { ...DEFAULT_SETTINGS, ...settings, pools: { ...DEFAULT_SETTINGS.pools, ...settings?.pools } }
  const chosen = base.mode === 'custom' ? base : { ...base, priority: 'auto', maxWait: '24h', pools: { ...DEFAULT_SETTINGS.pools } }
  const confidential = chosen.confidential === true
  return { ...chosen, confidential, pools: { ...chosen.pools, ...Object.fromEntries(CONFIDENTIAL_POOLS.map((id) => [id, confidential])) } }
}

// Include every setting that changes the simulation in its request identity.
// Lookup identity includes wait limit, recipient count and manual deposit.
export function simulationRequest({ asset, raw, settings, deposit = null, recipients = 1 }) {
  const decimal = (value) => {
    const scale = 10n ** BigInt(TOKEN_DECIMALS[asset])
    return `${value / scale}.${String(value % scale).padStart(TOKEN_DECIMALS[asset], '0')}`
  }
  if (!(raw > 0n)) return null
  const chosen = effectiveSettings(settings)
  // Recipients select compatible prepared scenarios. Keep the confidential
  // preference in the identity for callers using the legacy simulation API.
  return { asset, amount: decimal(raw), maxWait: chosen.maxWait, recipients,
    ...(deposit !== null && { deposit: decimal(deposit) }), ...(chosen.confidential && { confidential: true }) }
}

// Never below 1: even a send the red team traced every time leaves no proof that
// the money is the same, which the pool alone provides. 0 is kept for the one
// case with no cover at all (overwhelmed below).
export const meterLevel = (score) => Math.max(1, Math.min(5, Math.round(score / 20)))
// Withdrawn at once and larger than all the pool holds of the token: most of it
// can only be the sender's own deposit. `balance` is the quote's, in token units.
const overwhelmed = (pool, amount, wait) => wait === 'now' && Number.isFinite(pool?.balance) && amount > pool.balance

const units = (value, asset) => BigInt(Math.round(value * 10 ** TOKEN_DECIMALS[asset]))
const toNumber = (raw, asset) => Number(raw) / 10 ** TOKEN_DECIMALS[asset]

/**
 * The pool's fee on a withdrawal of `raw` (base units), from its manifest: the
 * variable rate (per token where the pool sets one, as Cloak does) plus the
 * fixed part, which Privacy Cash prices in SOL. Null when a price it needs is
 * missing.
 */
export function poolFee(protocol, asset, raw, prices) {
  const fees = PROTOCOLS[protocol].fees
  const variable = BigInt(Math.ceil(Number(raw) * (fees.variableByToken?.[asset] ?? fees.variableRate)))
  let fixed = 0n
  if (fees.fixedByToken?.[asset] !== undefined) fixed = units(fees.fixedByToken[asset], asset)
  else if (fees.fixedAmount) {
    if (!(prices[fees.fixedToken] > 0) || !(prices[asset] > 0)) return null
    fixed = units(fees.fixedAmount * prices[fees.fixedToken] / prices[asset], asset)
  }
  return variable + fixed
}

// The largest top-up deposit, as a multiple of the payment: the backend measures
// none above it (MAX_TOP_UP in darksol-backend server/forensics/privacy-quote.js; 1.5 until 2026-11-13).
const MAX_TOP_UP = 2n

/** The deposit a keep option copies: the most frequent recent amount in [raw, 2 raw], or null. */
export function popularDeposit(popular = [], raw) {
  const most = raw * MAX_TOP_UP
  const hit = popular.find(({ amount }) => BigInt(amount) >= raw && BigInt(amount) <= most)
  return hit ? BigInt(hit.amount) : null
}

export function bucketFor(usd, buckets) {
  const ranges = buckets.map((name) => name.split('-').map(Number))
  const index = ranges.findIndex(([from, to]) => usd >= from && usd < to)
  if (index >= 0) return buckets[index]
  return usd < ranges[0][0] ? buckets[0] : buckets.at(-1)
}

/**
 * The quote for this exact amount: each pool the prepared simulation
 * measured has its cells in `bucket`, the amount's bucket,
 * replaced by the simulated ones, marked `simulated: { days, samples }`. Other
 * buckets, `popular` and the pools it lacks (Umbra v2, pools still loading)
 * stay as quoted. Without a quote, the simulation alone, with buckets [bucket].
 */
export function withSimulation(quote, sim, bucket) {
  if (!sim?.pools || !bucket) return quote
  const pools = { ...quote?.pools }
  const simulated = { days: sim.days, samples: sim.samples }
  for (const [protocol, measured] of Object.entries(sim.pools)) {
    if (!Array.isArray(measured?.cells)) continue
    const quoted = pools[protocol]
    pools[protocol] = { ...quoted, amountMode: measured.amountMode, cells: [...(quoted?.cells ?? []).filter((cell) => cell.bucket !== bucket), ...measured.cells.map((cell) => ({ ...cell, bucket, simulated }))] }
  }
  return quote ? { ...quote, pools } : { asset: sim.asset, buckets: [bucket], pools }
}

// The first of `strategies` the quote measured with enough sends; `simulated`
// when it was measured for this exact amount.
function privacyOf(pool, strategies, wait, bucket, deposit = null) {
  for (const strategy of [strategies].flat()) {
    const cell = pool?.cells?.find((item) => item.strategy === strategy && item.wait === wait && item.bucket === bucket
      && (pool.amountMode !== 'gross' || strategy !== 'keep' || item.deposit === String(deposit)))
    if (cell && cell.sends >= MIN_SENDS) {
      return {
        score: Math.round(100 * (1 - cell.traced / cell.sends)),
        sends: cell.sends,
        waitSeconds: cellWaitSeconds(cell) ?? 0,
        ...cell.simulated && { simulated: cell.simulated },
      }
    }
  }
  return null
}

/**
 * The measured privacy of a send set up by hand, sent now in `protocol`: keep
 * part shielded (`deposit` is what the user deposits), pay from the shielded
 * balance, or pay several recipients from one deposit (split). A kept deposit
 * hides only when others deposit that amount too; any other reads as an exact
 * one. Null without a measurement.
 * @param {{ quote: object, protocol: string, asset: string, raw: bigint, prices: Record<string, number>, kind: 'keep'|'balance'|'split', deposit?: bigint|null }} input
 */
export function measuredPrivacy({ quote, protocol, asset, raw, prices, kind, deposit = null }) {
  const pool = quote?.pools?.[protocol]
  if (!pool || !(raw > 0n) || !(prices[asset] > 0)) return null
  const bucket = bucketFor(toNumber(raw, asset) * prices[asset], quote.buckets)
  const common = deposit !== null && (pool.popular ?? []).some(({ amount }) => BigInt(amount) === deposit)
  const strategy = pool.amountMode === 'gross' && kind === 'keep' ? (deposit > raw ? 'keep' : 'exact')
    : kind !== 'keep' ? kind : common ? ['keep', 'exact'] : 'exact'
  const privacy = privacyOf(pool, strategy, 'now', bucket, deposit)
  if (!privacy) return null
  const { waitSeconds: _waitSeconds, ...measured } = privacy
  return { ...measured, bucket, level: overwhelmed(pool, toNumber(raw, asset), 'now') ? 0 : meterLevel(privacy.score) }
}

// Which cells measure a send: from the balance, to several recipients, a
// deposit others make too (keep), or any other deposit, read as an exact one. A
// common deposit falls back to exact where the pool has too few keep sends: an
// exact send's deposit is an amount no one else makes, so it is the worse case.
function strategyOf(pool, kind, recipients, deposit, raw) {
  if (kind === 'balance') return 'balance'
  if (recipients > 1) return 'split'
  if (pool.amountMode === 'gross') return deposit > raw ? 'keep' : 'exact'
  return deposit >= raw && (pool.popular ?? []).some(({ amount }) => BigInt(amount) === deposit) ? ['keep', 'exact'] : 'exact'
}

/**
 * Every option for sending `raw` base units of `asset`, ranked best first, plus
 * the suggested one and why it leads (reason: privacy, fees or time), the plain
 * send ("as typed") and the fastest one that is really private (PRIVATE_LEVEL or more). Now, later (deposit now, send from
 * the shielded balance after an optimal dynamic wait) and from the balance. `recipients`
 * splits the payment; `deposit` is a deposit the user set (keeping part
 * shielded), else later copies a common amount when there is one.
 * @param {{ quote: object, asset: string, raw: bigint, prices: Record<string, number>, shielded?: Record<string, bigint>,
 *   settings?: object, canRun?: (protocol: string) => boolean, recipients?: number, deposit?: bigint|null,
 *   paused?: Record<string, string>, topUp?: boolean, balanceOnly?: boolean }} input  topUp: deposit a common amount above the payment and keep the rest
 *   shielded (more privacy); false deposits only what is sent.  paused: pools that stopped deposits, with why; they can still pay from a balance.
 *   balanceOnly: only payments from a shielded balance (Use shielded funds), one per pool that holds enough.
 */
export function sendOptions({ quote, asset, raw, prices, shielded = {}, settings, canRun = () => true, recipients = 1, deposit: fixed = null, paused: stopped = {}, topUp = true, balanceOnly = false }) {
  if (!quote?.pools || !(raw > 0n) || !(prices[asset] > 0)) return null
  const chosen = effectiveSettings(settings)
  const maxWaitSeconds = parseWaitSeconds(chosen.maxWait) ?? MAX_JITTERED_WAIT
  const amount = toNumber(raw, asset)
  const usd = amount * prices[asset]
  const bucket = bucketFor(usd, quote.buckets)
  const options = []
  let balanceHint = null
  for (const protocol of [...QUOTE_POOLS, ...(chosen.confidential ? CONFIDENTIAL_POOLS : [])]) {
    const pool = quote.pools[protocol]
    const manifest = PROTOCOLS[protocol]
    const send = manifest?.send
    if (!pool || !send || !manifest.assets.includes(asset)) continue
    if (recipients > 1 && !manifest.recipients.multi) continue
    if (fixed !== null && fixed > raw && !send.keepShielded) continue
    let fee = poolFee(protocol, asset, raw, prices)
    if (fee === null) continue
    // Privacy Cash charges its fixed part per recipient.
    if (recipients > 1 && manifest.fees.fixedBasis === 'recipient') fee += poolFee(protocol, asset, 0n, prices) * BigInt(recipients - 1)
    // A fresh deposit also pays its network fee and rent (per token where it differs, as for NEAR Confidential Intents).
    const depositUsd = (manifest.fees.depositCostSolByToken?.[asset] ?? manifest.fees.depositCostSol ?? 0) * (prices.SOL ?? 0)
    const runs = canRun(protocol) && (protocol !== 'cloakc' || raw >= PAYMENT_ASSETS[asset].cloakMin)
    // A suggested top-up pays the recipient exactly what was typed: it withdraws
    // that plus the pool's fee, and only the rest of the deposit stays shielded.
    // The send recomputes the fee from the pool's live terms (`exact`).
    const payout = withdrawalFor(raw, (units) => poolFee(protocol, asset, units, prices))
    const add = (kind, wait, deposit, extra) => {
      const privacy = privacyOf(pool, strategyOf(pool, kind, recipients, deposit, raw), wait, bucket, deposit)
      if (!privacy) return
      // Not the confidential pools: NEAR's send pays the amount less 1Click's fee (protocols/nearci/browser.js).
      const exact = fixed === null && kind !== 'balance' && deposit > raw && recipients === 1 && !CONFIDENTIAL_POOLS.includes(protocol)
      const optionFee = exact ? payout - raw : fee
      const cost = toNumber(optionFee, asset) * prices[asset] + (kind === 'balance' ? 0 : depositUsd)
      // A pool that paused deposits can still pay from its shielded balance.
      const paused = kind !== 'balance' && stopped[protocol] ? stopped[protocol] : null
      const waitSeconds = kind === 'balance' || wait === 'now' ? 0 : privacy.waitSeconds
      options.push({
        id: `${protocol}:${kind}:${wait}`, protocol, kind, wait, waitSeconds,
        score: privacy.score, sends: privacy.sends, simulated: privacy.simulated, level: overwhelmed(pool, amount, wait) ? 0 : meterLevel(privacy.score),
        fee: optionFee, feeUsd: cost, feePct: 100 * cost / usd, receives: exact ? raw : raw > fee ? raw - fee : 0n,
        deposit, kept: deposit - (exact ? payout : raw), exact, executable: runs && !paused, paused, ...extra,
      })
    }
    const depositFor = (wait) => {
      if (fixed !== null) return fixed
      if (!topUp || chosen.keepNothing || !send.keepShielded) return raw
      // A top-up must cover the payout and its fee, and leave something shielded.
      if (pool.amountMode !== 'gross') {
        const common = popularDeposit(pool.popular, raw)
        return common !== null && common > payout ? common : raw
      }
      // Each candidate was tested with this withdrawal and this deposit. Pick
      // separately for each permitted wait; a 24 h winner need not win at 6 h.
      if (recipients > 1) return raw
      const level = (cell) => meterLevel(Math.round(100 * (1 - cell.traced / cell.sends)))
      const candidates = pool.cells.filter((cell) => cell.bucket === bucket && cell.strategy === 'keep' && cell.wait === wait
        && cell.sends >= MIN_SENDS && cell.deposit && BigInt(cell.deposit) > payout && BigInt(cell.deposit) <= raw * MAX_TOP_UP)
        .sort((a, b) => level(b) - level(a) || Number(BigInt(a.deposit) - BigInt(b.deposit)))
      return candidates.length ? BigInt(candidates[0].deposit) : raw
    }
    if (!balanceOnly) add('now', 'now', depositFor('now'))
    // A wait longer than the settings' longest is never offered, not even greyed
    // out: neither in the list nor as the shield-more offer.
    if (!balanceOnly && send.keepShielded && send.fromShielded && maxWaitSeconds > 0) {
      const keepAllowed = fixed === null && topUp && !chosen.keepNothing && send.keepShielded && recipients === 1
      const validKeepCell = (cell) => cell.strategy === 'keep' && cell.deposit
        && BigInt(cell.deposit) > payout && BigInt(cell.deposit) <= raw * MAX_TOP_UP
      const bucketCells = (pool.cells ?? []).filter((cell) => {
        if (cell.bucket !== bucket || cell.sends < MIN_SENDS) return false
        const ws = cellWaitSeconds(cell)
        return ws !== null && ws > 0 && ws <= maxWaitSeconds
      })
      const keepCells = pool.amountMode === 'gross' && keepAllowed ? bucketCells.filter(validKeepCell) : []
      const laterByKey = new Map()
      for (const cell of bucketCells) {
        const ws = cellWaitSeconds(cell)
        if (recipients > 1) {
          if (cell.strategy !== 'split') continue
        } else if (fixed !== null) {
          if (pool.amountMode === 'gross') {
            if (fixed > raw ? !(cell.strategy === 'keep' && cell.deposit === String(fixed)) : cell.strategy !== 'exact') continue
          } else {
            const common = (pool.popular ?? []).some(({ amount }) => BigInt(amount) === fixed)
            if (common ? !['keep', 'exact'].includes(cell.strategy) : cell.strategy !== 'exact') continue
          }
        } else if (pool.amountMode === 'gross') {
          if (keepAllowed) {
            if (!validKeepCell(cell) && cell.strategy !== 'exact') continue
          } else if (cell.strategy !== 'exact') continue
        } else {
          const common = keepAllowed ? popularDeposit(pool.popular, raw) : null
          const deposit = common !== null && common > payout ? common : raw
          const isPopular = (pool.popular ?? []).some(({ amount }) => BigInt(amount) === deposit)
          if (isPopular ? !['keep', 'exact'].includes(cell.strategy) : cell.strategy !== 'exact') continue
        }
        if (!laterByKey.has(cell.wait)) laterByKey.set(cell.wait, ws)
      }
      const sortedWaits = [...laterByKey.entries()].sort((a, b) => a[1] - b[1])
      let bestKeepLevel = 0
      for (const [wait] of sortedWaits) {
        const deposit = depositFor(wait)
        if (pool.amountMode === 'gross' && keepAllowed && keepCells.length > 0 && deposit === raw) {
          const privacy = privacyOf(pool, 'exact', wait, bucket, raw)
          if (!privacy || meterLevel(privacy.score) <= bestKeepLevel) continue
        }
        const before = options.length
        add('later', wait, deposit)
        if (options.length > before && pool.amountMode === 'gross' && keepAllowed && deposit > raw) {
          bestKeepLevel = Math.max(bestKeepLevel, options[options.length - 1].level)
        }
      }
    }
    if (send.fromShielded) {
      const balance = shielded[protocol]
      if (balance !== undefined && balance >= raw) add('balance', 'now', 0n, { kept: 0n, balanceBefore: balance, balanceAfter: balance - raw })
      else {
        // Not read yet, or too small: say what paying from a balance would score.
        const privacy = privacyOf(pool, 'balance', 'now', bucket)
        if (privacy && meterLevel(privacy.score) >= PRIVATE_LEVEL && !balanceHint) {
          const { waitSeconds: _waitSeconds, ...hint } = privacy
          balanceHint = { protocol, ...hint, level: meterLevel(privacy.score), known: balance !== undefined }
        }
      }
    }
  }
  const allowed = options.filter((option) => option.executable && chosen.pools[option.protocol])
  const pool = chosen.priority === 'time' && allowed.some((option) => option.waitSeconds === 0) ? allowed.filter((option) => option.waitSeconds === 0) : allowed
  const sorted = [...pool].sort(compare(chosen.priority))
  // An option on the same meter step or higher, at no higher fee, leads when it
  // is sooner: two 5 of 5 waits send in 6 h, not 24 h, even when the longer one
  // scored a few points more.
  const lead = sorted[0]
  const suggested = (lead && sorted.filter((option) => option.level >= lead.level && option.feeUsd <= lead.feeUsd)
    .sort((a, b) => a.waitSeconds - b.waitSeconds || a.feeUsd - b.feeUsd)[0]) ?? null
  const ranked = suggested ? [suggested, ...sorted.filter((option) => option !== suggested)] : sorted
  const asTyped = options.filter((option) => option.kind === 'now' && option.executable).sort((a, b) => a.feeUsd - b.feeUsd)[0] ?? null
  // The soonest really private one; same wait, the cheaper.
  const fastest = allowed.filter((option) => option.level >= PRIVATE_LEVEL).sort((a, b) => a.waitSeconds - b.waitSeconds || a.feeUsd - b.feeUsd)[0] ?? null
  // Everything else after the ranked ones, so the list can still show it, marked unavailable.
  const rest = options.filter((option) => !pool.includes(option)).sort(compare(chosen.priority))
  // Why the suggestion leads: it hides you better than the rest, it is the most
  // private that sends now, or its fee won (a lower fee outweighed a step of
  // privacy, or every option is as private).
  const levels = allowed.map((option) => option.level)
  const top = Math.max(...levels)
  const reason = !suggested ? null : chosen.priority === 'fees' ? 'fees'
    : suggested.level < top ? (chosen.priority === 'time' ? 'time' : 'fees')
      : levels.some((level) => level < top) || allowed.length === 1 ? 'privacy' : 'fees'
  return { bucket, usd, suggested, reason, asTyped, fastest, balanceHint: fastest?.kind === 'balance' ? null : balanceHint, balanceOnly, options: [...ranked, ...rest], settings: chosen }
}

/** An optional privacy improvement, even when the fee/time priority leads elsewhere. */
export function shieldMoreOffer(plain, more) {
  const base = plain?.suggested
  if (!base || !more || more.settings.keepNothing) return null
  const maxWaitSeconds = parseWaitSeconds(more.settings.maxWait) ?? MAX_JITTERED_WAIT
  return more.options.filter((option) => option.executable && more.settings.pools[option.protocol]
    && option.waitSeconds <= maxWaitSeconds && option.kept > 0n && option.level > base.level)
    .sort((a, b) => b.level - a.level || a.waitSeconds - b.waitSeconds || a.feeUsd - b.feeUsd
      || Number(a.kept - b.kept) || b.score - a.score)[0] ?? null
}

const open = (result) => result.options.filter((option) => option.executable && result.settings.pools[option.protocol])
/** Every option the settings allow is below WEAK_LEVEL: likely traced whichever is picked. */
export const allWeak = (result) => Boolean(result?.suggested) && !result.balanceOnly && !open(result).some((option) => option.level >= WEAK_LEVEL)

/**
 * When every option is weak: the one closest to what was typed that reaches
 * WEAK_LEVEL, with the result that lists it, or null. It looks past the
 * settings' longest wait, up to 24 h, with and without a common deposit;
 * `input` is sendOptions' own, its quote measured up to 24 h. Closest: the wait
 * as a share of a day plus the amount kept as a share of the payment, so 12 h
 * and a deposit of 10 to pay 5 beats 6 h and a deposit of 500. Equally close,
 * the more private, then the cheaper.
 */
export function weakOffer(plain, input) {
  if (!allWeak(plain)) return null
  const far = ({ option }) => option.waitSeconds / MAX_JITTERED_WAIT + Number(option.kept) / Number(input.raw)
  return [false, true].map((topUp) => sendOptions({ ...input, settings: { ...input.settings, maxWait: '24h' }, topUp }))
    .flatMap((result) => result ? open(result).filter((option) => option.level >= WEAK_LEVEL).map((option) => ({ option, result })) : [])
    .sort((a, b) => far(a) - far(b) || b.option.level - a.option.level || a.option.feeUsd - b.option.feeUsd)[0] ?? null
}

function compare(priority) {
  if (priority === 'fees') return (a, b) => a.feeUsd - b.feeUsd || b.score - a.score || a.waitSeconds - b.waitSeconds
  const k = WEIGHT[priority] ?? WEIGHT.auto
  // Not meterLevel: its floor of 1 would hide how far a fee drags a weak option down.
  const step = (option) => Math.max(0, Math.min(5, Math.round((option.score - k * option.feePct) / 20)))
  return (a, b) => step(b) - step(a) || a.feeUsd - b.feeUsd || a.waitSeconds - b.waitSeconds || b.score - a.score
}
