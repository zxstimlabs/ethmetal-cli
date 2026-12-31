import type { Chain } from 'viem'
import { arbitrum, base, mainnet } from 'viem/chains'

/**
 * The chains the web app supports, keyed by zxstim-rpc's `/rpc/{chain}` path
 * segment. Swaps, batch sends and approvals need their contracts and indexes
 * on a chain; each feature checks for them and says so when they're missing.
 */
export const chains = {
  ethereum: mainnet,
  arbitrum,
  base,
} as const satisfies Record<string, Chain>

export type ChainName = keyof typeof chains

export const chainNames = ['ethereum', 'arbitrum', 'base'] as const satisfies readonly ChainName[]

/** What each chain is called in sentences. */
export const chainTitles: Record<ChainName, string> = { ethereum: 'Ethereum', arbitrum: 'Arbitrum', base: 'Base' }

/** zxstim-rpc: the RPC every chain uses without a custom one. */
export const RPC_SERVER = 'https://rpc.zxstim.com'

let rpcServer = RPC_SERVER

/** For tests: another zxstim-rpc, such as a local stand-in. null puts the real one back. */
export function setRpcServer(url: string | null): void {
  rpcServer = (url ?? RPC_SERVER).replace(/\/+$/, '')
}

/** The chain's free RPC on zxstim-rpc: https://rpc.zxstim.com/rpc/{chain}. */
export function defaultRpcUrl(chain: ChainName): string {
  return `${rpcServer}/rpc/${chain}`
}

/** Every supported chain, for lookups by chain id. */
export const chainList: Chain[] = Object.values(chains)

/** A chain's name by id, or undefined for one ethmetal doesn't support. */
export function chainNameOf(chainId: number): ChainName | undefined {
  return chainNames.find((name) => chains[name].id === chainId)
}

/** Whether a string is one of the chain names. */
export function isChainName(value: string): value is ChainName {
  return chainNames.some((name) => name === value)
}
