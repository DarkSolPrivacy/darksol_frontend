import test from 'node:test'
import assert from 'node:assert/strict'
import { createAnalysisResource, preparedSimulation } from '../src/privacy-analysis.js'

const cell = (strategy, wait, traced, deposit, waitSeconds) => ({
  strategy, wait, ...(waitSeconds !== undefined && { waitSeconds }), sends: 300, planned: 300, traced, ...(deposit && { deposit }),
})
const table = { model: 'privacy-analysis/2', asset: 'USDC', pools: { privacycash: {
  model: 'privacy-analysis/2', simulationModel: 'privacy-sim/3', asset: 'USDC', protocol: 'privacycash', validUntil: 2000, computedAt: 900,
  entries: { '28000000': { cells: [
    cell('exact', 'now', 300, null, 0),
    cell('keep', '45m', 90, '30000000', 2_700),
    cell('keep', '6h', 30, '30000000', 21_600),
    cell('keep', '24h', 0, '30000000', 86_400),
    cell('balance', 'now', 0, null, 0),
    cell('split', '6h', 90, null, 21_600),
  ], manual: [cell('keep', '45m', 120, '30000000', 2_700), cell('keep', '6h', 60, '30000000', 21_600)] } },
} } }
const request = { asset: 'USDC', amount: '28.000000', recipients: 1, maxWait: '6h' }

test('prepared lookup is exact, respects dynamic waits and recipients, and keeps v1 rollout compatibility', () => {
  const hit = preparedSimulation(table, request, 1000)
  assert.equal(hit.model, 'privacy-sim/3')
  assert.deepEqual(hit.pools.privacycash.cells.map(({ strategy, wait, waitSeconds }) => [strategy, wait, waitSeconds]),
    [['exact', 'now', 0], ['keep', '45m', 2_700], ['keep', '6h', 21_600], ['balance', 'now', 0]])
  const oneHour = preparedSimulation(table, { ...request, maxWait: '1h' }, 1000)
  assert.deepEqual(oneHour.pools.privacycash.cells.map(({ strategy, wait }) => [strategy, wait]),
    [['exact', 'now'], ['keep', '45m'], ['balance', 'now']])
  const nowOnly = preparedSimulation(table, { ...request, maxWait: 'now' }, 1000)
  assert.deepEqual(nowOnly.pools.privacycash.cells.map(({ strategy, wait }) => [strategy, wait]),
    [['exact', 'now'], ['balance', 'now']])
  assert.deepEqual(preparedSimulation(table, { ...request, amount: '028' }, 1000), hit)
  assert.equal(preparedSimulation(table, { ...request, amount: '28.000001' }, 1000), null)
  assert.equal(preparedSimulation(table, { ...request, asset: 'SOL' }, 1000), null)
  assert.equal(preparedSimulation(table, request, 2000), null)
  assert.equal(preparedSimulation(table, { ...request, maxWait: '2d' }, 1000), null)
  assert.deepEqual(preparedSimulation(table, { ...request, recipients: 2 }, 1000).pools.privacycash.cells.map(({ strategy }) => strategy), ['balance', 'split'])

  // Rollout compatibility: older privacy-analysis/1 snapshots still work without explicit waitSeconds.
  const v1 = { model: 'privacy-analysis/1', asset: 'USDC', pools: { privacycash: {
    model: 'privacy-analysis/1', simulationModel: 'privacy-sim/2', asset: 'USDC', protocol: 'privacycash', validUntil: 2000, computedAt: 900,
    entries: { '28000000': { cells: [cell('exact', 'now', 300), cell('keep', '6h', 30, '30000000')], manual: [] } },
  } } }
  const v1Hit = preparedSimulation(v1, request, 1000)
  assert.equal(v1Hit.model, 'privacy-sim/2')
  assert.deepEqual(v1Hit.pools.privacycash.cells.map(({ wait, waitSeconds }) => [wait, waitSeconds]), [['now', 0], ['6h', 21_600]])
})

test('a manual gross deposit uses its own measured cells and an unprepared deposit is a miss', () => {
  const hit = preparedSimulation(table, { ...request, deposit: '30' }, 1000)
  assert.equal(hit.pools.privacycash.cells.find(({ strategy, wait }) => strategy === 'keep' && wait === '6h').traced, 60)
  assert.equal(hit.pools.privacycash.cells.find(({ strategy, wait }) => strategy === 'keep' && wait === '45m').traced, 120)
  for (const deposit of ['31', '27', 'bad']) assert.equal(preparedSimulation(table, { ...request, deposit }, 1000), null)
})

test('the token table refreshes on every one-minute tick, however late a tick or long a request', async () => {
  let clock = 0
  const seen = []
  const resource = createAnalysisResource({ now: () => clock, fetcher: async () => {
    seen.push(clock)
    clock += 25 // the request takes 25 ms
    return { ok: true, json: async () => table }
  } })
  await resource.load('USDC') // on mount; the page's setInterval starts now
  // Ticks as Chrome fired them on 2026-11-17: on a fixed grid, one 3 ms late.
  for (const tick of [60_003, 120_001, 180_000]) { clock = tick; await resource.load('USDC') }
  assert.deepEqual(seen, [0, 60_003, 120_001, 180_000])
  // Several hooks loading at once still share one request.
  await Promise.all([resource.load('USDC'), resource.load('USDC')])
  assert.equal(seen.length, 4)
})

test('shared resource fetches only the public token table and expires measurements after refresh failures', async () => {
  let clock = 1000, fail = false, seen = []
  const resource = createAnalysisResource({ now: () => clock, ttl: 500, fetcher: async (...args) => {
    seen.push(args)
    if (fail) throw new Error('offline')
    return { ok: true, json: async () => table }
  } })
  await Promise.all([resource.load('USDC'), resource.load('USDC')])
  assert.deepEqual(seen.map(([url]) => url), ['/api/privacy-analysis?asset=USDC'])
  assert.equal(seen[0][1].body, undefined)
  assert.ok(preparedSimulation(resource.get('USDC').data, request, clock))
  await resource.load('USDC')
  assert.equal(seen.length, 1)
  fail = true
  clock = 2001
  await resource.load('USDC')
  assert.equal(resource.get('USDC').loading, false)
  assert.equal(preparedSimulation(resource.get('USDC').data, request, clock), null)
})
