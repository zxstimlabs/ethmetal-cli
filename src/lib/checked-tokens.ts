import { type Address, getAddress } from 'viem'
import checkedList from '../data/portfolio-tokens.json'

// The checked tokens on Ethereum, Arbitrum and Base (ETHmetal for macOS's
// list): each one's decimals, balances and worth were checked on-chain. The
// portfolio reads them, and every command knows them by symbol.

export type CheckedToken = {
  chainId: number
  address: Address
  name: string
  symbol: string
  decimals: number
  /** The same asset on other chains has the same group. */
  group: string | null
}

export const CHECKED_TOKENS: readonly CheckedToken[] = checkedList.tokens.map((t) => ({
  chainId: t.chain,
  address: getAddress(t.address),
  name: t.name,
  symbol: t.symbol,
  decimals: t.decimals,
  group: 'group' in t && typeof t.group === 'string' ? t.group : null,
}))
