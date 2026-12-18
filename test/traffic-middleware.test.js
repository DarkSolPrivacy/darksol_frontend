import test from 'node:test'
import assert from 'node:assert/strict'
import middleware, { config } from '../middleware.js'

test('traffic counts document requests without forwarding identifying data or blocking the page', async (t) => {
  t.mock.property(process, 'env', { ...process.env, VERCEL_ENV: 'production', TRAFFIC_INGEST_TOKEN: 'a'.repeat(64) })
  assert.ok(config.matcher.includes('/trace/:path*'))
  assert.ok(config.matcher.includes('/docs/:path*'))
  const requests = [], pending = []
  const key = Symbol.for('@vercel/request-context'), original = globalThis[key]
  globalThis[key] = { get: () => ({ waitUntil: (promise) => pending.push(promise) }) }
  t.after(() => { if (original) globalThis[key] = original; else delete globalThis[key] })
  t.mock.method(globalThis, 'fetch', async (url, options) => { requests.push({ url, ...options }); return new Response(null, { status: 204 }) })
  const request = (path = '/', headers = {}, method = 'GET') => new Request(`https://darksol.app${path}`, {
    method, headers: { accept: 'text/html', 'user-agent': 'Mozilla/5.0', 'x-vercel-ip-country': 'ES',
      cookie: 'wallet=secret', 'x-forwarded-for': '192.0.2.3', referer: 'https://example.org/private', ...headers },
  })
  const response = middleware(request(`/pay/${'c'.repeat(64)}?wallet=secret#recovery`))
  assert.equal(response.headers.get('x-middleware-next'), '1')
  assert.equal(response.headers.get('set-cookie'), null)
  await Promise.all(pending)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://api.darksol.app/internal/traffic')
  assert.deepEqual(JSON.parse(requests[0].body), { country: 'ES', page: '/pay' })
  assert.deepEqual(requests[0].headers, { Authorization: `Bearer ${'a'.repeat(64)}`, 'Content-Type': 'application/json' })
  assert.equal(JSON.stringify(requests).includes('secret'), false)
  assert.equal(JSON.stringify(requests).includes('192.0.2.3'), false)
  for (const req of [request('/api/summary'), request('/admin-stats'), request('/assets/app.js'), request('/pay/not-an-invoice'),
    request('/', {}, 'POST'), request('/', {}, 'HEAD'), request('/', { accept: 'application/json' }),
    request('/', { 'sec-purpose': 'prefetch;prerender' }), request('/', { 'user-agent': 'Googlebot' }),
    request('/', { dnt: '1' }), request('/', { 'sec-gpc': '1' }), new Request('https://preview.vercel.app/', { headers: { accept: 'text/html' } })]) middleware(req)
  assert.equal(requests.length, 1)
  process.env.VERCEL_ENV = 'preview'; middleware(request()); assert.equal(requests.length, 1)
  process.env.VERCEL_ENV = 'production'; process.env.TRAFFIC_INGEST_TOKEN = ''; middleware(request()); assert.equal(requests.length, 1)
  process.env.TRAFFIC_INGEST_TOKEN = 'a'.repeat(64)
  middleware(request('/analytics', { 'x-vercel-ip-country': 'invalid' }))
  assert.deepEqual(JSON.parse(requests.at(-1).body), { country: 'ZZ', page: '/analytics' })
  for (const page of ['/', '/payment-links', '/analytics', '/trace', '/docs']) {
    middleware(request(`${page}?secret=hidden`))
    assert.deepEqual(JSON.parse(requests.at(-1).body), { country: 'ES', page })
  }
  t.mock.method(console, 'warn', () => {})
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  assert.equal(middleware(request('/payment-links')).headers.get('x-middleware-next'), '1')
  await Promise.all(pending)
})

test('docs and trace count normalized page loads while preserving rewrites and privacy exclusions', async (t) => {
  t.mock.property(process, 'env', { ...process.env, VERCEL_ENV: 'production', TRAFFIC_INGEST_TOKEN: 'a'.repeat(64) })
  assert.ok(config.matcher.includes('/trace/:path*'))
  assert.ok(config.matcher.includes('/docs/:path*'))
  const requests = [], pending = []
  const key = Symbol.for('@vercel/request-context'), original = globalThis[key]
  globalThis[key] = { get: () => ({ waitUntil: promise => pending.push(promise) }) }
  t.after(() => { if (original) globalThis[key] = original; else delete globalThis[key] })
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body)); return new Response(null, { status: 204 })
  })
  const visit = (url, headers = {}) => middleware(new Request(url, { headers: { accept: 'text/html', ...headers } }))
  const response = visit('https://docs.darksol.app/?ref=secret')
  assert.equal(response.headers.get('x-middleware-rewrite'), 'https://docs.darksol.app/docs/index.html')
  assert.deepEqual(requests.at(-1), { country: 'ZZ', page: '/docs' })
  for (const url of ['https://darksol.app/docs/', 'https://darksol.app/docs/index.html', 'https://docs.darksol.app/docs/']) {
    visit(url); assert.deepEqual(requests.at(-1), { country: 'ZZ', page: '/docs' })
  }
  for (const url of ['https://darksol.app/trace', 'https://darksol.app/trace/', 'https://darksol.app/trace/secret?wallet=secret']) {
    visit(url); assert.deepEqual(requests.at(-1), { country: 'ZZ', page: '/trace' })
  }
  const counted = requests.length
  for (const url of ['https://preview.vercel.app/docs', 'https://docs.darksol.app.evil.test/',
    'https://docs.darksol.app/docs/styles.css', 'https://docs.darksol.app/api/summary', 'https://docs.darksol.app/trace']) visit(url)
  for (const headers of [{ dnt: '1' }, { 'sec-gpc': '1' }, { 'user-agent': 'Googlebot' }, { 'sec-purpose': 'prefetch' }]) {
    assert.equal(visit('https://docs.darksol.app/', headers).headers.get('x-middleware-rewrite'), 'https://docs.darksol.app/docs/index.html')
    visit('https://darksol.app/trace', headers)
  }
  process.env.TRAFFIC_INGEST_TOKEN = ''
  assert.equal(visit('https://docs.darksol.app/').headers.get('x-middleware-rewrite'), 'https://docs.darksol.app/docs/index.html')
  assert.equal(requests.length, counted)
  assert.equal(JSON.stringify(requests).includes('secret'), false)
  await Promise.all(pending)
})

test('in-app page views count once with bounded categories and never proxy or forward identifying data', async (t) => {
  t.mock.property(process, 'env', { ...process.env, VERCEL_ENV: 'production', TRAFFIC_INGEST_TOKEN: 'a'.repeat(64) })
  assert.ok(config.matcher.includes('/api/page-view'))
  const requests = [], pending = []
  const key = Symbol.for('@vercel/request-context'), original = globalThis[key]
  globalThis[key] = { get: () => ({ waitUntil: promise => pending.push(promise) }) }
  t.after(() => { if (original) globalThis[key] = original; else delete globalThis[key] })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, ...options }); return new Response(null, { status: 204 })
  })
  const request = (query = 'page=%2Ftrace', headers = {}, method = 'POST', host = 'darksol.app') =>
    new Request(`https://${host}/api/page-view?${query}`, { method, headers: {
      origin: 'https://darksol.app', 'sec-fetch-site': 'same-origin', 'x-vercel-ip-country': 'ES',
      cookie: 'wallet=secret', 'x-forwarded-for': '192.0.2.3', referer: 'https://darksol.app/trace/secret',
      ...headers,
    } })
  function invoke(req) {
    const response = middleware(req)
    assert.equal(response.status, 204)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-middleware-next'), null)
    assert.equal(response.headers.get('x-middleware-rewrite'), null)
    assert.equal(response.headers.get('set-cookie'), null)
    return response
  }
  for (const page of ['/', '/analytics', '/payment-links', '/trace', '/pay']) {
    const before = requests.length
    assert.equal(await invoke(request(`page=${encodeURIComponent(page)}`)).text(), '')
    assert.equal(requests.length, before + 1)
    assert.equal(requests.at(-1).url, 'https://api.darksol.app/internal/traffic')
    assert.deepEqual(JSON.parse(requests.at(-1).body), { country: 'ES', page })
    assert.deepEqual(requests.at(-1).headers, { Authorization: `Bearer ${'a'.repeat(64)}`, 'Content-Type': 'application/json' })
  }
  invoke(new Request('https://darksol.app/api/page-view?page=%2Ftrace', { method: 'POST', headers: { origin: 'https://darksol.app' } }))
  assert.deepEqual(JSON.parse(requests.at(-1).body), { country: 'ZZ', page: '/trace' })
  const counted = requests.length
  for (const query of ['', 'page=', 'page=%2Fdocs', 'page=%2Ftrace%2Fsecret',
    `page=%2Fpay%2F${'c'.repeat(64)}`, 'page=%2Ftrace&wallet=secret', 'page=%2Ftrace&page=%2Ftrace',
    'page=%2Ftrace&page=%2Fpay', 'unknown=%2Ftrace']) invoke(request(query))
  for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']) invoke(request(undefined, {}, method))
  for (const headers of [
    { origin: 'https://evil.test' }, { origin: 'https://docs.darksol.app' }, { origin: 'null' },
    { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' },
    { dnt: '1' }, { 'sec-gpc': '1' }, { 'user-agent': 'HeadlessChrome' }, { 'user-agent': 'Googlebot' },
    { purpose: 'prefetch' }, { 'sec-purpose': 'prerender' },
  ]) invoke(request(undefined, headers))
  invoke(new Request('https://darksol.app/api/page-view?page=%2Ftrace', { method: 'POST' }))
  for (const host of ['docs.darksol.app', 'preview.vercel.app', 'darksol.app.evil.test']) invoke(request(undefined, {}, 'POST', host))
  process.env.VERCEL_ENV = 'preview'; invoke(request())
  process.env.VERCEL_ENV = 'production'; process.env.TRAFFIC_INGEST_TOKEN = ''; invoke(request())
  assert.equal(requests.length, counted)
  assert.equal(JSON.stringify(requests).includes('secret'), false)
  assert.equal(JSON.stringify(requests).includes('192.0.2.3'), false)
  await Promise.all(pending)
})

test('product events forward one bounded event without the country, and only from the site itself', async (t) => {
  t.mock.property(process, 'env', { ...process.env, VERCEL_ENV: 'production', TRAFFIC_INGEST_TOKEN: 'a'.repeat(64) })
  assert.ok(config.matcher.includes('/api/event'))
  const requests = [], pending = []
  const key = Symbol.for('@vercel/request-context'), original = globalThis[key]
  globalThis[key] = { get: () => ({ waitUntil: promise => pending.push(promise) }) }
  t.after(() => { if (original) globalThis[key] = original; else delete globalThis[key] })
  t.mock.method(globalThis, 'fetch', async (url, options) => { requests.push({ url, ...options }); return new Response(null, { status: 204 }) })
  const request = (query, headers = {}, method = 'POST', host = 'darksol.app') => new Request(`https://${host}/api/event?${query}`, { method, headers: {
    origin: 'https://darksol.app', 'sec-fetch-site': 'same-origin', 'x-vercel-ip-country': 'ES', 'x-forwarded-for': '192.0.2.3', ...headers,
  } })
  const invoke = (req) => { const response = middleware(req); assert.equal(response.status, 204); assert.equal(response.headers.get('x-middleware-next'), null) }
  invoke(request('e=send_completed&kind=swap&protocol=umbrav2&mode=keep&recipients=one'))
  assert.equal(requests.at(-1).url, 'https://api.darksol.app/internal/events')
  assert.deepEqual(JSON.parse(requests.at(-1).body), { event: 'send_completed', props: { kind: 'swap', protocol: 'umbrav2', mode: 'keep', recipients: 'one' } })
  assert.deepEqual(requests.at(-1).headers, { Authorization: `Bearer ${'a'.repeat(64)}`, 'Content-Type': 'application/json' })
  invoke(request('e=route_details_opened'))
  assert.deepEqual(JSON.parse(requests.at(-1).body), { event: 'route_details_opened', props: {} })
  const counted = requests.length
  for (const query of ['', 'e=', 'e=Send', 'e=send_completed&e=send_failed', 'e=send_completed&kind=swap&kind=send', 'kind=swap',
    'e=send_completed&wallet=7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', 'e=send_completed&amount=1.5', 'e=send_completed&Kind=swap',
    `e=send_completed&${[...'abcdefghi'].map((name) => `${name}=x`).join('&')}`, `e=${'a'.repeat(41)}`]) invoke(request(query))
  for (const method of ['GET', 'HEAD', 'PUT']) invoke(request('e=send_completed', {}, method))
  for (const headers of [{ origin: 'https://evil.test' }, { 'sec-fetch-site': 'cross-site' }, { dnt: '1' }, { 'sec-gpc': '1' }, { 'user-agent': 'HeadlessChrome' }]) {
    invoke(request('e=send_completed', headers))
  }
  for (const host of ['docs.darksol.app', 'preview.vercel.app']) invoke(request('e=send_completed', {}, 'POST', host))
  process.env.VERCEL_ENV = 'preview'; invoke(request('e=send_completed'))
  assert.equal(requests.length, counted)
  assert.equal(JSON.stringify(requests).includes('ES'), false)
  assert.equal(JSON.stringify(requests).includes('192.0.2.3'), false)
  await Promise.all(pending)
})

test('campaign tags on a page load are forwarded lowercased, and only in the accepted shape', async (t) => {
  t.mock.property(process, 'env', { ...process.env, VERCEL_ENV: 'production', TRAFFIC_INGEST_TOKEN: 'a'.repeat(64) })
  const requests = [], pending = []
  const key = Symbol.for('@vercel/request-context'), original = globalThis[key]
  globalThis[key] = { get: () => ({ waitUntil: promise => pending.push(promise) }) }
  t.after(() => { if (original) globalThis[key] = original; else delete globalThis[key] })
  t.mock.method(globalThis, 'fetch', async (_url, options) => { requests.push(JSON.parse(options.body)); return new Response(null, { status: 204 }) })
  const visit = (url) => middleware(new Request(url, { headers: { accept: 'text/html', 'x-vercel-ip-country': 'ES' } }))
  visit('https://darksol.app/?utm_source=X&utm_campaign=privacy_comparison&utm_medium=social&ref=secret')
  assert.deepEqual(requests.at(-1), { country: 'ES', page: '/', source: 'x', campaign: 'privacy_comparison' })
  visit('https://darksol.app/payment-links?utm_source=conference')
  assert.deepEqual(requests.at(-1), { country: 'ES', page: '/payment-links', source: 'conference' })
  for (const query of ['utm_campaign=launch', 'utm_source=has%20space&utm_campaign=launch', `utm_source=${'x'.repeat(41)}`, 'utm_source=-x']) {
    visit(`https://darksol.app/?${query}`)
    assert.deepEqual(requests.at(-1), { country: 'ES', page: '/' })
  }
  visit('https://darksol.app/?utm_source=x&utm_campaign=Has%20Space')
  assert.deepEqual(requests.at(-1), { country: 'ES', page: '/', source: 'x' })
  assert.equal(JSON.stringify(requests).includes('secret'), false)
  assert.equal(JSON.stringify(requests).includes('social'), false)
  await Promise.all(pending)
})

test('a visit from a listed AI assistant site counts the site as its source, never the referrer', async (t) => {
  t.mock.property(process, 'env', { ...process.env, VERCEL_ENV: 'production', TRAFFIC_INGEST_TOKEN: 'a'.repeat(64) })
  const requests = [], pending = []
  const key = Symbol.for('@vercel/request-context'), original = globalThis[key]
  globalThis[key] = { get: () => ({ waitUntil: promise => pending.push(promise) }) }
  t.after(() => { if (original) globalThis[key] = original; else delete globalThis[key] })
  t.mock.method(globalThis, 'fetch', async (_url, options) => { requests.push(JSON.parse(options.body)); return new Response(null, { status: 204 }) })
  const visit = (path, referer) => middleware(new Request(`https://darksol.app${path}`, { headers: { accept: 'text/html', 'x-vercel-ip-country': 'ES', referer } }))
  visit('/', 'https://www.perplexity.ai/search/secret')
  assert.deepEqual(requests.at(-1), { country: 'ES', page: '/', source: 'perplexity.ai' })
  visit('/trace/secret', 'https://claude.ai/chat/secret')
  assert.deepEqual(requests.at(-1), { country: 'ES', page: '/trace', source: 'claude.ai' })
  visit('/?utm_source=x', 'https://gemini.google.com/')
  assert.deepEqual(requests.at(-1), { country: 'ES', page: '/', source: 'x' })
  visit('/?utm_campaign=launch', 'https://chatgpt.com/')
  assert.deepEqual(requests.at(-1), { country: 'ES', page: '/', source: 'chatgpt.com' })
  for (const referer of ['https://perplexity.ai.evil.test/', 'https://evil.test/claude.ai', 'http://claude.ai/', 'https://example.org/']) {
    visit('/', referer)
    assert.deepEqual(requests.at(-1), { country: 'ES', page: '/' })
  }
  assert.equal(JSON.stringify(requests).includes('secret'), false)
  await Promise.all(pending)
})

test('AI fetchers and llms.txt reads count as ai_visit with bounded categories, never as visits', async (t) => {
  t.mock.property(process, 'env', { ...process.env, VERCEL_ENV: 'production', TRAFFIC_INGEST_TOKEN: 'a'.repeat(64) })
  assert.ok(config.matcher.includes('/llms.txt'))
  const requests = [], pending = []
  const key = Symbol.for('@vercel/request-context'), original = globalThis[key]
  globalThis[key] = { get: () => ({ waitUntil: promise => pending.push(promise) }) }
  t.after(() => { if (original) globalThis[key] = original; else delete globalThis[key] })
  t.mock.method(globalThis, 'fetch', async (url, options) => { requests.push({ url, ...JSON.parse(options.body) }); return new Response(null, { status: 204 }) })
  const visit = (path, headers = {}, host = 'darksol.app') => middleware(new Request(`https://${host}${path}`, {
    headers: { accept: '*/*', 'x-vercel-ip-country': 'ES', 'x-forwarded-for': '192.0.2.3', ...headers } }))
  const ai = (props) => ({ url: 'https://api.darksol.app/internal/events', event: 'ai_visit', props })
  const claude = { 'user-agent': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)' }
  assert.equal(visit('/trace/secret', claude).headers.get('x-middleware-next'), '1')
  assert.deepEqual(requests.at(-1), ai({ agent: 'anthropic', kind: 'user', page: 'trace' }))
  visit('/payment-links', { 'user-agent': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.1; +https://openai.com/gptbot' })
  assert.deepEqual(requests.at(-1), ai({ agent: 'openai', kind: 'training', page: 'payment_links' }))
  visit('/docs', { 'user-agent': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot', accept: 'text/html' })
  assert.deepEqual(requests.at(-1), ai({ agent: 'openai', kind: 'user', page: 'docs' }))
  visit('/', { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/138.0.0.0 Safari/537.36', 'signature-agent': '"https://chatgpt.com"' })
  assert.deepEqual(requests.at(-1), ai({ agent: 'openai', kind: 'agent', page: 'home' }))
  visit(`/pay/${'c'.repeat(64)}`, { 'user-agent': 'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)' })
  assert.deepEqual(requests.at(-1), ai({ agent: 'perplexity', kind: 'search', page: 'pay' }))
  visit('/llms.txt', { 'user-agent': 'curl/8.5.0' })
  assert.deepEqual(requests.at(-1), ai({ page: 'llms_txt' }))
  visit('/llms.txt', claude, 'docs.darksol.app')
  assert.deepEqual(requests.at(-1), ai({ agent: 'anthropic', kind: 'user', page: 'llms_txt' }))
  const counted = requests.length
  for (const [path, headers, host] of [['/docs/styles.css', claude], ['/api/summary', claude], ['/pay/not-an-invoice', claude],
    ['/llms.txt', { dnt: '1' }], ['/llms.txt', { 'sec-gpc': '1' }], ['/llms.txt', {}, 'preview.vercel.app'], ['/', claude, 'preview.vercel.app'],
    ['/', { 'user-agent': 'Googlebot' }], ['/', { 'user-agent': 'Mozilla/5.0', 'signature-agent': '"https://evil.test"' }]]) visit(path, headers, host)
  middleware(new Request('https://darksol.app/llms.txt', { method: 'HEAD' }))
  // A signed or named agent's in-app navigation is not a person's page view either.
  for (const headers of [{ 'signature-agent': '"https://chatgpt.com"' }, claude]) {
    const response = middleware(new Request('https://darksol.app/api/page-view?page=%2Ftrace', { method: 'POST', headers: { origin: 'https://darksol.app', ...headers } }))
    assert.equal(response.status, 204)
  }
  assert.equal(requests.length, counted)
  process.env.VERCEL_ENV = 'preview'; visit('/llms.txt'); assert.equal(requests.length, counted)
  assert.equal(JSON.stringify(requests).includes('secret'), false)
  assert.equal(JSON.stringify(requests).includes('ES'), false)
  assert.equal(JSON.stringify(requests).includes('192.0.2.3'), false)
  await Promise.all(pending)
})

test('?notrack=1 sets an opt-out cookie, ignores visits/events, and ?notrack=0 re-enables counting', async (t) => {
  t.mock.property(process, 'env', { ...process, VERCEL_ENV: 'production', TRAFFIC_INGEST_TOKEN: 'a'.repeat(64) })
  const requests = [], pending = []
  const key = Symbol.for('@vercel/request-context'), original = globalThis[key]
  globalThis[key] = { get: () => ({ waitUntil: (promise) => pending.push(promise) }) }
  t.after(() => { if (original) globalThis[key] = original; else delete globalThis[key] })
  t.mock.method(globalThis, 'fetch', async (url, options) => { requests.push({ url, body: JSON.parse(options.body) }); return new Response(null, { status: 204 }) })
  const get = (url, headers = {}) => middleware(new Request(url, { headers: { accept: 'text/html', 'x-vercel-ip-country': 'ES', ...headers } }))

  // Normal visit sets no cookie and counts.
  const normal = get('https://darksol.app/')
  assert.equal(normal.headers.get('set-cookie'), null)
  assert.equal(requests.length, 1)

  // ?notrack=1 sets Domain=.darksol.app opt-out cookie and skips counting.
  const optOut = get('https://darksol.app/?notrack=1&utm_source=test')
  assert.match(optOut.headers.get('set-cookie'), /^darksol_notrack=1; Path=\/; Domain=\.darksol\.app; Max-Age=31536000; Secure; SameSite=Lax$/)
  assert.equal(requests.length, 1)

  // Subsequent visits (including docs.darksol.app) and beacons with the cookie are ignored and set no new cookie.
  const docs = get('https://docs.darksol.app/', { cookie: 'other=1; darksol_notrack=1' })
  assert.equal(docs.headers.get('x-middleware-rewrite'), 'https://docs.darksol.app/docs/index.html')
  assert.equal(docs.headers.get('set-cookie'), null)
  middleware(new Request('https://darksol.app/api/event?e=send_started', {
    method: 'POST', headers: { origin: 'https://darksol.app', 'sec-fetch-site': 'same-origin', cookie: 'darksol_notrack=1' },
  }))
  assert.equal(requests.length, 1)

  // ?notrack=0 expires the cookie and resumes counting.
  const optIn = get('https://darksol.app/?notrack=0', { cookie: 'darksol_notrack=1' })
  assert.match(optIn.headers.get('set-cookie'), /^darksol_notrack=; Path=\/; Domain=\.darksol\.app; Max-Age=0; Secure; SameSite=Lax$/)
  assert.equal(requests.length, 2)
  await Promise.all(pending)
})
