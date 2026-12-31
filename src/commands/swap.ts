import { type Cli, z } from 'incur'
import { buildSwap, findRoute, getSwapQuote } from '../lib/swap'
import { planText, quoteLines, routeLines, unansweredLines } from '../lib/text'
import { explained, said, shellWord } from './explain'
import { chainFrom, chainOption, fromOption, onChain, PLAN_HINT, planOptions, planShape, readOnly, rpcOption, tokenSchema } from './shared'

const routeSchema = z.object({
  aggregator: z.string().describe('Uniswap V3, Uniswap V2, zFi, or the aggregator (kyberswap, zerox-swap…)'),
  amountOut: z.string().describe('Expected output, decimal'),
  amountOutRaw: z.string(),
  via: z.string().nullable().describe('What the route goes through: the pools, or zFi\'s winning AMM'),
  priceImpactBps: z.number().nullable().describe("How much worse the price is than a small trade's, in basis points; null when it isn't known"),
  feeBps: z.number().describe("What the route's operator takes, in basis points: already out of amountOut"),
  approvalTarget: z.string().describe('Who ERC-20 input must be approved for'),
  allowance: z.string().nullable().describe("What approvalTarget may spend of tokenIn now; null for ETH, or when it couldn't be read"),
  allowanceRaw: z.string().nullable(),
  needsApproval: z.boolean().nullable().describe("Whether an approval has to come first; null when the allowance couldn't be read"),
  tx: z.object({ to: z.string(), data: z.string(), value: z.string().describe('In wei') }),
})

const quoteSchema = z.object({
  chain: z.string(),
  chainId: z.number(),
  from: z.string(),
  tokenIn: tokenSchema,
  tokenOut: tokenSchema,
  amountIn: z.string(),
  amountInRaw: z.string(),
  balance: z.string().nullable().describe("What `from` holds of tokenIn; null when it couldn't be read"),
  balanceRaw: z.string().nullable(),
  slippage: z.string().describe('Percent'),
  slippageBps: z.number(),
  routes: z.array(routeSchema).describe('Best (most output) first'),
  best: routeSchema,
  sources: z
    .array(z.object({ source: z.string(), status: z.enum(['ok', 'partial', 'no-route', 'failed', 'skipped']), message: z.string().nullable() }))
    .describe("How each source did. After partial (some of its pools weren't checked) or failed, a better route may be missing. skipped: it isn't set up, or isn't on this chain"),
})

const swapArgs = z.object({
  amount: z.string().describe('How much of tokenIn to sell: a decimal amount, a share of what is held ("50%"), or "max"'),
  tokenIn: z.string().describe('Token to sell: symbol or address; ETH for the native currency'),
  tokenOut: z.string().describe('Token to buy: symbol or address; ETH for the native currency'),
})
const slippageOption = z.string().optional().describe('Most the price may move, in percent (default: 0.1 between stablecoins, 0.5 with ETH or another major, else 1.0)')

export function registerSwapCommands(cli: Cli.Cli) {
  cli.command('quote', {
    description: "Quote a swap: Uniswap's pools and zFi (SushiSwap, Curve, zAMM and others) on-chain, and off-chain aggregators when the ETHmetal API is set. Every route, best first, with its calldata",
    args: swapArgs,
    options: z.object({
      slippage: slippageOption,
      route: z.string().optional().describe('Look inside this route (uniswap-v3, zfi…): who to approve, and the transaction whole'),
      chain: chainOption,
      from: fromOption,
      rpc: rpcOption,
    }),
    alias: { chain: 'c', slippage: 's' },
    mcp: readOnly,
    output: quoteSchema,
    examples: [
      { args: { amount: '1', tokenIn: 'ETH', tokenOut: 'USDC' } },
      { args: { amount: '50%', tokenIn: 'USDC', tokenOut: 'ETH' }, description: 'Half of the USDC held' },
    ],
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const quote = await getSwapQuote({ chain, from: options.from, tokenIn: args.tokenIn, tokenOut: args.tokenOut, amount: args.amount, slippage: options.slippage, rpcUrl: options.rpc })
      const route = options.route ? findRoute(quote, options.route) : undefined
      const same = `${route ? ` --route ${shellWord(route.aggregator)}` : ''}${options.slippage ? ` --slippage ${options.slippage}` : ''}${options.from ? ` --from ${shellWord(options.from)}` : ''}${onChain(chain)}`
      const { approvalTarget, allowanceRaw } = route ?? quote.best
      const spender = `${quote.tokenIn.address} ${approvalTarget}${options.from ? ` --from ${shellWord(options.from)}` : ''}${onChain(chain)}`
      return said(quote, {
        text: (route ? routeLines(quote, route) : quoteLines(quote)).join('\n'),
        next: [
          { command: `swap ${args.amount} ${shellWord(args.tokenIn)} ${shellWord(args.tokenOut)}${same}`, description: `build it through ${route ? 'this' : 'the best'} route, unsigned` },
          ...(allowanceRaw !== null && allowanceRaw !== '0' ? [{ command: `revoke ${spender}`, description: `take back what ${(route ?? quote.best).aggregator} may spend` }] : []),
        ],
      })
    }),
  })

  cli.command('swap', {
    description: "Build a swap, unsigned: the best route (or --route), with an approval step first when the input is a token the route's spender can't spend yet",
    args: swapArgs,
    options: z.object({
      slippage: slippageOption,
      route: z.string().optional().describe('Take this route (uniswap-v3, zfi, kyberswap…) instead of the best; `uniswap` is the best of Uniswap\'s'),
      approveMax: z.boolean().optional().describe("Approve the route's spender for any amount of the input token, not just this swap"),
      ...planOptions,
    }),
    alias: { chain: 'c', slippage: 's' },
    output: z.object({ ...planShape, quote: quoteSchema, route: routeSchema }),
    examples: [
      { args: { amount: '1000', tokenIn: 'USDC', tokenOut: 'ETH' }, description: 'The best route' },
      { args: { amount: '0.5', tokenIn: 'ETH', tokenOut: 'DAI' }, options: { route: 'zfi', slippage: '0.3' }, description: 'Through zFi, 0.3% slippage' },
      { args: { amount: 'max', tokenIn: 'ETH', tokenOut: 'USDC' }, description: 'All the ETH held, less what the network fee needs' },
    ],
    hint: PLAN_HINT,
    run: explained(async ({ args, options }) => {
      const plan = await buildSwap({
        chain: chainFrom(options.chain),
        from: options.from,
        tokenIn: args.tokenIn,
        tokenOut: args.tokenOut,
        amount: args.amount,
        slippage: options.slippage,
        route: options.route,
        approveMax: options.approveMax,
        rpcUrl: options.rpc,
        estimateGas: options.estimate,
      })
      return said(plan, planText(plan, unansweredLines(plan.quote)))
    }),
  })
}
