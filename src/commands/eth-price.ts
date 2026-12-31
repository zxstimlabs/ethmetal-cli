import { type Cli, z } from 'incur'
import type { EthPriceResult, ReadingProof } from '../lib/eth-price'
import { chartRanges, isThin, loadPriceChart, lookUpEthPrice, parseMoment, proveEthPrice } from '../lib/eth-price-lookup'
import { chartLines, priceText, seriesHeadline, summarizeSeries } from '../lib/eth-price-text'
import { exact, USD_DECIMALS } from '../lib/money'
import { explained, said } from './explain'
import { readOnly } from './shared'

const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString()
const usd = (price: bigint) => exact(price, USD_DECIMALS)
const priceUsd = z.string().describe('USDC for one ETH, exact')
const rpcOption = z.url().optional().describe('RPC URL to use, on Ethereum (default: your own, else rpc.zxstim.com). It has to keep old state for a past moment')

const priceSchema = z.object({
  askedFor: z.string().describe('The moment asked for (ISO 8601)'),
  priceUsd,
  latest: z.boolean().describe("Whether it's the price now"),
  block: z.object({ number: z.number(), time: z.string(), hash: z.string() }).describe('The last block at or before that moment: the price is right after it'),
  pool: z.object({ name: z.string(), contract: z.string() }).describe("The deepest Uniswap pool of USDC and ETH at that block, checked against Uniswap's factory"),
  source: z
    .object({ kind: z.enum(['state', 'event']), event: z.string().nullable(), block: z.number(), transaction: z.string().nullable() })
    .describe("The pool's state at the block, or its last trade when the server has no old state"),
  average30m: z.object({ priceUsd: z.string().nullable(), reason: z.string().nullable() }).nullable().describe("The pool's own average over the 30 minutes before (Uniswap v3), or why there's none. Null for older pools"),
  thin: z.boolean().describe('The pool held under $100,000 of USDC: its price may be stale, or moved by one trade'),
  skipped: z.array(z.object({ pool: z.string(), reason: z.string() })).describe('Deeper pools passed over, and why'),
  values: z.record(z.string(), z.string()).describe('The raw values the price was worked out from'),
  proof: z
    .object({ stateRoot: z.string(), checks: z.array(z.object({ label: z.string(), value: z.string() })) })
    .nullable()
    .describe("With --proof: the values, proven from the block's state root on this computer. The state root itself comes from the server"),
})

function fields(r: EthPriceResult, proof: ReadingProof | null): z.infer<typeof priceSchema> {
  const { source, twap, reading } = r
  const values: [string, string][] =
    reading.kind === 'v3'
      ? [['sqrtPriceX96', String(reading.sqrtPriceX96)], ['tick', String(reading.tick)], ['liquidity', String(reading.liquidity)]]
      : [['reserveUsdc', String(reading.reserveUsdc)], ['reserveEth', String(reading.kind === 'v2' ? reading.reserveWeth : reading.reserveEth)]]
  return {
    askedFor: iso(r.target),
    priceUsd: usd(r.price),
    latest: r.isHead,
    block: { number: Number(r.block.number), time: iso(r.block.timestamp), hash: r.block.hash },
    pool: { name: r.pool.label, contract: r.pool.address },
    source: source.kind === 'state' ? { kind: 'state', event: null, block: Number(r.block.number), transaction: null } : { kind: 'event', event: source.eventName, block: Number(source.blockNumber), transaction: source.transactionHash },
    average30m: twap ? (twap.available ? { priceUsd: usd(twap.price), reason: null } : { priceUsd: null, reason: twap.reason }) : null,
    thin: isThin(r),
    skipped: r.skipped.map((s) => ({ pool: s.pool.label, reason: s.reason })),
    values: Object.fromEntries(values),
    proof: proof && { stateRoot: proof.block.stateRoot, checks: proof.checks.map((c) => ({ label: c.label, value: c.proven.toString() })) },
  }
}

export function registerEthPriceCommands(cli: Cli.Cli) {
  cli.command('eth-price', {
    description:
      "ETH's price in US dollars now, or at any moment since January 2019, read from Uniswap's own pools on Ethereum. With --proof, the pool's values are proven from the block's state root with a Merkle proof, checked on this computer",
    args: z.object({ when: z.string().optional().describe('A date, a date and time, or Unix seconds; in UTC unless it names a zone (default: now)') }),
    options: z.object({ proof: z.boolean().optional().describe('Prove the values behind the price'), rpc: rpcOption }),
    mcp: readOnly,
    output: priceSchema,
    examples: [
      { description: 'Now' },
      { args: { when: '2021-11-10 14:05' }, description: 'At a moment, in UTC' },
      { args: { when: '2022-09-15 06:42:59' }, options: { proof: true }, description: 'At the Merge, proven' },
    ],
    run: explained(async ({ args, options }) => {
      const result = await lookUpEthPrice(parseMoment(args.when ?? 'now'), options.rpc)
      const proof = options.proof ? await proveEthPrice(result, options.rpc) : null
      const again = args.when ? `eth-price '${args.when}' --proof` : 'eth-price --proof'
      return said(fields(result, proof), { text: priceText(result, proof), next: proof ? [] : [{ command: again, description: 'prove it' }] })
    }),
  })

  cli.command('eth-price-chart', {
    description: "ETH's price over a range, from the same pools: 33 moments, evenly spaced. A chart at a terminal, the points for scripts and agents",
    args: z.object({ range: z.enum(chartRanges).default('1m').describe('1d, 1w, 1m, 1y, or all (since January 2019)') }),
    options: z.object({ rpc: rpcOption }),
    mcp: readOnly,
    output: z.object({
      range: z.enum(chartRanges),
      points: z.array(z.object({ time: z.string(), block: z.number(), priceUsd })).describe('The oldest first'),
      lowUsd: z.string().nullable(),
      highUsd: z.string().nullable(),
      changePercent: z.string().nullable().describe('From the first point to the last, signed'),
      missing: z.number().describe("Moments the server couldn't answer for: they aren't in points"),
    }),
    examples: [{ description: 'The last 30 days' }, { args: { range: '1y' }, description: 'The last year' }],
    run: explained(async ({ args, options }) => {
      const series = await loadPriceChart(args.range, options.rpc)
      const s = summarizeSeries(series)
      const width = Math.min(100, Math.max(50, (process.stdout.columns || 80) - 2))
      return said(
        {
          range: args.range,
          points: series.points.map((p) => ({ time: iso(p.timestamp), block: Number(p.blockNumber), priceUsd: usd(p.price) })),
          lowUsd: s && usd(s.low),
          highUsd: s && usd(s.high),
          changePercent: s?.change ?? null,
          missing: series.missing,
        },
        `ETH: ${seriesHeadline(series, args.range)}\n\n${chartLines(series, width, 12).join('\n')}`,
      )
    }),
  })
}
