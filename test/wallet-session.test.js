import test from 'node:test'
import assert from 'node:assert/strict'
import { Keypair, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { COHORT_STORAGE_KEY, resetProductEventsForTest } from '../src/product-events.js'
import { noWalletLinks, reportSessionStarted, reportWalletSessionActive, restoreRememberedWallet, standardProvider } from '../src/wallet-session.js'

test('with no wallet, a phone opens this very page inside a wallet app; a computer gets where to install one', () => {
  const page = 'https://darksol.app/pay/abc?x=1#top'
  const iphone = noWalletLinks(page, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1')
  assert.equal(iphone.phone, true)
  assert.deepEqual(iphone.links.map((link) => link.href), [
    'https://phantom.app/ul/browse/https%3A%2F%2Fdarksol.app%2Fpay%2Fabc%3Fx%3D1%23top?ref=https%3A%2F%2Fdarksol.app',
    'https://solflare.com/ul/v1/browse/https%3A%2F%2Fdarksol.app%2Fpay%2Fabc%3Fx%3D1%23top?ref=https%3A%2F%2Fdarksol.app'])
  // iPadOS asks for desktop pages as a Mac; only touch gives it away.
  assert.equal(noWalletLinks(page, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5).phone, true)
  const desktop = noWalletLinks(page, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0 Safari/537.36', 0)
  assert.equal(desktop.phone, false)
  assert.deepEqual(desktop.links.map((link) => link.href), ['https://phantom.com/download', 'https://solflare.com/download'])
})

// A Wallet Standard wallet that signs with a local keypair, as Solflare or Phantom would.
function fakeWallet() {
  const signer = Keypair.generate()
  const account = { address: signer.publicKey.toBase58(), publicKey: signer.publicKey.toBytes() }
  const listeners = []
  const wallet = {
    name: 'Fake', icon: 'data:image/svg+xml;base64,', chains: ['solana:mainnet'], accounts: [],
    features: {
      'standard:connect': { connect: async () => { wallet.accounts = [account]; return { accounts: wallet.accounts } } },
      'standard:disconnect': { disconnect: async () => { wallet.accounts = [] } },
      'standard:events': { on: (_event, listener) => { listeners.push(listener); return () => listeners.splice(listeners.indexOf(listener), 1) } },
      'solana:signMessage': { signMessage: async ({ message }) => [{ signedMessage: message, signature: new Uint8Array(64).fill(7) }] },
      'solana:signTransaction': { signTransaction: async ({ transaction, chain }) => {
        assert.equal(chain, 'solana:mainnet')
        try { const tx = VersionedTransaction.deserialize(transaction); tx.sign([signer]); return [{ signedTransaction: tx.serialize() }] }
        catch { const tx = Transaction.from(transaction); tx.partialSign(signer); return [{ signedTransaction: tx.serialize({ requireAllSignatures: false }) }] }
      } },
    },
  }
  return { wallet, signer, emit: (accounts) => listeners.forEach((listener) => listener({ accounts })) }
}

test('a Wallet Standard wallet behaves like the injected provider the app signs with', async () => {
  const { wallet, signer, emit } = fakeWallet()
  const provider = standardProvider(wallet)
  assert.equal(standardProvider(wallet), provider)
  assert.equal(provider.isConnected, false)
  assert.equal(String((await provider.connect()).publicKey), signer.publicKey.toBase58())
  assert.equal(provider.walletStandard.account.address, signer.publicKey.toBase58())
  assert.deepEqual((await provider.signMessage(new Uint8Array([1]), 'utf8')).signature, new Uint8Array(64).fill(7))

  const instruction = SystemProgram.transfer({ fromPubkey: signer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })
  const blockhash = Keypair.generate().publicKey.toBase58()
  const versioned = new VersionedTransaction(new TransactionMessage({ payerKey: signer.publicKey, recentBlockhash: blockhash, instructions: [instruction] }).compileToV0Message())
  const signed = await provider.signTransaction(versioned)
  assert.ok(signed instanceof VersionedTransaction)
  assert.deepEqual(signed.message.serialize(), versioned.message.serialize())
  assert.ok(signed.signatures[0].some((byte) => byte !== 0))

  const legacy = new Transaction({ feePayer: signer.publicKey, recentBlockhash: blockhash }).add(instruction)
  const signedLegacy = await provider.signTransaction(legacy)
  assert.equal(signedLegacy.version, undefined)
  assert.ok(signedLegacy.verifySignatures())

  const changes = []
  const onChange = (publicKey) => changes.push(String(publicKey))
  const onDisconnect = () => changes.push('disconnected')
  provider.on('accountChanged', onChange)
  provider.on('disconnect', onDisconnect)
  const next = Keypair.generate().publicKey.toBase58()
  emit([{ address: next }])
  emit([])
  assert.deepEqual(changes, [next, 'disconnected'])
  provider.off('accountChanged', onChange)
  provider.off('disconnect', onDisconnect)
  emit([])
  assert.equal(changes.length, 2)
})

function setupBrowser(t) {
  const store = new Map()
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  }
  const env = { location: { hostname: 'darksol.app', href: 'https://darksol.app/' }, navigator: {}, localStorage }
  for (const [key, value] of Object.entries(env)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key])
  }
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url) => { requests.push(new URL(`https://darksol.app${url}`).searchParams) })
  resetProductEventsForTest()
  t.after(resetProductEventsForTest)
  return { localStorage, requests }
}

test('silent auto-reconnect emits wallet_session_active and connected session_started without leaking addresses', async (t) => {
  const { localStorage, requests } = setupBrowser(t)
  const day1 = '2026-12-10'
  const day4 = Date.parse('2026-12-14T10:00:00Z')
  localStorage.setItem(COHORT_STORAGE_KEY, JSON.stringify({ connected: true, sent: false, firstDay: day1, lastDay: day1 }))

  const { wallet, signer } = fakeWallet()
  const provider = standardProvider(wallet)
  const choice = { name: 'Phantom', icon: null, provider }
  let available = false, connectedChoice = null, settledValue = null, registerCb = null
  const stop = restoreRememberedWallet({
    rememberedName: 'Phantom',
    findChoice: (name) => (available && name === 'Phantom' ? choice : null),
    onConnected: (c) => { connectedChoice = c; reportWalletSessionActive(c.name, 'silent_reconnect', day4) },
    onSettled: (connected) => { settledValue = connected; reportSessionStarted('home', connected, day4) },
    subscribeRegister: (cb) => { registerCb = cb; return () => { registerCb = null } },
    timeoutMs: 1500,
  })
  assert.equal(settledValue, null)

  // Wallet registers asynchronously and silent reconnect succeeds.
  available = true
  registerCb()
  // Wait for async silent connect microtask.
  await new Promise((resolve) => setTimeout(resolve, 10))
  stop()

  assert.equal(connectedChoice, choice)
  assert.equal(settledValue, true)
  const events = requests.map((p) => Object.fromEntries(p.entries()))
  assert.deepEqual(events, [
    { e: 'wallet_session_active', wallet: 'phantom', connect_kind: 'silent_reconnect', cohort: 'returning_wallet', return_gap: '2_7d' },
    { e: 'session_started', cohort: 'returning_wallet', return_gap: '2_7d', page: 'home', wallet_state: 'connected' },
  ])
  // Wallet address must never appear anywhere in tracked params.
  assert.equal(JSON.stringify(events).includes(signer.publicKey.toBase58()), false)

  // A subsequent manual reconnect in the same page load is deduplicated by `once: true`.
  reportWalletSessionActive('Phantom', 'manual', day4)
  assert.equal(requests.length, 2)
})

test('restoreRememberedWallet settles disconnected when unremembered, unauthorized or timed out', async (t) => {
  const { requests } = setupBrowser(t)
  const now = Date.parse('2026-12-18T10:00:00Z')

  // 1. No remembered wallet settles immediately as disconnected.
  let settled = null
  restoreRememberedWallet({
    rememberedName: null,
    findChoice: () => null,
    onConnected: () => { throw new Error('should not connect') },
    onSettled: (connected) => { settled = connected; reportSessionStarted('analytics', connected, now) },
  })
  assert.equal(settled, false)
  assert.deepEqual(Object.fromEntries(requests[0].entries()), {
    e: 'session_started', cohort: 'new', return_gap: 'first_visit', page: 'analytics', wallet_state: 'disconnected',
  })

  // 2. Unauthorized silent connect settles as disconnected.
  let failedSettled = null
  restoreRememberedWallet({
    rememberedName: 'Solflare',
    findChoice: () => ({ name: 'Solflare', provider: { isConnected: false, connect: async () => { throw new Error('not trusted') } } }),
    onConnected: () => { throw new Error('should not connect') },
    onSettled: (connected) => { failedSettled = connected },
    subscribeRegister: () => () => {},
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(failedSettled, false)

  // 3. Wallet never registers -> fallback timer settles as disconnected.
  let timedOut = null, scheduledFn = null
  const cleanup = restoreRememberedWallet({
    rememberedName: 'Backpack',
    findChoice: () => null,
    onConnected: () => { throw new Error('should not connect') },
    onSettled: (connected) => { timedOut = connected },
    subscribeRegister: () => () => {},
    setTimer: (fn) => { scheduledFn = fn; return 42 },
    clearTimer: () => {},
  })
  assert.equal(timedOut, null)
  scheduledFn()
  assert.equal(timedOut, false)
  cleanup()

  // 4. Manual connect emits wallet_session_active with connect_kind: manual and marks cohort connected.
  resetProductEventsForTest()
  requests.length = 0
  reportWalletSessionActive('Solflare', 'manual', now)
  assert.deepEqual(Object.fromEntries(requests[0].entries()), {
    e: 'wallet_session_active', wallet: 'solflare', connect_kind: 'manual', cohort: 'returning_visitor', return_gap: 'same_day',
  })
})
