import { chains } from '../lib/chains'
import { buildSwap, getSwapQuote, slippageToBps } from '../lib/swap'
import { NATIVE_ADDRESS } from '../lib/tokens'
import { quoteLines } from '../lib/text'
import { checkAmount } from './funds'
import { ask, choose, type MenuState, needAccount, p, run, yes } from './kit'
import { showPlan } from './plan'

/** A slippage in percent, or blank for the pair's default; or why it isn't one. */
function checkSlippage(text: string): string | undefined {
  if (!text.trim()) return undefined
  try {
    slippageToBps(text.trim().replace(/%$/, ''))
    return undefined
  } catch {
    return 'A percentage from 0 to 20, like 0.5'
  }
}

/**
 * The web app's Swap page: quotes from zFi (on-chain) and, with the ETHmetal
 * API, the aggregators, best first; then the plan for the best or a chosen route.
 */
export async function swapMenu(state: MenuState): Promise<void> {
  const from = await needAccount(state)
  const native = chains[state.chain].nativeCurrency.symbol
  const tokenIn = await ask(`Sell: token symbol or address (Enter for ${native})`, { fallback: native })
  const tokenOut = await ask('Buy: token symbol or address', { placeholder: 'USDC' })
  const amount = await ask(`How much ${tokenIn.toUpperCase()} to sell`, { placeholder: '1', validate: checkAmount })
  const slippage = await ask('Slippage, in percent (blank: 0.1 between stablecoins, 0.5 with ETH or a major, else 1.0)', { optional: true, validate: checkSlippage })
  const request = { chain: state.chain, from, tokenIn, tokenOut, amount, slippage: slippage || undefined }
  const quote = await run(
    `Getting quotes for ${amount} ${tokenIn} to ${tokenOut}…`,
    () => getSwapQuote(request),
    (q) => `${q.routes.length} route${q.routes.length === 1 ? '' : 's'}; best: ${q.best.amountOut} ${q.tokenOut.symbol} through ${q.best.aggregator}`,
  )
  p.note(quoteLines(quote).join('\n'), 'Quote')
  const route = await choose('Build the swap?', [
    ...quote.routes.map((r, i) => ({ value: r.aggregator, label: `${i === 0 ? 'Best: ' : ''}${r.aggregator}`, hint: `${r.amountOut} ${quote.tokenOut.symbol}` })),
    { value: '', label: 'No, back to the menu' },
  ])
  if (!route) return
  const approveMax = quote.tokenIn.address === NATIVE_ADDRESS ? false : await yes(`If an approval is needed, approve any amount of ${quote.tokenIn.symbol} (not just this swap)?`, false)
  const plan = await run(
    `Building the swap through ${route}…`,
    // Quoted again, so the calldata is fresh.
    () => buildSwap({ ...request, slippage: quote.slippage, route, approveMax }),
    (s) => `About ${s.route.amountOut} ${s.quote.tokenOut.symbol} through ${s.route.aggregator}`,
  )
  await showPlan(plan)
}
