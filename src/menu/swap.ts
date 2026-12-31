import { chains } from '../lib/chains'
import { buildSwap, defaultSlippage, findRoute, getSwapQuote, slippageToBps, type SwapQuote } from '../lib/swap'
import { knownTokens, NATIVE_ADDRESS } from '../lib/tokens'
import { quoteLines, routeLines, routeNotes } from '../lib/text'
import { askAmount, pickHeld } from './funds'
import { ask, choose, type MenuState, needAccount, p, run, search, validator, yes } from './kit'
import { showPlan } from './plan'

/** The web app's slippage presets, in percent. */
const SLIPPAGES = ['0.02', '0.1', '0.5', '1']

/** What to buy: ETH and every known token on the chain, or any other by address. */
async function pickBuy(state: MenuState, sold: string): Promise<{ query: string; symbol: string }> {
  const { id, nativeCurrency } = chains[state.chain]
  const known = [{ address: NATIVE_ADDRESS, symbol: nativeCurrency.symbol, name: nativeCurrency.name }, ...knownTokens(id)].filter((t) => t.address !== sold)
  const picked = await search(
    'Buy which? Type to narrow the list',
    known.map((t) => ({ value: t, label: t.symbol, hint: t.address === NATIVE_ADDRESS ? t.name : `${t.name} · ${t.address}` })),
    { value: null, label: 'Another token…', hint: 'contract address' },
  )
  if (picked) return { query: picked.address, symbol: picked.symbol }
  const query = await ask('Token to buy: symbol or contract address')
  return { query, symbol: query.toUpperCase() }
}

async function pickSlippage(symbolIn: string, symbolOut: string): Promise<string> {
  const usual = defaultSlippage(symbolIn, symbolOut)
  const picked = await choose('Slippage: the most the price may move against you before the swap fails', [
    { value: usual, label: `${usual}%`, hint: 'the usual for this pair' },
    ...SLIPPAGES.filter((s) => Number(s) !== Number(usual)).map((s) => ({ value: s, label: `${s}%` })),
    { value: '', label: 'Another…' },
  ])
  return picked || ask('Slippage, in percent', { placeholder: usual, validate: validator(slippageToBps) })
}

/** The route to build, after looking inside as many as wanted: undefined for none. */
async function pickRoute(quote: SwapQuote): Promise<string | undefined> {
  const routes = quote.routes.map((r, i) => ({ value: r.aggregator, label: `${i === 0 ? 'Best: ' : ''}${r.aggregator}`, hint: [`${r.amountOut} ${quote.tokenOut.symbol}`, ...routeNotes(quote, r)].join(' · ') }))
  for (;;) {
    const next = await choose('Build the swap?', [...routes, { value: 'inspect', label: 'Look inside a route…', hint: 'who to approve, and the transaction' }, { value: '', label: 'No, back to the menu' }])
    if (next !== 'inspect') return next || undefined
    const inside = quote.routes.length === 1 ? quote.best.aggregator : await choose('Which route?', routes)
    p.note(routeLines(quote, findRoute(quote, inside), { whole: false }).join('\n'), 'Route')
  }
}

/**
 * The web app's Swap page: quotes from Uniswap's pools and zFi (on-chain) and,
 * with the ETHmetal API, the aggregators, best first; then the plan for the
 * best or a chosen route.
 */
export async function swapMenu(state: MenuState): Promise<void> {
  const from = await needAccount(state)
  const sell = await pickHeld(state, from, 'Sell which?', { ether: true })
  const buy = await pickBuy(state, sell.query)
  const amount = await askAmount(sell.symbol, sell.balance, 'to sell')
  const slippage = await pickSlippage(sell.symbol, buy.symbol)
  const request = { chain: state.chain, from, tokenIn: sell.query, tokenOut: buy.query, amount, slippage }
  const quote = await run(
    `Getting quotes for ${sell.symbol} to ${buy.symbol}…`,
    () => getSwapQuote(request),
    (q) => `${q.routes.length} route${q.routes.length === 1 ? '' : 's'}; best: ${q.best.amountOut} ${q.tokenOut.symbol} through ${q.best.aggregator}`,
  )
  p.note(quoteLines(quote).join('\n'), 'Quote')
  const route = await pickRoute(quote)
  if (!route) return
  const needsApproval = findRoute(quote, route).needsApproval !== false
  const approveMax = needsApproval ? await yes(`An approval comes first. Approve any amount of ${quote.tokenIn.symbol} (not just this swap)?`, false) : false
  const plan = await run(
    `Building the swap through ${route}…`,
    // Quoted again, so the calldata is fresh. The amount is the one that was shown, even for a share.
    () => buildSwap({ ...request, amount: quote.amountIn, route, approveMax }),
    (s) => `About ${s.route.amountOut} ${s.quote.tokenOut.symbol} through ${s.route.aggregator}`,
  )
  await showPlan(plan)
}
