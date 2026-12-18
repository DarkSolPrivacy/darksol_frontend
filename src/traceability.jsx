import React, { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, LoaderCircle, Wallet } from 'lucide-react'
import { LOGOS } from '../protocols/registry.js'
import { entityBadgeInfo } from './entity-logos.js'
import {
  BEHIND_REASONS, COUNTERPARTY_CLASS_LABELS, DISCLOSURES, REASON_TITLES, STATUS,
  amountLead, candidateTiers, depositorOf, entityOf,
  formatAmount, formatCount, formatRelationshipAction, formatSpan, formatTrailAction, formatTrailTiming, formatTrailWingLabel,
  historyBehind, parseAddress, parseTraceTarget, poolName,
  recipientOf, reportEntityHighlights, reportRelationships, shortSignature, slotSpan, slotsToSeconds, traceVerdict, trailEventSpan,
  walletVerdict,
} from './traceability.js'

const PAGE = 40
const ROWS = 6

const solscan = (signature) => `https://solscan.io/tx/${signature}`
const solscanAccount = (address) => `https://solscan.io/account/${address}`
const POOL_SHORT = { privacycash: 'Privacy Cash', cloakc: 'Cloak', umbrav2: 'Umbra v2' }

function EntityLogo({ info, size = 'sm' }) {
  if (!info) return null
  const cls = size === 'lg' ? 'entityLogo lg' : 'entityLogo'
  return info.src
    ? <img className={cls} src={info.src} alt="" aria-hidden="true" />
    : <span className={`${cls} fallback`} aria-hidden="true">{info.initial}</span>
}

function EntityBadge({ entity }) {
  const info = entityBadgeInfo(entity)
  if (!info) return null
  return <span className="entityBadge" style={info.color ? { '--entity-color': info.color } : undefined} title={info.title}>
    <EntityLogo info={info} />
    <span>{info.name}</span>
  </span>
}

function Address({ address, entity = null }) {
  const info = entityBadgeInfo(entity)
  const link = <a href={solscanAccount(address)} target="_blank" rel="noreferrer" title={info ? `${info.title} (${address})` : address}>
    <code>{shortSignature(address)}</code><ArrowUpRight />
  </a>
  if (!info) return link
  return <span className="traceAddress"><EntityBadge entity={entity} />{link}</span>
}

function Transaction({ signature }) {
  return <a href={solscan(signature)} target="_blank" rel="noreferrer" title={signature}><code>{shortSignature(signature)}</code><ArrowUpRight /></a>
}

async function fetchReport(signature, cursor = null) {
  const query = new URLSearchParams({ limit: String(PAGE), ...(cursor && { cursor }) })
  const response = await fetch(`/api/traceability/auto/${encodeURIComponent(signature)}?${query}`, { cache: 'no-store' })
  const body = await response.json().catch(() => null)
  if (response.status === 409) throw new Error('This transaction holds several pool instructions; tracing one of them is not supported here yet.')
  if (!response.ok || !body) throw new Error(body?.detail || body?.error || `The trace service answered ${response.status}.`)
  return body
}

async function fetchTrail(signature, signal) {
  const response = await fetch(`/api/traceability/trail/${encodeURIComponent(signature)}`, { cache: 'no-store', signal })
  if (!response.ok) return null
  const body = await response.json().catch(() => null)
  return body?.status === 'ok' ? body : null
}

async function fetchWalletTrace(address) {
  const response = await fetch(`/api/traceability/wallet/${encodeURIComponent(address)}`, { cache: 'no-store' })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) throw new Error(body?.detail || body?.error || `The trace service answered ${response.status}.`)
  return body
}

function PoolLogo({ protocol, name, className = 'traceLogo' }) {
  const logo = LOGOS[protocol]
  return logo ? <img className={className} src={logo.src} alt={name ?? ''} title={name ?? undefined} /> : null
}

// Reusable collapsible drawer matching DarkSol's obsidian panel styling.
function Accordion({ title, summary = null, defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen)
  return <section className={`panel traceAccordion${open ? ' open' : ''}`}>
    <button className="traceAccordionHead" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <span className="traceAccordionTitle">{title}</span>
      {summary && <span className="traceAccordionSummary">{summary}</span>}
      <ChevronDown className="traceAccordionChevron" aria-hidden="true" />
    </button>
    <div className="traceAccordionWrap" inert={!open || undefined}>
      <div className="traceAccordionInner">
        <div className="traceAccordionBody">{children}</div>
      </div>
    </div>
  </section>
}

// Show external services/protocols the depositor and recipient use, skipping only redundant same-pool self-loops.
function wingHighlights(side, data, protocol) {
  if (!data) return []
  return (data.highlights ?? []).filter((item) => {
    if (!item?.entity) return false
    if (item.entity.category === 'privacy_pool' && item.entity.id === protocol) return false
    return true
  })
}

function resolveWingData(side, data, protocol, anchorBlockTime) {
  const highlights = wingHighlights(side, data, protocol)
  const direct = data?.directEntity && !(data.directEntity.category === 'privacy_pool' && data.directEntity.id === protocol)
    ? data.directEntity
    : null
  if (!highlights.length && !direct) return null

  const primary = highlights[0] ?? null
  const primaryEntity = primary?.entity ?? direct
  const info = entityBadgeInfo(primaryEntity)
  if (!info) return null

  const timing = data?.timing ?? (side === 'before' ? 'before_deposit' : 'after_withdrawal')
  const seconds = primary ? trailEventSpan(primary, data?.anchorSlot, anchorBlockTime) : null
  const timeText = formatTrailTiming(seconds, timing)
  const actionText = primary ? formatTrailWingLabel(primary, side) : (info.categoryLabel ?? 'Known service')
  const extras = highlights.slice(1, 3)
  return { primary, info, timeText, actionText, extras }
}

function resolveFlowContext(report, verdict, lead) {
  const linkage = report.linkage ?? null
  const asset = report.deployment?.asset ?? null
  const amounts = report.target.amounts ?? null
  const candidate = verdict?.candidate ?? null
  const tone = verdict?.tone ?? 'pending'
  const exposed = tone === 'strongest' || tone === 'probable'

  const depositSig = candidate?.signature ?? lead?.signature ?? null
  const depositorWallet = candidate?.wallet ?? (depositSig ? depositorOf(report, depositSig) : null)
  const depositorEntity = entityOf(report, depositorWallet)
  const recipientWallet = recipientOf(report)
  const recipientEntity = entityOf(report, recipientWallet)

  // Match deposit blockTime when available for accurate before-deposit trail timestamps.
  const matchedDeposit = depositSig
    ? (report.related ?? []).find((row) => row.relation === 'same_amount_deposit' && row.signature === depositSig)
      ?? linkage?.top?.find((entry) => entry.lastDeposit?.signature === depositSig)?.lastDeposit
    : null
  const depositBlockTime = matchedDeposit?.blockTime ?? null
  const withdrawalBlockTime = report.target.blockTime ?? linkage?.blockTime ?? null

  const lagSeconds = candidate?.lead ? lead?.seconds : (candidate?.seconds ?? lead?.seconds ?? null)
  const showLag = exposed && lagSeconds != null
  const fastLag = showLag && lagSeconds <= 120
  const protocol = report.target.protocol

  return {
    linkage, asset, amounts, candidate, tone, exposed,
    depositSig, depositorWallet, depositorEntity, recipientWallet, recipientEntity,
    depositBlockTime, withdrawalBlockTime, lagSeconds, showLag, fastLag, protocol,
  }
}

// Branded CEX / Casino / Card / Bridge / DEX wing node in the visual money flow.
function TrailWing({ side, data, protocol, anchorBlockTime }) {
  const wing = resolveWingData(side, data, protocol, anchorBlockTime)
  if (!wing) return null
  const { primary, info, timeText, actionText, extras } = wing

  const node = <div className={`traceNode entity ${side}`} style={info.color ? { '--entity-color': info.color } : undefined}>
    <div className="traceNodeTop">
      <span className="traceNodeLabel">{timeText || (side === 'before' ? 'Before deposit' : 'After withdrawal')}</span>
      {primary?.signature && (
        <a className="traceEntityTx" href={solscan(primary.signature)} target="_blank" rel="noreferrer" title={`View tx ${primary.signature} on Solscan`} aria-label={`View ${info.name} transaction on Solscan`}>
          <ArrowUpRight />
        </a>
      )}
    </div>
    <div className="traceEntityBrand">
      <EntityLogo info={info} size="lg" />
      <div className="traceEntityBrandText">
        <strong>{info.name}</strong>
        <small title={actionText}>{actionText}</small>
      </div>
    </div>
    {extras.length > 0 && <div className="traceEntityExtras">
      {extras.map((item) => {
        const extraInfo = entityBadgeInfo(item.entity)
        if (!extraInfo) return null
        return <a key={item.entity.id} className="traceMiniEntity" href={solscan(item.signature)} target="_blank" rel="noreferrer"
          style={extraInfo.color ? { '--entity-color': extraInfo.color } : undefined} title={`${extraInfo.title} · ${formatTrailWingLabel(item, side)}`}>
          <EntityLogo info={extraInfo} /><span>{extraInfo.name}</span>
        </a>
      })}
    </div>}
  </div>

  return side === 'before'
    ? <>{node}<span className="traceBeam wing" aria-hidden="true"><i /></span></>
    : <><span className="traceBeam wing" aria-hidden="true"><i /></span>{node}</>
}

// The visual chain-of-custody flow: [Before Entity] → Depositor → [Pool · Amount · Lag] → Recipient → [After Entity]
function MoneyFlow({ report, verdict, lead, trail, trailLoading }) {
  const {
    linkage, asset, amounts, tone, exposed,
    depositSig, depositorWallet, depositorEntity, recipientWallet, recipientEntity,
    depositBlockTime, withdrawalBlockTime, lagSeconds, showLag, fastLag, protocol,
  } = resolveFlowContext(report, verdict, lead)

  const hasBeforeWing = Boolean(exposed && (wingHighlights('before', trail?.before, protocol).length || trail?.before?.directEntity))
  const hasAfterWing = Boolean(wingHighlights('after', trail?.after, protocol).length || trail?.after?.directEntity)

  return <div className="traceFlowWrap">
    <div className={`traceFlow ${tone}${hasBeforeWing ? ' hasBefore' : ''}${hasAfterWing ? ' hasAfter' : ''}`}>
      {exposed && <TrailWing side="before" data={trail?.before} protocol={protocol} anchorBlockTime={depositBlockTime} />}

      {/* Depositor or Anonymity Crowd */}
      {exposed && (depositorWallet || depositSig) ? (
        <div className={`traceNode wallet source ${tone}`}>
          <span className="traceNodeLabel">Depositor</span>
          {depositorWallet
            ? <div className="traceNodeMain"><Address address={depositorWallet} entity={depositorEntity} /></div>
            : <div className="traceNodeMain"><span className="traceMuted">Relayed deposit</span></div>}
          {depositSig && <div className="traceNodeSub"><span>Tx</span><Transaction signature={depositSig} /></div>}
        </div>
      ) : (
        <div className="traceNode crowd">
          <span className="traceNodeLabel">Anonymity set</span>
          <div className="traceNodeMain"><strong>{linkage?.candidates != null ? `${formatCount(linkage.candidates)} wallets` : 'Pool crowd'}</strong></div>
          <div className="traceNodeSub"><span>No unique source</span></div>
        </div>
      )}

      <span className={`traceBeam core ${tone}`} aria-hidden="true"><i /></span>

      {/* Center Pool Hop */}
      <div className={`traceNode pool ${tone}`}>
        <div className="tracePoolTop">
          <PoolLogo protocol={report.target.protocol} name={poolName(report)} className="traceLogo sm" />
          <span>{POOL_SHORT[report.target.protocol] ?? 'Pool'}</span>
        </div>
        {amounts && <strong className="tracePoolAmount" title={`${formatAmount(amounts.net, asset)} reached recipient`}>{formatAmount(amounts.gross, asset)}</strong>}
        {showLag
          ? <span className={`traceLagPill${fastLag ? ' hot' : ''}`}>{formatSpan(lagSeconds)} later</span>
          : <span className="traceLagPill calm">{tone === 'hidden' ? 'Link broken' : 'Shielded hop'}</span>}
      </div>

      <span className={`traceBeam core ${tone}`} aria-hidden="true"><i /></span>

      {/* Recipient */}
      <div className={`traceNode wallet dest ${tone}`}>
        <span className="traceNodeLabel">Recipient</span>
        {recipientWallet
          ? <div className="traceNodeMain"><Address address={recipientWallet} entity={recipientEntity} /></div>
          : <div className="traceNodeMain"><span className="traceMuted">Shielded recipient</span></div>}
        <div className="traceNodeSub"><span>Tx</span><Transaction signature={report.target.signature} /></div>
      </div>

      <TrailWing side="after" data={trail?.after} protocol={protocol} anchorBlockTime={withdrawalBlockTime} />
    </div>

    {trailLoading && <div className="traceFlowFoot">
      <span className="traceTrailPulse"><LoaderCircle className="spin" aria-hidden="true" />Checking adjacent wallet txs…</span>
    </div>}
  </div>
}

// Option C (Obsidian Editorial) wing cell inside the horizontal hairline filmstrip.
function EditorialWing({ side, data, protocol, anchorBlockTime }) {
  const wing = resolveWingData(side, data, protocol, anchorBlockTime)
  if (!wing) return null
  const { primary, info, timeText, actionText, extras } = wing

  return <div className={`traceFilmCell entity ${side}`}>
    <div className="traceFilmTop">
      <span className="traceFilmLabel">{timeText || (side === 'before' ? 'Before deposit' : 'After withdrawal')}</span>
      {primary?.signature && (
        <a className="traceEntityTx" href={solscan(primary.signature)} target="_blank" rel="noreferrer" title={`View tx ${primary.signature} on Solscan`} aria-label={`View ${info.name} transaction on Solscan`}>
          <ArrowUpRight />
        </a>
      )}
    </div>
    <div className="traceFilmBrand">
      <EntityLogo info={info} size="lg" />
      <strong>{info.name}</strong>
    </div>
    <span className="traceFilmSub" title={actionText}>{actionText}</span>
    {extras.length > 0 && <div className="traceEntityExtras">
      {extras.map((item) => {
        const extraInfo = entityBadgeInfo(item.entity)
        if (!extraInfo) return null
        return <a key={item.entity.id} className="traceMiniEntity" href={solscan(item.signature)} target="_blank" rel="noreferrer"
          title={`${extraInfo.title} · ${formatTrailWingLabel(item, side)}`}>
          <EntityLogo info={extraInfo} /><span>{extraInfo.name}</span>
        </a>
      })}
    </div>}
  </div>
}

// Option C (Obsidian Editorial) unified horizontal chain-of-custody filmstrip for Exposed Tx.
function EditorialFlow({ report, verdict, lead, trail, trailLoading }) {
  const {
    asset, amounts,
    depositSig, depositorWallet, depositorEntity, recipientWallet, recipientEntity,
    depositBlockTime, withdrawalBlockTime, lagSeconds, protocol,
  } = resolveFlowContext(report, verdict, lead)

  return <div className="traceFilmWrap">
    <div className="traceFilmstrip">
      <EditorialWing side="before" data={trail?.before} protocol={protocol} anchorBlockTime={depositBlockTime} />

      <div className="traceFilmCell">
        <span className="traceFilmLabel">Depositor</span>
        <div className="traceFilmMain">
          {depositorWallet
            ? <Address address={depositorWallet} entity={depositorEntity} />
            : <span className="traceMuted">Relayed deposit</span>}
        </div>
        {depositSig && <div className="traceFilmTx"><span>Tx</span><Transaction signature={depositSig} /></div>}
      </div>

      <div className="traceFilmCell pool">
        <div className="traceFilmPool">
          <span className="traceEclipseRing">
            <PoolLogo protocol={protocol} name={poolName(report)} className="traceLogo sm" />
          </span>
          <span>{POOL_SHORT[protocol] ?? 'Pool'}</span>
        </div>
        {amounts && <strong className="traceFilmAmount" title={`${formatAmount(amounts.net, asset)} reached recipient`}>{formatAmount(amounts.gross, asset)}</strong>}
        <span className="traceFilmLag">{lagSeconds != null ? `+ ${formatSpan(lagSeconds)} later` : 'Shielded hop'}</span>
      </div>

      <div className="traceFilmCell">
        <span className="traceFilmLabel">Recipient</span>
        <div className="traceFilmMain">
          {recipientWallet
            ? <Address address={recipientWallet} entity={recipientEntity} />
            : <span className="traceMuted">Shielded recipient</span>}
        </div>
        <div className="traceFilmTx"><span>Tx</span><Transaction signature={report.target.signature} /></div>
      </div>

      <EditorialWing side="after" data={trail?.after} protocol={protocol} anchorBlockTime={withdrawalBlockTime} />
    </div>

    {trailLoading && <div className="traceFlowFoot">
      <span className="traceTrailPulse"><LoaderCircle className="spin" aria-hidden="true" />Checking adjacent wallet txs…</span>
    </div>}
  </div>
}

// Sleek DarkSol value proposition strip right below the hero (only when exposed).
function DarkSolPayoff({ verdict, onSend, editorial = false }) {
  if (!verdict || (verdict.tone !== 'strongest' && verdict.tone !== 'probable')) return null

  function handleClick(event) {
    if (!onSend || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    onSend()
  }

  if (editorial) {
    return <div className="traceCta editorial">
      <div className="traceCtaEditorialCopy">
        <strong>Avoid leaving trails for others to follow.</strong>
        <span>No extra fees.</span>
      </div>
      <a className="paymentPrimary traceCtaButton" href="/" onClick={handleClick}>Send privately <ArrowRight /></a>
    </div>
  }

  return <div className="traceCta exposed">
    <div className="traceCtaCopy">
      <strong>Avoid leaving trails for others to follow.</strong>
      <span>No extra fees.</span>
    </div>
    <a className="paymentPrimary traceCtaButton" href="/" onClick={handleClick}>Send privately <ArrowRight /></a>
  </div>
}

const RULE_CLUE = { exact_balance: 'Exact balance', exact_deposit: 'Same-amount deposit', pair_sum: 'Completes a pair', root_pinned: 'Deposit before proof' }
const LINK_RULE_NAMES = {
  self_relay: 'Own signature', same_address: 'Paid back to itself', only_feasible: 'Only wallet with enough',
  exact_balance: 'Emptied the wallet', exact_deposit: 'Same amount', pair_sum: 'Pair emptied the wallet', root_pinned: 'Proof right after deposit',
}
const TIERS = [
  { id: 'strongest', name: 'Strongest', hint: 'Clearly the one' },
  { id: 'probable', name: 'Probable', hint: 'Clues fit, not certain' },
  { id: 'possible', name: 'Possible', hint: 'Could have paid' },
]

// Collapsible Candidates drawer (closed by default).
function Candidates({ report }) {
  const [all, setAll] = useState(false)
  const tiers = useMemo(() => candidateTiers(report), [report])
  const linkage = report.linkage ?? null
  const listed = TIERS.filter(({ id }) => tiers[id].length)
  if (!listed.length) return null

  const enough = linkage?.candidatesMeaning ? 'Deposited enough' : 'Had enough in the pool'
  const why = (row) => [LINK_RULE_NAMES[row.rule], ...row.clues.filter((clue) => clue !== RULE_CLUE[row.rule])].filter(Boolean).join(' · ') || enough

  const summary = <span className="traceAccPills">
    {tiers.strongest.length > 0 && <em className="strongest"><i />{tiers.strongest.length} strongest</em>}
    {tiers.probable.length > 0 && <em className="probable"><i />{tiers.probable.length} probable</em>}
    {linkage?.candidates != null && <em className="muted">{formatCount(linkage.candidates)} wallets</em>}
  </span>

  return <Accordion title="Candidates" summary={summary}>
    <ul className="traceTierCounts" aria-label="Candidates per tier">
      {TIERS.map(({ id, name }) => <li className={id} key={id}><i aria-hidden="true" /><b>{tiers[id].length}{id === 'possible' && tiers.unlisted ? '+' : ''}</b>{name}</li>)}
    </ul>
    <div className="traceTable candidates" role="table" aria-label="Candidate wallets">
      <div className="traceRow head" role="row"><span role="columnheader">Wallet</span><span role="columnheader">Deposit</span><span role="columnheader">Clue</span><span role="columnheader">Before</span></div>
      {listed.map(({ id, name, hint }) => {
        const rows = id === 'possible' && !all ? tiers[id].slice(0, ROWS) : tiers[id]
        return <div className={`traceTier ${id}`} role="rowgroup" key={id}>
          <div className="traceTierHead" role="row"><span role="columnheader"><i aria-hidden="true" />{name}<small>{hint}</small></span></div>
          {rows.map((row) => <div className={`traceRow${row.lead ? ' match' : ''}`} role="row" key={row.wallet ?? row.signature}>
            <span role="cell">{row.wallet ? <Address address={row.wallet} entity={entityOf(report, row.wallet)} /> : '–'}</span>
            <span role="cell">{row.signature && <Transaction signature={row.signature} />}</span>
            <span role="cell" className="traceWhy">{why(row)}</span>
            <code role="cell">{row.seconds === null ? '' : formatSpan(row.seconds)}</code>
          </div>)}
        </div>
      })}
    </div>
    {!all && tiers.possible.length > ROWS && <button className="ghost traceMore" type="button" onClick={() => setAll(true)}>Show all {tiers.possible.length} possible</button>}
  </Accordion>
}

// Collapsible Wallet trail drawer combining live before/after txs and any stored 1-hop relationships.
function WalletTrailDrawer({ report, trail, lead, verdict }) {
  const stored = useMemo(() => reportRelationships(report), [report])
  const beforeEvents = trail?.before?.events ?? []
  const afterEvents = trail?.after?.events ?? []
  const total = beforeEvents.length + afterEvents.length + stored.length
  if (!total) return null

  const depositSig = verdict?.candidate?.signature ?? lead?.signature ?? null
  const matchedDeposit = depositSig
    ? (report.related ?? []).find((row) => row.relation === 'same_amount_deposit' && row.signature === depositSig)
      ?? report.linkage?.top?.find((entry) => entry.lastDeposit?.signature === depositSig)?.lastDeposit
    : null
  const depositBlockTime = matchedDeposit?.blockTime ?? null
  const withdrawalBlockTime = report.target?.blockTime ?? report.linkage?.blockTime ?? null

  // Deduplicated brand icons for the collapsed header preview.
  const previewBrands = []
  const seen = new Set()
  for (const item of [...(trail?.before?.highlights ?? []), ...(trail?.after?.highlights ?? [])]) {
    if (!item?.entity || seen.has(item.entity.id)) continue
    seen.add(item.entity.id)
    previewBrands.push(item.entity)
  }
  for (const rel of stored) {
    const entity = entityOf(report, rel?.counterparty?.address)
    if (!entity || seen.has(entity.id)) continue
    seen.add(entity.id)
    previewBrands.push(entity)
  }

  const summary = <span className="traceAccPills">
    {previewBrands.slice(0, 3).map((entity) => {
      const info = entityBadgeInfo(entity)
      return info ? <span className="traceAccLogo" key={entity.id} title={info.title}><EntityLogo info={info} /></span> : null
    })}
    <em className="muted">{formatCount(total)} matched tx{total === 1 ? '' : 's'}</em>
  </span>

  return <Accordion title="Wallet trail" summary={summary}>
    {beforeEvents.length > 0 && <div className="traceTrailGroup">
      <div className="traceTrailGroupHead">
        <span>Before deposit</span>
        {trail.before?.wallet && <Address address={trail.before.wallet} entity={trail.before.directEntity} />}
      </div>
      <div className="traceTable trail" role="table" aria-label="Transactions before deposit">
        {beforeEvents.map((event) => {
          const span = trailEventSpan(event, trail.before.anchorSlot, depositBlockTime)
          return <div className="traceRow" role="row" key={`b:${event.signature}`}>
            <span role="cell"><EntityBadge entity={event.entity} /></span>
            <span role="cell" className="traceWhy">{formatTrailAction(event)}</span>
            <span role="cell"><Transaction signature={event.signature} /></span>
            <code role="cell">{formatTrailTiming(span, 'before_deposit')}</code>
          </div>
        })}
      </div>
    </div>}

    {afterEvents.length > 0 && <div className="traceTrailGroup">
      <div className="traceTrailGroupHead">
        <span>{trail.after?.timing === 'before_withdrawal' ? 'Recipient prior history' : 'After withdrawal'}</span>
        {trail.after?.wallet && <Address address={trail.after.wallet} entity={trail.after.directEntity} />}
      </div>
      <div className="traceTable trail" role="table" aria-label="Recipient adjacent transactions">
        {afterEvents.map((event) => {
          const span = trailEventSpan(event, trail.after.anchorSlot, withdrawalBlockTime)
          return <div className="traceRow" role="row" key={`a:${event.signature}`}>
            <span role="cell"><EntityBadge entity={event.entity} /></span>
            <span role="cell" className="traceWhy">{formatTrailAction(event)}</span>
            <span role="cell"><Transaction signature={event.signature} /></span>
            <code role="cell">{formatTrailTiming(span, trail.after.timing)}</code>
          </div>
        })}
      </div>
    </div>}

    {stored.length > 0 && !afterEvents.length && <div className="traceTrailGroup">
      <div className="traceTrailGroupHead">
        <span>Recipient 1-hop history</span>
      </div>
      <div className="traceTable trail" role="table" aria-label="Stored 1-hop interactions">
        {stored.slice(0, 12).map((rel, index) => {
          const addr = rel.counterparty?.address
          const entity = entityOf(report, addr)
          const sameTx = rel.source?.signature === report.target?.signature
          const span = sameTx ? null : slotSpan(report.target?.slot, rel.source?.slot)
          return <div className="traceRow" role="row" key={`s:${rel.source?.signature ?? index}:${index}`}>
            <span role="cell">{addr ? <Address address={addr} entity={entity} /> : '–'}</span>
            <span role="cell" className="traceWhy">{formatRelationshipAction(rel)}{!entity && rel.counterparty?.class ? ` · ${COUNTERPARTY_CLASS_LABELS[rel.counterparty.class] ?? rel.counterparty.class}` : ''}</span>
            <span role="cell">{rel.source?.signature && <Transaction signature={rel.source.signature} />}</span>
            <code role="cell">{sameTx ? 'Same tx' : span === null ? '' : `${formatSpan(span)} before`}</code>
          </div>
        })}
      </div>
    </div>}
  </Accordion>
}

// Deposit target: linked withdrawals list.
function DepositLinks({ report, linkage, asset, slot }) {
  const rows = linkage.withdrawals ?? []
  if (!rows.length) return null
  return <section className="panel traceSection">
    <div className="traceSectionHead"><h2>Withdrawals linked to this wallet</h2></div>
    <div className="traceTable" role="table" aria-label="Withdrawals linked to this wallet">
      <div className="traceRow head" role="row"><span role="columnheader">Withdrawal</span><span role="columnheader">Clue</span><span role="columnheader">Amount</span><span role="columnheader">After</span></div>
      {rows.map((row) => {
        const recipientEntity = entityOf(report, row.recipient)
        return <div className="traceRow" role="row" key={row.signature}>
          <span role="cell" className="traceAddress">
            <Transaction signature={row.signature} />
            {recipientEntity && <EntityBadge entity={recipientEntity} />}
          </span>
          <span role="cell" className="traceWhy">{LINK_RULE_NAMES[row.rule] ?? row.rule} · {row.tier === 'strong' ? 'Strongest' : 'Probable'}</span>
          <code role="cell">{formatAmount(row.gross, asset)}</code>
          <code role="cell">{formatSpan(slotSpan(row.slot, slot))}</code>
        </div>
      })}
    </div>
  </section>
}

// High-level explanation of how DarkSol forensics works without exposing internal heuristics.
function Details({ editorial = false }) {
  return <Accordion title="How this was checked" summary="Public on-chain forensics">
    {editorial ? <div className="traceHowEditorial">
      <div className="traceHowEditorialRow">
        <code>01</code>
        <h3>Pool history</h3>
        <p>DarkSol continuously indexes public deposits and withdrawals across Solana privacy pools to narrow down which wallets could have funded a withdrawal.</p>
      </div>
      <div className="traceHowEditorialRow">
        <code>02</code>
        <h3>Forensic correlation</h3>
        <p>Our model evaluates timing, amounts, and pool activity to rank the depositor wallets an outside observer would link first.</p>
      </div>
      <div className="traceHowEditorialRow">
        <code>03</code>
        <h3>Surrounding trail</h3>
        <p>Recent public transactions before the deposit and after the withdrawal are checked against known exchanges, casinos, bridges, and DEXs.</p>
      </div>
    </div> : <div className="traceHowGrid">
      <div>
        <h3>Pool history</h3>
        <p>DarkSol continuously indexes public deposits and withdrawals across Solana privacy pools to narrow down which wallets could have funded a withdrawal.</p>
      </div>
      <div>
        <h3>Forensic correlation</h3>
        <p>Our model evaluates timing, amounts, and pool activity to rank the depositor wallets an outside observer would link first.</p>
      </div>
      <div>
        <h3>Surrounding trail</h3>
        <p>Recent public transactions before the deposit and after the withdrawal are checked against known exchanges, casinos, bridges, and DEXs.</p>
      </div>
    </div>}
    <div className="traceHowFoot">
      <span>Uses public Solana data only. A trace shows how activity can be inferred on-chain, not cryptographic proof of ownership.</span>
      <a href="/docs/#red-team">Forensics docs <ArrowUpRight /></a>
    </div>
  </Accordion>
}

function Report({ report, signature, onSend }) {
  const [trailState, setTrailState] = useState({ state: 'idle', data: null })
  const linkage = report.linkage ?? null
  const deposit = linkage?.status === 'deposit'
  const behind = Boolean(historyBehind(report))
  const blocking = report.reasons.filter(({ code }) => !DISCLOSURES.has(code) && code !== 'TARGET_NOT_INDEXED' && !(deposit && code === 'TARGET_NOT_WITHDRAWAL')
    && !(behind && BEHIND_REASONS.has(code)))
  const verdict = useMemo(() => traceVerdict(report), [report])
  const lead = useMemo(() => amountLead(report), [report])
  const highlights = useMemo(() => reportEntityHighlights(report), [report])
  const traced = Boolean(report.candidates)
  const withdrawals = linkage?.withdrawals?.length ?? 0
  const asset = report.deployment?.asset ?? null
  const amounts = report.target.amounts ?? null
  const blockTime = report.target.blockTime ?? linkage?.blockTime
  const kind = deposit ? 'Deposit' : { withdraw: 'Withdrawal', swap: 'Swap', transfer: 'Private transfer' }[report.target.direction]
  const tone = verdict?.tone ?? (deposit ? 'deposit' : 'pending')

  // Progressive on-demand wallet trail lookup (before deposit / after withdrawal).
  useEffect(() => {
    if (!signature || report.target?.slot == null) return undefined
    const controller = new AbortController()
    setTrailState({ state: 'loading', data: null })
    fetchTrail(signature, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setTrailState({ state: 'done', data }) })
      .catch(() => { if (!controller.signal.aborted) setTrailState({ state: 'done', data: null }) })
    return () => controller.abort()
  }, [signature, report.target?.slot])

  const trail = trailState.data
  const trailLoading = trailState.state === 'loading'
  const exposed = Boolean(traced && verdict && (verdict.tone === 'strongest' || verdict.tone === 'probable'))
  const metaNode = (kind || LOGOS[report.target.protocol]) && <div className="traceHeroMeta">
    <PoolLogo protocol={report.target.protocol} name={poolName(report)} className="traceLogo sm" />
    <span>{POOL_SHORT[report.target.protocol] ?? ''}</span>
    {amounts && <><strong>{formatAmount(amounts.gross, asset)}</strong></>}
    {blockTime && <time dateTime={new Date(Number(blockTime) * 1000).toISOString()}>{formatSpan(Date.now() / 1000 - Number(blockTime))} ago</time>}
  </div>

  if (exposed) {
    return <div className="traceEditorial">
      <section className={`traceEditorialHero ${verdict.tone}`}>
        <div className="traceEditorialBar">
          <span className={`traceEditorialTag ${verdict.tone}`}>{verdict.badge}</span>
          {metaNode}
        </div>

        <div className="traceEditorialHead">
          <h2>{verdict.title}</h2>
          {verdict.text && <p className="traceEditorialSub">{verdict.text}</p>}
        </div>

        {blocking.length > 0 && <ul className="traceBlocking">{blocking.map(({ code, detail }) => <li key={code} title={detail}>{REASON_TITLES[code] ?? detail}</li>)}</ul>}

        <EditorialFlow report={report} verdict={verdict} lead={lead} trail={trail} trailLoading={trailLoading} />
      </section>

      <DarkSolPayoff verdict={verdict} onSend={onSend} editorial />

      <div className="traceDrawers editorial">
        <Candidates report={report} />
        <WalletTrailDrawer report={report} trail={trail} lead={lead} verdict={verdict} />
        <Details editorial />
      </div>
    </div>
  }

  return <>
    <section className={`panel traceHero ${tone}`}>
      <div className="traceHeroBar">
        <span className={`tracePill ${tone}`}>
          {verdict?.badge ?? (deposit ? 'Deposit' : report.status === 'not_indexed' ? 'Not indexed' : 'Status')}
        </span>
        {metaNode}
      </div>

      {verdict ? <div className="traceHeroHead">
        <h2>{verdict.title}</h2>
        {verdict.tone === 'pending' && verdict.text && <p className="traceHeroSub">{verdict.text}</p>}
      </div> : deposit ? <div className="traceHeroHead">
        <h2>{withdrawals ? `Linked to ${withdrawals} withdrawal${withdrawals === 1 ? '' : 's'}` : 'No linked withdrawals yet'}</h2>
        {linkage.wallet && <p className="traceVerdictWallet">Wallet <Address address={linkage.wallet} entity={entityOf(report, linkage.wallet)} />
          {trail?.before?.highlights?.[0] && <><span aria-hidden="true">·</span> via <EntityBadge entity={trail.before.highlights[0].entity} /></>}
        </p>}
      </div> : STATUS[report.status] && <p className="traceStatusText">{STATUS[report.status]}</p>}

      {blocking.length > 0 && <ul className="traceBlocking">{blocking.map(({ code, detail }) => <li key={code} title={detail}>{REASON_TITLES[code] ?? detail}</li>)}</ul>}

      {traced && verdict && verdict.tone !== 'pending' && (
        <MoneyFlow report={report} verdict={verdict} lead={lead} trail={trail} trailLoading={trailLoading} />
      )}

      {!traced && highlights.all.length > 0 && <div className="traceVerdictEntities">
        {highlights.all.slice(0, 4).map(({ address, entity }) => <EntityBadge key={entity.id || address} entity={entity} />)}
      </div>}
    </section>

    {traced && <DarkSolPayoff verdict={verdict} onSend={onSend} />}

    {deposit && <DepositLinks report={report} linkage={linkage} asset={asset} slot={report.target.slot} />}

    {traced && <div className="traceDrawers">
      <Candidates report={report} />
      <WalletTrailDrawer report={report} trail={trail} lead={lead} verdict={verdict} />
      <Details />
    </div>}
  </>
}

const WALLET_ROW_BADGE = {
  strongest: 'Exposed',
  probable: 'Probable',
  pending: 'Indexing',
  hidden: 'Unlinked',
}

function WalletRowFlow({ item }) {
  const lagSeconds = item.lagSlots != null ? slotsToSeconds(item.lagSlots) : null
  const fastLag = lagSeconds != null && lagSeconds <= 120

  if (item.direction === 'deposit') {
    return <span className="traceWalletFlow"><span className="traceMuted">Deposited · no withdrawal linked</span></span>
  }
  if (item.role === 'both') {
    return <span className="traceWalletFlow">
      <span>Withdrew back to same wallet</span>
      {fastLag && <em className="traceRowLag hot">{formatSpan(lagSeconds)} later</em>}
    </span>
  }
  if (item.role === 'depositor') {
    return <span className="traceWalletFlow">
      {item.counterpartWallet
        ? <><span>Sent to</span><code>{shortSignature(item.counterpartWallet)}</code></>
        : <span>Linked withdrawal</span>}
      {item.counterpartEntity && <EntityBadge entity={item.counterpartEntity} />}
      {lagSeconds != null && <em className={`traceRowLag${fastLag ? ' hot' : ''}`}>{formatSpan(lagSeconds)} later</em>}
    </span>
  }
  if (item.counterpartWallet && (item.status === 'strongest' || item.status === 'probable')) {
    return <span className="traceWalletFlow">
      <span>Funded by</span>
      <code>{shortSignature(item.counterpartWallet)}</code>
      {item.counterpartEntity && <EntityBadge entity={item.counterpartEntity} />}
      {lagSeconds != null && <em className={`traceRowLag${fastLag ? ' hot' : ''}`}>{formatSpan(lagSeconds)} earlier</em>}
    </span>
  }
  if (item.status === 'probable' && item.probableCount > 0) {
    return <span className="traceWalletFlow"><span>{item.probableCount} probable depositor{item.probableCount === 1 ? '' : 's'}</span></span>
  }
  if (item.status === 'pending') {
    return <span className="traceWalletFlow"><span className="traceMuted">Indexing candidates</span></span>
  }
  return <span className="traceWalletFlow">
    <span className="traceMuted">{item.candidates != null ? `Hidden among ${formatCount(item.candidates)} wallets` : 'Unlinked withdrawal'}</span>
  </span>
}

function WalletReport({ report, onSelectTx, onSend }) {
  const [filter, setFilter] = useState('all')
  const verdict = useMemo(() => walletVerdict(report), [report])
  const summary = report.summary
  const exposedTotal = (summary?.exposed ?? 0) + (summary?.probable ?? 0)
  const unlinkedTotal = summary?.unlinked ?? 0
  const showFilters = exposedTotal > 0 && unlinkedTotal > 0

  const visibleItems = useMemo(() => {
    const items = report.items ?? []
    if (filter === 'exposed') return items.filter((item) => item.status === 'strongest' || item.status === 'probable')
    if (filter === 'unlinked') return items.filter((item) => item.status === 'hidden' || item.status === 'pending')
    return items
  }, [report.items, filter])

  return <>
    <section className={`panel traceHero traceWalletHero ${verdict?.tone ?? 'neutral'}`}>
      <div className="traceHeroBar">
        <span className={`tracePill ${verdict?.tone ?? 'neutral'}`}>{verdict?.badge ?? 'Wallet'}</span>
        <div className="traceHeroMeta">
          {(summary?.pools ?? []).length > 0 && <span className="tracePoolStack" aria-label="Pools used">
            {summary.pools.map((protocol) => <PoolLogo key={protocol} protocol={protocol} name={POOL_SHORT[protocol]} className="traceLogo sm" />)}
          </span>}
          <Address address={report.address} entity={report.entity} />
        </div>
      </div>

      <div className="traceHeroHead">
        <h2>{verdict?.title}</h2>
        {summary?.total === 0 && <p className="traceHeroSub">No indexed deposits or withdrawals on Privacy Cash, Cloak, or Umbra v2.</p>}
      </div>
    </section>

    <DarkSolPayoff verdict={verdict} onSend={onSend} />

    {report.items.length > 0 && <section className="panel traceWalletSection">
      <div className="traceWalletHead">
        <div className="traceWalletTitle">
          <h3>Pool transfers</h3>
          <span>{formatCount(summary.total)}</span>
        </div>
        {showFilters && <div className="traceWalletFilters" role="tablist" aria-label="Filter pool transfers">
          <button type="button" role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
            All <span>{formatCount(summary.total)}</span>
          </button>
          <button type="button" role="tab" aria-selected={filter === 'exposed'} className={filter === 'exposed' ? 'active' : ''} onClick={() => setFilter('exposed')}>
            Exposed <span>{formatCount(exposedTotal)}</span>
          </button>
          <button type="button" role="tab" aria-selected={filter === 'unlinked'} className={filter === 'unlinked' ? 'active' : ''} onClick={() => setFilter('unlinked')}>
            Unlinked <span>{formatCount(unlinkedTotal)}</span>
          </button>
        </div>}
      </div>

      <div className="traceWalletRows">
        {visibleItems.map((item) => <button key={`${item.signature}:${item.direction}`} type="button" className={`traceWalletRow ${item.status}`} onClick={() => onSelectTx(item.signature)}>
          <span className={`traceRowStatus ${item.status}`}>{WALLET_ROW_BADGE[item.status] ?? 'Unlinked'}</span>
          <span className="traceWalletAmt">
            <PoolLogo protocol={item.protocol} name={POOL_SHORT[item.protocol]} className="traceLogo sm" />
            <strong>{formatAmount(item.gross, item.asset)}</strong>
          </span>
          <WalletRowFlow item={item} />
          <span className="traceWalletEnd">
            {item.blockTime && <time dateTime={new Date(Number(item.blockTime) * 1000).toISOString()}>{formatSpan(Date.now() / 1000 - Number(item.blockTime))} ago</time>}
            <ArrowRight className="traceWalletArrow" aria-hidden="true" />
          </span>
        </button>)}
      </div>

      {report.truncated && <p className="traceWalletNote">Showing the {report.items.length} most relevant transfers.</p>}
    </section>}

    <div className="traceDrawers">
      <Details />
    </div>
  </>
}

export default function TracePage({ signature = '', walletSession = null, onTrace, onSend = null }) {
  const target = parseTraceTarget(signature)
  const [input, setInput] = useState(target?.value ?? signature)
  const [invalid, setInvalid] = useState(Boolean(signature) && !target)
  const [result, setResult] = useState(target ? { state: 'loading' } : { state: 'idle' })
  const [pendingSelfCheck, setPendingSelfCheck] = useState(false)

  const connectedAddress = walletSession?.wallet?.address ?? null
  const fromWallet = useMemo(() => {
    if (target?.kind !== 'tx' || typeof window === 'undefined') return null
    return parseAddress(window.history.state?.fromWallet)
  }, [target?.kind, target?.value])

  useEffect(() => {
    if (!pendingSelfCheck || !connectedAddress) return
    setPendingSelfCheck(false)
    setInput(connectedAddress)
    onTrace(connectedAddress)
  }, [pendingSelfCheck, connectedAddress, onTrace])

  useEffect(() => {
    if (!target) return
    let live = true
    setResult({ state: 'loading' })
    if (target.kind === 'wallet') {
      fetchWalletTrace(target.value)
        .then((walletReport) => live && setResult({ state: 'done', kind: 'wallet', walletReport }))
        .catch((error) => live && setResult({ state: 'error', error: error.message }))
    } else {
      fetchReport(target.value)
        .then((report) => live && setResult({ state: 'done', kind: 'tx', report }))
        .catch((error) => live && setResult({ state: 'error', error: error.message }))
    }
    return () => { live = false }
  }, [target?.kind, target?.value])

  function submit(event) {
    event.preventDefault()
    const parsed = parseTraceTarget(input)
    setInvalid(!parsed)
    if (parsed) {
      setInput(parsed.value)
      onTrace(parsed.value)
    }
  }

  function checkOwnWallet() {
    if (connectedAddress) {
      setInput(connectedAddress)
      setInvalid(false)
      onTrace(connectedAddress)
      return
    }
    if (walletSession?.connectWallet) {
      setPendingSelfCheck(true)
      walletSession.connectWallet()
    }
  }

  const landing = !target
  return <div className={`tracePage${landing ? ' landing' : ''}`}>
    {landing && <header className="traceHeader">
      <h1>Check if your wallet left a trail</h1>
      <p className="traceSub">Paste any Solana address or privacy pool tx to see every traceable transfer.</p>
    </header>}
    <form className={`traceSearch${landing ? '' : ' compact'}`} onSubmit={submit} noValidate>
      {landing && <label className="paymentFieldLabel" htmlFor="traceSignature">Solana wallet address or tx hash</label>}
      <div className="traceSearchRow">
        <input id="traceSignature" value={input} onChange={(event) => { setInput(event.target.value); setInvalid(false) }}
          placeholder="Paste a wallet address, tx hash, or Solscan link" spellCheck={false} autoComplete="off"
          aria-label="Solana wallet address or privacy pool tx hash" aria-invalid={invalid} aria-describedby={invalid ? 'traceSignatureError' : undefined} />
        <button className="paymentPrimary" type="submit" disabled={result.state === 'loading'}>Trace <ArrowRight /></button>
      </div>
      {invalid && <p className="paymentAmountError" id="traceSignatureError" role="status">Enter a valid Solana wallet address or transaction hash.</p>}
      {landing && !invalid && <div className="traceWalletQuick">
        {(connectedAddress || walletSession?.connectWallet) && <button type="button" className="traceMyWallet" onClick={checkOwnWallet} disabled={walletSession?.connecting}>
          <Wallet aria-hidden="true" />
          {connectedAddress
            ? <><span>Check my wallet</span><code>{shortSignature(connectedAddress)}</code></>
            : <span>Connect wallet to check yours</span>}
          <ArrowRight aria-hidden="true" />
        </button>}
        <p className="traceLandingHint">Checks Privacy Cash, Cloak, and Umbra v2 across SOL, USDC, and USDT.</p>
      </div>}
    </form>
    {fromWallet && <button type="button" className="traceBackLink" onClick={() => onTrace(fromWallet)}>
      <ArrowLeft aria-hidden="true" />
      <span>Back to wallet <code>{shortSignature(fromWallet)}</code></span>
    </button>}
    {result.state === 'loading' && <p className="traceLoading"><LoaderCircle className="spin" /> {target?.kind === 'wallet' ? 'Scanning wallet activity…' : 'Tracing…'}</p>}
    {result.state === 'error' && <p className="paymentError" role="alert">{result.error}</p>}
    {result.state === 'done' && result.kind === 'wallet' && <WalletReport report={result.walletReport} onSelectTx={(txSig) => onTrace(txSig, { fromWallet: target.value })} onSend={onSend} />}
    {result.state === 'done' && result.kind === 'tx' && <Report report={result.report} signature={target.value} onSend={onSend} />}
  </div>
}
