import { z } from 'incur'
import { parseUnits } from 'viem'
import { API_CHAIN_SLUG, callApi } from './api'
import { report } from './progress'
import { apiUrl } from './settings'

// Token prices in USD from the ETHmetal API: GET /prices/{chain}, decimal
// strings keyed by token address (the zero address for the native currency).

const PricesSchema = z.array(z.object({ chainId: z.number(), address: z.string(), price: z.string().nullable() }))

/**
 * Prices by lowercase address, or an empty map when the API isn't set, the
 * chain has none, or the call fails: prices are extra, never in the way.
 */
export async function getPrices(chainId: number): Promise<Map<string, string>> {
  const slug = API_CHAIN_SLUG[chainId]
  const prices = new Map<string, string>()
  if (!slug || !apiUrl()) return prices
  report('Getting prices…')
  try {
    for (const p of await callApi(`/prices/${slug}`, PricesSchema)) {
      if (p.price !== null && Number(p.price) !== 0) prices.set(p.address.toLowerCase(), p.price)
    }
  } catch {
    // No prices this time.
  }
  return prices
}

/**
 * What an amount is worth in USD, to the cent, as a decimal string:
 * `raw` in the token's smallest unit times a decimal price.
 */
export function usdValue(raw: bigint, decimals: number, price: string): string {
  let unitPrice: bigint
  try {
    unitPrice = parseUnits(price, 18)
  } catch {
    return '0.00'
  }
  const cents = (raw * unitPrice) / 10n ** BigInt(decimals + 16)
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`
}
