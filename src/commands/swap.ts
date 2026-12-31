import { type Cli, z } from 'incur'
import { buildSwap, getSwapQuote } from '../lib/swap'
import { planText, quoteLines } from '../lib/text'
import { explained, said, shellWord } from './explain'
import { chainFrom, chainOption, fromOption, onChain, PLAN_HINT, planOptions, planShape, readOnly, rpcOption, tokenSchema } from './shared'

const routeSchema = z.object({
  aggregator: z.string().describe('zFi, or the aggregator (kyberswap, oneInch…)'),
  amountOut: z.string().describe('Expected output, decimal'),
  amountOutRaw: z.string(),
  via: z.string().nullable().describe("What the route goes through (zFi: the winning AMM)"),
  priceImpactBps: z.number().nullable(),
  approvalTarget: z.string().describe('Who ERC-20 input must be approved for'),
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
  slippage: z.string().describe('Percent'),
  slippageBps: z.number(),
  routes: z.array(routeSchema).describe('Best (most output) first'),
  best: routeSchema,
  sources: z.array(z.object({ source: z.string(), status: z.enum(['ok', 'no-route', 'failed', 'skipped']), message: z.string().nullable() })),
})

const swapArgs = z.object({
  amount: z.string().describe('How much of tokenIn to sell, decimal'),
  tokenIn: z.string().describe('Token to sell: symbol or address; ETH for the native currency'),
  tokenOut: z.string().describe('Token to buy: symbol or address; ETH for the native currency'),
})
const slippageOption = z.string().optional().describe('Most the price may move, in percent (default: 0.1 between stablecoins, 0.5 with ETH or another major, else 1.0)')

export function registerSwapCommands(cli: Cli.Cli) {
  cli.command('quote', {
    description: 'Quote a swap: zFi on-chain (every Uniswap version, SushiSwap, Curve, zAMM…), and off-chain aggregators when the ETHmetal API is set. Every route, best first, with its calldata',
    args: swapArgs,
    options: z.object({ slippage: slippageOption, chain: chainOption, from: fromOption, rpc: rpcOption }),
    alias: { chain: 'c', slippage: 's' },
    mcp: readOnly,
    output: quoteSchema,
    examples: [{ args: { amount: '1', tokenIn: 'ETH', tokenOut: 'USDC' } }],
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const quote = await getSwapQuote({ chain, from: options.from, tokenIn: args.tokenIn, tokenOut: args.tokenOut, amount: args.amount, slippage: options.slippage, rpcUrl: options.rpc })
      const same = `${options.slippage ? ` --slippage ${options.slippage}` : ''}${options.from ? ` --from ${shellWord(options.from)}` : ''}${onChain(chain)}`
      return said(quote, { text: quoteLines(quote).join('\n'), next: [{ command: `swap ${args.amount} ${shellWord(args.tokenIn)} ${shellWord(args.tokenOut)}${same}`, description: 'build it through the best route, unsigned' }] })
    }),
  })

  cli.command('swap', {
    description: "Build a swap, unsigned: the best route (or --route), with an approval step first when the input is a token the route's spender can't spend yet",
    args: swapArgs,
    options: z.object({
      slippage: slippageOption,
      route: z.string().optional().describe('Take this route (zFi, kyberswap…) instead of the best'),
      approveMax: z.boolean().optional().describe("Approve the route's spender for any amount of the input token, not just this swap"),
      ...planOptions,
    }),
    alias: { chain: 'c', slippage: 's' },
    output: z.object({ ...planShape, quote: quoteSchema, route: routeSchema }),
    examples: [
      { args: { amount: '1000', tokenIn: 'USDC', tokenOut: 'ETH' }, description: 'The best route' },
      { args: { amount: '0.5', tokenIn: 'ETH', tokenOut: 'DAI' }, options: { route: 'zFi', slippage: '0.3' }, description: 'Through zFi, 0.3% slippage' },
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
      return said(plan, planText(plan))
    }),
  })
}
