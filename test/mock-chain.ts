import { z } from 'incur'
import {
  type Address,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  erc20Abi,
  erc721Abi,
  getAddress,
  type Hex,
  keccak256,
  pad,
  multicall3Abi,
  parseAbi,
  parseGwei,
  toEventSelector,
  toHex,
} from 'viem'
import { BatchDistributorAbi } from '../src/lib/abis/batch-distributor-abi'
import { ZQUOTER_ABI } from '../src/lib/abis/zquoter-abi'
import nftList from '../src/data/nft-list.json'
import tokenList from '../src/data/token-list.json'
import { BATCH_DISTRIBUTOR } from '../src/lib/batch'
import { CHECKED_TOKENS } from '../src/lib/checked-tokens'
import { multicall1Abi, uniswapV1ExchangeAbi, uniswapV1FactoryAbi, uniswapV2FactoryAbi, uniswapV2PairAbi, uniswapV3FactoryAbi, uniswapV3PoolAbi } from '../src/lib/eth-price/abis'
import { MULTICALL1, UNISWAP_V1_FACTORY, UNISWAP_V1_USDC_ETH, UNISWAP_V2_FACTORY, UNISWAP_V2_USDC_WETH, UNISWAP_V3_FACTORY, UNISWAP_V3_USDC_WETH_005, USDC, WETH } from '../src/lib/eth-price/constants'
import { ZQUOTER, ZROUTER } from '../src/lib/swap'
import { chainNames, chains } from '../src/lib/chains'
import { quoterAbi, swapRouterAbi, UNISWAP as SWAPS, v2RouterAbi } from '../src/lib/uniswap'

// A tiny in-memory chain behind a JSON-RPC server: enough for viem to read
// balances, estimate fees and gas, and call contracts (directly and through
// Multicall3): ERC-20 tokens, ERC-721 collections, the BatchDistributor,
// zQuoter, and Uniswap's quoter and router over pools without a fee. Gas estimates simulate the call against a copy of the state, so a
// transaction that would fail fails here too. Nothing is ever sent: ethmetal
// only builds transactions. Tests never touch the network.

const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11'
const enumerableAbi = parseAbi(['function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)'])

/** `broken` makes balanceOf and allowance fail, as a paused or destroyed contract's does. */
export type MockToken = { broken?: boolean; name: string; symbol: string; decimals: number; balances: Record<string, bigint>; allowances?: Record<string, bigint> }
export type MockNft = { broken?: boolean; name: string; symbol: string; owners: Record<string, string>; enumerable?: boolean; approvedForAll?: string[] }
/** What zQuoter answers: the output for any swap, and the AMM it says it went through. */
export type MockQuote = { amountOut: bigint; source?: number; twoHop?: boolean }

/** A Uniswap pool to swap in, by what it holds of each token. Wrapped ether stands for ether. */
export type MockPool = { version: 'V2' | 'V3'; tokens: [string, string]; reserves: [bigint, bigint]; fee?: number }
/** How the server answers eth_getLogs: every approval given, refusing blocks that hold more than `most`; or not at all. */
export type MockLogs = { most: number } | 'refused'

const APPROVAL = toEventSelector('Approval(address,address,uint256)')
const APPROVAL_FOR_ALL = toEventSelector('ApprovalForAll(address,address,bool)')

const lower = (a: string) => a.toLowerCase()
const UNISWAP = new Set([MULTICALL1, UNISWAP_V1_FACTORY, UNISWAP_V2_FACTORY, UNISWAP_V3_FACTORY, UNISWAP_V1_USDC_ETH.address, UNISWAP_V2_USDC_WETH.address, UNISWAP_V3_USDC_WETH_005.address].map(lower))
const hex = z.templateLiteral(['0x', z.string()])
const RpcRequest = z.object({ id: z.number(), method: z.string(), params: z.array(z.unknown()).optional() })
const CallRequest = z.object({ to: z.string().nullish(), from: z.string().nullish(), data: hex.nullish(), input: hex.nullish(), value: hex.nullish() })

/** A JSON-RPC error, as the mock throws it. */
class RpcFailure extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}
const revert = (reason: string) => new RpcFailure(3, `execution reverted: ${reason}`)

/** What the bundled lists have on a chain: every one is deployed and held by nobody, unless a test says otherwise. */
const listedTokens = (chainId: number): Record<string, MockToken> =>
  Object.fromEntries([...CHECKED_TOKENS, ...tokenList.tokens].filter((t) => t.chainId === chainId && !/^0x0{40}$/.test(t.address)).map((t) => [lower(t.address), { name: t.name, symbol: t.symbol, decimals: t.decimals, balances: {} }]))
const listedNfts = (chainId: number): Record<string, MockNft> =>
  Object.fromEntries(nftList.collections.filter((c) => c.chainId === chainId).map((c) => [lower(c.address), { name: c.name, symbol: c.symbol, owners: {} }]))

const lowered = <T>(given: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(given).map(([a, v]) => [lower(a), v]))

/** A V3 path's bytes: 20 bytes of token and 3 of fee, by turns. */
function readPath(bytes: Hex): { path: string[]; fees: number[] } {
  const path: string[] = []
  const fees: number[] = []
  for (let at = 2; at < bytes.length; at += 46) {
    path.push(`0x${bytes.slice(at, at + 40)}`)
    if (bytes.length > at + 40) fees.push(parseInt(bytes.slice(at + 40, at + 46), 16))
  }
  return { path, fees }
}

export function mockChain({
  chainId = 1,
  balances = {},
  tokens = {},
  nfts = {},
  distributor = true,
  distributorFee = 1_000_000_000_000_000n,
  quote,
  contracts = {},
  etherPrice,
  pools = [],
  logs = 'refused',
  slowFor = () => false,
}: {
  chainId?: number
  balances?: Record<string, bigint>
  tokens?: Record<string, MockToken>
  nfts?: Record<string, MockNft>
  /** Whether the BatchDistributor is deployed. */
  distributor?: boolean
  distributorFee?: bigint
  /** zQuoter's answer; without one, zQuoter isn't deployed. */
  quote?: MockQuote
  /**
   * Other accounts with code, by address: a contract, or an account delegated
   * to one (code 0xef0100 and the delegate). They take plain ETH, refuse
   * anything with data, and can't receive NFTs by safeTransferFrom.
   */
  contracts?: Record<string, Hex>
  /** Whole dollars for one ether in Uniswap's v2 pool. Without it, there are no pools. Needs USDC among the tokens. */
  etherPrice?: bigint
  /** Pools Uniswap's quoter and router swap in. Without any, neither is deployed. */
  pools?: MockPool[]
  logs?: MockLogs
  /** Calls the server gives up on, by their calldata: a node too slow for them, while it answers the rest. */
  slowFor?: (data: string) => boolean
} = {}) {
  type State = {
    eth: Map<string, bigint>
    tokens: Map<string, { meta: MockToken; balances: Map<string, bigint>; allowances: Map<string, bigint> }>
    nfts: Map<string, { meta: MockNft; owners: Map<string, string>; approved: Set<string> }>
  }
  const state: State = {
    eth: new Map(Object.entries(balances).map(([a, v]) => [lower(a), v])),
    tokens: new Map(
      Object.entries({ ...listedTokens(chainId), ...lowered(tokens) }).map(([a, t]) => [
        lower(a),
        {
          meta: t,
          balances: new Map(Object.entries(t.balances).map(([o, v]) => [lower(o), v])),
          allowances: new Map(Object.entries(t.allowances ?? {}).map(([k, v]) => [lower(k), v])),
        },
      ]),
    ),
    nfts: new Map(
      Object.entries({ ...listedNfts(chainId), ...lowered(nfts) }).map(([a, n]) => [
        lower(a),
        { meta: n, owners: new Map(Object.entries(n.owners).map(([id, o]) => [id, lower(o)])), approved: new Set((n.approvedForAll ?? []).map(lower)) },
      ]),
    ),
  }
  const swaps = SWAPS[chainNames.find((name) => chains[name].id === chainId) ?? 'ethereum']
  const baseFee = parseGwei('10')
  const block = 100n
  /** Every request's method, in order, for tests that check what was asked. */
  const calls: string[] = []
  const requests: string[] = []

  function copy(): State {
    return {
      eth: new Map(state.eth),
      tokens: new Map([...state.tokens].map(([a, t]) => [a, { meta: t.meta, balances: new Map(t.balances), allowances: new Map(t.allowances) }])),
      nfts: new Map([...state.nfts].map(([a, n]) => [a, { meta: n.meta, owners: new Map(n.owners), approved: new Set(n.approved) }])),
    }
  }

  /** Uniswap's factories and pools, and the multicall that reads them: v3's pool is empty, so v2's price counts. */
  function uniswap(target: string, data: Hex, inner: (to: string, data: Hex) => Hex): Hex | undefined {
    if (target === lower(MULTICALL1)) {
      const { functionName, args } = decodeFunctionData({ abi: multicall1Abi, data })
      if (functionName === 'getCurrentBlockTimestamp') return encodeFunctionResult({ abi: multicall1Abi, functionName, result: 1_700_000_000n + block })
      if (functionName === 'getEthBalance') return encodeFunctionResult({ abi: multicall1Abi, functionName, result: 0n })
      return encodeFunctionResult({ abi: multicall1Abi, functionName, result: [block, args[0].map((c) => inner(c.target, c.callData))] })
    }
    if (target === lower(UNISWAP_V3_FACTORY)) return encodeFunctionResult({ abi: uniswapV3FactoryAbi, functionName: 'getPool', result: UNISWAP_V3_USDC_WETH_005.address })
    if (target === lower(UNISWAP_V2_FACTORY)) return encodeFunctionResult({ abi: uniswapV2FactoryAbi, functionName: 'getPair', result: UNISWAP_V2_USDC_WETH.address })
    if (target === lower(UNISWAP_V1_FACTORY)) return encodeFunctionResult({ abi: uniswapV1FactoryAbi, functionName: 'getExchange', result: UNISWAP_V1_USDC_ETH.address })
    if (target === lower(UNISWAP_V3_USDC_WETH_005.address)) {
      const { functionName } = decodeFunctionData({ abi: uniswapV3PoolAbi, data })
      if (functionName === 'token0') return encodeFunctionResult({ abi: uniswapV3PoolAbi, functionName, result: USDC })
      if (functionName === 'token1') return encodeFunctionResult({ abi: uniswapV3PoolAbi, functionName, result: WETH })
      if (functionName === 'fee') return encodeFunctionResult({ abi: uniswapV3PoolAbi, functionName, result: 500 })
      if (functionName === 'liquidity') return encodeFunctionResult({ abi: uniswapV3PoolAbi, functionName, result: 0n })
      if (functionName === 'slot0') return encodeFunctionResult({ abi: uniswapV3PoolAbi, functionName, result: [1n, 0, 0, 0, 0, 0, true] })
    }
    if (target === lower(UNISWAP_V2_USDC_WETH.address)) {
      const { functionName } = decodeFunctionData({ abi: uniswapV2PairAbi, data })
      if (functionName === 'token0') return encodeFunctionResult({ abi: uniswapV2PairAbi, functionName, result: USDC })
      if (functionName === 'token1') return encodeFunctionResult({ abi: uniswapV2PairAbi, functionName, result: WETH })
      if (functionName === 'getReserves') return encodeFunctionResult({ abi: uniswapV2PairAbi, functionName, result: [(etherPrice ?? 0n) * 1_000_000_000n, 1_000n * 10n ** 18n, 0] })
    }
    if (target === lower(UNISWAP_V1_USDC_ETH.address)) {
      const { functionName } = decodeFunctionData({ abi: uniswapV1ExchangeAbi, data })
      if (functionName === 'tokenAddress') return encodeFunctionResult({ abi: uniswapV1ExchangeAbi, functionName, result: USDC })
      if (functionName === 'factoryAddress') return encodeFunctionResult({ abi: uniswapV1ExchangeAbi, functionName, result: UNISWAP_V1_FACTORY })
    }
    return undefined
  }

  const otherCode = new Map(Object.entries(contracts).map(([a, code]) => [lower(a), code]))
  const isContract = (address: string) => {
    const a = lower(address)
    return (
      otherCode.has(a) ||
      state.tokens.has(a) ||
      state.nfts.has(a) ||
      a === MULTICALL3 ||
      (distributor && a === lower(BATCH_DISTRIBUTOR)) ||
      (quote !== undefined && (a === lower(ZQUOTER) || a === lower(ZROUTER))) ||
      (pools.length > 0 && [swaps.quoter, swaps.router, swaps.v2 ?? ''].map(lower).includes(a))
    )
  }

  function pay(s: State, from: string, to: string, value: bigint) {
    const have = s.eth.get(lower(from)) ?? 0n
    if (value > have) throw new RpcFailure(-32000, 'insufficient funds for gas * price + value')
    s.eth.set(lower(from), have - value)
    s.eth.set(lower(to), (s.eth.get(lower(to)) ?? 0n) + value)
  }

  function transferToken(s: State, token: string, spender: string, from: string, to: string, amount: bigint) {
    const t = s.tokens.get(lower(token))
    if (!t) throw revert('not a token')
    if (lower(spender) !== lower(from)) {
      const key = `${lower(from)}:${lower(spender)}`
      const allowed = t.allowances.get(key) ?? 0n
      if (allowed < amount) throw revert('ERC20: insufficient allowance')
      t.allowances.set(key, allowed - amount)
    }
    const held = t.balances.get(lower(from)) ?? 0n
    if (held < amount) throw revert('ERC20: transfer amount exceeds balance')
    t.balances.set(lower(from), held - amount)
    t.balances.set(lower(to), (t.balances.get(lower(to)) ?? 0n) + amount)
  }

  function transferNft(s: State, collection: string, operator: string, from: string, to: string, id: bigint) {
    const n = s.nfts.get(lower(collection))
    if (!n) throw revert('not a collection')
    if (n.owners.get(String(id)) !== lower(from)) throw revert('ERC721: transfer from incorrect owner')
    if (lower(operator) !== lower(from) && !n.approved.has(`${lower(from)}:${lower(operator)}`)) throw revert('ERC721: caller is not token owner or approved')
    n.owners.set(String(id), lower(to))
  }

  /** What a swap along a path gives: each pool keeps the product of its reserves, and takes no fee. */
  function swapOut(version: 'V2' | 'V3', path: readonly string[], fees: readonly number[], amountIn: bigint): bigint {
    return path.slice(1).reduce((amount, tokenOut, i) => {
      const tokenIn = path[i] ?? ''
      const pool = pools.find((p) => p.version === version && (version === 'V2' || (p.fee ?? 3000) === fees[i]) && [tokenIn, tokenOut].every((t) => p.tokens.map(lower).includes(lower(t))))
      if (!pool) throw new RpcFailure(3, 'execution reverted')
      const [held, paid] = lower(pool.tokens[0]) === lower(tokenIn) ? pool.reserves : [pool.reserves[1], pool.reserves[0]]
      return (amount * paid) / (held + amount)
    }, amountIn)
  }

  /** Uniswap's quoter, V2 router and SwapRouter02, where there are pools. */
  function trade(s: State, target: string, data: Hex, from: string, value: bigint): Hex | undefined {
    if (!pools.length) return undefined
    if (target === lower(swaps.quoter)) {
      const decoded = decodeFunctionData({ abi: quoterAbi, data })
      if (decoded.functionName === 'quoteExactInputSingle') {
        const [ask] = decoded.args
        return encodeFunctionResult({ abi: quoterAbi, functionName: 'quoteExactInputSingle', result: [swapOut('V3', [ask.tokenIn, ask.tokenOut], [ask.fee], ask.amountIn), 1n, 0, 0n] })
      }
      const { path, fees } = readPath(decoded.args[0])
      return encodeFunctionResult({ abi: quoterAbi, functionName: 'quoteExactInput', result: [swapOut('V3', path, fees, decoded.args[1]), [], [], 0n] })
    }
    if (swaps.v2 && target === lower(swaps.v2)) {
      const { args } = decodeFunctionData({ abi: v2RouterAbi, data })
      return encodeFunctionResult({ abi: v2RouterAbi, functionName: 'getAmountsOut', result: [args[0], swapOut('V2', args[1], [], args[0])] })
    }
    if (target !== lower(swaps.router)) return undefined
    const decoded = decodeFunctionData({ abi: swapRouterAbi, data })
    if (decoded.functionName !== 'multicall') throw revert(`mock router: ${decoded.functionName}`)
    const run = (version: 'V2' | 'V3', path: readonly string[], fees: readonly number[], amountIn: bigint, least: bigint): Hex => {
      // Paid in ether, the router wraps it. Otherwise it takes the token, which has to be approved.
      if (value === 0n) transferToken(s, path[0] ?? '', swaps.router, from, swaps.router, amountIn)
      const out = swapOut(version, path, fees, amountIn)
      if (out < least) throw revert('Too little received')
      return encodeAbiParameters([{ type: 'uint256' }], [out])
    }
    const results = decoded.args[1].map((inner): Hex => {
      const swap = decodeFunctionData({ abi: swapRouterAbi, data: inner })
      if (swap.functionName === 'exactInputSingle') return run('V3', [swap.args[0].tokenIn, swap.args[0].tokenOut], [swap.args[0].fee], swap.args[0].amountIn, swap.args[0].amountOutMinimum)
      if (swap.functionName === 'exactInput') {
        const { path, fees } = readPath(swap.args[0].path)
        return run('V3', path, fees, swap.args[0].amountIn, swap.args[0].amountOutMinimum)
      }
      if (swap.functionName === 'swapExactTokensForTokens') return run('V2', swap.args[2], [], swap.args[0], swap.args[1])
      return '0x'
    })
    return encodeFunctionResult({ abi: swapRouterAbi, functionName: 'multicall', result: results })
  }

  /** Every approval in the state as its event, one to a block from block 1. */
  function approvalLogs(owner: string, from: bigint, to: bigint) {
    if (logs === 'refused') throw new RpcFailure(-32600, 'eth_getLogs is limited to a 10 block range')
    const events = [
      ...[...state.tokens].flatMap(([address, t]) => [...t.allowances.keys()].map((pair) => ({ address, topic: APPROVAL, pair }))),
      ...[...state.nfts].flatMap(([address, n]) => [...n.approved].map((pair) => ({ address, topic: APPROVAL_FOR_ALL, pair }))),
    ]
    const found = events.flatMap(({ address, topic, pair }, i) => {
      const [holder = '', spender = ''] = pair.split(':')
      const at = BigInt(i + 1)
      if (pad(toHex(BigInt(holder), { size: 20 })) !== lower(owner) || at < from || at > to) return []
      return [{ address, topics: [topic, owner, pad(toHex(BigInt(spender), { size: 20 }))], data: '0x', blockNumber: toHex(at), logIndex: '0x0', transactionIndex: '0x0', transactionHash: keccak256(toHex(at)), blockHash: keccak256(toHex(at)), removed: false }]
    })
    if (found.length > logs.most) throw new RpcFailure(-32005, `query returned more than ${logs.most} results`)
    return found
  }

  /** Runs a call against `s`, changing it. Throws an RpcFailure to revert. */
  function call(s: State, to: string, data: Hex, from: string, value: bigint): Hex {
    const target = lower(to)
    if (value > 0n) pay(s, from, to, value)
    if (data === '0x' || !(isContract(to) || UNISWAP.has(target))) return '0x'
    // A contract with no functions the mock knows: a revert without a reason, as a real one gives.
    if (otherCode.has(target)) throw new RpcFailure(3, 'execution reverted')

    if (target === MULTICALL3) {
      const { functionName, args } = decodeFunctionData({ abi: multicall3Abi, data })
      if (functionName === 'getEthBalance') return encodeFunctionResult({ abi: multicall3Abi, functionName, result: s.eth.get(lower(args[0])) ?? 0n })
      if (functionName === 'getCurrentBlockTimestamp') return encodeFunctionResult({ abi: multicall3Abi, functionName, result: 1_700_000_000n + block })
      const [list] = args
      if (!Array.isArray(list)) throw revert('multicall3: only aggregate3')
      const results = z.array(z.object({ target: z.string(), callData: hex })).parse(list).map((c) => {
        try {
          return { success: true, returnData: call(s, c.target, c.callData, MULTICALL3, 0n) }
        } catch {
          return { success: false, returnData: '0x' as const }
        }
      })
      return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: results })
    }

    if (etherPrice !== undefined) {
      const poolAnswer = uniswap(target, data, (address, inner) => call(s, address, inner, MULTICALL1, 0n))
      if (poolAnswer) return poolAnswer
    }

    const traded = trade(s, target, data, from, value)
    if (traded) return traded

    const token = s.tokens.get(target)
    if (token) {
      const decoded = decodeFunctionData({ abi: erc20Abi, data })
      switch (decoded.functionName) {
        case 'balanceOf':
          if (token.meta.broken) throw revert('paused')
          return encodeFunctionResult({ abi: erc20Abi, functionName: 'balanceOf', result: token.balances.get(lower(decoded.args[0])) ?? 0n })
        case 'allowance':
          if (token.meta.broken) throw revert('paused')
          return encodeFunctionResult({ abi: erc20Abi, functionName: 'allowance', result: token.allowances.get(`${lower(decoded.args[0])}:${lower(decoded.args[1])}`) ?? 0n })
        case 'name':
          return encodeFunctionResult({ abi: erc20Abi, functionName: 'name', result: token.meta.name })
        case 'symbol':
          return encodeFunctionResult({ abi: erc20Abi, functionName: 'symbol', result: token.meta.symbol })
        case 'decimals':
          return encodeFunctionResult({ abi: erc20Abi, functionName: 'decimals', result: token.meta.decimals })
        case 'approve':
          token.allowances.set(`${lower(from)}:${lower(decoded.args[0])}`, decoded.args[1])
          return encodeFunctionResult({ abi: erc20Abi, functionName: 'approve', result: true })
        case 'transfer':
          transferToken(s, target, from, from, decoded.args[0], decoded.args[1])
          return encodeFunctionResult({ abi: erc20Abi, functionName: 'transfer', result: true })
        case 'transferFrom':
          transferToken(s, target, from, decoded.args[0], decoded.args[1], decoded.args[2])
          return encodeFunctionResult({ abi: erc20Abi, functionName: 'transferFrom', result: true })
        case 'totalSupply':
          throw revert(`mock token: ${decoded.functionName}`)
      }
    }

    const nft = s.nfts.get(target)
    if (nft) {
      if (data.startsWith('0x2f745c59')) {
        // tokenOfOwnerByIndex
        if (nft.meta.enumerable === false) throw revert('not enumerable')
        const { args } = decodeFunctionData({ abi: enumerableAbi, data })
        const ids = [...nft.owners].filter(([, o]) => o === lower(args[0])).map(([id]) => BigInt(id))
        const id = ids[Number(args[1])]
        if (id === undefined) throw revert('index out of range')
        return encodeFunctionResult({ abi: enumerableAbi, functionName: 'tokenOfOwnerByIndex', result: id })
      }
      const decoded = decodeFunctionData({ abi: erc721Abi, data })
      switch (decoded.functionName) {
        case 'balanceOf':
          if (nft.meta.broken) throw revert('paused')
          return encodeFunctionResult({ abi: erc721Abi, functionName: 'balanceOf', result: BigInt([...nft.owners.values()].filter((o) => o === lower(decoded.args[0])).length) })
        case 'ownerOf': {
          const owner = nft.owners.get(String(decoded.args[0]))
          if (!owner) throw revert('ERC721: invalid token ID')
          return encodeFunctionResult({ abi: erc721Abi, functionName: 'ownerOf', result: getAddress(owner) })
        }
        case 'isApprovedForAll':
          return encodeFunctionResult({ abi: erc721Abi, functionName: 'isApprovedForAll', result: nft.approved.has(`${lower(decoded.args[0])}:${lower(decoded.args[1])}`) })
        case 'setApprovalForAll': {
          const key = `${lower(from)}:${lower(decoded.args[0])}`
          if (decoded.args[1]) nft.approved.add(key)
          else nft.approved.delete(key)
          return '0x'
        }
        case 'name':
          return encodeFunctionResult({ abi: erc721Abi, functionName: 'name', result: nft.meta.name })
        case 'symbol':
          return encodeFunctionResult({ abi: erc721Abi, functionName: 'symbol', result: nft.meta.symbol })
        case 'safeTransferFrom':
          // None of the mock's contracts implements onERC721Received.
          if (isContract(decoded.args[1])) throw new RpcFailure(3, 'execution reverted')
          transferNft(s, target, from, decoded.args[0], decoded.args[1], decoded.args[2])
          return '0x'
        case 'transferFrom':
          transferNft(s, target, from, decoded.args[0], decoded.args[1], decoded.args[2])
          return '0x'
        case 'approve':
        case 'getApproved':
        case 'tokenByIndex':
        case 'tokenURI':
        case 'totalSupply':
          throw revert(`mock nft: ${decoded.functionName}`)
      }
    }

    if (distributor && target === lower(BATCH_DISTRIBUTOR)) {
      const decoded = decodeFunctionData({ abi: BatchDistributorAbi, data })
      if (decoded.functionName === 'fee') return encodeFunctionResult({ abi: BatchDistributorAbi, functionName: 'fee', result: distributorFee })
      const fee = distributorFee
      if (decoded.functionName === 'distributeEther') {
        const [batch] = decoded.args
        const total = batch.txns.reduce((sum, t) => sum + t.amount, 0n)
        if (value < total + fee) throw revert('InsufficientFee')
        for (const t of batch.txns) pay(s, BATCH_DISTRIBUTOR, t.recipient, t.amount)
        return '0x'
      }
      if (value < fee) throw revert('InsufficientFee')
      if (decoded.functionName === 'distributeToken') {
        const [tokenAddress, batch] = decoded.args
        for (const t of batch.txns) transferToken(s, tokenAddress, BATCH_DISTRIBUTOR, from, t.recipient, t.amount)
        return '0x'
      }
      if (decoded.functionName === 'distributeNft') {
        const [collection, batch] = decoded.args
        for (const t of batch.txns) transferNft(s, collection, BATCH_DISTRIBUTOR, from, t.recipient, t.amount)
        return '0x'
      }
      throw revert(`mock distributor: ${decoded.functionName}`)
    }

    if (quote && target === lower(ZQUOTER)) {
      const decoded = decodeFunctionData({ abi: ZQUOTER_ABI, data })
      if (decoded.functionName !== 'buildBestSwapViaETHMulticall') throw revert(`mock zQuoter: ${decoded.functionName}`)
      const tokenIn = decoded.args[3]
      const amountIn = decoded.args[5]
      const best = { source: quote.source ?? 3, feeBps: 30n, amountIn, amountOut: quote.amountOut }
      const none = { source: 0, feeBps: 0n, amountIn: 0n, amountOut: 0n }
      const [a, b] = quote.twoHop ? [none, best] : [best, none]
      // The calldata names the swap, so tests can tell routes apart.
      const multicall = encodeAbiParameters([{ type: 'string' }, { type: 'uint256' }], ['zfi-swap', amountIn])
      const msgValue = lower(tokenIn) === '0x0000000000000000000000000000000000000000' ? amountIn : 0n
      return encodeFunctionResult({ abi: ZQUOTER_ABI, functionName: 'buildBestSwapViaETHMulticall', result: [a, b, [], multicall, msgValue] })
    }
    if (quote && target === lower(ZROUTER)) return '0x'
    throw revert('no contract here')
  }

  const blockJson = () => ({
    number: toHex(block),
    hash: keccak256(toHex(block)),
    parentHash: keccak256(toHex(block - 1n)),
    timestamp: toHex(1_700_000_000n + block),
    baseFeePerGas: toHex(baseFee),
    gasLimit: toHex(30_000_000n),
    gasUsed: '0x0',
    miner: MULTICALL3,
    difficulty: '0x0',
    extraData: '0x',
    logsBloom: `0x${'0'.repeat(512)}`,
    nonce: '0x0000000000000000',
    sha3Uncles: keccak256('0x'),
    size: '0x0',
    stateRoot: keccak256('0x01'),
    transactionsRoot: keccak256('0x02'),
    receiptsRoot: keccak256('0x03'),
    transactions: [],
    uncles: [],
  })

  function reply(method: string, params: unknown[]): unknown {
    switch (method) {
      case 'eth_chainId':
        return toHex(chainId)
      case 'eth_blockNumber':
        return toHex(block)
      case 'eth_getBlockByNumber':
        return blockJson()
      case 'eth_getBalance':
        return toHex(state.eth.get(lower(z.string().parse(params[0]))) ?? 0n)
      case 'eth_getTransactionCount':
        return toHex(7)
      case 'eth_maxPriorityFeePerGas':
        return toHex(parseGwei('1'))
      case 'eth_gasPrice':
        return toHex(baseFee)
      case 'eth_getCode': {
        const address = z.string().parse(params[0])
        return otherCode.get(lower(address)) ?? (isContract(address) ? '0x6080604052' : '0x')
      }
      case 'eth_getLogs': {
        const { fromBlock, toBlock, topics } = z.object({ fromBlock: hex, toBlock: hex, topics: z.tuple([z.array(hex), hex]) }).parse(params[0])
        return approvalLogs(topics[1], BigInt(fromBlock), BigInt(toBlock))
      }
      case 'eth_call':
      case 'eth_estimateGas': {
        const tx = CallRequest.parse(params[0])
        const data = tx.data ?? tx.input ?? '0x'
        if (slowFor(data.toLowerCase())) throw new RpcFailure(-32603, 'request timed out')
        const from = tx.from ?? '0x0000000000000000000000000000000000000000'
        const scratch = copy()
        const result = call(scratch, tx.to ?? '', data, from, tx.value ? BigInt(tx.value) : 0n)
        return method === 'eth_call' ? result : toHex(data === '0x' ? 21_000 : 60_000)
      }
      default:
        throw new RpcFailure(-32601, `method ${method} not mocked`)
    }
  }

  function answer({ id, method, params }: z.infer<typeof RpcRequest>) {
    calls.push(method)
    try {
      return { jsonrpc: '2.0', id, result: reply(method, params ?? []) }
    } catch (error) {
      if (error instanceof RpcFailure) return { jsonrpc: '2.0', id, error: { code: error.code, message: error.message } }
      return { jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } }
    }
  }

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const text = await req.text()
      requests.push(text.toLowerCase())
      const body: unknown = JSON.parse(text)
      return Response.json(Array.isArray(body) ? body.map((r) => answer(RpcRequest.parse(r))) : answer(RpcRequest.parse(body)))
    },
  })

  return {
    url: server.url.href,
    calls,
    /** Each HTTP request's body, in lower case, for tests that check what goes out together. */
    requests,
    /** A token balance now, for checking that nothing changed. */
    tokenBalance: (token: Address, owner: Address) => state.tokens.get(lower(token))?.balances.get(lower(owner)) ?? 0n,
    stop: () => server.stop(true),
  }
}
