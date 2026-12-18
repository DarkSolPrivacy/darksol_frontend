import { next, rewrite, waitUntil } from '@vercel/functions'

// Direct loads and anonymous in-app page changes share the same aggregate counter;
// /api/event carries product counters (src/product-events.js).
export const config = { matcher: ['/', '/analytics', '/payment-links', '/pay/:id', '/trace/:path*', '/docs/:path*', '/api/page-view', '/api/event', '/llms.txt'] }

const EVENT = /^[a-z][a-z_]{0,39}$/, KEY = /^[a-z][a-z_]{0,23}$/, VALUE = /^[a-z0-9][a-z0-9_]{0,31}$/
// A campaign URL's utm_source/utm_campaign, in the only shape the counter accepts.
const CAMPAIGN_TAG = /^[a-z0-9][a-z0-9._-]{0,39}$/
// AI fetchers that name themselves, as [user agent, company, kind]. kind: user is a
// person asking an assistant right now, search an answer index, training a crawl.
// These count as the ai_visit event, never as visits.
const AI_AGENTS = [
  [/ChatGPT-User/i, 'openai', 'user'], [/OAI-SearchBot/i, 'openai', 'search'], [/GPTBot/i, 'openai', 'training'],
  [/Claude-User/i, 'anthropic', 'user'], [/Claude-SearchBot/i, 'anthropic', 'search'], [/ClaudeBot|anthropic-ai/i, 'anthropic', 'training'],
  [/Perplexity-User/i, 'perplexity', 'user'], [/PerplexityBot/i, 'perplexity', 'search'], [/MistralAI-User/i, 'mistral', 'user'],
  [/meta-externalfetcher/i, 'meta', 'user'], [/meta-externalagent/i, 'meta', 'training'], [/DuckAssistBot/i, 'duckduckgo', 'search'],
  [/Amazonbot/i, 'amazon', 'training'], [/Bytespider/i, 'bytedance', 'training'], [/CCBot/i, 'commoncrawl', 'training'],
]
// Assistant sites whose links bring people here, counted as the visit's source when the
// link has no utm_source of its own. ChatGPT tags its links utm_source=chatgpt.com.
const AI_SITES = ['chatgpt.com', 'perplexity.ai', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com', 'chat.mistral.ai', 'chat.deepseek.com', 'grok.com']

// ChatGPT agent browses with a Chrome user agent but signs its requests (Web Bot Auth).
// ponytail: the header is not verified, add signature checks if these counts drive decisions.
function aiAgent(request) {
  if (/^"?https:\/\/chatgpt\.com/.test(request.headers.get('signature-agent') || '')) return ['openai', 'agent']
  const userAgent = request.headers.get('user-agent') || ''
  return AI_AGENTS.find(([pattern]) => pattern.test(userAgent))?.slice(1) ?? null
}
// Owner opt-out cookie: only ever set when visiting ?notrack=1 (cleared by ?notrack=0).
const NOTRACK_COOKIE = /(?:^|;\s*)darksol_notrack=1(?:;|$)/

export default function middleware(request) {
  const token = process.env.TRAFFIC_INGEST_TOKEN
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/$/, '') || '/'
  const routeView = path === '/api/page-view', productEvent = path === '/api/event'
  const beacon = routeView || productEvent
  // Preserve the docs rewrite even when traffic collection is skipped.
  const docsRoot = url.hostname === 'docs.darksol.app' && path === '/'
  const response = beacon ? new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
    : docsRoot ? rewrite(new URL('/docs/index.html', request.url)) : next()
  const siteHost = ['darksol.app', 'docs.darksol.app'].includes(url.hostname)
  const notrackParam = !beacon && siteHost && request.method === 'GET' ? url.searchParams.get('notrack') : null
  if (notrackParam === '1') response.headers.append('Set-Cookie', 'darksol_notrack=1; Path=/; Domain=.darksol.app; Max-Age=31536000; Secure; SameSite=Lax')
  else if (notrackParam === '0') response.headers.append('Set-Cookie', 'darksol_notrack=; Path=/; Domain=.darksol.app; Max-Age=0; Secure; SameSite=Lax')
  const ignoredOwner = notrackParam === '1' || (notrackParam !== '0' && NOTRACK_COOKIE.test(request.headers.get('cookie') || ''))
  const page = productEvent ? null : routeView ? url.searchParams.get('page')
    : docsRoot || ['/docs', '/docs/index.html'].includes(path) ? '/docs'
    : url.hostname !== 'darksol.app' ? null
    : ['/', '/analytics', '/payment-links'].includes(path) ? path
    : /^\/trace(?:\/|$)/.test(path) ? '/trace'
    : /^\/pay\/[a-f0-9]{64}$/.test(path) ? '/pay' : null
  const params = [...url.searchParams]
  const event = productEvent && url.searchParams.get('e')
  const validEvent = productEvent && EVENT.test(event || '') && params.length <= 9 && new Set(params.map(([key]) => key)).size === params.length
    && params.every(([key, value]) => key === 'e' || (KEY.test(key) && VALUE.test(value)))
  // Terminate every beacon request here, including ignored ones. Only a
  // same-origin POST with bounded categories can increment a counter.
  if (beacon && (request.method !== 'POST' || url.hostname !== 'darksol.app'
    || request.headers.get('origin') !== 'https://darksol.app'
    || (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')
    || (routeView && (url.searchParams.size !== 1 || !['/', '/analytics', '/payment-links', '/trace', '/pay'].includes(page)))
    || (productEvent && !validEvent) || aiAgent(request))) return response
  // Any client reading llms.txt counts, named or not; an AI fetcher counts on a page.
  const llms = path === '/llms.txt', agent = !beacon && aiAgent(request), ai = llms || agent
  if (process.env.VERCEL_ENV !== 'production' || !/^[a-f0-9]{64}$/.test(token || '')
    || !siteHost || !(page || validEvent || llms) || ignoredOwner
    || (!beacon && (request.method !== 'GET' || (!ai && !request.headers.get('accept')?.includes('text/html'))))
    || /prefetch|prerender/i.test(`${request.headers.get('purpose')} ${request.headers.get('sec-purpose')}`)
    || (!ai && /bot|crawler|spider|headless|preview/i.test(request.headers.get('user-agent') || ''))
    || request.headers.get('dnt') === '1' || request.headers.get('sec-gpc') === '1') return response
  // Vercel supplies the country header at the edge. Never forward the visitor's IP,
  // headers, URL, payment ID, transaction signature, referrer or user agent; an
  // event goes without even the country. An AI fetcher goes as its company and kind
  // from AI_AGENTS, a referrer only as a listed AI_SITES name.
  const country = request.headers.get('x-vercel-ip-country') || 'ZZ'
  const tag = (name) => { const value = url.searchParams.get(name)?.trim().toLowerCase(); return value && CAMPAIGN_TAG.test(value) ? value : null }
  const referrer = /^https:\/\/(?:www\.)?([^/:?#]+)/.exec(request.headers.get('referer') || '')?.[1]
  const utmSource = !beacon && tag('utm_source'), campaign = utmSource && tag('utm_campaign')
  const source = utmSource || (!beacon && AI_SITES.includes(referrer) && referrer)
  const [endpoint, body] = ai
    ? ['events', { event: 'ai_visit', props: { ...agent && { agent: agent[0], kind: agent[1] }, page: llms ? 'llms_txt' : page.slice(1).replace('-', '_') || 'home' } }]
    : productEvent ? ['events', { event, props: Object.fromEntries(params.filter(([key]) => key !== 'e')) }]
    : ['traffic', { country: /^[A-Z]{2}$/.test(country) ? country : 'ZZ', page, ...source && { source }, ...campaign && { campaign } }]
  waitUntil(fetch(`https://api.darksol.app/internal/${endpoint}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(3000), redirect: 'error',
  }).then((response) => {
    if (!response.ok) console.warn('Traffic counter unavailable')
  }).catch(() => { console.warn('Traffic counter unavailable') }))
  return response
}
