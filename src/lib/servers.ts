import { type ChainName, defaultRpcUrl } from './chains'
import { loadSettings } from './settings'

// Which servers answer for a chain, in the order to ask. Your own is used
// alone: asking another behind your back would tell it your addresses. Without
// one, rpc.zxstim.com goes first, then public servers, unless they're off.

export type Server = {
  url: string
  /** The most requests it takes in one batch. */
  batch: number
  /** Keeps the state of old blocks. */
  history: boolean
  /** Answers eth_getProof for old blocks. */
  proofs: boolean
}

/** What a request asks of a server beyond the current state. */
export type Needs = { history?: boolean; proofs?: boolean }

const PUBLIC: Record<ChainName, readonly Server[]> = {
  ethereum: [
    { url: 'https://rpc.mevblocker.io', batch: 50, history: true, proofs: true },
    { url: 'https://ethereum-rpc.publicnode.com', batch: 50, history: false, proofs: false },
    { url: 'https://gateway.tenderly.co/public/mainnet', batch: 10, history: true, proofs: false },
    { url: 'https://eth.drpc.org', batch: 3, history: true, proofs: false },
  ],
  arbitrum: [
    { url: 'https://arbitrum-one-rpc.publicnode.com', batch: 50, history: false, proofs: false },
    { url: 'https://arb1.arbitrum.io/rpc', batch: 20, history: false, proofs: false },
    { url: 'https://arbitrum.drpc.org', batch: 3, history: false, proofs: false },
  ],
  base: [
    { url: 'https://base-rpc.publicnode.com', batch: 50, history: false, proofs: false },
    { url: 'https://mainnet.base.org', batch: 20, history: false, proofs: false },
    { url: 'https://base.drpc.org', batch: 3, history: false, proofs: false },
  ],
}

let publicServers: Partial<Record<ChainName, readonly Server[]>> = PUBLIC

/** For tests: other public servers, such as local stand-ins, or {} for none. null puts the real ones back. */
export function setPublicServers(servers: Partial<Record<ChainName, readonly Server[]>> | null): void {
  publicServers = servers ?? PUBLIC
}

/** The servers to ask for a chain, in order: an override (--rpc) or your own alone, or rpc.zxstim.com and the public ones. */
export function serversFor(chain: ChainName, override?: string, needs: Needs = {}): Server[] {
  const { rpcs, publicServers: usesPublic = true } = loadSettings()
  const own = override ?? rpcs?.[chain]
  // Nothing is known about your own server, so it's asked for anything.
  if (own) return [{ url: own, batch: 50, history: true, proofs: true }]
  const first: Server = { url: defaultRpcUrl(chain), batch: 50, history: true, proofs: chain === 'ethereum' }
  const all = usesPublic ? [first, ...(publicServers[chain] ?? [])] : [first]
  return all.filter((s) => (!needs.history || s.history) && (!needs.proofs || s.proofs))
}
