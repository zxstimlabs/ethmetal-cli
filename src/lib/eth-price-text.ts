import { formatUnits } from 'viem'
import { chartRows } from './chart'
import type { EthPriceResult, PriceSeries, ReadingProof } from './eth-price'
import { type ChartRange, isThin, rangeTitles } from './eth-price-lookup'
import { columns, utc } from './explain'
import { dollars, percent } from './money'

// ETH's price in words, for the CLI, the app and the menus.

const grouped = (n: bigint) => n.toLocaleString('en-US')

/** Where a price came from, as label and value. */
export function priceFacts(r: EthPriceResult): [string, string][] {
  const late = r.target - r.block.timestamp
  const { source, twap } = r
  return [
    ['Block', `${grouped(r.block.number)}, ${utc(Number(r.block.timestamp))}${late > 0n && !r.isHead ? `, ${late} s before the time asked for` : ''}`],
    ['Pool', `${r.pool.label}, checked against Uniswap's factory`],
    ['Contract', r.pool.address],
    ['Read from', source.kind === 'state' ? "the pool's state after this block" : `the last ${source.eventName} event, in block ${grouped(source.blockNumber)}`],
    ...(twap ? [['30-minute average', twap.available ? dollars(twap.price) : `none: ${twap.reason}`] satisfies [string, string]] : []),
  ]
}

/** What to know before relying on a price. */
export function priceWarnings(r: EthPriceResult): string[] {
  return [
    ...(isThin(r) ? ['This pool was thin: it held under $100,000 of USDC, so its price may be stale, or moved by a single trade.'] : []),
    ...r.skipped.map((s) => `${s.pool.label} was skipped: ${s.reason}.`),
  ]
}

/** The raw values a price was worked out from. */
export function readingFacts({ reading: v }: EthPriceResult): [string, string][] {
  if (v.kind === 'v3') return [['sqrtPriceX96', v.sqrtPriceX96.toString()], ['tick', String(v.tick)], ['liquidity', v.liquidity.toString()]]
  return [['USDC in the pool', formatUnits(v.reserveUsdc, 6)], ['ETH in the pool', formatUnits(v.kind === 'v2' ? v.reserveWeth : v.reserveEth, 18)]]
}

export const PROOF_NOTE = "The state root itself comes from the server. To rule that out too, compare the block's hash with another source."

export function proofFacts({ checks, block }: ReadingProof): [string, string][] {
  return [...checks.map((c) => [`✓ ${c.label}`, c.proven.toString()] satisfies [string, string]), ['State root', block.stateRoot], ['Block hash', block.hash]]
}

export const priceHeadline = (r: EthPriceResult): string => `1 ETH ${r.isHead ? 'is' : 'was'} ${dollars(r.price)} ${r.isHead ? 'as of' : 'on'} ${utc(Number(r.block.timestamp))}`

/** A price, what to know about it, where it came from, and its proof when there is one. */
export function priceText(r: EthPriceResult, proof: ReadingProof | null): string {
  const blocks = [`${priceHeadline(r)}.`]
  const warnings = priceWarnings(r)
  if (warnings.length) blocks.push(warnings.map((w) => `! ${w}`).join('\n'))
  blocks.push(columns(priceFacts(r)))
  if (proof) blocks.push(`Proven from the block's state root, on this computer:\n${columns(proofFacts(proof))}\n  ${PROOF_NOTE}`)
  return blocks.join('\n\n')
}

// ── The chart ───────────────────────────────────────────────────────────────

export type ChartSummary = { first: bigint; last: bigint; low: bigint; high: bigint; /** Percent, signed: "-12.3". Null when it can't be told. */ change: string | null }

export function summarizeSeries({ points }: Pick<PriceSeries, 'points'>): ChartSummary | null {
  const prices = points.map((p) => p.price)
  const [first] = prices
  const last = prices.at(-1)
  if (first === undefined || last === undefined) return null
  const moved = last - first
  const size = percent(moved < 0n ? -moved : moved, first, 1)
  return { first, last, low: prices.reduce((a, b) => (b < a ? b : a)), high: prices.reduce((a, b) => (b > a ? b : a)), change: size === null ? null : `${moved < 0n && size !== '0' ? '-' : '+'}${size}` }
}

/** "$1,585.38, down 12.3% over the last 30 days". */
export function seriesHeadline(series: PriceSeries, range: ChartRange): string {
  const s = summarizeSeries(series)
  if (!s) return 'No price could be read in this range.'
  const way = s.change === null || s.change === '+0' ? 'unchanged' : `${s.change.startsWith('-') ? 'down' : 'up'} ${s.change.slice(1)}%`
  return `${dollars(s.last)}, ${way} ${range === 'all' ? '' : 'over '}${rangeTitles[range]}`
}

/** The chart, `width` columns wide with its labels: the high and the low on the left, the first and last times below. */
export function chartLines({ points, missing }: PriceSeries, width: number, height: number): string[] {
  const prices = summarizeSeries({ points })
  const first = points[0]
  const last = points.at(-1)
  if (!prices || !first || !last) return []
  const labels = [dollars(prices.high), dollars(prices.low)] as const
  const gutter = Math.max(...labels.map((l) => l.length))
  const inner = Math.max(10, width - gutter - 2)
  const rows = chartRows(points.map((p) => ({ x: Number(p.timestamp), y: Number(formatUnits(p.price, 18)) })), inner, height)
  const from = utc(Number(first.timestamp)).replace(/:\d\d UTC$/, ' UTC')
  const to = utc(Number(last.timestamp)).replace(/:\d\d UTC$/, ' UTC')
  // In a narrow chart, both ends don't fit on one line.
  const ends = from.length + to.length + 2 <= inner ? [`${from}${to.padStart(inner - from.length)}`] : [from, to.padStart(inner)]
  return [
    ...rows.map((row, i) => `${(i === 0 ? labels[0] : i === rows.length - 1 ? labels[1] : '').padStart(gutter)} │${row}`),
    ...ends.map((line) => `${' '.repeat(gutter + 2)}${line}`),
    ...(missing ? [`${missing} of ${points.length + missing} moments couldn't be read, and aren't drawn.`] : []),
  ]
}
