// Public prepared measurements. Matching is in base units; a nearby amount
// never inherits an exact score, and gross manual deposits never use net keep
// cells. No amount or wallet is sent to this endpoint.
import { TOKEN_DECIMALS } from '../protocols/shared/units.js'
import { MAX_JITTERED_WAIT, cellWaitSeconds, parseWaitSeconds } from './send-options.js'

// Supported analysis generations mapped to their simulation model versions
// (keeps v1 readable during rollout while preferring v2).
const ANALYSIS_MODELS = Object.freeze({
  'privacy-analysis/2': 'privacy-sim/3',
  'privacy-analysis/1': 'privacy-sim/2',
})

function units(text, asset) {
  if (!/^\d+(?:\.\d+)?$/.test(String(text))) return null
  const [whole, fraction = ''] = String(text).split('.')
  if (fraction.length > TOKEN_DECIMALS[asset]) return null
  return String(BigInt(whole) * 10n ** BigInt(TOKEN_DECIMALS[asset]) + BigInt(fraction.padEnd(TOKEN_DECIMALS[asset], '0')))
}

export function preparedSimulation(table, request, now = Date.now()) {
  if (!table || !Object.hasOwn(ANALYSIS_MODELS, table.model) || table.asset !== request?.asset || !Object.hasOwn(TOKEN_DECIMALS, request.asset)) return null
  const expectedSimModel = ANALYSIS_MODELS[table.model]
  const amount = units(request.amount, request.asset)
  const deposit = request.deposit == null ? null : units(request.deposit, request.asset)
  const maxWait = request.maxWait ?? '24h'
  const maxWaitSeconds = parseWaitSeconds(maxWait)
  if (!amount || !(BigInt(amount) > 0n) || maxWaitSeconds === null || maxWaitSeconds > MAX_JITTERED_WAIT
    || (request.deposit != null && (deposit === null || BigInt(deposit) < BigInt(amount)))
    || (request.recipients !== undefined && (!Number.isInteger(request.recipients) || request.recipients < 1 || request.recipients > 50))) return null
  const pools = {}
  for (const [protocol, snapshot] of Object.entries(table.pools ?? {})) {
    if (snapshot.model !== table.model || snapshot.asset !== request.asset || snapshot.protocol !== protocol
      || !(snapshot.validUntil > now) || snapshot.simulationModel !== expectedSimModel) continue
    const entry = snapshot.entries?.[amount]
    if (!Array.isArray(entry?.cells)) continue
    const manual = deposit !== null && BigInt(deposit) > BigInt(amount)
    if (manual && !entry.manual?.some((cell) => cell.deposit === deposit)) continue
    const sourceCells = manual ? [...entry.cells.filter((cell) => cell.strategy !== 'keep'), ...entry.manual.filter((cell) => cell.deposit === deposit)] : entry.cells
    const cells = sourceCells.filter((cell) => {
      const ws = cellWaitSeconds(cell)
      return ws !== null && ws <= maxWaitSeconds
        && (request.recipients > 1 ? ['split', 'balance'].includes(cell.strategy) : ['exact', 'keep', 'balance'].includes(cell.strategy))
    }).map((cell) => ({ ...cell, waitSeconds: cellWaitSeconds(cell) }))
    pools[protocol] = { amountMode: 'gross', cells, asOf: snapshot.historyThrough,
      prepared: { computedAt: snapshot.computedAt, checkedAt: snapshot.checkedAt, validUntil: snapshot.validUntil, source: snapshot.source } }
  }
  return Object.keys(pools).length ? { asset: request.asset, model: expectedSimModel, days: 90, samples: 300, pools } : null
}

// `ttl` only stops several hooks of one page from fetching the same table at
// once. It is shorter than the page's one-minute timer: Chrome keeps
// setInterval ticks on a fixed grid, so a tick that fires a few ms late makes
// the next one come a few ms short of a minute, and a 60 s ttl skipped it.
export function createAnalysisResource({ fetcher = (...args) => fetch(...args), now = Date.now, ttl = 50_000 } = {}) {
  const assets = new Map()
  const entry = (asset) => {
    if (!assets.has(asset)) assets.set(asset, { value: { loading: true, data: null, checkedAt: 0 }, listeners: new Set(), inflight: null, loaded: false })
    return assets.get(asset)
  }
  return {
    get: (asset) => entry(asset).value,
    subscribe(asset, listener) { const listeners = entry(asset).listeners; listeners.add(listener); return () => listeners.delete(listener) },
    load(asset) {
      const held = entry(asset)
      if (held.inflight) return held.inflight
      if (held.loaded && now() - held.value.checkedAt < ttl) return Promise.resolve()
      // Counted from the request, not its answer, like the page's timer.
      const requestedAt = now()
      held.inflight = (async () => {
        let data = held.value.data
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 5000)
        try {
          const response = await fetcher(`/api/privacy-analysis?asset=${encodeURIComponent(asset)}`, { signal: controller.signal })
          if (!response.ok) throw new Error('Analysis unavailable')
          const value = await response.json()
          if (value.asset !== asset || !Object.hasOwn(ANALYSIS_MODELS, value.model)) throw new Error('Invalid analysis response')
          data = value
        } catch { /* Existing snapshots expire in preparedSimulation, even offline. */ }
        finally { clearTimeout(timeout) }
        held.loaded = true
        held.value = { loading: false, data, checkedAt: requestedAt }
        for (const listener of held.listeners) listener()
      })().finally(() => { held.inflight = null })
      return held.inflight
    },
  }
}
