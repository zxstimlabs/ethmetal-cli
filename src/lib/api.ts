import type { z } from 'incur'
import { AppError } from './errors'
import { plainText } from './plain-text'
import { hostOf } from './progress'
import { apiUrl } from './settings'

// The ETHmetal API (the web app's VITE_UNITMETAL_API_URL): off-chain swap
// aggregators (POST /swapagg/{chain}) and token prices (GET /prices/{chain}).
// Optional: without it, swaps quote on-chain through zFi, and balances have
// no prices.

/** The API's URL, or a coded error saying how to set one. */
export function requireApiUrl(): string {
  const url = apiUrl()
  if (!url) {
    throw new AppError('API_NOT_CONFIGURED', 'The ETHmetal API is not set', {
      hint: 'Set it with `ethmetal settings api <url>` (or ETHMETAL_API_URL), for off-chain aggregators and prices.',
    })
  }
  return url
}

/** Calls the API and checks its answer against `schema`. */
export async function callApi<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const base = requireApiUrl()
  let response: Response
  try {
    response = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(20_000) })
  } catch (error) {
    throw new AppError('API_ERROR', `${hostOf(base)} didn't answer: ${error instanceof Error ? error.message : String(error)}`, { retryable: true })
  }
  if (!response.ok) {
    const body = plainText(await response.text().catch(() => ''))
    throw new AppError('API_ERROR', `${hostOf(base)} answered ${response.status}${body ? `: ${body}` : ''}`, { retryable: response.status >= 500 || response.status === 429 })
  }
  const parsed = schema.safeParse(await response.json().catch(() => undefined))
  if (!parsed.success) throw new AppError('API_ERROR', `${hostOf(base)} answered ${path} in a shape ethmetal doesn't know`)
  return parsed.data
}

/** The API's path segment for a chain id, as the web app maps them. */
export const API_CHAIN_SLUG: Readonly<Record<number, string>> = {
  1: 'ethereum',
  8453: 'base',
  42161: 'arbitrum',
}
