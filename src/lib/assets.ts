import { type Address, getAddress } from 'viem'
import checkedList from '../data/portfolio-tokens.json'
import { type ChainName, chainNameOf, chains } from './chains'
import { plainText } from './plain-text'
import { customTokens } from './tokens'

// What the portfolio looks for: ether on each chain, the checked tokens
// (ETHmetal for macOS's list: each one's decimals, balances and worth were
// checked on-chain), and the tokens the user added.

export type Asset = {
  /** Its CAIP-19 name: "eip155:1/slip44:60" is ether on Ethereum. */
  id: string
  chain: ChainName
  /** The token's contract, or null for ether. */
  address: Address | null
  symbol: string
  name: string
  decimals: number
  /** The same asset on other chains has the same group. */
  group: string
  /** On the checked list, rather than added by the user. */
  listed: boolean
}

export function ether(chain: ChainName): Asset {
  return { id: `eip155:${chains[chain].id}/slip44:60`, chain, address: null, symbol: 'ETH', name: 'Ether', decimals: 18, group: 'ether', listed: true }
}

const tokenId = (chain: ChainName, address: string) => `eip155:${chains[chain].id}/erc20:${address.toLowerCase()}`

const CHECKED: readonly Asset[] = checkedList.tokens.flatMap((t) => {
  const chain = chainNameOf(t.chain)
  if (!chain) return []
  const id = tokenId(chain, t.address)
  return [{ id, chain, address: getAddress(t.address), symbol: t.symbol, name: t.name, decimals: t.decimals, group: 'group' in t && typeof t.group === 'string' ? t.group : id, listed: true }]
})

/** How many tokens the checked list has. */
export const CHECKED_COUNT = CHECKED.length

/** The tokens to read on a chain: the checked ones, then the user's that aren't among them. */
export function portfolioTokens(chain: ChainName): Asset[] {
  const checked = CHECKED.filter((t) => t.chain === chain)
  const known = new Set(checked.map((t) => t.id))
  const added = customTokens()
    .filter((t) => t.chainId === chains[chain].id && !known.has(tokenId(chain, t.address)))
    .map((t): Asset => {
      const id = tokenId(chain, t.address)
      // Names come from the contract, which may say anything.
      return { id, chain, address: t.address, symbol: plainText(t.symbol, 20), name: plainText(t.name, 60), decimals: t.decimals, group: id, listed: false }
    })
  return [...checked, ...added]
}

/** Wrapped ether on each chain: worth what ether is. */
const WRAPPED_ETHER: Record<ChainName, string> = {
  ethereum: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  arbitrum: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1',
  base: '0x4200000000000000000000000000000000000006',
}

/** Whether an asset is ether, wrapped or not: priced from Uniswap's pools, not by the token price service. */
export const isEther = (asset: Asset): boolean => asset.address === null || asset.address.toLowerCase() === WRAPPED_ETHER[asset.chain]
