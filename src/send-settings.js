// The send settings and the payments waiting to go out. Both live only in this
// browser. Privacy simulations separately send the amount, optional deposit
// and maximum wait, without a wallet address; the server does not retain them.
import { DEFAULT_SETTINGS } from './send-options.js'

const SETTINGS_KEY = 'darksol:send-settings:v1'
const PENDING_KEY = 'darksol:pending-payments:v1'
const INTERACTED_KEY = 'darksol:interacted:v1'
const VISITOR_COUNTED_KEY = 'darksol:visitor-counted:v1'
// Settings and pending lists are written on mount, so only interaction, onboarding, or a remembered wallet marks a returning visitor.
const KNOWN_USER_KEYS = [INTERACTED_KEY, 'darksol:onboarded:v2', 'darksol:wallet:v1']

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* private window: nothing kept */ }
}

export function isNewVisitor(storage = globalThis.localStorage) {
  try {
    return !KNOWN_USER_KEYS.some((key) => Boolean(storage?.getItem(key)))
  } catch {
    return true
  }
}

export function markVisited(storage = globalThis.localStorage) {
  try { storage?.setItem(INTERACTED_KEY, '1') } catch { /* private window: nothing kept */ }
}

// True at most once per browser while the visitor has not interacted, onboarded, or remembered a wallet.
export function claimNewVisitorCount(storage = globalThis.localStorage) {
  try {
    if (!isNewVisitor(storage) || storage?.getItem(VISITOR_COUNTED_KEY)) return false
    storage?.setItem(VISITOR_COUNTED_KEY, '1')
    return true
  } catch {
    return false
  }
}

export function loadSettings() {
  const stored = read(SETTINGS_KEY, {})
  return { ...DEFAULT_SETTINGS, ...stored, pools: { ...DEFAULT_SETTINGS.pools, ...stored?.pools } }
}
export const saveSettings = (settings) => write(SETTINGS_KEY, settings)

/**
 * Payments whose deposit is in and whose send waits: { id, protocol, asset,
 * recipient, baseUnits, deposit, depositSignature, owner, createdAt, readyAt }.
 * Amounts are base-unit strings.
 */
export const loadPending = () => read(PENDING_KEY, []).filter((item) => item && typeof item.id === 'string')
export const savePending = (items) => write(PENDING_KEY, items)
