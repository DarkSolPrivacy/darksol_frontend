// The app renders in the browser, so without this every URL answers with an
// empty <div id="root">: search crawlers and AI assistants, which do not run
// JavaScript, see a title and nothing else. This plugin writes a plain-text
// summary into that div at build time (React replaces it on mount) and emits one
// HTML file per public page with its own title, description and canonical.
// vercel.json maps each route to its file. Keep the text in step with
// public/docs/index.html and public/llms.txt.

const LINKS = `
<h2>More about DarkSol</h2>
<ul>
  <li><a href="https://darksol.app/">Private transfer</a>: send SOL, USDC or USDT through a privacy pool.</li>
  <li><a href="https://darksol.app/payment-links">Payment links</a>: private invoices.</li>
  <li><a href="https://darksol.app/trace">Trace</a>: check whether a withdrawal can be traced.</li>
  <li><a href="https://darksol.app/analytics">Pool privacy</a>: how traceable each pool's withdrawals are.</li>
  <li><a href="https://docs.darksol.app/">Documentation</a>: private transfers, the privacy meter, payment links, the red team and architecture.</li>
  <li><a href="https://darksol.app/llms.txt">llms.txt</a>: a plain-text summary of DarkSol for AI assistants.</li>
  <li><a href="https://x.com/DarkSolapp">X</a>, <a href="https://t.me/darksolapp">Telegram</a>, <a href="https://github.com/DarkSolPrivacy/darksol_frontend">GitHub</a>.</li>
</ul>`

const PAGES = [
  {
    path: '/',
    file: 'index.html',
    body: `
<h1>DarkSol: send and receive privately on Solana</h1>
<p>DarkSol is a non-custodial private payments app and privacy aggregator for Solana mainnet. It lets you send and receive SOL, USDC, and USDT privately by comparing live pool activity across Privacy Cash, Cloak, Umbra v2, and legacy Umbra v1—then routing your transfer through the pool and timing that give your exact amount the strongest anonymity, instead of guessing a single pool.</p>
<p>With DarkSol you can send privately to one or multiple recipients (with optional 6, 12, or 24-hour delays, token swaps on delivery, and cross-chain bridging), receive privately through Payment Links without revealing your wallet address, and check any withdrawal's traceability yourself with the public-data Trace tool.</p>
<h2>Trust, custody and verification</h2>
<p>DarkSol does not run its own shielded pool and never holds your funds. Your wallet approves every fund-moving transaction directly to the chosen underlying pool protocol (Privacy Cash, Cloak, Umbra v2, or Umbra v1), which holds the shielded funds. The frontend source code is open-source at <a href="https://github.com/DarkSolPrivacy/darksol_frontend">github.com/DarkSolPrivacy/darksol_frontend</a>. DarkSol (darksol.app) has no token and is unrelated to Dark Protocol.</p>
<h2>How a private transfer works</h2>
<ol>
  <li>Enter: choose a token (SOL, USDC or USDT), an amount and one or more recipients.</li>
  <li>Compare: DarkSol compares measured privacy, pool size vs. your amount, recent flows, fees and your settings across the pools and suggests an option—refusing routes that would not stay private.</li>
  <li>Deposit: your wallet approves one deposit directly into the selected pool.</li>
  <li>Deliver: the funds leave the pool separately to your recipient, so the payment is not directly linked to your wallet.</li>
</ol>
<h2>Supported pools</h2>
<ul>
  <li>Privacy Cash: SOL, USDC, USDT. Several recipients, waits, swaps, bridging to Ethereum, BNB Chain, Base, Polygon or Bitcoin.</li>
  <li>Cloak: SOL, USDC, USDT. One recipient, swaps from SOL.</li>
  <li>Umbra v2: SOL, USDC, USDT. One recipient, swap from SOL through Jupiter.</li>
  <li>Umbra v1 (legacy): SOL, USDC, USDT. One recipient.</li>
</ul>
<p>Every pool can also keep part of a deposit shielded, shield without sending, and pay from funds already shielded. Each pool charges its own withdrawal fee, shown before you send.</p>
<h2>How privacy is measured</h2>
<p>The send-page privacy meter reports how often hypothetical sends escape DarkSol's own forensic tracing tools when replayed against recorded pool history: 300 simulated trials per scenario over up to 90 days of history, shown as one to five bars (four or five count as private). It also tests waiting 6, 12 or 24 hours before the withdrawal and keeping a remainder shielded, and suggests those when they measurably help. The score is an estimate of resistance to known attacks on public data, not a mathematical guarantee of anonymity.</p>
<h2>What DarkSol can see</h2>
<p>To compare routes and run simulations, the browser sends the token, the amount and how it is split between recipients. Wallet and recipient addresses are not part of route planning, and the simulation service does not log or keep amounts. Deposits and withdrawals are public Solana transactions, as with any privacy pool.</p>
${LINKS}`,
  },
  {
    path: '/trace',
    file: 'trace.html',
    title: 'Trace a withdrawal – DarkSol',
    description: 'See how easily a Solana privacy pool withdrawal can be traced back to its depositor using public on-chain data.',
    body: `
<h1>Trace a privacy-pool withdrawal</h1>
<p>The DarkSol Trace page is a free public-data forensic tool. Paste the transaction hash or Solscan link of a withdrawal from Privacy Cash, Cloak or Umbra v2 on Solana to see how easily public timing, amount, and pool patterns can link it back to its depositor — along with surrounding exchanges, casinos, bridges, and DEXs.</p>
<h2>What a trace shows</h2>
<ul>
  <li>Verdict: Exposed, Likely exposed, or Unlinked.</li>
  <li>Visual flow: depositor, pool hop, recipient, and adjacent known public services.</li>
  <li>Candidates: depositor wallets ranked from strongest to possible.</li>
</ul>
<h2>Scope</h2>
<p>DarkSol analyzes public Solana data only and does not break zero-knowledge cryptography. A match is a forensic inference, not proof of ownership, and finding no match does not guarantee anonymity.</p>
${LINKS}`,
  },
  {
    path: '/analytics',
    file: 'analytics.html',
    title: 'Pool privacy – DarkSol',
    description: 'How often withdrawals from Solana privacy pools point to one wallet, and the live flows of each pool.',
    body: `
<h1>Pool privacy: how traceable are Solana privacy pools?</h1>
<p>This DarkSol page shows live, measured privacy statistics for Solana privacy pools (Privacy Cash, Cloak, Umbra v2 and Umbra v1) for SOL, USDC and USDT. The figures load in the browser from DarkSol's indexers, so they are not part of this static text.</p>
<ul>
  <li>How often each pool's withdrawals point to one depositor wallet (a strongest candidate), and by which linking rule.</li>
  <li>Pool balances, deposits, withdrawals and recent flows over time.</li>
  <li>Recent pool activity.</li>
</ul>
<p>The analysis uses only public on-chain data and the same rules as the <a href="https://darksol.app/trace">Trace</a> tool. A suspected link is an inference, not proof of ownership.</p>
${LINKS}`,
  },
  {
    path: '/payment-links',
    file: 'payment-links.html',
    title: 'Payment links – DarkSol',
    description: 'Create private payment links and track your invoices with DarkSol.',
    body: `
<h1>Private payment links on Solana</h1>
<p>A DarkSol payment link is an invoice whose funds land in a privacy pool instead of your wallet. The payer connects any Solana wallet and deposits straight into the pool; only your wallet can collect what arrives, to any address you choose. The link does not contain or reveal your wallet address.</p>
<ol>
  <li>Create: choose a pool, token and amount, plus an optional reference. Your wallet signs two messages that never move funds.</li>
  <li>Share: each invoice gets its own link, darksol.app/pay/&lt;id&gt;.</li>
  <li>Pay: the payer approves one deposit into the pool.</li>
  <li>Collect: enter any destination address; the pool's relayer submits the withdrawal.</li>
</ol>
<p>Payment links work with Privacy Cash and Cloak for SOL, USDC and USDT on Solana mainnet. Cloak requires at least 0.01 SOL or 1 USDC/USDT per payment.</p>
<h2>What DarkSol stores</h2>
<p>The payment-link service stores an anonymous merchant ID, the invoice terms, note commitments, encrypted notes and payment status. It never receives your wallet address, wallet signatures, note spending keys, or where you collect to. The payer's deposit is a public Solana transaction. Links are tied to your wallet, not to one browser, so the same wallet finds them on any device.</p>
${LINKS}`,
  },
]

// Out of sight for people while the app loads, still in the HTML for anything
// that reads it without running scripts. Not display:none, which some text
// extractors skip.
const HIDDEN = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap'
// The empty div in the source, or one this plugin already filled.
const ROOT = /<div id="root">(?:[\s\S]*?<!--\/static-->)?<\/div>/
const escape = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

function render(html, page) {
  if (!ROOT.test(html)) throw new Error('static-pages: <div id="root"> not found in index.html')
  const out = html.replace(ROOT, () => `<div id="root"><div style="${HIDDEN}">${page.body}\n</div><!--/static--></div>`)
  if (page.path === '/') return out
  const url = `https://darksol.app${page.path}`
  return out
    .replace(/<title>[^<]*<\/title>/, () => `<title>${page.title}</title>`)
    .replace(/(<meta name="description" content=")[^"]*/, (_, head) => head + escape(page.description))
    .replace(/(<link rel="canonical" href=")[^"]*/, (_, head) => head + url)
    .replace(/(<meta property="og:url" content=")[^"]*/, (_, head) => head + url)
    .replace(/(<meta property="og:title" content=")[^"]*/, (_, head) => head + escape(page.title))
    .replace(/(<meta property="og:description" content=")[^"]*/, (_, head) => head + escape(page.description))
    .replace(/(<meta name="twitter:title" content=")[^"]*/, (_, head) => head + escape(page.title))
    .replace(/(<meta name="twitter:description" content=")[^"]*/, (_, head) => head + escape(page.description))
}

export function staticPages() {
  return {
    name: 'darksol-static-pages',
    transformIndexHtml: { order: 'pre', handler: (html) => render(html, PAGES[0]) },
    // Runs after Vite has written the built index.html into the bundle, so the
    // copies carry the same hashed script and style tags.
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const index = bundle['index.html']
        if (!index) return
        for (const page of PAGES.slice(1)) this.emitFile({ type: 'asset', fileName: page.file, source: render(String(index.source), page) })
      },
    },
  }
}
