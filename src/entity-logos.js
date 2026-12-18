// Static logo metadata for verified public Solana entities returned in
// `report.entities` (GET /api/traceability/:protocol/:signature).
//
// Assets live under public/logos/entities/*.svg (and existing pool logos in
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

const svg = (id, color) => Object.freeze({ src: `/logos/entities/${id}.svg`, color })

export const ENTITY_LOGOS = Object.freeze({
  // Exchanges
  binance: svg('binance', '#F3BA2F'),
  coinbase: svg('coinbase', '#2B6AFF'),
  bybit: svg('bybit', '#F7A600'),
  okx: svg('okx', '#EDEDED'),
  kraken: svg('kraken', '#9B7BFF'),
  mexc: svg('mexc', '#3B9EFF'),
  cryptocom: svg('cryptocom', '#4DA6FF'),
  coinspot: svg('coinspot', '#52A8FF'),
  kucoin: svg('kucoin', '#23AF91'),
  gate: svg('gate', '#3B82F6'),
  backpack: svg('backpack', '#E33E3F'),
  bitget: svg('bitget', '#00E5FF'),
  bitstamp: svg('bitstamp', '#22C55E'),
  bitfinex: svg('bitfinex', '#16B157'),
  htx: svg('htx', '#3898FF'),
  coindcx: svg('coindcx', '#38BDF8'),
  swissborg: svg('swissborg', '#01C38D'),
  ceffu: svg('ceffu', '#F3BA2F'),
  ascendex: svg('ascendex', '#A78BFA'),
  coinlist: svg('coinlist', '#D4D4D8'),
  coinsquare: svg('coinsquare', '#22D3EE'),
  latoken: svg('latoken', '#60A5FA'),
  ftx: svg('ftx', '#38BDF8'),
  ftx_us: svg('ftx_us', '#38BDF8'),
  // Crypto cards & instant swaps
  redotpay: svg('redotpay', '#FF5C5C'),
  fixedfloat: svg('fixedfloat', '#00C2FF'),
  // Casinos
  shuffle: svg('shuffle', '#9B7BFF'),
  rainbet: svg('rainbet', '#4CD4FF'),
  stake: svg('stake', '#38BDF8'),
  rollbit: svg('rollbit', '#F59E0B'),
  satrush: svg('satrush', '#F7931A'),
  // Trading terminals
  axiom: svg('axiom', '#818CF8'),
  terminal: svg('terminal', '#F59E0B'),
  pumpapp: svg('pumpapp', '#34D399'),
  gmgn: svg('gmgn', '#4ADE80'),
  photon: svg('photon', '#A5B4FC'),
  // DEXs & perps
  jupiter: svg('jupiter', '#C7F284'),
  meteora: svg('meteora', '#FB923C'),
  phoenix: svg('phoenix', '#FB7185'),
  pumpfun: svg('pumpfun', '#6EE7B7'),
  titan: svg('titan', '#F59E0B'),
  raydium: svg('raydium', '#5AC4BE'),
  orca: svg('orca', '#FFD15C'),
  drift: svg('drift', '#C084FC'),
  goonfi: svg('goonfi', '#2DD4BF'),
  bison: svg('bison', '#FBBF24'),
  manifest: svg('manifest', '#E5E7EB'),
  // Bridges
  near_intents: svg('near_intents', '#00EC97'),
  relay: svg('relay', '#A78BFA'),
  rango: svg('rango', '#34D399'),
  wormhole: svg('wormhole', '#A5B4FC'),
  debridge: svg('debridge', '#A78BFA'),
  mayan: svg('mayan', '#FBBF24'),
  across: svg('across', '#6CF9D8'),
  chainflip: svg('chainflip', '#34D399'),
  cctp: svg('cctp', '#60A5FA'),
  layerzero: svg('layerzero', '#EDEDED'),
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
