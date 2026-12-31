import { z } from 'incur'
import type { Asset } from './assets'
import type { ChainName } from './chains'
import { AppError } from './errors'
import { type Price, parsePrice } from './money'
import { hostOf } from './progress'

// Token prices from DefiLlama: free, and without a key. It learns which
// tokens are asked about, never an address. A token it isn't sure of, or
// hasn't priced in a day, is left out, never given a zero.

export type TokenQuote = { price: Price; /** Unix seconds. */ asOf: number }

const SLUG: Record<ChainName, string> = { ethereum: 'ethereum', arbitrum: 'arbitrum', base: 'base' }
/** On its own scale from 0 to 1. */
const MIN_CONFIDENCE = 0.8
const MAX_AGE_SECONDS = 24 * 60 * 60
const BATCH = 80
const TIMEOUT_MS = 15_000

export const PRICE_SERVER = 'https://coins.llama.fi'
let server = PRICE_SERVER

/** For tests: a stand-in for DefiLlama. null puts the real one back. */
export function setPriceServer(url: string | null): void {
  server = (url ?? PRICE_SERVER).replace(/\/+$/, '')
}

const Coin = z.object({
  // As it was written, not as a double: see parseBody.
  price: z.string(),
  timestamp: z.string().transform(Number),
  confidence: z.string().transform(Number).optional(),
  decimals: z.string().transform(Number).optional(),
})
const Body = z.object({ coins: z.record(z.string(), Coin) })

/** JSON with every number kept as the digits it was written with: a double would round a price. */
function parseBody(text: string): z.infer<typeof Body> | undefined {
  try {
    const parsed = Body.safeParse(JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => (typeof value === 'number' ? (context?.source ?? String(value)) : value)))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

type Priceable = Pick<Asset, 'id' | 'chain' | 'address' | 'decimals'>

const keyOf = (asset: Priceable) => (asset.address === null ? undefined : `${SLUG[asset.chain]}:${asset.address.toLowerCase()}`)

async function fetchPrices(keys: readonly string[]): Promise<z.infer<typeof Body>> {
  const host = hostOf(server)
  let status: number
  let text: string
  try {
    const response = await fetch(`${server}/prices/current/${keys.join(',')}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    status = response.status
    text = await response.text()
  } catch {
    throw new AppError('API_ERROR', `Couldn't reach ${host} for token prices`, { retryable: true })
  }
  if (status !== 200) throw new AppError('API_ERROR', `${host} answered HTTP ${status} for token prices`, { retryable: status === 429 || status >= 500 })
  const body = parseBody(text)
  if (!body) throw new AppError('API_ERROR', `${host} sent token prices that can't be read`)
  return body
}

/** Prices by asset id, for the tokens that have a good one. */
export async function getTokenPrices(assets: readonly Priceable[], now = Date.now() / 1000): Promise<Map<string, TokenQuote>> {
  const byKey = new Map<string, Priceable>()
  for (const asset of assets) {
    const key = keyOf(asset)
    if (key) byKey.set(key, asset)
  }
  const keys = [...byKey.keys()].toSorted()
  const batches = Array.from({ length: Math.ceil(keys.length / BATCH) }, (_, i) => keys.slice(i * BATCH, (i + 1) * BATCH))
  const quotes = new Map<string, TokenQuote>()
  for (const { coins } of await Promise.all(batches.map(fetchPrices))) {
    for (const [key, coin] of Object.entries(coins)) {
      const asset = byKey.get(key.toLowerCase())
      const price = parsePrice(coin.price)
      if (!asset || !price || price.digits === 0n) continue
      if ((coin.confidence ?? 1) < MIN_CONFIDENCE || !(now - coin.timestamp <= MAX_AGE_SECONDS)) continue
      // Another idea of its decimals means it isn't the token we think, or its price is off by powers of ten.
      if (coin.decimals !== undefined && coin.decimals !== asset.decimals) continue
      quotes.set(asset.id, { price, asOf: coin.timestamp })
    }
  }
  return quotes
}
