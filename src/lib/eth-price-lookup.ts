import { AppError } from './errors'
import { EARLIEST_PRICE, type EthPriceResult, getEthPriceAt, getPriceSeries, type PriceSeries, proveReading, type Progress, type ReadingProof } from './eth-price'
import { utc } from './explain'
import { openNetwork, rpc } from './network'
import { report } from './progress'
import { rpcUrlFor } from './settings'

// ETH's price at a moment, its proof, and its chart: the engine in eth-price/
// asked the way the CLI, the app and the menus ask it. The price comes from
// Uniswap's own pools on Ethereum, never from a price service.

/** The first moment with a price, in Unix seconds. */
export const EARLIEST = Number(EARLIEST_PRICE.timestamp)

/** Moments worth a look, as in the web and Swift apps. `at` is null for now. */
export const PRESETS: readonly { name: string; at: number | null }[] = [
  { name: 'Now', at: null },
  { name: 'The Merge', at: 1_663_224_179 },
  { name: 'Nov 2021 high', at: 1_636_552_800 },
  { name: 'DeFi summer', at: 1_596_240_000 },
  { name: 'Black Thursday', at: 1_584_014_400 },
  { name: 'Earliest', at: EARLIEST },
]

export const nowSeconds = (): number => Math.floor(Date.now() / 1000)

const FORMATS = 'Write a date, a date and time, or Unix seconds: 2021-11-10, "2021-11-10 14:05" or 1636552800. Without a zone, a time is in UTC.'

/** A moment from what someone typed, in Unix seconds: "now", Unix seconds, or a date with or without a time (in UTC, unless it names a zone). */
export function parseMoment(input: string, now = nowSeconds()): number {
  const text = input.trim()
  if (!text || /^now$/i.test(text)) return now
  const time = /^\d{9,11}$/.test(text) ? Number(text) : parseDate(text)
  if (time === undefined) throw new AppError('INVALID_INPUT', `"${text}" isn't a time`, { hint: FORMATS })
  if (time > now) throw new AppError('INVALID_INPUT', `${utc(time)} is in the future`)
  if (time < EARLIEST) {
    throw new AppError('PRICE_UNAVAILABLE', `There's no price before ${utc(EARLIEST)}`, { hint: 'That is when the first pool of ETH and US dollars on Uniswap got its first deposit.' })
  }
  return time
}

function parseDate(text: string): number | undefined {
  const parts = /^(\d{4}-\d{2}-\d{2})(?:[T ]+(\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(text)
  if (!parts) return undefined
  const [, day = '', minutes = '00:00', seconds = '00', zone = 'Z'] = parts
  const offset = /^[+-]/.test(zone) ? `${zone.slice(0, 3)}:${zone.slice(-2)}` : 'Z'
  const atUtc = Date.parse(`${day}T${minutes}:${seconds}Z`)
  // A date such as 30 February rolls over to March in some engines: refuse it.
  if (Number.isNaN(atUtc) || new Date(atUtc).toISOString().slice(0, 16) !== `${day}T${minutes}`) return undefined
  const time = Date.parse(`${day}T${minutes}:${seconds}${offset}`)
  return Number.isNaN(time) ? undefined : Math.floor(time / 1000)
}

function told(progress: Progress): string {
  if (progress.stage === 'pool') return progress.via === 'state' ? `Reading ${progress.pool.label}…` : `No old state here. Looking for ${progress.pool.label}'s last trade…`
  if (progress.stage === 'block' && progress.probes > 0) return `Finding the block (${progress.probes} checked)…`
  return 'Finding the block…'
}

/** ETH's price at a moment (Unix seconds), from the deepest Uniswap pool there was. */
export function lookUpEthPrice(at: number, rpcUrl?: string): Promise<EthPriceResult> {
  // Old state isn't on every server, so only those that keep it are asked.
  const { client } = openNetwork('ethereum', rpcUrl, { history: true })
  return rpc(() => getEthPriceAt(client, BigInt(at), { onProgress: (p) => report(told(p)) }))
}

/**
 * Proves a price: the pool's values against the block's state root, with a
 * Merkle proof checked here. Throws PROOF_FAILED when they don't match, so a
 * proof that's returned holds.
 */
export async function proveEthPrice({ block, pool, reading, source }: EthPriceResult, rpcUrl?: string): Promise<ReadingProof> {
  report('Getting the proof, and checking it here…')
  const { client } = openNetwork('ethereum', rpcUrl, { history: true, proofs: true })
  const proof = await rpc(() => proveReading(client, block, pool, reading, source))
  const wrong = proof.checks.filter((c) => !c.ok).map((c) => c.label)
  if (wrong.length) throw new AppError('PROOF_FAILED', `The proof shows other values than the server gave: ${wrong.join(', ')}`, { hint: "Don't rely on this price. Try another server." })
  return proof
}

/** A pool with under $100,000 of USDC: its price may be stale, or moved by one trade. */
export const isThin = ({ reading }: EthPriceResult): boolean => reading.kind !== 'v3' && reading.reserveUsdc < 100_000_000_000n

// ── The chart ───────────────────────────────────────────────────────────────

export const chartRanges = ['1d', '1w', '1m', '1y', 'all'] as const
export type ChartRange = (typeof chartRanges)[number]

const DAY = 86_400
const RANGE_SECONDS: Record<Exclude<ChartRange, 'all'>, number> = { '1d': DAY, '1w': 7 * DAY, '1m': 30 * DAY, '1y': 365 * DAY }
export const rangeTitles: Record<ChartRange, string> = { '1d': 'the last day', '1w': 'the last week', '1m': 'the last 30 days', '1y': 'the last year', all: 'since January 2019' }

/** A chart is read at this many moments and one, evenly spaced. */
const INTERVALS = 32
const FRESH_MS = 5 * 60_000
const charts = new Map<string, { at: number; series: Promise<PriceSeries> }>()

/** ETH's price over a range. Kept for five minutes: it takes a request for every point. */
export function loadPriceChart(range: ChartRange, rpcUrl?: string): Promise<PriceSeries> {
  const key = `${range} ${rpcUrlFor('ethereum', rpcUrl)}`
  const kept = charts.get(key)
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.series
  const series = readChart(range, rpcUrl)
  charts.set(key, { at: Date.now(), series })
  series.catch(() => charts.delete(key))
  return series
}

function readChart(range: ChartRange, rpcUrl?: string): Promise<PriceSeries> {
  const from = range === 'all' ? EARLIEST : nowSeconds() - RANGE_SECONDS[range]
  report(`Reading ETH's price ${range === 'all' ? '' : 'over '}${rangeTitles[range]}…`)
  const { client } = openNetwork('ethereum', rpcUrl, { history: true })
  return rpc(async () => {
    try {
      return await getPriceSeries(client, { from: BigInt(from), intervals: INTERVALS })
    } catch (error) {
      if (error instanceof RangeError) throw new AppError('PRICE_UNAVAILABLE', "The server's newest block is older than that range", { hint: 'It may be behind. Try again later, or another server.' })
      throw error
    }
  })
}
