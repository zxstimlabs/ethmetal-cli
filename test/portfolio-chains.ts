import { parseEther } from 'viem'
import { portfolioTokens } from '../src/lib/assets'
import { type ChainName, chainNames } from '../src/lib/chains'
import { setRpc } from '../src/lib/settings'
import { setPriceServer } from '../src/lib/token-prices'
import { addWallet } from '../src/lib/wallets'
import { ALICE, USDC, VITALIK, WETH } from './helpers'
import { mockChain } from './mock-chain'

// Two wallets on three stand-in chains, and a stand-in for DefiLlama. They
// hold round numbers, so the sums can be checked by eye.

export const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const ARBITRUM_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831'

/** What to stop after each test: see stopAll. */
export const stops: (() => unknown)[] = []
export async function stopAll() {
  for (const stop of stops.splice(0)) await stop()
}

export type Coin = { price: number | string; confidence?: number; decimals?: number; age?: number }

/** DefiLlama, with these coins. Counts how often it's asked. */
export function llama(coins: Record<string, Coin>) {
  const asked: string[] = []
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      asked.push(decodeURIComponent(new URL(req.url).pathname))
      // By hand: a price's digits go out as they are.
      const body = Object.entries(coins).map(([key, c]) => `${JSON.stringify(key)}:{"price":${c.price},"timestamp":${Math.floor(Date.now() / 1000) - (c.age ?? 60)},"confidence":${c.confidence ?? 0.99}${c.decimals === undefined ? '' : `,"decimals":${c.decimals}`}}`)
      return new Response(`{"coins":{${body.join(',')}}}`, { headers: { 'content-type': 'application/json' } })
    },
  })
  stops.push(() => server.stop(true))
  setPriceServer(server.url.href)
  return asked
}

export const usdc = (balances: Record<string, bigint>, broken = false) => ({ name: 'USD Coin', symbol: 'USDC', decimals: 6, balances, broken })

/** Every checked token of a chain, held by nobody: one that isn't deployed would count as not answering. */
export const quiet = (chain: ChainName) => Object.fromEntries(portfolioTokens(chain).map((t) => [t.address ?? '', { name: t.name, symbol: t.symbol, decimals: t.decimals, balances: {} }]))

/** Ethereum, Arbitrum and Base, as each wallet's servers. `down` leaves some without an answer. */
export async function startWallets({ down = [], brokenUsdc = false }: { down?: ChainName[]; brokenUsdc?: boolean } = {}) {
  const mocks = {
    ethereum: mockChain({
      balances: { [VITALIK]: parseEther('2'), [ALICE]: parseEther('1') },
      tokens: { ...quiet('ethereum'), [USDC]: usdc({ [VITALIK]: 1_000_000_000n }), [WETH]: { name: 'Wrapped Ether', symbol: 'WETH', decimals: 18, balances: { [ALICE]: parseEther('0.5') } } },
      etherPrice: 2000n,
    }),
    arbitrum: mockChain({ chainId: 42_161, tokens: { ...quiet('arbitrum'), [ARBITRUM_USDC]: usdc({}) } }),
    base: mockChain({ chainId: 8453, balances: { [ALICE]: parseEther('1') }, tokens: { ...quiet('base'), [BASE_USDC]: usdc({ [VITALIK]: 500_000_000n }, brokenUsdc) } }),
  }
  for (const chain of chainNames) {
    stops.push(mocks[chain].stop)
    await setRpc(chain, mocks[chain].url)
    if (down.includes(chain)) await mocks[chain].stop()
  }
  llama({ [`ethereum:${USDC}`]: { price: 1 }, [`base:${BASE_USDC}`]: { price: 1 } })
  await addWallet({ address: VITALIK, label: 'Main' })
  await addWallet({ address: ALICE, label: 'Savings' })
  return mocks
}
