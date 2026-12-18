// Static logo metadata for verified public Solana entities returned in
// `report.entities` (GET /api/traceability/:protocol/:signature) and
// `GET /api/traceability/trail/:signature`.
//
// Assets live under public/logos/entities/ (and existing pool logos in
// public/logos/) so images stay CSP-safe and keep the JS bundle lean.

export const ENTITY_CATEGORY_LABELS = Object.freeze({
  exchange: 'Exchange',
  casino: 'Casino',
  card: 'Crypto card',
  instant_swap: 'Instant swap',
  terminal: 'Trading terminal',
  dex: 'DEX',
  perps: 'Perps',
  bridge: 'Bridge',
  privacy_pool: 'Privacy pool',
})

const asset = (file, color) => Object.freeze({ src: `/logos/entities/${file}`, color })

export const ENTITY_LOGOS = Object.freeze({
  // Exchanges
  binance: asset('binance.svg', '#F3BA2F'),
  coinbase: asset('coinbase.svg', '#2B6AFF'),
  bybit: asset('bybit.svg', '#F7A600'),
  okx: asset('okx.svg', '#EDEDED'),
  kraken: asset('kraken.svg', '#9B7BFF'),
  mexc: asset('mexc.webp', '#3B9EFF'),
  cryptocom: asset('cryptocom.svg', '#4DA6FF'),
  coinspot: asset('coinspot.png', '#52A8FF'),
  kucoin: asset('kucoin.svg', '#23AF91'),
  gate: asset('gate.svg', '#3B82F6'),
  backpack: asset('backpack.svg', '#E33E3F'),
  bitget: asset('bitget.svg', '#00E5FF'),
  bitstamp: asset('bitstamp.svg', '#22C55E'),
  bitfinex: asset('bitfinex.webp', '#16B157'),
  htx: asset('htx.webp', '#3898FF'),
  coindcx: asset('coindcx.webp', '#38BDF8'),
  swissborg: asset('swissborg.svg', '#01C38D'),
  ceffu: asset('ceffu.ico', '#F3BA2F'),
  ascendex: asset('ascendex.webp', '#A78BFA'),
  coinlist: asset('coinlist.png', '#D4D4D8'),
  coinsquare: asset('coinsquare.webp', '#22D3EE'),
  latoken: asset('latoken.webp', '#60A5FA'),
  ftx: asset('ftx.svg', '#38BDF8'),
  ftx_us: asset('ftx_us.svg', '#38BDF8'),
  // Crypto cards & instant swaps
  redotpay: asset('redotpay.webp', '#FF5C5C'),
  fixedfloat: asset('fixedfloat.png', '#00C2FF'),
  // Casinos
  shuffle: asset('shuffle.png', '#9B7BFF'),
  rainbet: asset('rainbet.png', '#4CD4FF'),
  stake: asset('stake.png', '#38BDF8'),
  rollbit: asset('rollbit.png', '#F59E0B'),
  satrush: asset('satrush.jpg', '#F7931A'),
  // Trading terminals
  axiom: asset('axiom.webp', '#818CF8'),
  terminal: asset('terminal.webp', '#F59E0B'),
  pumpapp: asset('pumpapp.webp', '#34D399'),
  gmgn: asset('gmgn.webp', '#4ADE80'),
  photon: asset('photon.webp', '#A5B4FC'),
  // DEXs & perps
  jupiter: asset('jupiter.svg', '#C7F284'),
  meteora: asset('meteora.webp', '#FB923C'),
  phoenix: asset('phoenix.webp', '#FB7185'),
  pumpfun: asset('pumpfun.webp', '#6EE7B7'),
  titan: asset('titan.webp', '#F59E0B'),
  raydium: asset('raydium.svg', '#5AC4BE'),
  orca: asset('orca.webp', '#FFD15C'),
  drift: asset('drift.webp', '#C084FC'),
  goonfi: asset('goonfi.svg', '#2DD4BF'),
  bison: asset('bison.svg', '#FBBF24'),
  manifest: asset('manifest.webp', '#E5E7EB'),
  // Bridges
  near_intents: asset('near_intents.webp', '#00EC97'),
  relay: asset('relay.webp', '#A78BFA'),
  rango: asset('rango.webp', '#34D399'),
  wormhole: asset('wormhole.webp', '#A5B4FC'),
  debridge: asset('debridge.webp', '#A78BFA'),
  mayan: asset('mayan.webp', '#FBBF24'),
  across: asset('across.svg', '#6CF9D8'),
  chainflip: asset('chainflip.webp', '#34D399'),
  cctp: asset('cctp.webp', '#60A5FA'),
  layerzero: asset('layerzero.webp', '#EDEDED'),
  // Privacy pools (reusing existing DarkSol assets)
  privacycash: Object.freeze({ src: '/logos/privacycash-icon.png', color: '#FFC53D' }),
  cloakc: Object.freeze({ src: '/logos/cloak.png', color: '#A3A3A3' }),
  umbra: Object.freeze({ src: '/logos/umbra.svg', color: '#86C29D' }),
  umbrav2: Object.freeze({ src: '/logos/umbrav2.svg', color: '#86C29D' }),
  nearci: Object.freeze({ src: '/logos/nearci.svg', color: '#00EC97' }),
})

/**
 * Logo asset metadata for an entity id, or null when no custom icon is bundled.
 * @param {string|null|undefined} id
 */
export function entityLogo(id) {
  if (typeof id !== 'string' || !id) return null
  return Object.hasOwn(ENTITY_LOGOS, id) ? ENTITY_LOGOS[id] : null
}

/**
 * Resolves rendering metadata for a report entity entry, with safe fallbacks
 * when `entity` is missing or carries an unrecognized `id`.
 * @param {{ id?: string, name?: string, category?: string, detail?: string }|null|undefined} entity
 */
export function entityBadgeInfo(entity) {
  if (!entity || typeof entity !== 'object') return null
  const name = typeof entity.name === 'string' && entity.name.trim() ? entity.name.trim() : null
  if (!name) return null
  const id = typeof entity.id === 'string' ? entity.id : ''
  const category = typeof entity.category === 'string' ? entity.category : ''
  const categoryLabel = Object.hasOwn(ENTITY_CATEGORY_LABELS, category) ? ENTITY_CATEGORY_LABELS[category] : null
  const detail = typeof entity.detail === 'string' && entity.detail.trim() ? entity.detail.trim() : name
  const title = categoryLabel && !detail.toLowerCase().includes(categoryLabel.toLowerCase())
    ? `${detail} · ${categoryLabel}`
    : detail
  const logo = entityLogo(id)
  return {
    id,
    name,
    category,
    categoryLabel,
    detail,
    title,
    src: logo?.src ?? null,
    color: logo?.color ?? null,
    initial: name.slice(0, 1).toUpperCase(),
  }
}
