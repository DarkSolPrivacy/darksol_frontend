// Pure helpers for the trace page (src/traceability.jsx). The report itself is
// the backend's traceability/1 contract: GET /api/traceability/auto/:signature,
// which answers for the Privacy Cash, Cloak and Umbra v2 SOL, USDC and USDT pools alike.
import bs58 from 'bs58'

const BASE58_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
// What a copy from a chat or a PDF can carry unseen: soft hyphens, zero-width
// spaces and joiners, bidi marks, word joiners and the BOM.
const INVISIBLE = /[­​-‏‪-‮⁠-⁤﻿]/g
// Solana's target slot time. Every span on the page is counted in slots, so the
// same deposit reads the same everywhere.
const SECONDS_PER_SLOT = 0.4
// The crowding window of the observations: 150 slots, about a minute.
export const CLOSE_SLOTS = 150

/**
 * A pasted transaction hash, or an explorer link (Solscan, Solana Explorer, …)
 * to one, as a 64-byte base58 signature; null otherwise. It is the only thing
 * the page puts in an API path or a link.
 */
export function parseSignature(input) {
  const text = String(input ?? '').normalize('NFKC').replace(INVISIBLE, '').trim()
  const candidate = BASE58_SIGNATURE.test(text) ? text : /\/tx\/([1-9A-HJ-NP-Za-km-z]+)(?:[/?#]|$)/.exec(text)?.[1]
  if (!candidate || !BASE58_SIGNATURE.test(candidate)) return null
  try { return bs58.decode(candidate).length === 64 ? candidate : null } catch { return null }
}

/**
 * A pasted Solana wallet address, or an explorer link (Solscan /account/…,
 * Solana Explorer /address/…) to one, as a 32-byte base58 public key; null otherwise.
 */
export function parseAddress(input) {
  const text = String(input ?? '').normalize('NFKC').replace(INVISIBLE, '').trim()
  const candidate = BASE58_ADDRESS.test(text)
    ? text
    : /\/(?:account|address)\/([1-9A-HJ-NP-Za-km-z]+)(?:[/?#]|$)/.exec(text)?.[1]
  if (!candidate || !BASE58_ADDRESS.test(candidate)) return null
  try { return bs58.decode(candidate).length === 32 ? candidate : null } catch { return null }
}

/**
 * Parses any Trace search input (or /trace/:value URL segment) into either a
 * transaction hash (`{ kind: 'tx', value }`) or wallet address (`{ kind: 'wallet', value }`).
 */
export function parseTraceTarget(input) {
  const tx = parseSignature(input)
  if (tx) return { kind: 'tx', value: tx }
  const wallet = parseAddress(input)
  if (wallet) return { kind: 'wallet', value: wallet }
  return null
}

/**
 * High-level exposure verdict for a `wallet-trace/1` response.
 */
export function walletVerdict(report) {
  const s = report?.summary
  if (!s) return null
  if (s.exposed > 0) {
    const title = s.total === 1
      ? '1 exposed pool transfer'
      : s.exposed === s.total
        ? `${formatCount(s.exposed)} exposed pool transfers`
        : `${formatCount(s.exposed)} of ${formatCount(s.total)} pool transfers exposed`
    return { tone: 'strongest', badge: 'Exposed', title }
  }
  if (s.probable > 0) {
    const title = s.total === 1
      ? '1 probable pool link'
      : s.probable === s.total
        ? `${formatCount(s.probable)} probable pool links`
        : `${formatCount(s.probable)} of ${formatCount(s.total)} transfers likely exposed`
    return { tone: 'probable', badge: 'Likely exposed', title }
  }
  if (s.total > 0 && s.pending === s.total) {
    return {
      tone: 'pending',
      badge: 'Indexing',
      title: `${formatCount(s.total)} recent pool transfer${s.total === 1 ? '' : 's'} indexing`,
    }
  }
  if (s.total > 0) {
    return {
      tone: 'hidden',
      badge: 'Unlinked',
      title: `No exposed links across ${formatCount(s.total)} pool transfer${s.total === 1 ? '' : 's'}`,
    }
  }
  return {
    tone: 'neutral',
    badge: 'No activity',
    title: 'No privacy pool activity found',
  }
}

/** Event ids are program:tree:epoch:signature:outer[:inner]. */
export const signatureOfEvent = (eventId) => String(eventId ?? '').split(':')[3] || null

export const shortSignature = (signature) => signature ? `${signature.slice(0, 6)}…${signature.slice(-6)}` : ''

export const formatCount = (value) => value === null || value === undefined ? '–' : BigInt(value).toLocaleString('en-US')

/** A span in seconds as one rounded unit: "37 s", "12 min", "5 h", "423 days". */
export function formatSpan(seconds) {
  const s = seconds === null || seconds === undefined ? NaN : Number(seconds)
  if (!Number.isFinite(s) || s < 0) return '–'
  if (s < 90) return `${Math.round(s)} s`
  if (s < 90 * 60) return `${Math.round(s / 60)} min`
  if (s < 36 * 3600) return `${Math.round(s / 3600)} h`
  return `${Math.round(s / 86400).toLocaleString('en-US')} days`
}

export const slotsToSeconds = (slots) => Number(slots) * SECONDS_PER_SLOT

/** Seconds from slot `earlier` to slot `later` (decimal strings), or null. */
export const slotSpan = (later, earlier) => later == null || earlier == null ? null : slotsToSeconds(Number(later) - Number(earlier))

/** Observations by id, so the page can read the ones it explains by name. */
export const observationsById = (observations = []) => Object.fromEntries(observations.map((o) => [o.id, o]))

/** Signatures of the deposits either amount observation counted (the target, listed first, excluded), newest first. */
export function amountMatches(observations = []) {
  const byId = observationsById(observations)
  const matches = new Set()
  for (const id of ['deposits_net_equal_gross', 'deposits_gross_equal_net']) {
    for (const source of (byId[id]?.sources ?? []).slice(1)) matches.add(signatureOfEvent(source))
  }
  matches.delete(null)
  return matches
}

/**
 * Candidate leaves (newest first) as the transactions that created them, in the
 * same order. Consecutive pages can split one transaction's leaves; `previous`
 * groups are extended instead of repeated.
 */
export function groupCandidates(items = [], previous = []) {
  const groups = previous.map((group) => ({ ...group, leaves: [...group.leaves] }))
  for (const item of items) {
    const last = groups.at(-1)
    if (last?.signature === item.signature) last.leaves.push(item.leafIndex)
    else groups.push({ signature: item.signature, slot: item.slot, createdBy: item.createdBy, leaves: [item.leafIndex] })
  }
  return groups
}

const value = (observation) => observation?.value === null || observation?.value === undefined ? null : Number(observation.value)

/**
 * The newest deposit of exactly the withdrawn amount when it landed within about
 * a minute: the first thing an observer checks. `alone`: no other transfer in
 * that minute. `proofAfter`: the proof was built on the pool right after it.
 * `strong`: uniquely singled out within that minute (alone, proof built right
 * after, or the only same-amount deposit in that minute).
 */
export function amountLead(report) {
  const byId = observationsById(report?.observations)
  const slots = value(byId.nearest_amount_match_slots)
  if (slots === null || slots > CLOSE_SLOTS) return null
  const signature = signatureOfEvent(byId.nearest_amount_match_slots.sources?.[0])
  const alone = value(byId.crowding_deposits) === 1 && value(byId.crowding_withdrawals) === 0
  const proofAfter = byId.root_lag_leaves?.value === '0' && signatureOfEvent(byId.root_lag_slots?.sources?.[0]) === signature
  const targetSlot = report?.target?.slot
  const relatedMatches = [...sameAmountDeposits(report).values()]
  const closeMatches = targetSlot == null
    ? 0
    : relatedMatches.filter((row) => row.slot != null && Math.abs(Number(targetSlot) - Number(row.slot)) <= CLOSE_SLOTS).length
  const totalMatches = (value(byId.deposits_net_equal_gross) ?? 0) + (value(byId.deposits_gross_equal_net) ?? 0)
  const uniqueClose = closeMatches > 0 ? closeMatches === 1 : (alone || proofAfter || totalMatches === 1)
  return {
    signature,
    seconds: slotsToSeconds(slots),
    alone,
    proofAfter,
    strong: Boolean(signature && (alone || proofAfter || uniqueClose)),
  }
}

/**
 * The public clues as tiles, most telling first. `flag` marks a value that
 * makes the withdrawal easier to trace. Missing observations are left out.
 */
export function clueTiles(report) {
  const byId = observationsById(report?.observations)
  const net = value(byId.deposits_net_equal_gross)
  const gross = value(byId.deposits_gross_equal_net)
  const deposits = value(byId.crowding_deposits)
  const withdrawals = value(byId.crowding_withdrawals)
  const size = value(byId.same_size_transacts)
  // A deposit cannot match both ways: that would need a withdrawal without a fee.
  const matching = net === null && gross === null ? null : (net ?? 0) + (gross ?? 0)
  // Quiet and rare only give a withdrawal away when there is something to pair it with.
  return [
    matching !== null && { id: 'matching', label: 'Same-amount deposits', value: matching, flag: matching === 1,
      hint: 'Deposits in the last ~1,000 transfers whose amount fits this withdrawal exactly. One is a strong lead; many weaken it.' },
    deposits !== null && { id: 'deposits', label: 'Deposits in the minute before', value: deposits, flag: deposits === 1,
      hint: 'A single deposit right before a withdrawal makes it easy to guess which one it follows.' },
    withdrawals !== null && { id: 'withdrawals', label: 'Withdrawals in the minute before', value: withdrawals, flag: withdrawals === 0 && deposits > 0,
      hint: 'Other withdrawals at the same time blur which deposit belongs to which.' },
    size !== null && { id: 'size', label: 'Transfers of this size', value: size, flag: size <= 1 && matching > 0,
      hint: 'How common this exact amount is in the last ~1,000 transfers. A rare amount makes a match stronger.' },
  ].filter(Boolean)
}

export const STATUS = {
  incomplete: 'Evidence is still being collected, so the figures below are bounds.',
  not_indexed: 'No Privacy Cash, Cloak or Umbra v2 transaction with this hash is stored yet. A very recent one appears within minutes.',
  unsupported: 'This transaction cannot be traced.',
}

// Plain titles for the reason codes; the backend's own detail text follows each.
export const REASON_TITLES = {
  TARGET_NOT_WITHDRAWAL: 'This is a deposit. Only withdrawals can be traced.',
  TARGET_FAILED: 'This transaction failed on chain, so it moved no funds.',
  TARGET_NOT_PROTOCOL_INSTRUCTION: 'This transaction does not withdraw from a traced pool.',
  TREE_NOT_SUPPORTED: 'This pool is not traced. The Privacy Cash, Cloak and Umbra v2 SOL, USDC and USDT pools are.',
  LAYOUT_UNKNOWN: 'This transaction uses a program format the decoder does not know.',
  LAYOUT_EPOCH_MISMATCH: 'This transaction does not match the program version deployed at its slot.',
  ROOT_NOT_IN_WINDOW: 'The proof root of this withdrawal could not be matched to pool history.',
  REPLAY_MISMATCH: 'The replayed pool history disagrees with the chain.',
  LIVE_STATE_MISMATCH: 'The replayed pool history disagrees with the live pool account.',
  GENESIS_NOT_REACHED: 'The pool history is still being collected back to its start.',
  REPLAY_BEHIND_TARGET: 'The pool history is still being replayed up to this withdrawal.',
  LIVE_STATE_NOT_CHECKED: 'The replayed history has not been checked against the live pool yet.',
  HISTORY_GAP: 'Some pool history before this withdrawal is missing.',
  CANDIDATE_PROVENANCE_MISSING: 'Some candidate notes lack the transaction that created them.',
  SOURCE_QUARANTINED: 'A transaction in the pool history is held back for review.',
  TARGET_NOT_INDEXED: 'No stored evidence for this hash yet.',
  HIDDEN_VALUE: 'Note amounts are private.',
  DUMMY_INDISTINGUISHABLE: 'Empty notes look the same as funded ones.',
  NULLIFIER_UNMAPPED: 'Spent notes are not removed.',
  ANCESTRY_UNRESOLVED: 'Only the last hop is analysed.',
  SAME_SLOT_ORDER_UNKNOWN: 'The order within one slot is not known for every transaction.',
  ENRICHMENT_NOT_PERFORMED: 'Wallet relationships are not analysed.',
  ENRICHMENT_PARTIAL: 'Recipient history is partly fetched.',
  ENRICHMENT_TRUNCATED: 'Only the newest recipient transactions were scanned.',
  RELATIONSHIP_NOT_OWNERSHIP: 'Public interactions are not proof of ownership.',
  DEPLOYMENT_BEHAVIOUR_VERIFIED: 'Older program versions are verified by replay, not by a reproducible build.',
  'cloakc:DEPLOYMENT_BEHAVIOUR_VERIFIED': 'Program versions are verified by replay, not by a reproducible build.',
  'umbrav2:DEPLOYMENT_BEHAVIOUR_VERIFIED': 'Program versions are verified by replay, not by a reproducible build.',
  PROGRAM_SOURCE_UNAVAILABLE: 'The program’s source code is not published.',
  SHIELDED_TRANSFERS: 'Money can move between users inside the pool.',
}

// What each limit means for the reader; the backend's detail is written for operators.
export const LIMIT_TEXT = {
  HIDDEN_VALUE: 'The amount inside each note is hidden by the zero-knowledge proof, so notes cannot be filtered by size.',
  DUMMY_INDISTINGUISHABLE: 'Change and zero-value notes count as possible sources too, so the total counts notes, not deposits or people.',
  NULLIFIER_UNMAPPED: 'A note that was already spent cannot be identified, so it stays among the possible sources.',
  ANCESTRY_UNRESOLVED: 'A possible source may itself be change from an earlier private transfer. Where that money first came from is not followed.',
  SAME_SLOT_ORDER_UNKNOWN: 'For some transactions in the same slot as the withdrawal, which came first is not known; they are left out.',
  ENRICHMENT_NOT_PERFORMED: 'Apart from the recipient being the depositor itself, the recipient’s other transactions (who funded it, where it sends) are not checked yet.',
  ENRICHMENT_PARTIAL: 'Some transactions in the recipient’s 30-day window were unavailable from the provider or are still being collected.',
  ENRICHMENT_TRUNCATED: 'The recipient had more than 200 transactions in the 30 days before this withdrawal; only the newest 200 were scanned. The candidate count does not depend on this scan.',
  RELATIONSHIP_NOT_OWNERSHIP: 'One-hop interactions show public transfers and signers before this withdrawal, never ownership. Exchanges, casinos, cards, relayers and routers are shared by many unrelated users.',
  DEPLOYMENT_BEHAVIOUR_VERIFIED: 'The current program matches its published source. Earlier versions are checked by replaying every transaction they made, not by rebuilding them.',
  'cloakc:DEPLOYMENT_BEHAVIOUR_VERIFIED': 'No Cloak program version has a reproducible build. Each is checked by replaying every transaction it made.',
  PROGRAM_SOURCE_UNAVAILABLE: 'Cloak publishes neither its program nor its circuit. What its instructions do is read from the chain, and the order of its notes is checked by replaying the whole pool against the live account.',
  SHIELDED_TRANSFERS: 'Cloak has private transfers, so a note can hold money its owner never deposited. A wallet’s balance on this page is what it deposited, not what it holds.',
  'umbrav2:DEPLOYMENT_BEHAVIOUR_VERIFIED': 'No Umbra v2 program version has a reproducible build. Each is checked by replaying every transaction since the pool’s creation.',
  'umbrav2:PROGRAM_SOURCE_UNAVAILABLE': 'Umbra publishes neither its program nor its circuit. A 2 of 5 multisig has upgraded the program since October 15, 2026; a single key did before. What its instructions do is read from the chain and Umbra’s SDK, and the whole pool is replayed against the live account.',
  'umbrav2:SHIELDED_TRANSFERS': 'Umbra v2 has private transfers, so a note can hold money its owner never deposited. One pool holds every token, so the possible sources include notes of other tokens; wallet links only compare deposits of the same token.',
}

// Codes that never block a report: the limits every report states.
export const DISCLOSURES = new Set(['HIDDEN_VALUE', 'DUMMY_INDISTINGUISHABLE', 'NULLIFIER_UNMAPPED', 'ANCESTRY_UNRESOLVED',
  'SAME_SLOT_ORDER_UNKNOWN', 'ENRICHMENT_NOT_PERFORMED', 'ENRICHMENT_PARTIAL', 'ENRICHMENT_TRUNCATED',
  'RELATIONSHIP_NOT_OWNERSHIP', 'DEPLOYMENT_BEHAVIOUR_VERIFIED', 'PROGRAM_SOURCE_UNAVAILABLE', 'SHIELDED_TRANSFERS'])

/** A reason's title or explanation, the pool's own wording first. */
export const reasonText = (table, protocol, code) => table[`${protocol}:${code}`] ?? table[code]

export const CREATED_BY = { deposit: 'Deposit', withdraw: 'Withdrawal change', transfer: 'Transfer', swap: 'Swap change', refund: 'Swap refund' }

const POOLS = { privacycash: 'Privacy Cash', cloakc: 'Cloak', umbrav2: 'Umbra v2' }

/**
 * "Cloak USDC pool", from the report's protocol and asset, or null for a report
 * on no pool. Umbra v2's one pool holds every token: a private transfer names
 * none, so it is "Umbra v2 pool".
 */
export function poolName(report) {
  const protocol = POOLS[report?.target?.protocol]
  const symbol = report?.deployment?.asset?.symbol
  return protocol ? `${protocol} ${symbol ? `${symbol} ` : ''}pool` : null
}

/**
 * Base units (a decimal string) in the pool's asset: SOL has 9 decimals and
 * shows at most 4; USDC and USDT have 6 and show cents. A report without an
 * asset is SOL. An Umbra v2 token outside those three has no known decimals,
 * so it shows raw units and its mint. "0.3502 SOL", "12.34 USDC",
 * "1,500,000 units of 2b1k…uGXo".
 */
export function formatAmount(units, asset = null) {
  if (units === null || units === undefined) return '–'
  if (asset && asset.decimals == null) return `${formatCount(units)} units${asset.mint ? ` of ${asset.mint.slice(0, 4)}…${asset.mint.slice(-4)}` : ''}`
  const decimals = asset?.decimals ?? 9
  return `${(Number(units) / 10 ** decimals).toLocaleString('en-US', { maximumFractionDigits: decimals === 9 ? 4 : 2 })} ${asset?.symbol ?? 'SOL'}`
}

// The linker's rules (backend docs/FORENSIC_LINKER.md) as an observer would say them.
export const LINK_RULES = {
  self_relay: 'The withdrawal was signed by the depositor’s own wallet.',
  same_address: 'The money went back to the wallet that deposited it.',
  only_feasible: 'Only one wallet had enough left in the pool to pay for it.',
  exact_balance: 'It took exactly what this wallet had left in the pool.',
  exact_deposit: 'It took exactly what this wallet deposited, and no other deposit has that amount.',
  pair_sum: 'With an earlier withdrawal it emptied this wallet exactly.',
  root_pinned: 'Its proof was made right after this wallet deposited exactly this amount.',
}

// The linker's fields (backend docs/FORENSIC_LINKER.md) that single a wallet out, in a few words.
const CLUES = [['exact', 'Exact balance'], ['match', 'Same-amount deposit'], ['pair', 'Completes a pair'], ['pinned', 'Deposit before proof']]

/** What singles a ranked wallet out, in a few words each; empty when it only had enough in the pool. */
export const candidateClues = (entry) => CLUES.filter(([field]) => entry[field]).map(([, clue]) => clue)

// More wallets with a clue than this, and the clue no longer narrows anything
// down: only the ones timing backs (the lead, a likely link) stay probable.
export const PROBABLE_MAX = 6
// Possible candidates listed at most.
export const POSSIBLE_MAX = 30

/** True when a legacy linker/1 `same_address` link has no amount or root corroboration. */
function isUncorroboratedSameAddress(linkage) {
  if (linkage?.status !== 'linked' || linkage.rule !== 'same_address' || !linkage.wallet) return false
  const entry = (linkage.top ?? []).find((item) => item?.wallet === linkage.wallet)
  return Boolean(entry && !candidateClues(entry).length)
}

/**
 * The wallets that could have paid for a withdrawal, in three tiers, best first,
 * one row per wallet (or per deposit whose wallet is unknown):
 * - strongest: the one wallet a strong linker rule names;
 * - probable: wallets with a clue that fits (a same-amount deposit, an exact
 *   balance, a pair, a deposit right before the proof, a likely link);
 * - possible: the rest that could have paid, at most POSSIBLE_MAX, with
 *   `unlisted` counting the ones left out.
 * `rule` is the linker's rule for the wallet it names, `seconds` how long
 * before the withdrawal the deposit landed where known, and `lead` marks the
 * same-amount deposit about a minute before.
 */
export function candidateTiers(report) {
  const linkage = report?.linkage ?? null
  const lead = amountLead(report)
  const target = report?.target?.slot ?? null
  const staleSame = isUncorroboratedSameAddress(linkage)
  const named = linkage?.status === 'linked' && !staleSame ? linkage.wallet : null
  const strong = named && linkage.tier === 'strong' ? named : null
  const slots = new Map((report?.candidates?.items ?? []).map((item) => [item.signature, item.slot]))
  const matched = sameAmountDeposits(report)
  // A deposit's wallet, where the report names it, so a deposit and its wallet share a row.
  const owners = new Map([...matched].map(([signature, row]) => [signature, row.wallet]))
  for (const entry of linkage?.top ?? []) if (entry.lastDeposit?.signature) owners.set(entry.lastDeposit.signature, entry.wallet)
  const rows = new Map()
  const add = (row, order) => {
    const key = row.wallet ?? row.signature
    const known = rows.get(key)
    if (!known) return rows.set(key, { ...row, order })
    for (const clue of row.clues) if (!known.clues.includes(clue)) known.clues.push(clue)
    known.order = Math.min(known.order, order)
    known.signature ??= row.signature
    known.seconds ??= row.seconds
    known.rule ??= row.rule
    known.lead ||= row.lead
  }
  ;(linkage?.top ?? []).forEach((entry, index) => {
    const own = entry.wallet === named
    add({ wallet: entry.wallet, signature: entry.lastDeposit?.signature ?? null, seconds: slotSpan(target, entry.lastDeposit?.slot),
      clues: candidateClues(entry), rule: own ? linkage.rule : null, lead: false }, own ? 0 : 3000 + index)
  })
  ;[...amountMatches(report?.observations)].forEach((signature, index) => {
    const closest = signature === lead?.signature
    add({ wallet: owners.get(signature) ?? null, signature, clues: ['Same-amount deposit'], rule: null, lead: closest,
      seconds: closest ? lead.seconds : slotSpan(target, matched.get(signature)?.slot ?? slots.get(signature)) }, closest ? 1 : 2000 + index)
  })
  // An older backend may name a wallet without listing it.
  if (named && !rows.has(named)) add({ wallet: named, signature: null, seconds: null, clues: [], rule: linkage.rule, lead: false }, 0)
  const all = [...rows.values()].sort((a, b) => a.order - b.order).map(({ order, ...row }) => row)
  const strongest = strong
    ? all.filter((row) => row.wallet === strong)
    : lead?.strong
      ? all.filter((row) => row.lead)
      : []
  const rest = all.filter((row) => !strongest.includes(row))
  const clued = rest.filter((row) => row.clues.length || row.rule)
  const probable = clued.length <= PROBABLE_MAX ? clued : clued.filter((row) => row.lead || row.rule)
  const others = rest.filter((row) => !probable.includes(row))
  return { strongest, probable, possible: others.slice(0, POSSIBLE_MAX), unlisted: Math.max(0, others.length - POSSIBLE_MAX) }
}

/**
 * What an observer concludes about a withdrawal, or null for a deposit or a
 * report with nothing to conclude. Strongest covers both strong linker rules
 * and a unique same-amount deposit landing seconds before the withdrawal.
 */
export function traceVerdict(report, now = Date.now() / 1000) {
  const linkage = report?.linkage ?? null
  if (linkage?.status === 'deposit') return null
  const staleSame = isUncorroboratedSameAddress(linkage)
  const lead = amountLead(report)
  const { strongest, probable } = candidateTiers(report)
  if (strongest.length) {
    const hit = strongest[0]
    const rule = hit.rule ?? (linkage?.status === 'linked' && !staleSame && linkage.tier === 'strong' ? linkage.rule : null)
    const span = hit.lead ? lead?.seconds : hit.seconds
    const text = rule
      ? (LINK_RULES[rule] ?? 'A rule names this one wallet.')
      : `Same-amount deposit landed ${formatSpan(span)} earlier${lead?.alone ? ' with no other activity that minute' : ''}.`
    return { tone: 'strongest', badge: 'Exposed', title: '1 strong candidate', text, candidate: hit }
  }
  if (probable.length) {
    const leadRow = probable.find((row) => row.lead)
    const likely = probable.find((row) => row.rule)
    return {
      tone: 'probable',
      badge: 'Likely exposed',
      title: probable.length === 1 ? '1 probable candidate' : `${probable.length} probable candidates`,
      text: leadRow ? `A deposit of the same amount landed ${formatSpan(leadRow.seconds)} before it.`
        : likely ? (LINK_RULES[likely.rule] ?? 'A rule points to one wallet.')
        : 'Multiple wallets share clues that fit this withdrawal.',
      candidate: leadRow ?? likely ?? probable[0],
    }
  }
  if (linkage?.status === 'ranked' || staleSame) {
    return {
      tone: 'hidden',
      badge: 'Unlinked',
      title: `Hidden among ${formatCount(linkage.candidates)} wallets`,
      text: 'No public clue points to a single wallet.',
      candidate: null,
    }
  }
  if (linkage?.status === 'unexplained') {
    return {
      tone: 'hidden',
      badge: 'Unlinked',
      title: 'Unlinked to any single depositor',
      text: 'No single depositor balance accounts for this withdrawal.',
      candidate: null,
    }
  }
  const behind = historyBehind(report, now)
  if (behind) {
    return behind.fresh
      ? { tone: 'pending', badge: 'Indexing', title: 'Still indexing', text: `Landed ${formatSpan(behind.age)} ago. Pool history is catching up — check back in a few minutes.`, candidate: null }
      : { tone: 'pending', badge: 'Pending', title: 'Not traced yet', text: `Pool history stops about ${formatCount(behind.transactions)} transaction${behind.transactions === 1 ? '' : 's'} before this withdrawal.`, candidate: null }
  }
  if (linkage?.status === 'not_computed') {
    return { tone: 'pending', badge: 'Indexing', title: 'Processing candidates', text: 'Candidates appear after the next indexing cycle.', candidate: null }
  }
  return null
}

// A withdrawal this recent is still inside the normal indexing delay.
const FRESH_SECONDS = 15 * 60
// Reasons that only say the pool history has not reached the target yet; the
// verdict says it once instead.
export const BEHIND_REASONS = new Set(['REPLAY_BEHIND_TARGET', 'HISTORY_GAP', 'CANDIDATE_PROVENANCE_MISSING'])

/**
 * How far the stored pool history falls short of a target, or null when it
 * reaches it. `transactions` counts two leaves per transaction; `fresh` is a
 * target that landed within the normal indexing delay (`age` in seconds).
 */
export function historyBehind(report, now = Date.now() / 1000) {
  const required = report?.coverage?.eventHistory?.requiredLeaves
  if (report?.status !== 'incomplete' || required == null) return null
  const reached = [report.coverage.eventHistory.contiguousLeaves, report.coverage.rootReconstruction?.replayedLeaves]
    .filter((value) => value != null).map(BigInt)
  const missing = BigInt(required) - reached.reduce((low, value) => value < low ? value : low, BigInt(required))
  if (missing <= 0n) return null
  const age = report.target?.blockTime == null ? null : Math.max(0, now - Number(report.target.blockTime))
  return { transactions: Number((missing + 1n) / 2n), age, fresh: age !== null && age < FRESH_SECONDS }
}

/** The report's same-amount deposits (`related`) by signature: their slot and depositor wallet. */
export const sameAmountDeposits = (report) => new Map((report?.related ?? [])
  .filter((row) => row.relation === 'same_amount_deposit').map((row) => [row.signature, row]))

/** The wallet that made a deposit, when the report names it. */
export const depositorOf = (report, signature) => sameAmountDeposits(report).get(signature)?.wallet
  ?? report?.linkage?.top?.find((entry) => entry.lastDeposit?.signature === signature)?.wallet ?? null

/**
 * Verified entity attribution `{ id, name, category, detail }` for `address`
 * from `report.entities`, or null when missing or unlabeled.
 */
export function entityOf(report, address) {
  const entities = report?.entities
  if (!entities || typeof entities !== 'object' || typeof address !== 'string' || !address) return null
  return Object.hasOwn(entities, address) && entities[address] ? entities[address] : null
}

/** One-hop public relationships attached to a report (canonical top-level `relationships`, or fallback `addressEnrichment.relationships`). */
export function reportRelationships(report) {
  if (Array.isArray(report?.relationships)) return report.relationships
  if (Array.isArray(report?.addressEnrichment?.relationships)) return report.addressEnrichment.relationships
  return []
}

/** The withdrawal or swap recipient address when present on the report, or null. */
export function recipientOf(report) {
  if (report?.target?.direction === 'deposit') return null
  return report?.target?.recipient
    ?? report?.related?.find((row) => row.relation === 'swap_state' && row.recipient)?.recipient
    ?? report?.coverage?.addressEnrichment?.subject?.address
    ?? null
}

/**
 * Attributed verified entities surfaced for Meta / Verdict:
 * - `depositor`: matched entity on the linked or lead depositor (or deposit wallet)
 * - `recipient`: matched entity on the withdrawal/swap recipient
 * - `interactions`: deduplicated matched entities from 1-hop recipient relationships
 * - `all`: unique entities across all roles, ordered by prominence
 */
export function reportEntityHighlights(report) {
  const linkage = report?.linkage ?? null
  const isDeposit = linkage?.status === 'deposit' || report?.target?.direction === 'deposit'
  const lead = isDeposit ? null : amountLead(report)
  const staleSame = isUncorroboratedSameAddress(linkage)
  const depositorAddr = isDeposit
    ? (linkage?.wallet ?? report?.target?.signer ?? null)
    : ((!staleSame ? linkage?.wallet : null) ?? (lead ? depositorOf(report, lead.signature) : null))
  const depositorEntity = entityOf(report, depositorAddr)
  const depositor = depositorEntity ? { address: depositorAddr, entity: depositorEntity } : null

  const recipientAddr = recipientOf(report)
  const recipientEntity = entityOf(report, recipientAddr)
  const recipient = recipientEntity ? { address: recipientAddr, entity: recipientEntity } : null

  const byId = new Map()
  for (const rel of reportRelationships(report)) {
    const address = rel?.counterparty?.address
    const entity = entityOf(report, address)
    if (!entity) continue
    const key = entity.id || address
    const existing = byId.get(key)
    if (existing) existing.count++
    else byId.set(key, { address, entity, count: 1 })
  }
  const interactions = [...byId.values()]

  const seen = new Set()
  const all = []
  for (const item of [depositor, recipient, ...interactions]) {
    if (!item) continue
    const key = item.entity.id || item.address
    if (seen.has(key)) continue
    seen.add(key)
    all.push(item)
  }
  return { depositor, recipient, interactions, all }
}

const KNOWN_ASSETS = Object.freeze({
  SOL: { symbol: 'SOL', decimals: 9 },
  USDC: { symbol: 'USDC', decimals: 6 },
  USDT: { symbol: 'USDT', decimals: 6 },
  So11111111111111111111111111111111111111112: { symbol: 'SOL', decimals: 9 },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: 'USDC', decimals: 6 },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: 'USDT', decimals: 6 },
})

const TRAIL_VIA_VERBS = Object.freeze({
  exchange: 'Exchange transfer',
  casino: 'Casino transfer',
  card: 'Card transfer',
  instant_swap: 'Instant swap',
  bridge: 'Bridge transfer',
  terminal: 'Terminal trade',
  perps: 'Perps trade',
  dex: 'DEX swap',
  privacy_pool: 'Pool transfer',
})

/** Elapsed seconds between a trail event and its deposit/withdrawal anchor. */
export function trailEventSpan(event, anchorSlot, anchorBlockTime = null) {
  if (!event) return null
  if (event.blockTime != null && anchorBlockTime != null) {
    return Math.abs(Number(event.blockTime) - Number(anchorBlockTime))
  }
  if (event.slot != null && anchorSlot != null) {
    return Math.abs(slotSpan(event.slot, anchorSlot))
  }
  return null
}

/** Concise label for a trail event's action in the Wallet trail table (includes exact amount when known). */
export function formatTrailAction(event) {
  if (!event || typeof event !== 'object') return ''
  const asset = event.asset ? KNOWN_ASSETS[event.asset] ?? null : null
  const moved = event.amount != null && asset ? formatAmount(event.amount, asset) : null
  if (event.direction === 'in') return moved ? `Received ${moved}` : 'Funded wallet'
  if (event.direction === 'out') return moved ? `Sent ${moved}` : 'Sent funds'
  return TRAIL_VIA_VERBS[event.entity?.category] ?? 'Public tx'
}

/**
 * Amount-free role label for the Hero flow wing cards, so earlier/later
 * wallet transactions show which protocols/services the wallets use without
 * creating confusing arithmetic against the pool hop amount.
 */
export function formatTrailWingLabel(event, side = 'before') {
  if (!event || typeof event !== 'object') return ''
  const cat = event.entity?.category
  if (event.direction === 'in') {
    if (side === 'after') {
      if (cat === 'exchange') return 'Exchange activity'
      if (cat === 'casino') return 'Casino activity'
      if (cat === 'bridge') return 'Bridge activity'
      return TRAIL_VIA_VERBS[cat] ?? 'Wallet activity'
    }
    if (cat === 'exchange') return 'Exchange funding'
    if (cat === 'casino') return 'Casino payout'
    if (cat === 'bridge') return 'Bridge inflow'
    return 'Funded wallet'
  }
  if (event.direction === 'out') {
    if (cat === 'exchange') return side === 'before' ? 'Used exchange' : 'Sent to exchange'
    if (cat === 'casino') return side === 'before' ? 'Used casino' : 'Sent to casino'
    if (cat === 'card') return 'Card top-up'
    if (cat === 'bridge') return 'Bridge transfer'
    return 'Sent funds'
  }
  return TRAIL_VIA_VERBS[cat] ?? 'Public activity'
}

/** Short relative timing string for a trail event ("51 s before", "29 s after"). */
export function formatTrailTiming(seconds, timing) {
  if (seconds == null) return ''
  const span = formatSpan(seconds)
  if (span === '–') return ''
  return timing === 'after_withdrawal' ? `${span} after` : `${span} before`
}

/** Compact one-line summary for the collapsed Pool activity dropdown header. */
export function activitySummary(report, groupCount = 0) {
  const byId = observationsById(report?.observations)
  const deps = value(byId.crowding_deposits)
  const wds = value(byId.crowding_withdrawals)
  if (deps !== null && wds !== null) {
    return `${formatCount(deps)} deposit${deps === 1 ? '' : 's'} · ${formatCount(wds)} withdrawal${wds === 1 ? '' : 's'} in 1 min`
  }
  return groupCount ? `${formatCount(groupCount)} recent tx${groupCount === 1 ? '' : 's'}` : ''
}

export const COUNTERPARTY_CLASS_LABELS = Object.freeze({
  relayer: 'Relayer',
  protocol_account: 'Protocol account',
  program: 'Program',
  known_service: 'Shared service',
  pda: 'PDA',
  token_account_owner_unknown: 'Token account',
  unclassified: 'Unclassified address',
})

/** Plain description of one 1-hop relationship interaction (type, direction, and amount when known). */
export function formatRelationshipAction(rel) {
  if (!rel || typeof rel !== 'object') return ''
  const dir = rel.direction === 'in' ? 'from' : rel.direction === 'out' ? 'to' : null
  const knownAsset = rel.asset ? KNOWN_ASSETS[rel.asset] ?? { symbol: null, mint: rel.asset, decimals: null } : null
  const moved = rel.amount != null ? formatAmount(rel.amount, knownAsset) : null
  if (rel.type === 'withdrawal_signer') return 'Submitted withdrawal'
  if (rel.type === 'sol_transfer') return moved ? `${rel.direction === 'in' ? 'Received' : 'Sent'} ${moved}` : `SOL transfer${dir ? ` ${dir}` : ''}`
  if (rel.type === 'account_funding') return moved ? `${rel.direction === 'in' ? 'Funded by' : 'Funded'} (${moved})` : 'Account funding'
  if (rel.type === 'token_transfer') return moved ? `${rel.direction === 'in' ? 'Received' : 'Sent'} ${moved}` : `Token transfer${dir ? ` ${dir}` : ''}`
  if (rel.type === 'fee_payer') return rel.direction === 'in' ? 'Paid transaction fee' : 'Recipient paid fee'
  if (rel.type === 'co_signer') return 'Co-signed transaction'
  return rel.type ?? 'Interaction'
}

/** The examples' amount, in the form a chip shows: "1.1284 SOL". */
export const exampleAmount = (example) => formatAmount(example.gross, example.asset)

/** Seconds from an example's deposit to its withdrawal. */
export const exampleLag = (example) => example.depositSlots != null ? slotsToSeconds(example.depositSlots) : slotSpan(example.slot, example.deposit?.slot)

// Recent Privacy Cash withdrawals of an off-grid amount that one deposit of
// exactly that amount paid for seconds before (GET /api/traceability/examples
// picks fresher ones the same way). Shown while that endpoint is unreachable.
export const FALLBACK_EXAMPLES = [
  ['5Nahu8FFrbdiwJVMc92PD7UZFMSaraFNFdToJXpEL9DusrvCBjLH1k71VAjgJGdLYsRSj9BVuAruMyUUrLQn7dMK', '1128403100', 36],
  ['2SXxty6QYwQwb5PKgK7vdzcKEeV9LF49m9TDV8edghvBahuT9XrWb7zKKPKiy4SpwdBY59des5p1HKRdZRsVFkNE', '1806570700', 53],
  ['3BovQpp5pK9oDzhGKZnwdjMxyKgyCdHmG2WyWWH5PNCEuMyGw84tCqE4wY3cm8Yq1NRyeTtrd85fjpvTB6cTjnsD', '1779224700', 32],
  ['3pfRj1agNvfCWdGLc3D2LQrEqkECLvTMEZQqKfRfCzPTzFq8xE8fC2y2s6mSoM8URVHxQ3vysst4etR5ofmWJ3Ui', '19863201100', 30],
  ['53M9NeE1aEhvDxXuenuuxXPWGJXMKBTrsYaXvLHutbVMmofJosyaCB4erAePFWZa7NnQJTX5q5Mmbkiu2YHiCJ5z', '6976116000', 41],
  ['dzi2FeMKky1LwoENeXTRBWJDKon7NeE9ZC5H2Bwxm1mZnoV7hNF93obbRWTyGth5byBAvBxFxFb267n37Rm6sTT', '11865907300', 56],
  ['61aTD114fPc9fTPJeCaMjK1oQfdBx4Mzt7hCuCjnohC7oTaEvDNVWncbxsVsDFbuJnYz3WW8HVRQ6oXJe188D6md', '28082317700', 77],
  ['5ftZKakYLv2sJUkz8QgtF5mfyGRHaoN1uNyjjhVPcQxCazyp6g9CK7P13q1TRThC1r8knnukSEqoXa1P9Vda212J', '8743880500', 126],
].map(([signature, gross, slots]) => ({ protocol: 'privacycash', signature, asset: { symbol: 'SOL', decimals: 9 }, gross, depositSlots: slots }))

/**
 * Up to `count` examples from an examples response, or from the fallback when
 * it has none, in a random order so each visit suggests different ones. Only
 * entries with a valid signature are kept.
 */
export function pickExamples(examples, count = 3, random = Math.random) {
  const valid = (examples ?? []).filter((example) => parseSignature(example?.signature) === example.signature && example.gross != null)
  const pool = (valid.length ? valid : FALLBACK_EXAMPLES).map((example) => [random(), example])
  return pool.sort((a, b) => a[0] - b[0]).slice(0, count).map(([, example]) => example)
}
