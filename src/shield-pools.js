import { PROTOCOLS } from '../protocols/registry.js'
import { CONFIDENTIAL_POOLS } from './send-options.js'

export const POOLS = [{ id: 'privacycash', name: 'Privacy Cash' }, { id: 'cloakc', name: 'Cloak' }]
// Pools that paused deposits, with the reason the pool pickers show.
export const PAUSED = Object.fromEntries(Object.values(PROTOCOLS).filter((item) => item.depositsPaused).map((item) => [item.id, item.depositsPaused]))
// Shield only offers the payment-link pools and Umbra v2, which deposits into the
// wallet's own private balance but has no payment links.
export const SHIELD_POOLS = [...POOLS, { id: 'umbrav2', name: 'Nimbus' }]
export const CONFIDENTIAL_SHIELD_POOLS = [
  ...SHIELD_POOLS,
  ...CONFIDENTIAL_POOLS.filter((id) => PROTOCOLS[id]?.send.keepShielded).map((id) => ({ id, name: PROTOCOLS[id].name })),
]

export const shieldPoolList = (confidential = false) => confidential ? CONFIDENTIAL_SHIELD_POOLS : SHIELD_POOLS

// A pool's fees for `asset`. Rates set per token (Cloak's pools) replace the
// defaults; a fixed fee set per token is paid in that token, any other in SOL.
export function poolFees(protocol, asset) {
  const base = PROTOCOLS[protocol].fees
  const fees = { ...base, variableRate: base.variableByToken?.[asset] ?? base.variableRate }
  return base.fixedByToken?.[asset] !== undefined
    ? { ...fees, fixedAmount: base.fixedByToken[asset], fixedToken: asset }
    : { ...fees, fixedToken: 'SOL' }
}

// One withdrawal's estimated fee in the asset withdrawn; NaN while a needed price is unknown.
export function withdrawalFee(protocol, asset, amount, prices) {
  const fees = poolFees(protocol, asset)
  const fixed = fees.fixedToken === asset ? fees.fixedAmount : prices.SOL && prices[asset] ? fees.fixedAmount * prices.SOL / prices[asset] : NaN
  return fixed + amount * fees.variableRate
}

// `pools` (POOLS by default) with each one's estimated withdrawal fee on `amount`
// and its 24h volume, in `sort` order. A pool with an `unavailable` reason goes last.
export function rankPools({ pools: list = POOLS, asset, amount, prices, summary, sort, unavailable = {} }) {
  const pools = list.map((item) => {
    const fees = poolFees(item.id, asset)
    const activity = summary.pools.find((entry) => entry.protocol === item.id)
    const hasVolume = !summary.loading && !summary.error && activity
      && Number.isFinite(activity.inflow) && activity.inflow >= 0
      && Number.isFinite(activity.outflow) && activity.outflow >= 0
    return {
      ...item, fees, reason: unavailable[item.id],
      // A fee in the requested asset: the SOL-denominated fixed part is converted at the current price.
      fee: withdrawalFee(item.id, asset, amount ?? 0, prices),
      volume: hasVolume ? activity.inflow + activity.outflow : null,
    }
  })
  const volumeAvailable = pools.some((item) => item.volume !== null)
  // Keep the known order when activity is unavailable; missing data is not zero volume.
  pools.sort((a, b) => Boolean(a.reason) - Boolean(b.reason)
    || (sort === 'fees' ? a.fee - b.fee || 0
      : volumeAvailable ? (a.volume === null) - (b.volume === null) || (b.volume ?? 0) - (a.volume ?? 0) : 0))
  return { pools, volumeAvailable }
}
