import { z } from 'incur'
import { decodeFunctionData, encodeFunctionResult, isHex, toHex } from 'viem'
import { uniswapV3PoolAbi } from '../src/lib/eth-price/abis'
import { UNISWAP_V3_USDC_WETH_005 } from '../src/lib/eth-price/constants'
import fixtures from './eth-price/__fixtures__/proofs.json'
import { USDC } from './helpers'
import { mockChain } from './mock-chain'

// Ethereum at the Merge: the block, the Uniswap v3 pool's values and the
// proof of them as a real server gave them (the price engine's fixtures).
// Blocks before and after are 12 seconds apart, and the newest is now. What
// it isn't asked at that block, such as a chart, comes from the mock chain,
// where one ether is $2,000.

const { block: MERGE, reading, proofs } = fixtures.v3
const [PROOF] = proofs
export const MERGE_TIME = Number(MERGE.timestamp)
/** The price at the Merge, worked out from the pool by hand: 10^12 · 2^192 / sqrtPriceX96². */
export const MERGE_PRICE = '1597'

const Request = z.object({ id: z.unknown(), method: z.string(), params: z.array(z.unknown()).optional() })
const Call = z.looseObject({ to: z.string().optional(), data: z.string().refine((v) => isHex(v)).optional() })

/** `lie` makes the server report another liquidity than the proof shows. */
export function mergeServer({ lie = false }: { lie?: boolean } = {}) {
  const chain = mockChain({ tokens: { [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: {} } }, etherPrice: 2000n })
  const mergeNumber = Number(MERGE.number)
  const latest = mergeNumber + Math.floor((Date.now() / 1000 - MERGE_TIME) / 12)
  const blockAt = (number: number) => ({
    number: toHex(number),
    timestamp: toHex(MERGE_TIME + (number - mergeNumber) * 12),
    hash: number === mergeNumber ? MERGE.hash : toHex(number, { size: 32 }),
    stateRoot: number === mergeNumber ? MERGE.stateRoot : toHex(0, { size: 32 }),
    transactions: [],
  })

  function own({ method, params = [] }: z.infer<typeof Request>): unknown {
    if (method === 'eth_getBlockByNumber') return blockAt(params[0] === 'latest' ? latest : Number(params[0]))
    if (method === 'eth_getProof') {
      return { ...PROOF, balance: '0x0', nonce: toHex(PROOF?.nonce ?? 0), storageProof: PROOF?.storageProof.map((s) => ({ ...s, value: toHex(BigInt(s.value)) })) }
    }
    if (method !== 'eth_call') return undefined
    const { to, data } = Call.parse(params[0])
    if (to?.toLowerCase() !== UNISWAP_V3_USDC_WETH_005.address.toLowerCase() || !data) return undefined
    const { functionName } = decodeFunctionData({ abi: uniswapV3PoolAbi, data })
    if (functionName === 'slot0') return encodeFunctionResult({ abi: uniswapV3PoolAbi, functionName, result: [BigInt(reading.sqrtPriceX96), reading.tick, 0, 0, 0, 0, true] })
    if (functionName === 'liquidity') return encodeFunctionResult({ abi: uniswapV3PoolAbi, functionName, result: BigInt(reading.liquidity) + (lie ? 1n : 0n) })
    return undefined
  }

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body: unknown = await req.json()
      const requests = z.array(Request).parse(Array.isArray(body) ? body : [body])
      const answers = await Promise.all(
        requests.map(async (request) => {
          const result = own(request)
          if (result !== undefined) return { jsonrpc: '2.0', id: request.id, result }
          const reply = await fetch(chain.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', ...request }) })
          return reply.json()
        }),
      )
      return Response.json(Array.isArray(body) ? answers : answers[0])
    },
  })
  return {
    url: server.url.href,
    stop: async () => {
      await server.stop(true)
      await chain.stop()
    },
  }
}
