import { useEffect, useRef, useState } from 'react'
import { getWallets } from '@wallet-standard/app'
import { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js'
import { failureReason, markCohortConnected, sessionCohort, track, walletKind } from './product-events.js'

const CHAIN = 'solana:mainnet'

// In Chrome on Android, adds a "Mobile Wallet Adapter" wallet that opens the
// installed wallet app (Phantom, Solflare, ...) for each approval. It adds
// nothing inside a wallet app's own browser. Loaded only on Android: 57 KB gzipped.
const mobileWallet = globalThis.navigator?.userAgent?.includes('Android')
  ? import('@solana-mobile/wallet-standard-mobile').then(({ registerMwa }) => registerMwa({
    appIdentity: { name: 'DarkSol', uri: window.location.origin, icon: 'icon-192.png' },
    chains: [CHAIN],
  })).catch(() => { /* Installed wallets still work. */ })
  : null
const REQUIRED = ['standard:connect', 'solana:signMessage', 'solana:signTransaction']
const LAST_WALLET = 'darksol:wallet:v1'
const providers = new WeakMap()

// Wraps a Wallet Standard wallet (Phantom, Solflare, Backpack, ...) in the
// Phantom-style provider that the payment and protocol code already call.
export function standardProvider(wallet) {
  if (providers.has(wallet)) return providers.get(wallet)
  const account = () => wallet.accounts[0]
  const feature = (name) => wallet.features[name]
  const listeners = { accountChanged: new Set(), disconnect: new Set() }
  let stop = null
  const provider = {
    get publicKey() { return account() ? new PublicKey(account().address) : null },
    get isConnected() { return Boolean(account()) },
    // Umbra's SDK signs through the standard account directly.
    get walletStandard() { return account() ? { wallet, account: account() } : null },
    async connect({ silent = false } = {}) {
      await feature('standard:connect').connect({ silent })
      return { publicKey: provider.publicKey }
    },
    async disconnect() { await feature('standard:disconnect')?.disconnect() },
    async signMessage(message) {
      const [output] = await feature('solana:signMessage').signMessage({ account: account(), message })
      return { signature: output.signature }
    },
    async signTransaction(transaction) {
      const legacy = transaction.version === undefined
      const bytes = legacy ? transaction.serialize({ requireAllSignatures: false, verifySignatures: false }) : transaction.serialize()
      const [output] = await feature('solana:signTransaction').signTransaction({ account: account(), transaction: bytes, chain: CHAIN })
      return legacy ? Transaction.from(output.signedTransaction) : VersionedTransaction.deserialize(output.signedTransaction)
    },
    on(event, handler) {
      listeners[event]?.add(handler)
      stop ??= feature('standard:events')?.on('change', ({ accounts }) => {
        if (!accounts) return
        if (accounts[0]) listeners.accountChanged.forEach((listener) => listener(new PublicKey(accounts[0].address)))
        else listeners.disconnect.forEach((listener) => listener())
      })
    },
    off(event, handler) {
      listeners[event]?.delete(handler)
      if (!listeners.accountChanged.size && !listeners.disconnect.size) { stop?.(); stop = null }
    },
  }
  providers.set(wallet, provider)
  return provider
}

// Installed Solana wallets. A wallet that predates Wallet Standard is still
// reachable through the injected global.
function walletChoices() {
  const choices = getWallets().get()
    .filter((wallet) => wallet.chains.includes(CHAIN) && REQUIRED.every((name) => name in wallet.features))
    .map((wallet) => ({ name: wallet.name, icon: wallet.icon, provider: standardProvider(wallet) }))
  const injected = window.phantom?.solana || window.solana
  return choices.length || !injected ? choices : [{ name: 'Browser wallet', icon: null, provider: injected }]
}

// With no wallet in this browser: on a phone, open this page inside a wallet app's
// own browser (their universal links, which also lead to the app store); on a
// computer, where to install one. iPadOS reports a Mac, with touch.
export function noWalletLinks(href, userAgent = '', touchPoints = 0) {
  const phone = /Android|iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)
  const page = encodeURIComponent(href), ref = encodeURIComponent(new URL(href).origin)
  return { phone, links: phone
    ? [{ name: 'Phantom', href: `https://phantom.app/ul/browse/${page}?ref=${ref}` }, { name: 'Solflare', href: `https://solflare.com/ul/v1/browse/${page}?ref=${ref}` }]
    : [{ name: 'Phantom', href: 'https://phantom.com/download' }, { name: 'Solflare', href: 'https://solflare.com/download' }] }
}

const remembered = () => { try { return localStorage.getItem(LAST_WALLET) } catch { return null } }
const remember = (name) => { try { name ? localStorage.setItem(LAST_WALLET, name) : localStorage.removeItem(LAST_WALLET) } catch { /* Pick again next visit. */ } }

// Fired once per page load for both manual connects and silent auto-reconnects,
// so already-connected returning users are visible at the top of the funnel.
export function reportWalletSessionActive(walletName, connectKind, now) {
  const { cohort, return_gap } = sessionCohort(now)
  markCohortConnected(now)
  track('wallet_session_active', { wallet: walletKind(walletName), connect_kind: connectKind, cohort, return_gap }, { once: true })
}

export function reportSessionStarted(page, walletConnected, now) {
  const { cohort, return_gap } = sessionCohort(now)
  track('session_started', { cohort, return_gap, page, wallet_state: walletConnected ? 'connected' : 'disconnected' }, { once: true })
}

const RESTORE_TIMEOUT_MS = 1500

// Reconnects a remembered wallet silently and invokes `onSettled(connected)` at
// most once (immediately when no wallet is remembered, after silent connect
// resolves/fails, or once the fallback timer elapses if the wallet never registers).
export function restoreRememberedWallet({
  rememberedName,
  findChoice,
  onConnected,
  onSettled,
  subscribeRegister,
  timeoutMs = RESTORE_TIMEOUT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let cancelled = false, tried = false, settled = false, timer = null
  const settle = (connected) => {
    if (cancelled || settled) return
    settled = true
    if (timer !== null) { clearTimer(timer); timer = null }
    onSettled?.(connected)
  }
  if (!rememberedName) {
    settle(false)
    return () => { cancelled = true }
  }
  async function attempt() {
    if (cancelled || tried) return
    const choice = findChoice(rememberedName)
    if (!choice) return
    tried = true
    if (timer !== null) { clearTimer(timer); timer = null }
    try {
      // `silent` is the standard flag; an injected wallet takes `onlyIfTrusted`.
      if (!choice.provider.isConnected) await choice.provider.connect({ silent: true, onlyIfTrusted: true })
      if (!cancelled && choice.provider.publicKey) {
        onConnected(choice)
        settle(true)
        return
      }
    } catch { /* Not authorized any more: Connect asks again. */ }
    settle(false)
  }
  timer = setTimer(() => { if (!tried) settle(false) }, timeoutMs)
  const unsubscribe = subscribeRegister?.(attempt)
  attempt()
  return () => {
    cancelled = true
    if (timer !== null) { clearTimer(timer); timer = null }
    unsubscribe?.()
  }
}

export function useWalletSession() {
  const [wallet, setWallet] = useState(null)
  const [connecting, setConnecting] = useState(false)
  // Set while the user picks between several installed wallets, or, with none, reads where to get one.
  const [picker, setPicker] = useState(null)
  const [restoreSettled, setRestoreSettled] = useState(() => !remembered())
  const pending = useRef(null)
  const generation = useRef(0)
  // The connected address, for the wallet's events to compare against.
  const connectedAddress = useRef(null)
  connectedAddress.current = wallet?.address ?? null

  // Reconnect the last wallet without a prompt; wallets may register after load.
  useEffect(() => {
    const name = remembered()
    if (!name) { setRestoreSettled(true); return undefined }
    const current = generation.current
    return restoreRememberedWallet({
      rememberedName: name,
      findChoice: (target) => walletChoices().find((option) => option.name === target),
      onConnected: (choice) => {
        if (current !== generation.current || !choice.provider.publicKey) return
        setWallet({ provider: choice.provider, address: String(choice.provider.publicKey), name: choice.name, icon: choice.icon })
        reportWalletSessionActive(choice.name, 'silent_reconnect')
      },
      onSettled: () => setRestoreSettled(true),
      subscribeRegister: (cb) => getWallets().on('register', cb),
    })
  }, [])

  useEffect(() => {
    const provider = wallet?.provider
    if (!provider?.on) return
    // A wallet may report the same account again (Umbra v2's SDK connects inside
    // every send and balance read): that is no change, and must not clear the
    // receipt of the payment it is part of, or re-enable its send button.
    const accountChanged = (publicKey) => {
      const address = publicKey ? String(publicKey) : null
      if (address && address === connectedAddress.current) return
      generation.current++
      setWallet((current) => address ? { ...current, provider, address } : null)
    }
    const disconnected = () => { generation.current++; setWallet(null) }
    provider.on('accountChanged', accountChanged)
    provider.on('disconnect', disconnected)
    return () => {
      provider.off?.('accountChanged', accountChanged)
      provider.off?.('disconnect', disconnected)
    }
  }, [wallet?.provider])

  // Resolves to the session, or null when the user closes the picker.
  function connectWallet() {
    if (pending.current) return pending.current
    const current = generation.current
    setConnecting(true)
    pending.current = (async () => {
      await mobileWallet
      const options = walletChoices()
      if (!options.length) {
        // Nothing to connect: the picker offers a wallet app instead. Counted once
        // per page load, so tapping Connect again is not another visitor.
        track('wallet_connect_failed', { reason: 'no_wallet' }, { once: 'no_wallet' })
        await new Promise((resolve) => setPicker({ options, resolve }))
        return null
      }
      const choice = options.length === 1 ? options[0] : await new Promise((resolve) => setPicker({ options, resolve }))
      if (!choice) { track('wallet_connect_failed', { reason: 'cancelled', cohort: sessionCohort().cohort }); return null }
      const { provider } = choice
      const connected = await provider.connect()
      const address = String(connected?.publicKey || provider.publicKey || '')
      if (!address) throw new Error('Wallet did not provide an address')
      if (current !== generation.current || (provider.publicKey && String(provider.publicKey) !== address)) {
        throw new Error('Wallet account changed while connecting. Please try again.')
      }
      remember(choice.name)
      const session = { provider, address, name: choice.name, icon: choice.icon }
      setWallet(session)
      setRestoreSettled(true)
      track('wallet_connected', { wallet: walletKind(choice.name) })
      reportWalletSessionActive(choice.name, 'manual')
      return session
    })().catch((error) => { track('wallet_connect_failed', { reason: failureReason(error), cohort: sessionCohort().cohort }); throw error }).finally(() => { pending.current = null; setConnecting(false); setPicker(null) })
    return pending.current
  }

  async function disconnectWallet() {
    const provider = wallet?.provider
    generation.current++
    remember(null)
    setWallet(null)
    try { await provider?.disconnect?.() } catch { /* The local session is already cleared. */ }
  }

  return { wallet, connecting, connectWallet, disconnectWallet, picker, restoreSettled }
}
