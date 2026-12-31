import { type Address, encodeFunctionData, encodePacked, getAddress, type Hex, parseAbi } from 'viem'
import type { ChainName } from './chains'
import { AppError } from './errors'
import { answered, type Network, rpc } from './network'
import { knownTokens, NATIVE_ADDRESS } from './tokens'

// Swaps through Uniswap's own pools, quoted and built on-chain: no price
// service, no key, and nobody but the RPC server learns the address. Quotes
// come from QuoterV2 (V3's pools) and the V2 router; the swap goes to
// SwapRouter02, which takes a plain approval rather than a Permit2 signature.
//
// The best route is the pair's own pool with the best price, over every fee
// tier, or two pools by way of a hub (wrapped ether, USDC, USDT): first the
// most the input gets there, then on with that, since more in is never less
// out. The pair, each hub and V2 are asked in requests of their own, so one
// that's slow to answer costs only itself, and is named.

type Contracts = {
  /** SwapRouter02. */
  router: Address
  /** QuoterV2. */
  quoter: Address
  weth: Address
  /** The V2 router that quotes, where SwapRouter02 can swap in V2's pools: only on Ethereum. */
  v2: Address | null
}

/** Uniswap's deployments (its sdk-core), checked on each chain to name Uniswap's V3 factory and the chain's wrapped ether. */
export const UNISWAP: Record<ChainName, Contracts> = {
  ethereum: {
    router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
    quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
    weth: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    v2: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D',
  },
  arbitrum: {
    router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
    quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
    weth: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    v2: null,
  },
  base: {
    router: '0x2626664c2603336E57B271c5C0b26F421741e481',
    quoter: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a',
    weth: '0x4200000000000000000000000000000000000006',
    v2: null,
  },
}

/** V3's fee tiers, in hundredths of a basis point: 500 is 0.05%. */
const FEES = [100, 500, 3000, 10_000] as const
const HUBS = ['USDC', 'USDT']
/** The price before the swap is read from a trade this much smaller. */
const SMALLER = 1000n
/** A smaller trade that gives fewer units than this is too coarse to compare to a basis point. */
const LEAST_UNITS = 100_000n

// A quote changes nothing on the chain, so these read as views.
export const quoterAbi = parseAbi([
  'struct Single { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }',
  'function quoteExactInputSingle(Single params) view returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
  'function quoteExactInput(bytes path, uint256 amountIn) view returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)',
])
export const v2RouterAbi = parseAbi(['function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)'])
export const swapRouterAbi = parseAbi([
  'struct Single { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }',
  'struct Multi { bytes path; address recipient; uint256 amountIn; uint256 amountOutMinimum; }',
  'function exactInputSingle(Single params) payable returns (uint256 amountOut)',
  'function exactInput(Multi params) payable returns (uint256 amountOut)',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to) payable returns (uint256 amountOut)',
  'function unwrapWETH9(uint256 amountMinimum, address recipient) payable',
  'function multicall(uint256 deadline, bytes[] data) payable returns (bytes[])',
])

export type UniswapRoute = {
  version: 'V2' | 'V3'
  /** The tokens in order, with wrapped ether for ether. */
  tokens: Address[]
  /** V3's fee tier for each pool. Empty for V2. */
  fees: number[]
  amountOut: bigint
  /** How much worse the price is than a small trade's, in basis points; null when it can't be told. */
  priceImpactBps: number | null
}

/** A V3 path as its contracts take it: token, fee, token, fee, token. */
export function v3Path(tokens: readonly Address[], fees: readonly number[]): Hex {
  const types: ('address' | 'uint24')[] = []
  const values: (Address | number)[] = []
  for (const [i, token] of tokens.entries()) {
    types.push('address')
    values.push(token)
    const fee = fees[i]
    if (fee !== undefined) {
      types.push('uint24')
      values.push(fee)
    }
  }
  return encodePacked(types, values)
}

type Leg = { tokenIn: Address; tokenOut: Address; amountIn: bigint }
type Quoted = { fee: number; amountOut: bigint }

/** A leg's best V3 pool, or undefined when there's none. */
async function bestPool({ client, chain }: Network, leg: Leg): Promise<Quoted | undefined> {
  const answers = await rpc(async () =>
    answered(
      await client.multicall({
        contracts: FEES.map((fee) => ({ address: UNISWAP[chain].quoter, abi: quoterAbi, functionName: 'quoteExactInputSingle' as const, args: [{ ...leg, fee, sqrtPriceLimitX96: 0n }] as const })),
        // A fee tier without a pool reverts.
        allowFailure: true,
      }),
    ),
  )
  return most(
    FEES.map((fee, i) => {
      const answer = answers[i]
      return { fee, amountOut: answer?.status === 'success' ? answer.result[0] : 0n }
    }),
  )
}

const most = <T extends { amountOut: bigint }>(routes: readonly T[]): T | undefined => routes.reduce<T | undefined>((best, r) => (r.amountOut > (best?.amountOut ?? 0n) ? r : best), undefined)

type Found = Omit<UniswapRoute, 'priceImpactBps'>

async function directV3(network: Network, { tokenIn, tokenOut, amountIn }: Leg): Promise<Found | undefined> {
  const pool = await bestPool(network, { tokenIn, tokenOut, amountIn })
  return pool && { version: 'V3', tokens: [tokenIn, tokenOut], fees: [pool.fee], amountOut: pool.amountOut }
}

async function hubV3(network: Network, { tokenIn, tokenOut, amountIn }: Leg, hub: Address): Promise<Found | undefined> {
  const first = await bestPool(network, { tokenIn, tokenOut: hub, amountIn })
  const second = first && (await bestPool(network, { tokenIn: hub, tokenOut, amountIn: first.amountOut }))
  return second && { version: 'V3', tokens: [tokenIn, hub, tokenOut], fees: [first.fee, second.fee], amountOut: second.amountOut }
}

async function bestV2({ client }: Network, router: Address, { tokenIn, tokenOut, amountIn }: Leg, hubs: readonly Address[]): Promise<Found | undefined> {
  const paths = [[tokenIn, tokenOut], ...hubs.map((hub) => [tokenIn, hub, tokenOut])]
  const answers = await rpc(async () =>
    answered(await client.multicall({ contracts: paths.map((path) => ({ address: router, abi: v2RouterAbi, functionName: 'getAmountsOut' as const, args: [amountIn, path] as const })), allowFailure: true })),
  )
  return most(
    paths.flatMap((tokens, i): Found[] => {
      const answer = answers[i]
      return answer?.status === 'success' ? [{ version: 'V2', tokens, fees: [], amountOut: answer.result.at(-1) ?? 0n }] : []
    }),
  )
}

/** How much worse a trade's price is than a smaller one's, in basis points, by their outputs. */
export function impactBps(trade: { in: bigint; out: bigint }, small: { in: bigint; out: bigint }): number | null {
  if (small.in <= 0n || small.out < LEAST_UNITS) return null
  const kept = (trade.out * small.in * 10_000n) / (small.out * trade.in)
  return kept >= 10_000n ? 0 : Number(10_000n - kept)
}

/** The routes with their price impact, from what a thousandth of the trade would get on each. */
async function withImpact(open: () => Network, routes: readonly Found[], amountIn: bigint): Promise<UniswapRoute[]> {
  const small = amountIn / SMALLER
  const read = (r: Found): Promise<bigint> => {
    const { client, chain } = open()
    const { quoter, v2 } = UNISWAP[chain]
    return r.version === 'V3'
      ? client.readContract({ address: quoter, abi: quoterAbi, functionName: 'quoteExactInput', args: [v3Path(r.tokens, r.fees), small] }).then(([out]) => out)
      : client.readContract({ address: v2 ?? quoter, abi: v2RouterAbi, functionName: 'getAmountsOut', args: [small, r.tokens] }).then((amounts) => amounts.at(-1) ?? 0n)
  }
  return Promise.all(
    routes.map(async (r) => {
      // Not knowing the impact is said as such. It doesn't cost the route.
      const out = small > 0n ? await read(r).catch(() => 0n) : 0n
      return { ...r, priceImpactBps: impactBps({ in: amountIn, out: r.amountOut }, { in: small, out }) }
    }),
  )
}

/** Pools the server didn't answer for: which, and why. */
export type Unchecked = { what: string; error: AppError }

/**
 * The best route in V3's pools and, on Ethereum, the best in V2's: at most
 * one of each. ether counts as wrapped ether. A better one may be among the
 * pools in `unchecked`. NO_ROUTE when there's neither, or the server's failure
 * when there may be. `open` gives a network whose requests go out by themselves.
 */
export async function uniswapRoutes(open: () => Network, trade: Leg): Promise<{ routes: UniswapRoute[]; unchecked: Unchecked[] }> {
  const { chain, chainId } = open()
  const { weth, v2 } = UNISWAP[chain]
  const wrapped = (a: Address) => (a === NATIVE_ADDRESS ? weth : a)
  const leg = { tokenIn: wrapped(trade.tokenIn), tokenOut: wrapped(trade.tokenOut), amountIn: trade.amountIn }
  if (leg.tokenIn === leg.tokenOut) throw new AppError('NO_ROUTE', "Wrapping and unwrapping ether isn't a swap in Uniswap's pools")
  const known = knownTokens(chainId).filter((t) => t.verified && HUBS.includes(t.symbol))
  const hubs = new Map([[weth, 'ETH'], ...known.map((t) => [t.address, t.symbol] as const)])
  hubs.delete(leg.tokenIn)
  hubs.delete(leg.tokenOut)
  const answers = await Promise.all([
    checked("the pair's own V3 pools", directV3(open(), leg)),
    ...[...hubs].map(([hub, symbol]) => checked(`V3 routes through ${symbol}`, hubV3(open(), leg, hub))),
    ...(v2 ? [checked("V2's pools", bestV2(open(), v2, leg, [...hubs.keys()]))] : []),
  ])
  const found = answers.flatMap((a) => a.found ?? [])
  const unchecked = answers.flatMap((a) => a.unchecked ?? [])
  const routes = (['V3', 'V2'] as const).flatMap((version) => most(found.filter((r) => r.version === version)) ?? [])
  if (!routes.length) throw unchecked[0]?.error ?? new AppError('NO_ROUTE', 'Uniswap has no pool for this pair and amount')
  return { routes: await withImpact(open, routes, trade.amountIn), unchecked }
}

/** What a search found, or why the server didn't answer it. */
async function checked(what: string, search: Promise<Found | undefined>): Promise<{ found?: Found | undefined; unchecked?: Unchecked }> {
  try {
    return { found: await search }
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    return { unchecked: { what, error } }
  }
}

/** SwapRouter02's stand-in for itself as the recipient, to unwrap ether before paying it out. */
const ROUTER_ITSELF = getAddress('0x0000000000000000000000000000000000000002')

/** The swap: SwapRouter02's call for a route, paying `recipient` at least `minOut`, or failing. */
export function uniswapCall(
  chain: ChainName,
  route: UniswapRoute,
  { tokenIn, tokenOut, amountIn, minOut, recipient, deadline }: { tokenIn: Address; tokenOut: Address; amountIn: bigint; minOut: bigint; recipient: Address; deadline: bigint },
): { to: Address; data: Hex; value: bigint } {
  const paysEther = tokenOut === NATIVE_ADDRESS
  const to = paysEther ? ROUTER_ITSELF : recipient
  const [first, last] = [route.tokens[0], route.tokens.at(-1)]
  const [fee] = route.fees
  if (!first || !last) throw new Error('A route has at least two tokens')
  const swap =
    route.version === 'V2'
      ? encodeFunctionData({ abi: swapRouterAbi, functionName: 'swapExactTokensForTokens', args: [amountIn, minOut, route.tokens, to] })
      : route.fees.length === 1 && fee !== undefined
        ? encodeFunctionData({ abi: swapRouterAbi, functionName: 'exactInputSingle', args: [{ tokenIn: first, tokenOut: last, fee, recipient: to, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] })
        : encodeFunctionData({ abi: swapRouterAbi, functionName: 'exactInput', args: [{ path: v3Path(route.tokens, route.fees), recipient: to, amountIn, amountOutMinimum: minOut }] })
  const calls = paysEther ? [swap, encodeFunctionData({ abi: swapRouterAbi, functionName: 'unwrapWETH9', args: [minOut, recipient] })] : [swap]
  return {
    to: UNISWAP[chain].router,
    data: encodeFunctionData({ abi: swapRouterAbi, functionName: 'multicall', args: [deadline, calls] }),
    value: tokenIn === NATIVE_ADDRESS ? amountIn : 0n,
  }
}

/** What a route goes through, in words: "0.05% pool", or "USDC, 0.05% and 0.3% pools". */
export function viaText(route: UniswapRoute, symbolOf: (address: Address) => string): string {
  const middle = route.tokens.slice(1, -1).map(symbolOf).join(', ')
  const pools = route.fees.length ? `${route.fees.map((fee) => `${fee / 10_000}%`).join(' and ')} ${route.fees.length === 1 ? 'pool' : 'pools'}` : ''
  return [middle, pools].filter(Boolean).join(', ') || 'one pool'
}
