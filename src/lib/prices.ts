import { z } from 'incur'
import { type Address, parseUnits } from 'viem'
import { API_CHAIN_SLUG, callApi } from './api'
import { isEther } from './assets'
import { type ChainName, chains } from './chains'
import { AppError } from './errors'
import { getLatestPrice } from './eth-price'
import { exact, type Price } from './money'
import { openNetwork, rpc } from './network'
import { report } from './progress'
import { apiUrl, loadSettings } from './settings'
import { getTokenPrices } from './token-prices'
import { NATIVE_ADDRESS } from './tokens'

// Prices in USD for an address's balances. From the ETHmetal API when it's
// set (GET /prices/{chain}, decimal strings keyed by token address, the zero
// address for the native currency). Otherwise from where the portfolio gets
// them: ether from Uniswap's pools, and tokens from DefiLlama, unless token
// prices are turned off.

const PricesSchema = z.array(z.object({ chainId: z.number(), address: z.string(), price: z.string().nullable() }))

/** Prices by lowercase address. `problem` is why some are missing, when a source was asked and failed. */
export type Prices = { prices: ReadonlyMap<string, string>; problem: string | null }

/** Ether's price now, from Uniswap's pools on Ethereum. */
export async function etherPrice(): Promise<{ price: Price; asOf: number }> {
  const point = await rpc(() => getLatestPrice(openNetwork('ethereum').client))
  return { price: { digits: point.price, scale: 18 }, asOf: Number(point.timestamp) }
}

async function apiPrices(slug: string): Promise<Map<string, string>> {
  const prices = new Map<string, string>()
  for (const p of await callApi(`/prices/${slug}`, PricesSchema)) {
    if (p.price !== null && Number(p.price) !== 0) prices.set(p.address.toLowerCase(), p.price)
  }
  return prices
}

type Held = { address: Address; decimals: number }

/** Ether's and the tokens' prices, each from its own source, so one failing doesn't cost the other. */
async function ownPrices(chain: ChainName, held: readonly Held[]): Promise<Prices> {
  const assets = held.map((t) => ({ id: t.address.toLowerCase(), chain, address: t.address === NATIVE_ADDRESS ? null : t.address, decimals: t.decimals }))
  const ethers = assets.filter(isEther)
  const tokens = loadSettings().tokenPrices === false ? [] : assets.filter((a) => !isEther(a))
  const prices = new Map<string, string>()
  const problems: string[] = []
  const ask = async (wanted: boolean, get: () => Promise<Map<string, Price>>) => {
    if (!wanted) return
    try {
      for (const [id, price] of await get()) prices.set(id, exact(price.digits, price.scale))
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      problems.push(error.message)
    }
  }
  await Promise.all([
    ask(ethers.length > 0, async () => {
      const { price } = await etherPrice()
      return new Map(ethers.map((e) => [e.id, price]))
    }),
    ask(tokens.length > 0, async () => new Map([...(await getTokenPrices(tokens))].map(([id, quote]) => [id, quote.price]))),
  ])
  return { prices, problem: problems.length ? problems.join('. ') : null }
}

/**
 * What the assets held on a chain are worth each. A failure is told rather
 * than thrown: prices are extra, never in the way of a balance.
 */
export async function getPrices(chain: ChainName, held: readonly Held[]): Promise<Prices> {
  if (!held.length) return { prices: new Map(), problem: null }
  report('Getting prices…')
  const slug = apiUrl() ? API_CHAIN_SLUG[chains[chain].id] : undefined
  if (!slug) return ownPrices(chain, held)
  try {
    return { prices: await apiPrices(slug), problem: null }
  } catch (error) {
    // The API is one source of several: when it fails, the others still know.
    if (!(error instanceof AppError)) throw error
    return ownPrices(chain, held)
  }
}

/**
 * What an amount is worth in USD, to the cent, as a decimal string:
 * `raw` in the token's smallest unit times a decimal price. Null when the
 * price isn't a number: unknown, not zero.
 */
export function usdValue(raw: bigint, decimals: number, price: string): string | null {
  let unitPrice: bigint
  try {
    unitPrice = parseUnits(price, 18)
  } catch {
    return null
  }
  const cents = (raw * unitPrice) / 10n ** BigInt(decimals + 16)
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`
}
