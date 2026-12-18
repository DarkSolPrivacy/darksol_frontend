import assert from 'node:assert/strict'
import test from 'node:test'
import { COHORT_STORAGE_KEY, NOTRACK_STORAGE_KEY, failureReason, isOptedOut, markCohortConnected, markCohortSent, resetProductEventsForTest, returnGapBucket, sessionCohort, syncNoTrackPreference, track, walletKind } from '../src/product-events.js'
import { dropCampaignTags, recordPageView } from '../src/page-views.js'

function browser(t, href = 'https://darksol.app/') {
  const store = new Map()
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  }
  const document = { cookie: '' }
  const parsed = new URL(href)
  const history = { state: { from: 'app' }, replaceState(state, _title, url) { this.calls.push([state, String(url)]); browser.location.href = String(url); browser.location.search = new URL(String(url)).search }, calls: [] }
  const browser = { location: { hostname: parsed.hostname, href, search: parsed.search }, navigator: {}, history, localStorage, document }
  for (const [key, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key])
  }
  resetProductEventsForTest()
  t.after(resetProductEventsForTest)
  return browser
}

test('events send a fixed name and safe categories only, without credentials or a referrer', (t) => {
  browser(t)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => { requests.push({ url, options }) })
  track('send_completed', { kind: 'swap', protocol: 'umbrav2', asset: 'USDC', wallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', amount: '1.5', missing: undefined })
  assert.equal(requests[0].url, `/api/event?${new URLSearchParams({ e: 'send_completed', kind: 'swap', protocol: 'umbrav2', asset: 'usdc' })}`)
  assert.deepEqual(requests[0].options, { method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', keepalive: true })
  track('route_details_opened', {}, { once: true }); track('route_details_opened', {}, { once: true })
  assert.equal(requests.filter(({ url }) => url.includes('route_details_opened')).length, 1)
  track('send_started', { kind: 'send' }); track('send_started', { kind: 'send' })
  assert.equal(requests.filter(({ url }) => url.includes('send_started')).length, 2)
  // Once per cause: a second no-wallet tap is not counted, another cause still is.
  for (const reason of ['no_wallet', 'no_wallet']) track('wallet_connect_failed', { reason }, { once: reason })
  track('wallet_connect_failed', { reason: 'rejected' })
  assert.deepEqual(requests.filter(({ url }) => url.includes('wallet_connect_failed')).map(({ url }) => new URL(url, 'https://darksol.app').searchParams.get('reason')), ['no_wallet', 'rejected'])
})

test('events respect opt-outs, skip other hosts and cannot break the page', (t) => {
  const { navigator, location } = browser(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => {})
  navigator.doNotTrack = '1'; track('send_started')
  navigator.doNotTrack = '0'; navigator.globalPrivacyControl = true; track('send_started')
  navigator.globalPrivacyControl = false; location.hostname = 'preview.vercel.app'; track('send_started')
  assert.equal(fetch.mock.callCount(), 0)
  location.hostname = 'darksol.app'
  t.mock.method(globalThis, 'fetch', () => { throw new Error('blocked') })
  assert.doesNotThrow(() => track('send_started'))
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  assert.doesNotThrow(() => track('send_started'))
})

test('failures and wallets reduce to a few categories', () => {
  for (const [message, reason] of [['User rejected the request.', 'rejected'],
    ['Approval Denied', 'rejected'], ['Transaction cancelled', 'rejected'], ['The Umbra v2 unlock message was declined.', 'rejected'],
    ['403 Forbidden: access denied', 'network'], ['TypeError: Failed to fetch', 'network'], ['Umbra v2 could not finish reading your notes (scan)', 'network'],
    ['Attempt to debit an account but found no record of a prior credit.', 'insufficient_funds'], ['insufficient lamports 5000, need 9000', 'insufficient_funds'],
    ['This wallet has no Umbra v2 private balance yet', 'insufficient_funds'], ['custom program error: 0x1771', 'slippage'],
    ['Umbra v2 needs the page reloaded before it can send. Reload DarkSol and try again.', 'page_reload'],
    ['The requested method and/or account has not been authorized by the user.', 'wallet'], ['Switch the wallet back to the connected account and try again.', 'wallet'],
    ['The wallet did not connect to Umbra v2.', 'wallet'], ['Unexpected error', 'wallet'],
    ['Error generating proof: witness out of bounds', 'proof'],
    ['the relayer did not take the withdrawal (rejected)', 'relayer'], ['the withdrawal failed (0x1)', 'relayer'],
    ['Umbra v2 did not see the deposit within three minutes', 'timeout'], ['block height exceeded', 'timeout'],
    ['Transaction was not confirmed in 60.00 seconds', 'timeout'],
    ['The Umbra v2 deposit did not land (failed)', 'tx_failed'], ['Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1', 'tx_failed'],
    ['Unsupported payment pool', 'other'], ['', 'other']]) {
    assert.equal(failureReason(new Error(message)), reason, message)
  }
  assert.equal(failureReason('User rejected'), 'rejected'); assert.equal(failureReason(undefined), 'other')
  assert.deepEqual(['Phantom', 'Coinbase Wallet', 'OKX Wallet', 'Browser wallet', '', '  Back!pack  '].map(walletKind),
    ['phantom', 'coinbase_wallet', 'okx_wallet', 'browser_wallet', 'unknown', 'back_pack'])
})

test('campaign tags leave the address after the load that counted them', (t) => {
  const { history } = browser(t, 'https://darksol.app/payment-links?utm_source=x&keep=1&utm_campaign=launch#top')
  dropCampaignTags()
  assert.deepEqual(history.calls, [[{ from: 'app' }, 'https://darksol.app/payment-links?keep=1#top']])
  globalThis.location.href = 'https://darksol.app/?keep=1'
  dropCampaignTags()
  assert.equal(history.calls.length, 1)
})

test('returnGapBucket maps UTC day gaps into bounded buckets', () => {
  assert.equal(returnGapBucket(null, '2026-12-18'), 'first_visit')
  assert.equal(returnGapBucket('bad', '2026-12-18'), 'first_visit')
  assert.equal(returnGapBucket('2026-12-18', '2026-12-18'), 'same_day')
  assert.equal(returnGapBucket('2026-12-19', '2026-12-18'), 'same_day') // clock skew
  assert.equal(returnGapBucket('2026-12-17', '2026-12-18'), '1d')
  assert.equal(returnGapBucket('2026-12-16', '2026-12-18'), '2_7d')
  assert.equal(returnGapBucket('2026-12-11', '2026-12-18'), '2_7d')
  assert.equal(returnGapBucket('2026-12-10', '2026-12-18'), '8_30d')
  assert.equal(returnGapBucket('2026-11-18', '2026-12-18'), '8_30d')
  assert.equal(returnGapBucket('2026-11-17', '2026-12-18'), '30d_plus')
})

test('cohort state stays local-only, freezes per page load, transitions across visits and respects DNT/GPC', (t) => {
  const { localStorage, navigator } = browser(t)
  const day1 = Date.parse('2026-12-01T10:00:00Z')
  const day2 = Date.parse('2026-12-02T09:00:00Z')
  const day6 = Date.parse('2026-12-06T09:00:00Z')
  const day20 = Date.parse('2026-12-20T09:00:00Z')
  const day60 = Date.parse('2027-01-29T09:00:00Z')

  // First visit: new + first_visit, stored with only booleans and UTC dates.
  assert.deepEqual(sessionCohort(day1), { cohort: 'new', return_gap: 'first_visit' })
  assert.deepEqual(JSON.parse(localStorage.getItem(COHORT_STORAGE_KEY)), {
    connected: false, sent: false, firstDay: '2026-12-01', lastDay: '2026-12-01',
  })

  // Same-day reload without connecting -> returning_visitor + same_day.
  resetProductEventsForTest()
  assert.deepEqual(sessionCohort(day1 + 60_000), { cohort: 'returning_visitor', return_gap: 'same_day' })

  // Connecting mid-session does NOT mutate the active page load's cohort,
  // but persists connected=true for future visits.
  markCohortConnected(day1 + 120_000)
  assert.deepEqual(sessionCohort(day1 + 120_000), { cohort: 'returning_visitor', return_gap: 'same_day' })
  assert.equal(JSON.parse(localStorage.getItem(COHORT_STORAGE_KEY)).connected, true)

  // Next day -> returning_wallet + 1d.
  resetProductEventsForTest()
  assert.deepEqual(sessionCohort(day2), { cohort: 'returning_wallet', return_gap: '1d' })
  markCohortSent(day2 + 5_000)
  assert.deepEqual(sessionCohort(day2 + 5_000), { cohort: 'returning_wallet', return_gap: '1d' })

  // 4 days later -> repeat_sender + 2_7d.
  resetProductEventsForTest()
  assert.deepEqual(sessionCohort(day6), { cohort: 'repeat_sender', return_gap: '2_7d' })

  // 14 days later -> repeat_sender + 8_30d.
  resetProductEventsForTest()
  assert.deepEqual(sessionCohort(day20), { cohort: 'repeat_sender', return_gap: '8_30d' })

  // 40 days later -> repeat_sender + 30d_plus.
  resetProductEventsForTest()
  assert.deepEqual(sessionCohort(day60), { cohort: 'repeat_sender', return_gap: '30d_plus' })

  // Pre-upgrade browser with darksol:wallet:v1 is recognized as returning_wallet (not new).
  localStorage.clear()
  localStorage.setItem('darksol:wallet:v1', 'Phantom')
  resetProductEventsForTest()
  assert.deepEqual(sessionCohort(day1), { cohort: 'returning_wallet', return_gap: 'first_visit' })

  // DNT/GPC skips writing darksol:cohort:v1 to localStorage.
  localStorage.clear()
  resetProductEventsForTest()
  navigator.doNotTrack = '1'
  assert.deepEqual(sessionCohort(day1), { cohort: 'new', return_gap: 'first_visit' })
  assert.equal(localStorage.getItem(COHORT_STORAGE_KEY), null)

  // Storage errors fall back cleanly without throwing.
  navigator.doNotTrack = '0'
  resetProductEventsForTest()
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }, configurable: true })
  assert.deepEqual(sessionCohort(day1), { cohort: 'new', return_gap: 'first_visit' })
  assert.doesNotThrow(() => markCohortConnected(day1))
  assert.doesNotThrow(() => markCohortSent(day1))
})

test('?notrack=1 persists browser opt-out, blocks events/page views/cohort writes, and ?notrack=0 clears it', (t) => {
  const { localStorage, history, document } = browser(t, 'https://darksol.app/?notrack=1&keep=1')
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {})

  // Even before syncNoTrackPreference runs, ?notrack=1 opts out immediately.
  assert.equal(isOptedOut(), true)
  track('session_started', { cohort: 'new' })
  recordPageView('/trace')
  assert.equal(fetchMock.mock.callCount(), 0)

  // syncNoTrackPreference saves localStorage + cookie, clears cohort key, and strips ?notrack=1.
  localStorage.setItem(COHORT_STORAGE_KEY, JSON.stringify({ connected: true, sent: true, firstDay: '2026-12-01', lastDay: '2026-12-01' }))
  syncNoTrackPreference()
  assert.equal(localStorage.getItem(NOTRACK_STORAGE_KEY), '1')
  assert.equal(localStorage.getItem(COHORT_STORAGE_KEY), null)
  assert.match(document.cookie, /darksol_notrack=1/)
  assert.deepEqual(history.calls, [[{ from: 'app' }, 'https://darksol.app/?keep=1']])

  // Future visits with no query param stay opted out.
  assert.equal(isOptedOut(), true)
  sessionCohort(Date.parse('2026-12-18T10:00:00Z'))
  assert.equal(localStorage.getItem(COHORT_STORAGE_KEY), null)
  track('send_started', { kind: 'send' })
  recordPageView('/analytics')
  assert.equal(fetchMock.mock.callCount(), 0)

  // Cookie alone (e.g. set via docs.darksol.app) also opts out.
  localStorage.clear()
  assert.equal(isOptedOut(), true)

  // ?notrack=0 clears opt-out and resumes tracking.
  globalThis.location.href = 'https://darksol.app/?notrack=0'
  globalThis.location.search = '?notrack=0'
  localStorage.setItem(NOTRACK_STORAGE_KEY, '1')
  assert.equal(isOptedOut(), false)
  syncNoTrackPreference()
  assert.equal(localStorage.getItem(NOTRACK_STORAGE_KEY), null)
  assert.match(document.cookie, /Max-Age=0/)
  document.cookie = ''
  assert.equal(isOptedOut(), false)
  track('send_started', { kind: 'send' })
  recordPageView('/trace')
  assert.equal(fetchMock.mock.callCount(), 2)
})
