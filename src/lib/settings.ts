import { z } from 'incur'
import { createPublicClient, getAddress, http } from 'viem'
import { type ChainName, chainList, chainNames, chains, defaultRpcUrl } from './chains'
import { AppError } from './errors'
import { hostOf, report } from './progress'
import { readDoc, transact, writeDoc } from './store'

/**
 * ethmetal's settings: what the web app keeps in its environment and its
 * connected wallet, kept here instead.
 *
 * - `account`: the address commands act as by default, view-only, as the web
 *   app's impersonator connects as any address without its key.
 * - `chain`: the chain commands and the UI use by default.
 * - `rpcs`: a custom RPC per chain, instead of zxstim-rpc.
 * - `publicServers`: whether public servers answer when rpc.zxstim.com doesn't. On unless turned off.
 * - `tokenPrices`: whether tokens are priced (by DefiLlama). On unless turned off.
 * - `apiUrl`: the ETHmetal API (the web app's VITE_UNITMETAL_API_URL), for
 *   off-chain swap aggregators and token prices. Without it, swaps quote
 *   on-chain through Uniswap and zFi, and balances are priced as the
 *   portfolio is.
 * - `ui`: what `ethmetal` with no arguments opens.
 */
export const SettingsSchema = z.object({
  account: z.string().optional(),
  chain: z.enum(chainNames).optional(),
  rpcs: z.partialRecord(z.enum(chainNames), z.string()).optional(),
  publicServers: z.boolean().optional(),
  tokenPrices: z.boolean().optional(),
  apiUrl: z.string().optional(),
  ui: z.enum(['app', 'menu']).optional(),
})

export type Settings = z.infer<typeof SettingsSchema>
export type InteractiveMode = NonNullable<Settings['ui']>

export function loadSettings(): Settings {
  return readDoc('settings', SettingsSchema, {})
}

/** Reads the settings, changes them and saves them, in one transaction. */
function updateSettings(change: (settings: Settings) => Settings): Settings {
  return transact(() => {
    const next = change(loadSettings())
    writeDoc('settings', next)
    return next
  })
}

export function defaultChain(): ChainName {
  return loadSettings().chain ?? 'ethereum'
}

export function setDefaultChain(chain: ChainName): Settings {
  return updateSettings((s) => ({ ...s, chain }))
}

export function setInteractiveMode(ui: InteractiveMode): Settings {
  return updateSettings((s) => ({ ...s, ui }))
}

/** Whether public servers are asked when rpc.zxstim.com doesn't answer. Your own server is always used alone. */
export function setPublicServersOn(publicServers: boolean): Settings {
  return updateSettings((s) => ({ ...s, publicServers }))
}

/** Whether tokens are priced. ETH always is, from Uniswap's pools. */
export function setTokenPricesOn(tokenPrices: boolean): Settings {
  return updateSettings((s) => ({ ...s, tokenPrices }))
}

/** What turning token prices on or off means, in words. */
export const tokenPricesText = (on: boolean): string =>
  on
    ? 'Token prices are on: DefiLlama is asked what the tokens you hold are worth. It gets their contracts, never your addresses.'
    : "Token prices are off: tokens have no value, and the portfolio's total says it leaves them out. ETH keeps its price, from Uniswap's pools."

/** What turning public servers on or off means, in words. */
export const publicServersText = (on: boolean): string =>
  on
    ? "Public servers are on: they're asked when rpc.zxstim.com doesn't answer. A chain with your own server asks only that one."
    : 'Public servers are off: only rpc.zxstim.com is asked, or your own server where you set one.'

/** The account commands act as by default, or undefined when none is set. */
export function savedAccount(): string | undefined {
  return loadSettings().account
}

/** Saves the account (a checksummed address), or clears it with null. */
export function saveAccount(address: string | null): Settings {
  return updateSettings((s) => {
    const { account: _old, ...rest } = s
    return address ? { ...rest, account: getAddress(address) } : rest
  })
}

/** The web app's check for an http(s) URL. Returns the problem, or null. */
export function validateUrl(url: string): string | null {
  if (!url.trim()) return 'A URL is required'
  try {
    const parsed = new URL(url.trim())
    if (!['http:', 'https:'].includes(parsed.protocol)) return 'The URL must use http or https'
  } catch {
    return 'Invalid URL'
  }
  return null
}

// ── RPCs ─────────────────────────────────────────────────────────────────────

/** The RPC URL for a chain: an override (--rpc), the chain's custom RPC, or zxstim-rpc. */
export function rpcUrlFor(chain: ChainName, override?: string): string {
  return override ?? loadSettings().rpcs?.[chain] ?? defaultRpcUrl(chain)
}

/**
 * Saves a custom RPC for a chain, after asking it for its chain id, so one
 * chain's RPC can't be saved for another.
 */
export async function setRpc(chain: ChainName, url: string): Promise<string> {
  const problem = validateUrl(url)
  if (problem) throw new AppError('INVALID_INPUT', problem)
  const clean = url.trim()
  report(`Checking that ${hostOf(clean)} answers for ${chain}…`)
  let actual: number
  try {
    actual = await createPublicClient({ transport: http(clean, { retryCount: 0, timeout: 10_000 }) }).getChainId()
  } catch {
    throw new AppError('RPC_ERROR', `${hostOf(clean)} didn't answer`, { retryable: true, hint: 'Check the URL.' })
  }
  if (actual !== chains[chain].id) {
    const other = chainList.find((c) => c.id === actual)?.name ?? `chain ${actual}`
    throw new AppError('CHAIN_MISMATCH', `${hostOf(clean)} is on ${other}, not ${chain}`, { hint: `Check the URL, or set it for ${other} instead.` })
  }
  updateSettings((s) => ({ ...s, rpcs: { ...s.rpcs, [chain]: clean } }))
  return clean
}

/** Goes back to zxstim-rpc for a chain. */
export function resetRpc(chain: ChainName): void {
  updateSettings((s) => {
    const { [chain]: _removed, ...rpcs } = s.rpcs ?? {}
    return { ...s, rpcs }
  })
}

export type RpcInfo = { chain: ChainName; chainId: number; url: string; custom: boolean }

/** Every chain's RPC, and whether it's a custom one. */
export function listRpcs(): RpcInfo[] {
  const { rpcs } = loadSettings()
  return chainNames.map((chain) => ({ chain, chainId: chains[chain].id, url: rpcs?.[chain] ?? defaultRpcUrl(chain), custom: Boolean(rpcs?.[chain]) }))
}

// ── The ETHmetal API ─────────────────────────────────────────────────────────

/** The ETHmetal API's URL: ETHMETAL_API_URL, else the saved one, else none. */
export function apiUrl(): string | undefined {
  const url = process.env.ETHMETAL_API_URL || loadSettings().apiUrl
  return url ? url.replace(/\/+$/, '') : undefined
}

/** Saves the ETHmetal API's URL, or forgets it with null. */
export function setApiUrl(url: string | null): Settings {
  if (url !== null) {
    const problem = validateUrl(url)
    if (problem) throw new AppError('INVALID_INPUT', problem)
  }
  return updateSettings((s) => {
    const { apiUrl: _old, ...rest } = s
    return url === null ? rest : { ...rest, apiUrl: url.trim().replace(/\/+$/, '') }
  })
}
