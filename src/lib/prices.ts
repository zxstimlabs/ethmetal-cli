import { z } from 'incur'
import { parseUnits } from 'viem'
import { API_CHAIN_SLUG, callApi } from './api'
import { AppError } from './errors'
import { report } from './progress'
import { apiUrl } from './settings'

// Token prices in USD from the ETHmetal API: GET /prices/{chain}, decimal
// strings keyed by token address (the zero address for the native currency).

const PricesSchema = z.array(z.object({ chainId: z.number(), address: z.string(), price: z.string().nullable() }))

/** Prices by lowercase address. `problem` is why there are none, when the API was asked and failed. */
export type Prices = { prices: ReadonlyMap<string, string>; problem: string | null }

/**
 * The API's prices for a chain: none when it isn't set or doesn't cover the
 * chain. A failure is told rather than thrown: prices are extra, never in the way.
 */
export async function getPrices(chainId: number): Promise<Prices> {
  const slug = API_CHAIN_SLUG[chainId]
  const prices = new Map<string, string>()
  if (!slug || !apiUrl()) return { prices, problem: null }
  report('Getting prices…')
  try {
    for (const p of await callApi(`/prices/${slug}`, PricesSchema)) {
      if (p.price !== null && Number(p.price) !== 0) prices.set(p.address.toLowerCase(), p.price)
    }
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    return { prices: new Map(), problem: error.message }
  }
  return { prices, problem: null }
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
