import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { ENTITY_LOGOS, entityBadgeInfo, entityLogo } from '../src/entity-logos.js'
import {
  DISCLOSURES, FALLBACK_EXAMPLES, LIMIT_TEXT, LINK_RULES, POSSIBLE_MAX, activitySummary, amountLead, amountMatches, candidateClues, candidateTiers, clueTiles, depositorOf, entityOf, exampleAmount, exampleLag,
  formatAmount, formatCount, formatRelationshipAction, formatSpan, formatTrailAction, formatTrailTiming, formatTrailWingLabel, groupCandidates, historyBehind, parseAddress, parseSignature, parseTraceTarget, pickExamples, poolName, reasonText, REASON_TITLES, recipientOf,
  reportEntityHighlights, reportRelationships, signatureOfEvent, slotSpan, traceVerdict, trailEventSpan, walletVerdict,
} from '../src/traceability.js'

const SIG = '3Hsvq9zsWJdD6dxC6CJR479Dj6BxAhpNMiST31bxeREUv2fV3KDVx1W69C6PA3iGidJTeNjbBcvEbWRfWQJP2zjL'
const DEP = 'EzGZuMoox648jCyBUNUPXYH42q74i5isPSPHtwjqTpAMDgFiV4FUx7H9Eq6JdQ5uKYhgvjASDtw4qD325mbqsV6'
const event = (signature, outer = 2) => `9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD:6VVKJ44WTJGCksTGJHjf1kJWZaMf9Nswgj6w7Dtrw55D:T0:${signature}:${outer}`
const observation = (id, value, sources = [event(SIG)]) => ({ id, value: value === null ? null : String(value), sources })

// The 1 SOL withdrawal 3Hsvq9zs: a 1 SOL deposit 92 slots before, nothing else that minute,
// the proof built right after it, yet ranked among 28,610 wallets (its amount is round).
const report = (linkage = null) => ({
  target: { protocol: 'privacycash', slot: '452901551' },
  candidates: { items: [{ signature: DEP, slot: '452901459', createdBy: 'deposit', leafIndex: '834173' }] },
  linkage,
  observations: [
    observation('root_lag_leaves', 0, [event(DEP), event(SIG)]),
    observation('root_lag_slots', 92, [event(DEP), event(SIG)]),
    observation('deposits_net_equal_gross', 2, [event(SIG), event(DEP), event('older')]),
    observation('deposits_gross_equal_net', 0),
    observation('nearest_amount_match_slots', 92, [event(DEP), event(SIG)]),
    observation('same_size_transacts', 13),
    observation('crowding_deposits', 1, [event(SIG), event(DEP)]),
    observation('crowding_withdrawals', 0),
  ],
})
const ranked = {
  status: 'ranked', candidates: 28610, wallet: null,
  top: [{ wallet: 'W1', exact: true, match: true, lastDeposit: { signature: 'old1', slot: '367389896' } }, { wallet: 'W2', exact: true, lastDeposit: { signature: 'old2', slot: '366000000' } }],
}

test('a signature or an explorer link to one, and nothing else', () => {
  assert.equal(parseSignature(`  ${SIG}\n`), SIG)
  assert.equal(parseSignature(`https://solscan.io/tx/${SIG}?cluster=mainnet`), SIG)
  assert.equal(parseSignature(`https://explorer.solana.com/tx/${SIG}`), SIG)
  assert.equal(parseSignature(`​${SIG}﻿`), SIG, 'invisible characters from a copy are dropped')
  assert.equal(parseSignature(SIG.replace('3', '３')), SIG, 'full-width digits are normalized')
  assert.equal(parseSignature('6VVKJ44WTJGCksTGJHjf1kJWZaMf9Nswgj6w7Dtrw55D'), null, 'an address is not a signature')
  assert.equal(parseSignature(`${SIG.slice(0, -1)}0`), null, '0 is not base58')
  assert.equal(parseSignature(`https://solscan.io/tx/${SIG}0abc`), null, 'a link must end where the signature does')
  assert.equal(parseSignature('1'.repeat(88)), null, 'base58 that is not 64 bytes')
  assert.equal(parseSignature('..%2F..%2Fadmin-stats'), null)
  assert.equal(parseSignature(`../../admin-stats/${SIG}`), null)
  assert.equal(parseSignature(''), null)
  assert.equal(parseSignature(undefined), null)
})

test('spans and counts read as one unit', () => {
  assert.deepEqual([24, 600, 5 * 3600, 36528327].map(formatSpan), ['24 s', '10 min', '5 h', '423 days'])
  assert.equal(formatSpan(null), '–')
  assert.equal(formatCount('834174'), '834,174')
  assert.deepEqual([slotSpan('452901551', '452901459'), slotSpan(null, '1'), slotSpan('1', undefined)], [36.800000000000004, null, null])
  assert.equal(formatSpan(slotSpan('452901551', '452901459')), '37 s')
})

test('amount matches skip the target and read signatures from event ids', () => {
  assert.equal(signatureOfEvent(event('abc')), 'abc')
  const observations = [
    { id: 'deposits_net_equal_gross', sources: [event(SIG), event('dep1'), event('dep2')] },
    { id: 'deposits_gross_equal_net', sources: [event(SIG), event('dep2'), event('dep3')] },
    { id: 'same_size_transacts', sources: [event(SIG), event('other')] },
  ]
  assert.deepEqual([...amountMatches(observations)], ['dep1', 'dep2', 'dep3'])
})

test('candidate leaves group by the transaction that created them, across pages', () => {
  const leaf = (leafIndex, signature) => ({ leafIndex, signature, slot: '10', createdBy: 'deposit' })
  const first = groupCandidates([leaf('9', 'a'), leaf('8', 'a'), leaf('7', 'b')])
  assert.deepEqual(first.map(({ signature, leaves }) => [signature, leaves]), [['a', ['9', '8']], ['b', ['7']]])
  const both = groupCandidates([leaf('6', 'b'), leaf('5', 'c')], first)
  assert.deepEqual(both.map(({ signature, leaves }) => [signature, leaves]), [['a', ['9', '8']], ['b', ['7', '6']], ['c', ['5']]])
  assert.deepEqual(first[1].leaves, ['7'], 'the earlier page is not mutated')
})

test('a same-amount deposit within a minute is the lead, and promotes to strongest when uniquely singled out', () => {
  assert.deepEqual(amountLead(report()), { signature: DEP, seconds: 36.800000000000004, alone: true, proofAfter: true, strong: true })
  const busy = report()
  busy.observations = busy.observations.map((o) => o.id === 'crowding_withdrawals' ? observation(o.id, 2) : o.id === 'root_lag_leaves' ? observation(o.id, 3) : o)
  assert.deepEqual([amountLead(busy).alone, amountLead(busy).proofAfter, amountLead(busy).strong], [false, false, false])
  // Two same-amount deposits inside the same minute stay probable (not uniquely singled out).
  const crowdedSameAmount = {
    ...busy,
    related: [
      { relation: 'same_amount_deposit', signature: DEP, slot: '452901459', wallet: 'D0' },
      { relation: 'same_amount_deposit', signature: 'older', slot: '452901450', wallet: 'D1' },
    ],
  }
  assert.equal(amountLead(crowdedSameAmount).strong, false)
  // One same-amount deposit inside the minute while another was 10 minutes earlier IS strong.
  const uniqueClose = {
    ...busy,
    related: [
      { relation: 'same_amount_deposit', signature: DEP, slot: '452901459', wallet: 'D0' },
      { relation: 'same_amount_deposit', signature: 'older', slot: '452900051', wallet: 'D1' },
    ],
  }
  assert.equal(amountLead(uniqueClose).strong, true)
  const late = report()
  late.observations = late.observations.map((o) => o.id === 'nearest_amount_match_slots' ? observation(o.id, 151, o.sources) : o)
  assert.equal(amountLead(late), null, 'more than a minute before is no lead')
  assert.equal(amountLead({ observations: [observation('nearest_amount_match_slots', null)] }), null)
})

test('the verdict names the strongest candidate, including close same-amount matches, then counts probable ones', () => {
  assert.equal(traceVerdict({ linkage: { status: 'deposit', wallet: 'w', withdrawals: [] } }), null)
  const linked = traceVerdict({ ...report(), linkage: { status: 'linked', tier: 'strong', rule: 'exact_deposit', wallet: 'W0' } })
  assert.deepEqual([linked.tone, linked.badge, linked.title], ['strongest', 'Exposed', '1 strong candidate'])
  assert.equal(linked.text, LINK_RULES.exact_deposit)
  const sameAddr = traceVerdict({ linkage: { status: 'linked', tier: 'strong', rule: 'same_address', wallet: 'W0' } })
  assert.deepEqual([sameAddr.tone, sameAddr.title], ['strongest', '1 strong candidate'])
  const likely = traceVerdict({ linkage: { status: 'linked', tier: 'likely', rule: 'root_pinned', wallet: 'W0' } })
  assert.deepEqual([likely.tone, likely.badge, likely.title], ['probable', 'Likely exposed', '1 probable candidate'])
  // A 1 SOL deposit 37 s before, alone in that minute with proof built right after: promoted to strongest!
  const closeHit = traceVerdict(report(ranked))
  assert.deepEqual([closeHit.tone, closeHit.badge, closeHit.title], ['strongest', 'Exposed', '1 strong candidate'])
  // Two wallets holding exactly the amount with no close timing: probable.
  assert.equal(traceVerdict({ linkage: ranked }).title, '2 probable candidates')
  const plain = { status: 'ranked', candidates: 28610, top: [{ wallet: 'W3', lastDeposit: { signature: 'old3', slot: '1' } }] }
  assert.deepEqual([traceVerdict({ linkage: plain }).tone, traceVerdict({ linkage: plain }).title], ['hidden', 'Hidden among 28,610 wallets'])
  assert.equal(traceVerdict({ linkage: { status: 'unexplained', candidates: 0 } }).title, 'Unlinked to any single depositor')
  assert.equal(traceVerdict({ linkage: { status: 'not_computed' } }).tone, 'pending')
  assert.equal(traceVerdict(report(null)).tone, 'strongest', 'the strong close lead holds without a linker')
  assert.equal(traceVerdict({ observations: [] }), null)
})

// The USDC withdrawal 635gCxWR on 2026-10-14: its 97,500 leaves sat past a 2-leaf hole at 97,492.
test('a withdrawal the stored history has not reached is fresh or waiting, not missing', () => {
  const landed = 1_791_975_000
  const behind = (blockTime) => ({
    status: 'incomplete', target: { protocol: 'privacycash', blockTime: blockTime === null ? null : String(blockTime) },
    coverage: { eventHistory: { requiredLeaves: '97500', contiguousLeaves: '97492' }, rootReconstruction: { replayedLeaves: '97492' } },
    linkage: { status: 'not_computed' },
  })
  assert.deepEqual(historyBehind(behind(landed), landed + 180), { transactions: 4, age: 180, fresh: true })
  const freshVerdict = traceVerdict(behind(landed), landed + 180)
  assert.deepEqual([freshVerdict.tone, freshVerdict.title], ['pending', 'Still indexing'])
  assert.match(freshVerdict.text, /3 min ago/)
  const staleVerdict = traceVerdict(behind(landed), landed + 3600)
  assert.deepEqual([staleVerdict.tone, staleVerdict.title], ['pending', 'Not traced yet'])
  assert.match(staleVerdict.text, /4 transactions before/)
  assert.equal(historyBehind(behind(null)).fresh, false, 'no block time (an older backend) never claims fresh')
  const replayOnly = behind(landed)
  replayOnly.coverage.eventHistory.contiguousLeaves = '97500'
  assert.equal(historyBehind(replayOnly, landed).transactions, 4, 'the replay lagging alone counts too')
  const reached = behind(landed)
  reached.coverage = { eventHistory: { requiredLeaves: '97488', contiguousLeaves: '97492' }, rootReconstruction: { replayedLeaves: '97492' } }
  assert.equal(historyBehind(reached), null)
  assert.equal(traceVerdict(reached).title, 'Processing candidates')
  assert.equal(historyBehind({ ...behind(landed), status: 'ready' }), null)
})

test('clue tiles flag what gives the withdrawal away', () => {
  assert.deepEqual(clueTiles(report()).map(({ id, value, flag }) => [id, value, flag]),
    [['matching', 2, false], ['deposits', 1, true], ['withdrawals', 0, true], ['size', 13, false]])
  assert.deepEqual(clueTiles({ observations: [observation('crowding_deposits', null)] }), [])
  // A quiet minute and a unique size give nothing away without a deposit to pair with.
  const quiet = ['deposits_net_equal_gross', 'deposits_gross_equal_net', 'crowding_deposits', 'crowding_withdrawals', 'same_size_transacts'].map((id) => observation(id, 0))
  assert.deepEqual(clueTiles({ observations: quiet }).map(({ flag }) => flag), [false, false, false, false])
  const rare = [observation('deposits_net_equal_gross', 1), observation('same_size_transacts', 1)]
  assert.deepEqual(clueTiles({ observations: rare }).map(({ id, flag }) => [id, flag]), [['matching', true], ['size', true]])
})

test('candidates sort into strongest, probable and possible, promoting a unique close same-amount deposit to strongest', () => {
  const tiers = candidateTiers(report(ranked))
  assert.deepEqual(tiers.strongest.map(({ signature, wallet, clues, lead }) => [signature, wallet, clues, lead]), [
    [DEP, null, ['Same-amount deposit'], true],
  ])
  assert.deepEqual(tiers.probable.map(({ signature, wallet, clues, lead }) => [signature, wallet, clues, lead]), [
    ['older', null, ['Same-amount deposit'], false],
    ['old1', 'W1', ['Exact balance', 'Same-amount deposit'], false],
    ['old2', 'W2', ['Exact balance'], false],
  ])
  assert.deepEqual([tiers.possible, tiers.unlisted], [[], 0])
  assert.equal(formatSpan(tiers.strongest[0].seconds), '37 s')
  assert.equal(tiers.probable[0].seconds, null, 'a match outside the loaded page has no known time')
  // Strongest: the wallet's last deposit is the same-amount one, so they are one row.
  const named = candidateTiers(report({ status: 'linked', tier: 'strong', rule: 'exact_balance', wallet: 'W0',
    top: [{ wallet: 'W0', match: true, lastDeposit: { signature: DEP, slot: '452901459' } }, ...ranked.top] }))
  assert.deepEqual(named.strongest, [{ wallet: 'W0', signature: DEP, seconds: 36.800000000000004, clues: ['Same-amount deposit'], rule: 'exact_balance', lead: true }])
  assert.deepEqual(named.probable.map(({ signature }) => signature), ['older', 'old1', 'old2'])
  // A backend that names a wallet without listing it still shows it.
  assert.equal(candidateTiers({ linkage: { status: 'linked', tier: 'strong', rule: 'same_address', wallet: 'W9', top: [] } }).strongest[0].wallet, 'W9')
  // Seven wallets with a clue narrow nothing down: only the strong close lead stays in strongest, the rest move to possible.
  const crowd = { status: 'ranked', candidates: 900, top: Array.from({ length: 7 }, (_, i) => ({ wallet: `C${i}`, exact: true, lastDeposit: { signature: `c${i}`, slot: '1' } })) }
  const crowded = candidateTiers(report(crowd))
  assert.deepEqual([crowded.strongest.map(({ signature }) => signature), crowded.probable.length, crowded.possible.length], [[DEP], 0, 8])
  // Possible stops at POSSIBLE_MAX and counts the rest.
  const many = { status: 'ranked', candidates: 9000, top: Array.from({ length: 40 }, (_, i) => ({ wallet: `P${i}`, lastDeposit: { signature: `p${i}`, slot: '1' } })) }
  const capped = candidateTiers({ linkage: many })
  assert.deepEqual([capped.probable.length, capped.possible.length, capped.unlisted], [0, POSSIBLE_MAX, 10])
  // The report's related deposits give every match its time and depositor.
  const related = { ...report(ranked), related: [
    { relation: 'swap_state', signature: 'swap', slot: '1' },
    { relation: 'same_amount_deposit', signature: DEP, slot: '452901459', wallet: 'D0' },
    { relation: 'same_amount_deposit', signature: 'older', slot: '452900051', wallet: 'D1' },
  ] }
  const relatedTiers = candidateTiers(related)
  assert.deepEqual([[relatedTiers.strongest[0].wallet, formatSpan(relatedTiers.strongest[0].seconds)], [relatedTiers.probable[0].wallet, formatSpan(relatedTiers.probable[0].seconds)]], [['D0', '37 s'], ['D1', '10 min']])
  assert.deepEqual([depositorOf(related, 'older'), depositorOf(related, 'old2'), depositorOf(related, 'swap'), depositorOf(report(), DEP)], ['D1', 'W2', null, null])
})

test('trail helpers format spans, actions, timing, and activity summary cleanly', () => {
  assert.equal(trailEventSpan({ slot: '100', blockTime: '1000' }, '120', '1051'), 51)
  assert.equal(trailEventSpan({ slot: '100', blockTime: null }, '125', null), 10)
  assert.equal(formatTrailAction({ direction: 'in', asset: 'USDC', amount: '31000000', entity: { category: 'exchange' } }), 'Received 31 USDC')
  assert.equal(formatTrailAction({ direction: 'out', asset: 'SOL', amount: '1500000000', entity: { category: 'casino' } }), 'Sent 1.5 SOL')
  assert.equal(formatTrailAction({ direction: 'via', asset: null, amount: null, entity: { category: 'dex' } }), 'DEX swap')
  assert.equal(formatTrailAction({ direction: 'via', asset: null, amount: null, entity: { category: 'bridge' } }), 'Bridge transfer')
  assert.equal(formatTrailWingLabel({ direction: 'in', asset: 'SOL', amount: '7397964300', entity: { category: 'exchange' } }, 'before'), 'Exchange funding')
  assert.equal(formatTrailWingLabel({ direction: 'in', asset: 'SOL', amount: '7397964300', entity: { category: 'exchange' } }, 'after'), 'Exchange activity')
  assert.equal(formatTrailWingLabel({ direction: 'out', asset: 'SOL', amount: '1500000000', entity: { category: 'casino' } }, 'after'), 'Sent to casino')
  assert.equal(formatTrailWingLabel({ direction: 'via', asset: null, amount: null, entity: { category: 'dex' } }, 'after'), 'DEX swap')
  assert.equal(formatTrailTiming(51, 'before_deposit'), '51 s before')
  assert.equal(formatTrailTiming(29, 'after_withdrawal'), '29 s after')
  assert.equal(activitySummary(report(), 12), '1 deposit · 0 withdrawals in 1 min')
  assert.equal(activitySummary({ observations: [] }, 12), '12 recent txs')
})

test('candidate clues and amounts in the pool asset', () => {
  assert.deepEqual(candidateClues({ exact: true, match: true }), ['Exact balance', 'Same-amount deposit'])
  assert.deepEqual(candidateClues({ pair: true, pinned: true }), ['Completes a pair', 'Deposit before proof'])
  assert.deepEqual(candidateClues({ budget: '5' }), [])
  assert.deepEqual(['350200000', '1966421000', '5000000000', null].map((units) => formatAmount(units)), ['0.3502 SOL', '1.9664 SOL', '5 SOL', '–'])
  const usdc = { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 }
  assert.deepEqual(['12340000', '7513337', '450000'].map((units) => formatAmount(units, usdc)), ['12.34 USDC', '7.51 USDC', '0.45 USDC'])
  assert.equal(formatAmount('350200000', { symbol: 'SOL', decimals: 9 }), '0.3502 SOL')
  // An Umbra v2 token outside SOL, USDC and USDT: raw units, never SOL.
  assert.equal(formatAmount('1500000', { symbol: null, mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', decimals: null }), '1,500,000 units of 2b1k…4GXo')
  assert.equal(formatAmount('1500000', { symbol: null, decimals: null }), '1,500,000 units')
})

test('examples are off-grid withdrawals, fresh from the API or from the fallback', () => {
  for (const example of FALLBACK_EXAMPLES) {
    assert.equal(parseSignature(example.signature), example.signature)
    assert.notEqual(BigInt(example.gross) % 10_000_000n, 0n, `${exampleAmount(example)} is off the 0.01 SOL grid`)
    assert.ok(exampleLag(example) <= 60)
  }
  assert.equal(exampleAmount(FALLBACK_EXAMPLES[0]), '1.1284 SOL')
  const fresh = { protocol: 'cloakc', signature: SIG, asset: { symbol: 'USDC', decimals: 6 }, gross: '12345678', slot: '100', deposit: { signature: DEP, slot: '50' } }
  assert.equal(pickExamples(undefined, 3, () => 0.5).length, 3, 'no response: three fallback examples')
  assert.deepEqual(pickExamples([fresh, { ...fresh, signature: '../admin' }]), [fresh], 'an invalid signature is never offered')
  assert.equal(exampleLag(fresh), 20)
  const order = [0.9, 0.1, 0.5]
  assert.deepEqual(pickExamples(FALLBACK_EXAMPLES.slice(0, 3), 2, () => order.shift()).map(({ gross }) => gross), [FALLBACK_EXAMPLES[1].gross, FALLBACK_EXAMPLES[2].gross])
})

test('the pool name comes from the report, and Cloak reports get their own wording', () => {
  assert.equal(poolName({ target: { protocol: 'cloakc' }, deployment: { asset: { symbol: 'USDC', decimals: 6 } } }), 'Cloak USDC pool')
  assert.equal(poolName({ target: { protocol: 'privacycash' }, deployment: { asset: null } }), 'Privacy Cash pool')
  assert.equal(poolName({ target: { protocol: 'privacycash' }, deployment: { asset: { symbol: 'USDT', decimals: 6 } } }), 'Privacy Cash USDT pool')
  assert.equal(poolName({ target: { protocol: 'auto' }, deployment: { asset: null } }), null)
  assert.equal(reasonText(REASON_TITLES, 'cloakc', 'DEPLOYMENT_BEHAVIOUR_VERIFIED'), 'Program versions are verified by replay, not by a reproducible build.')
  assert.equal(reasonText(REASON_TITLES, 'privacycash', 'DEPLOYMENT_BEHAVIOUR_VERIFIED'), REASON_TITLES.DEPLOYMENT_BEHAVIOUR_VERIFIED)
})

test('Umbra v2 names its token, or none for a private transfer, and gets its own wording', () => {
  assert.equal(poolName({ target: { protocol: 'umbrav2' }, deployment: { asset: { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 } } }), 'Umbra v2 USDC pool')
  assert.equal(poolName({ target: { protocol: 'umbrav2', direction: 'transfer', amounts: null }, deployment: { asset: null } }), 'Umbra v2 pool')
  assert.match(reasonText(LIMIT_TEXT, 'umbrav2', 'PROGRAM_SOURCE_UNAVAILABLE'), /^Umbra publishes/)
  assert.match(reasonText(LIMIT_TEXT, 'umbrav2', 'SHIELDED_TRANSFERS'), /One pool holds every token/)
  assert.match(reasonText(LIMIT_TEXT, 'umbrav2', 'DEPLOYMENT_BEHAVIOUR_VERIFIED'), /^No Umbra v2 program version/)
  assert.equal(reasonText(REASON_TITLES, 'umbrav2', 'HIDDEN_VALUE'), REASON_TITLES.HIDDEN_VALUE)
})

test('entity attribution badges resolve known brands and fall back safely when entities is empty or missing', () => {
  const BINANCE = '8DfHuYFv7VQ6wgcGtVDN2vtFn5ezF52hHNtPWYcqm8hU'
  const SHUFFLE = '76iXe9yKFDjGv3HicUVVy8AYxHLC71L1wYa12zaZzHHp'
  const REDOTPAY = 'AVUbPESe87nx9DqhJp2Xi5x8omd4bT9TRod9dk2P31yD'

  // Empty or missing entities map: clean null fallback, zero crashes.
  assert.equal(entityOf(null, BINANCE), null)
  assert.equal(entityOf({}, BINANCE), null)
  assert.equal(entityOf({ entities: {} }, BINANCE), null)
  assert.equal(entityOf({ entities: { [BINANCE]: { id: 'binance', name: 'Binance', category: 'exchange', detail: 'Binance Hot Wallet' } } }, 'constructor'), null)
  assert.equal(entityBadgeInfo(null), null)
  assert.equal(entityBadgeInfo({}), null)

  // Known entity badge resolution.
  const binanceEntity = { id: 'binance', name: 'Binance', category: 'exchange', detail: 'Binance Hot Wallet' }
  const info = entityBadgeInfo(binanceEntity)
  assert.equal(info.id, 'binance')
  assert.equal(info.name, 'Binance')
  assert.equal(info.src, '/logos/entities/binance.svg')
  assert.equal(info.title, 'Binance Hot Wallet · Exchange')

  // Unknown future entity id falls back cleanly to initial letter without throwing.
  const future = entityBadgeInfo({ id: 'future_cex', name: 'FutureEx', category: 'exchange', detail: 'FutureEx Vault' })
  assert.deepEqual([future.src, future.initial, future.title], [null, 'F', 'FutureEx Vault · Exchange'])
  assert.equal(entityLogo('nonexistent'), null)

  // Every bundled logo path in ENTITY_LOGOS exists on disk under public/.
  for (const [id, meta] of Object.entries(ENTITY_LOGOS)) {
    const fileUrl = new URL(`../public${meta.src}`, import.meta.url)
    assert.ok(existsSync(fileUrl), `missing logo asset for ${id}: public${meta.src}`)
  }

  // Highlights surface depositor, recipient, and deduplicated 1-hop relationship counterparties.
  const enrichedReport = {
    ...report({ status: 'linked', tier: 'strong', rule: 'exact_deposit', wallet: BINANCE, top: [] }),
    target: { protocol: 'privacycash', slot: '452901551', direction: 'withdraw', recipient: REDOTPAY },
    relationships: [
      { type: 'sol_transfer', direction: 'out', counterparty: { address: SHUFFLE, class: 'known_service' }, asset: 'SOL', amount: '1500000000', source: { signature: 's1', slot: '452901000' } },
      { type: 'sol_transfer', direction: 'out', counterparty: { address: SHUFFLE, class: 'known_service' }, asset: 'SOL', amount: '500000000', source: { signature: 's2', slot: '452900900' } },
      { type: 'withdrawal_signer', direction: null, counterparty: { address: 'relayer1', class: 'relayer' }, asset: null, amount: null, source: { signature: SIG, slot: '452901551' } },
    ],
    entities: {
      [BINANCE]: binanceEntity,
      [REDOTPAY]: { id: 'redotpay', name: 'RedotPay', category: 'card', detail: 'RedotPay Deposit Wallet' },
      [SHUFFLE]: { id: 'shuffle', name: 'Shuffle.com', category: 'casino', detail: 'Shuffle.com Hot Wallet' },
    },
  }
  assert.equal(recipientOf(enrichedReport), REDOTPAY)
  assert.equal(reportRelationships(enrichedReport).length, 3)
  const highlights = reportEntityHighlights(enrichedReport)
  assert.equal(highlights.depositor?.entity.id, 'binance')
  assert.equal(highlights.recipient?.entity.id, 'redotpay')
  assert.deepEqual(highlights.interactions.map(({ entity, count }) => [entity.id, count]), [['shuffle', 2]])
  assert.deepEqual(highlights.all.map(({ entity }) => entity.id), ['binance', 'redotpay', 'shuffle'])

  // Relationship action formatting & disclosure codes.
  assert.equal(formatRelationshipAction(enrichedReport.relationships[0]), 'Sent 1.5 SOL')
  assert.equal(formatRelationshipAction(enrichedReport.relationships[2]), 'Submitted withdrawal')
  assert.equal(formatRelationshipAction({ type: 'fee_payer', direction: 'in' }), 'Paid transaction fee')
  for (const code of ['ENRICHMENT_PARTIAL', 'ENRICHMENT_TRUNCATED', 'RELATIONSHIP_NOT_OWNERSHIP']) {
    assert.ok(DISCLOSURES.has(code), `${code} must be a non-blocking disclosure`)
    assert.ok(REASON_TITLES[code], `${code} has a title`)
    assert.ok(LIMIT_TEXT[code], `${code} has explanation text`)
  }
})

test('parseAddress, parseTraceTarget, and walletVerdict handle Solana addresses, explorer links, and exposure summaries', () => {
  const WALLET = '67tKK4MR73bQozygqME6nq5vJvDjEFS6STVBLWJqf8g9'
  assert.equal(parseAddress(WALLET), WALLET)
  assert.equal(parseAddress(`https://solscan.io/account/${WALLET}?cluster=mainnet`), WALLET)
  assert.equal(parseAddress(`https://explorer.solana.com/address/${WALLET}`), WALLET)
  assert.equal(parseAddress(SIG), null)
  assert.equal(parseAddress('not-a-wallet'), null)

  assert.deepEqual(parseTraceTarget(SIG), { kind: 'tx', value: SIG })
  assert.deepEqual(parseTraceTarget(`https://solscan.io/tx/${SIG}`), { kind: 'tx', value: SIG })
  assert.deepEqual(parseTraceTarget(WALLET), { kind: 'wallet', value: WALLET })
  assert.deepEqual(parseTraceTarget(`https://solscan.io/account/${WALLET}`), { kind: 'wallet', value: WALLET })
  assert.equal(parseTraceTarget('garbage'), null)

  assert.deepEqual(walletVerdict({ summary: { total: 7, exposed: 7, probable: 0, unlinked: 0, pending: 0 } }), {
    tone: 'strongest', badge: 'Exposed', title: '7 exposed pool transfers',
  })
  assert.deepEqual(walletVerdict({ summary: { total: 5, exposed: 2, probable: 1, unlinked: 2, pending: 0 } }), {
    tone: 'strongest', badge: 'Exposed', title: '2 of 5 pool transfers exposed',
  })
  assert.deepEqual(walletVerdict({ summary: { total: 1, exposed: 1, probable: 0, unlinked: 0, pending: 0 } }), {
    tone: 'strongest', badge: 'Exposed', title: '1 exposed pool transfer',
  })
  assert.deepEqual(walletVerdict({ summary: { total: 3, exposed: 0, probable: 2, unlinked: 1, pending: 0 } }), {
    tone: 'probable', badge: 'Likely exposed', title: '2 of 3 transfers likely exposed',
  })
  assert.deepEqual(walletVerdict({ summary: { total: 3, exposed: 0, probable: 0, unlinked: 3, pending: 0 } }), {
    tone: 'hidden', badge: 'Unlinked', title: 'No exposed links across 3 pool transfers',
  })
  assert.deepEqual(walletVerdict({ summary: { total: 0, exposed: 0, probable: 0, unlinked: 0, pending: 0 } }), {
    tone: 'neutral', badge: 'No activity', title: 'No privacy pool activity found',
  })
})

test('uncorroborated legacy same_address links yield to a close same-amount sender or unlinked status', () => {
  const realSender = '9FYoqZrtEMKHtdTgW5swiwhLmUydd6fqgzMZkeAmWjW6'
  const recipient = '6dyGd4zexHKrBX5sCEHf2DxjjadtTTPHmWaXCLBLMFt7'
  const staleReport = {
    ...report({
      status: 'linked',
      tier: 'strong',
      rule: 'same_address',
      wallet: recipient,
      candidates: 39099,
      top: [
        { wallet: recipient, exact: false, match: false, pair: false, pinned: false, lastDeposit: { signature: 'old', slot: '440000000' } },
        { wallet: realSender, exact: false, match: true, pair: false, pinned: false, lastDeposit: { signature: DEP, slot: '452901513' } },
      ],
    }),
    related: [{ relation: 'same_amount_deposit', signature: DEP, slot: '452901513', wallet: realSender }],
  }
  const verdict = traceVerdict(staleReport)
  assert.equal(verdict.tone, 'strongest')
  assert.equal(verdict.candidate.wallet, realSender)
  assert.equal(verdict.candidate.signature, DEP)

  // With no close lead and >6 clued candidates, stale same_address becomes unlinked instead of blaming recipient.
  const unlinkedStale = {
    target: { protocol: 'privacycash', slot: '452901551' },
    observations: [],
    related: [],
    linkage: {
      status: 'linked',
      tier: 'strong',
      rule: 'same_address',
      wallet: recipient,
      candidates: 4905,
      top: [
        { wallet: recipient, exact: false, match: false, pair: false, pinned: false, lastDeposit: { signature: 'old', slot: '440000000' } },
        ...Array.from({ length: 7 }, (_, i) => ({ wallet: `w${i}`, exact: true, match: true, lastDeposit: { signature: `d${i}`, slot: '410000000' } })),
      ],
    },
  }
  const hiddenVerdict = traceVerdict(unlinkedStale)
  assert.equal(hiddenVerdict.tone, 'hidden')
  assert.equal(hiddenVerdict.badge, 'Unlinked')
})
