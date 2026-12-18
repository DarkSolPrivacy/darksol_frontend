// Product counters: a fixed event name and a few fixed categories, added to a
// per-day counter (the onboarding tour also to a per-hour one). Never an amount,
// address, signature, invoice, wallet key, visitor ID or error text, and
// nothing that links one event to another.
const SAFE = /^[a-z0-9][a-z0-9_]{0,31}$/
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000
export const COHORT_STORAGE_KEY = 'darksol:cohort:v1'
export const NOTRACK_STORAGE_KEY = 'darksol:notrack:v1'
export const NOTRACK_COOKIE = 'darksol_notrack'
const NOTRACK_COOKIE_RE = /(?:^|;\s*)darksol_notrack=1(?:;|$)/
const LEGACY_WALLET_KEY = 'darksol:wallet:v1'
const LEGACY_ONBOARDED_KEY = 'darksol:onboarded:v2'
const sent = new Set()
let cachedCohort = null

function notrackParam() {
  try {
    const search = globalThis.location?.search ?? (globalThis.location?.href ? new URL(globalThis.location.href).search : '')
    return new URLSearchParams(search).get('notrack')
  } catch { return null }
}

export function isOptedOut() {
  if (globalThis.navigator?.doNotTrack === '1' || globalThis.navigator?.globalPrivacyControl) return true
  const param = notrackParam()
  if (param === '1') return true
  if (param === '0') return false
  try { if (globalThis.localStorage?.getItem(NOTRACK_STORAGE_KEY) === '1') return true } catch {}
  try { if (NOTRACK_COOKIE_RE.test(globalThis.document?.cookie || '')) return true } catch {}
  return false
}

// Visits to ?notrack=1 persist a browser-only opt-out (localStorage + cookie)
// and remove the query parameter from the address bar; ?notrack=0 clears it.
export function syncNoTrackPreference() {
  try {
    const href = globalThis.location?.href
    if (!href) return
    const url = new URL(href)
    const param = url.searchParams.get('notrack')
    if (param !== '1' && param !== '0') return
    const domain = ['darksol.app', 'docs.darksol.app'].includes(url.hostname) ? '; Domain=.darksol.app' : ''
    if (param === '1') {
      try { globalThis.localStorage?.setItem(NOTRACK_STORAGE_KEY, '1') } catch {}
      try { globalThis.localStorage?.removeItem(COHORT_STORAGE_KEY) } catch {}
      try { if (globalThis.document) globalThis.document.cookie = `${NOTRACK_COOKIE}=1; Path=/${domain}; Max-Age=31536000; Secure; SameSite=Lax` } catch {}
    } else {
      try { globalThis.localStorage?.removeItem(NOTRACK_STORAGE_KEY) } catch {}
      try { if (globalThis.document) globalThis.document.cookie = `${NOTRACK_COOKIE}=; Path=/${domain}; Max-Age=0; Secure; SameSite=Lax` } catch {}
    }
    cachedCohort = null
    url.searchParams.delete('notrack')
    globalThis.history?.replaceState?.(globalThis.history.state, '', url)
  } catch { /* Never interrupt navigation. */ }
}

const optedOut = isOptedOut
const utcDay = (time = Date.now()) => new Date(time).toISOString().slice(0, 10)

export function returnGapBucket(lastDay, today) {
  if (!lastDay || !ISO_DAY.test(lastDay) || !ISO_DAY.test(today)) return 'first_visit'
  const diff = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastDay}T00:00:00Z`)) / DAY_MS)
  if (diff <= 0) return 'same_day'
  if (diff === 1) return '1d'
  if (diff <= 7) return '2_7d'
  if (diff <= 30) return '8_30d'
  return '30d_plus'
}

function readCohortRecord() {
  try {
    const raw = globalThis.localStorage?.getItem(COHORT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return {
      connected: parsed.connected === true,
      sent: parsed.sent === true,
      firstDay: typeof parsed.firstDay === 'string' && ISO_DAY.test(parsed.firstDay) ? parsed.firstDay : null,
      lastDay: typeof parsed.lastDay === 'string' && ISO_DAY.test(parsed.lastDay) ? parsed.lastDay : null,
    }
  } catch { return null }
}

function hasLegacyWalletState() {
  try {
    return Boolean(globalThis.localStorage?.getItem(LEGACY_WALLET_KEY)
      || globalThis.localStorage?.getItem(LEGACY_ONBOARDED_KEY) === '1')
  } catch { return false }
}

function writeCohortRecord(record) {
  if (optedOut()) return
  try {
    globalThis.localStorage?.setItem(COHORT_STORAGE_KEY, JSON.stringify({
      connected: Boolean(record.connected),
      sent: Boolean(record.sent),
      firstDay: record.firstDay,
      lastDay: record.lastDay,
    }))
  } catch { /* Private browsing or blocked storage: fall back silently. */ }
}

// Coarse browser-local cohort & return-gap enums, frozen once per page load so
// every funnel step in one visit stays in the same cohort. The local record
// holds only booleans and UTC dates and never leaves the browser.
export function sessionCohort(now = Date.now()) {
  if (cachedCohort) return cachedCohort
  const today = utcDay(now)
  const existing = readCohortRecord()
  const legacyWallet = !existing && hasLegacyWalletState()
  let cohort = 'new', return_gap = 'first_visit'
  if (existing) {
    cohort = existing.sent ? 'repeat_sender' : existing.connected ? 'returning_wallet' : 'returning_visitor'
    return_gap = returnGapBucket(existing.lastDay, today)
    writeCohortRecord({ connected: existing.connected, sent: existing.sent, firstDay: existing.firstDay ?? today, lastDay: today })
  } else if (legacyWallet) {
    cohort = 'returning_wallet'
    writeCohortRecord({ connected: true, sent: false, firstDay: today, lastDay: today })
  } else {
    writeCohortRecord({ connected: false, sent: false, firstDay: today, lastDay: today })
  }
  cachedCohort = Object.freeze({ cohort, return_gap })
  return cachedCohort
}

export function markCohortConnected(now = Date.now()) {
  sessionCohort(now)
  const today = utcDay(now), existing = readCohortRecord()
  writeCohortRecord({ connected: true, sent: Boolean(existing?.sent), firstDay: existing?.firstDay ?? today, lastDay: today })
}

export function markCohortSent(now = Date.now()) {
  sessionCohort(now)
  const today = utcDay(now), existing = readCohortRecord()
  writeCohortRecord({ connected: true, sent: true, firstDay: existing?.firstDay ?? today, lastDay: today })
}

export function resetProductEventsForTest() {
  sent.clear()
  cachedCohort = null
}

// `once` counts an interest step at most once per page load (held in memory only):
// true for the event, or a name for one of its categories (e.g. a single failure cause).
export function track(event, props = {}, { once = false } = {}) {
  if (globalThis.location?.hostname !== 'darksol.app' || optedOut()) return
  if (once) {
    const key = once === true ? event : `${event}:${once}`
    if (sent.has(key)) return
    sent.add(key)
  }
  const params = new URLSearchParams({ e: event })
  for (const [key, value] of Object.entries(props)) {
    const text = String(value ?? '').toLowerCase()
    if (SAFE.test(text)) params.set(key, text)
  }
  // Counting failures must never interrupt navigation or wallet operations.
  try {
    void fetch(`/api/event?${params}`, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', keepalive: true,
    }).catch(() => {})
  } catch { /* Collection is best effort. */ }
}

// Why something failed, as one bounded category; the message itself never leaves.
// The backend keeps only the causes it lists (REASONS in darksol-backend
// server/product-events.js): list a new one there first, or it counts as other.
// Order matters: the first match wins.
export function failureReason(error) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  // An RPC refusing access reads "denied" too; it is not the user saying no.
  if (/\b403\b|forbidden|rpc access/i.test(message)) return 'network'
  // Before "rejected": a relayer refusing a withdrawal is not the user saying no.
  if (/relayer|the withdrawal (?:failed|expired|was rejected|timed out)/i.test(message)) return 'relayer'
  if (/reject|denied|declined|cancel+ed|user abort/i.test(message)) return 'rejected'
  if (/insufficient|not enough|no record of a prior credit|exceeds (?:the )?balance|AccountNotFound|\d+ lamports|no SOL|private balance/i.test(message)) return 'insufficient_funds'
  if (/slippage|0x1771|price (?:moved|impact)/i.test(message)) return 'slippage'
  // Umbra v2's prover needs the page cross-origin isolated, which a reload restores.
  if (/page reloaded|reload darksol/i.test(message)) return 'page_reload'
  // The wallet on another account, not connected, or failing inside itself.
  if (/not been authorized|switch the wallet|account changed|did not provide an address|wallet-standard account|did not connect|^unexpected error\.?$/i.test(message)) return 'wallet'
  if (/\bproofs?\b|prover|proving|witness|circuit|zkey|out of memory|memory access out of bounds/i.test(message)) return 'proof'
  if (/did not see .+ within|timed? ?out|timeout|not confirmed|block ?height exceeded|expired/i.test(message)) return 'timeout'
  if (/did not land|simulation failed|custom program error|instruction error|transaction failed|failed to send transaction/i.test(message)) return 'tx_failed'
  if (/failed to fetch|networkerror|load failed|no answer|could not finish reading|blockhash|429|50[234]|rpc|network/i.test(message)) return 'network'
  return 'other'
}

// A wallet's name as one of a few categories, e.g. "Coinbase Wallet" -> coinbase_wallet.
export const walletKind = (name) => String(name ?? '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'unknown'
