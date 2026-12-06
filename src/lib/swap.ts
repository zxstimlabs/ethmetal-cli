import { z } from 'incur'
import { type Address, encodeFunctionData, erc20Abi, formatUnits, getAddress, type Hex, isAddress, isHex, maxUint256 } from 'viem'
import { ZQUOTER_ABI } from './abis/zquoter-abi'
import { ownerAddress } from './account'
import { parseAmount } from './amounts'
import { API_CHAIN_SLUG, callApi } from './api'
import { type ChainName } from './chains'
import { AppError } from './errors'
import { connect, type Network, rpc } from './network'
import { type Call, type Plan, preparePlan } from './plan'
import { report } from './progress'
import { apiUrl } from './settings'
import { findAsset, NATIVE_ADDRESS, type TokenListToken } from './tokens'

// The web app's Swap page. Quotes come from two sources, side by side:
//
// - zFi, on-chain: zQuoter's buildBestSwapViaETHMulticall (a view call)
//   weighs every venue (Uniswap V2/V3/V4, SushiSwap, zAMM, Curve, Lido, WETH),
//   with a hop through ETH when that's better, and returns calldata for
//   zRouter with the slippage limit baked in.
// - Off-chain aggregators (KyberSwap, 1inch, 0x, Velora, Uniswap…) through
//   the ETHmetal API's POST /swapagg/{chain}, when the API is set.
//
// Routes compare on amountOut, and the best is picked unless one is named.
// ERC-20 input needs the route's approval target approved first.

export const ZQUOTER: Address = '0x9909861aa515afbce9d36c532eae7e0ebf804034'
export const ZROUTER: Address = '0x000000000000FB114709235f1ccBFfb925F600e4'

/** zQuoter's AMM enum, by index. */
export const AMM_NAMES = ['V2', 'SushiSwap', 'zAMM', 'V3', 'V4', 'Curve', 'Lido', 'WETH', 'V4_HOOKED'] as const

// ── Slippage ─────────────────────────────────────────────────────────────────

export const STABLECOINS = new Set(['USDC', 'USDT', 'DAI', 'FRAX', 'LUSD', 'BUSD', 'USDP', 'GUSD', 'TUSD', 'USDD', 'CRVUSD', 'GHO'])
export const MAJORS = new Set(['ETH', 'WETH', 'WBTC', 'CBETH', 'STETH', 'WSTETH', 'RETH'])

/**
 * The web app's default slippage, in percent, from the tokens' symbols: 0.1
 * between stablecoins, 0.5 when either is a major, 1.0 for the long tail.
 */
export function defaultSlippage(symbolIn: string, symbolOut: string): string {
  const a = symbolIn.toUpperCase()
  const b = symbolOut.toUpperCase()
  if (STABLECOINS.has(a) && STABLECOINS.has(b)) return '0.1'
  if (MAJORS.has(a) || MAJORS.has(b)) return '0.5'
  return '1.0'
}

/** A slippage percentage in basis points: "0.5" is 50. Between 0 and 20%, as the aggregators allow. */
export function slippageToBps(slippage: string): number {
  const text = slippage.trim().replace(/%$/, '')
  const percent = Number(text)
  if (!/^\d*\.?\d+$/.test(text) || !Number.isFinite(percent) || percent > 20) {
    throw new AppError('INVALID_INPUT', `"${slippage}" isn't a slippage: a percentage from 0 to 20, like 0.5`)
  }
  return Math.round(percent * 100)
}

// ── Routes ───────────────────────────────────────────────────────────────────

export type SwapRoute = {
  /** zFi, or the aggregator's name (kyberswap, oneInch…). */
  aggregator: string
  /** Expected output, decimal and in tokenOut's smallest unit. */
  amountOut: string
  amountOutRaw: string
  /** What the route goes through, when the source says (zFi: the winning AMM). */
  via: string | null
  /** Price impact in basis points, when the aggregator reports one. */
  priceImpactBps: number | null
  /** The address that must be allowed to spend ERC-20 input. */
  approvalTarget: Address
  /** The swap transaction: send this. */
  tx: { to: Address; data: Hex; value: string }
}

export type SourceStatus = { source: string; status: 'ok' | 'no-route' | 'failed' | 'skipped'; message: string | null }

export type SwapQuote = {
  chain: ChainName
  chainId: number
  /** Who sends the input and receives the output. */
  from: Address
  tokenIn: TokenListToken
  tokenOut: TokenListToken
  amountIn: string
  amountInRaw: string
  /** Percent, and basis points. */
  slippage: string
  slippageBps: number
  /** Every route, best (most output) first. */
  routes: SwapRoute[]
  best: SwapRoute
  /** How each source did. */
  sources: SourceStatus[]
}

export type QuoteRequest = {
  chain: ChainName
  from?: string | undefined
  /** Token symbol or address; ETH (or the zero address) for the native currency. */
  tokenIn: string
  tokenOut: string
  /** Decimal amount of tokenIn. */
  amount: string
  /** Percent; the web app's default for the pair when omitted. */
  slippage?: string | undefined
  rpcUrl?: string | undefined
}

/** How long a quote's calldata stays valid: 20 minutes, as the web app sets it. */
const DEADLINE_SECONDS = 20 * 60

/** zFi's best route, from zQuoter. Throws NO_ROUTE when there's none. */
async function zfiRoute(network: Network, args: { from: Address; tokenIn: TokenListToken; tokenOut: TokenListToken; amountIn: bigint; slippageBps: number }, decimalsOut: number): Promise<SwapRoute> {
  const code = await rpc(() => network.client.getCode({ address: ZQUOTER }))
  if (!code || code === '0x') throw new AppError('UNSUPPORTED_CHAIN', `zQuoter isn't deployed on ${network.chain}`)
  const deadline = BigInt(Math.floor(Date.now() / 1000) + DEADLINE_SECONDS)
  const result = await rpc(() =>
    network.client.readContract({
      address: ZQUOTER,
      abi: ZQUOTER_ABI,
      functionName: 'buildBestSwapViaETHMulticall',
      // to, refundTo, exactOut, tokenIn, tokenOut, swapAmount, slippageBps, deadline, hookPoolFee, hookTickSpacing, hookAddress
      args: [args.from, args.from, false, args.tokenIn.address, args.tokenOut.address, args.amountIn, BigInt(args.slippageBps), deadline, 0, 0, NATIVE_ADDRESS],
    }),
  ).catch((error: unknown) => {
    if (error instanceof AppError && /NoRoute|revert/i.test(error.message)) throw new AppError('NO_ROUTE', 'zFi found no route for this pair and amount')
    throw error
  })
  const [a, b, , multicall, msgValue] = result
  // The quoter fills b only when a two-hop route (through ETH, or another hub such as wstETH) is the better one.
  const best = b.amountOut > 0n ? b : a
  if (best.amountOut <= 0n) throw new AppError('NO_ROUTE', 'zFi found no route for this pair and amount')
  return {
    aggregator: 'zFi',
    amountOut: formatUnits(best.amountOut, decimalsOut),
    amountOutRaw: best.amountOut.toString(),
    via: `${AMM_NAMES[best.source] ?? 'Unknown'}${b.amountOut > 0n ? ' (two hops)' : ''}`,
    priceImpactBps: null,
    approvalTarget: ZROUTER,
    tx: { to: ZROUTER, data: multicall, value: msgValue.toString() },
  }
}

const addressString = z.string().refine((a) => isAddress(a, { strict: false }), 'Not an address')
const hexString = z.string().refine((h) => isHex(h), 'Not hex')
const SwapAggSchema = z.object({
  routes: z
    .record(
      z.string(),
      z.object({
        name: z.string(),
        amountOut: z.string(),
        priceImpactBps: z.number().optional(),
        routerAddress: addressString,
        data: hexString,
        transactionValue: z.string(),
      }),
    )
    .optional(),
  status: z.string().optional(),
})

/** The ETHmetal API's aggregator routes, best first. */
async function swapAggRoutes(chainId: number, args: { from: Address; tokenIn: TokenListToken; tokenOut: TokenListToken; amountIn: bigint; slippageBps: number }, decimalsOut: number): Promise<SwapRoute[]> {
  const slug = API_CHAIN_SLUG[chainId]
  if (!slug) throw new AppError('UNSUPPORTED_CHAIN', 'The aggregators have no route for this chain')
  const result = await callApi(`/swapagg/${slug}`, SwapAggSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tokenIn: args.tokenIn.address,
      tokenOut: args.tokenOut.address,
      amountIn: args.amountIn.toString(),
      sender: args.from,
      recipient: args.from,
      slippageTolerance: args.slippageBps,
    }),
  })
  return Object.values(result.routes ?? {})
    .flatMap((r): SwapRoute[] => {
      let out: bigint
      let value: bigint
      try {
        out = BigInt(r.amountOut)
        value = BigInt(r.transactionValue || '0')
      } catch {
        return []
      }
      if (out <= 0n || !isHex(r.data)) return []
      const router = getAddress(r.routerAddress)
      return [
        {
          aggregator: r.name,
          amountOut: formatUnits(out, decimalsOut),
          amountOutRaw: out.toString(),
          via: null,
          priceImpactBps: r.priceImpactBps ?? null,
          // The aggregators use one contract as the spender and the swap target.
          approvalTarget: router,
          tx: { to: router, data: r.data, value: value.toString() },
        },
      ]
    })
}

const byOutput = (a: SwapRoute, b: SwapRoute) => {
  const x = BigInt(a.amountOutRaw)
  const y = BigInt(b.amountOutRaw)
  return x === y ? 0 : x > y ? -1 : 1
}

function sourceStatus(source: string, error: unknown): SourceStatus {
  const message = error instanceof Error ? error.message : String(error)
  return { source, status: error instanceof AppError && error.code === 'NO_ROUTE' ? 'no-route' : 'failed', message }
}

/** Quotes from every source, best first. Fails with NO_ROUTE, saying why, only when no source has one. */
export async function getSwapQuote(request: QuoteRequest): Promise<SwapQuote> {
  const { chain, rpcUrl } = request
  const from = await ownerAddress(request.from, chain, rpcUrl)
  const [tokenIn, tokenOut] = await Promise.all([findAsset(chain, request.tokenIn, rpcUrl), findAsset(chain, request.tokenOut, rpcUrl)])
  if (tokenIn.address === tokenOut.address) throw new AppError('INVALID_INPUT', `Both sides of the swap are ${tokenIn.symbol}`)
  const amountIn = parseAmount(request.amount, tokenIn.decimals, tokenIn.symbol)
  const slippage = request.slippage?.trim().replace(/%$/, '') || defaultSlippage(tokenIn.symbol, tokenOut.symbol)
  const slippageBps = slippageToBps(slippage)
  const network = await connect(chain, rpcUrl)
  const args = { from: from.address, tokenIn, tokenOut, amountIn, slippageBps }

  report(`Getting quotes for ${request.amount} ${tokenIn.symbol} to ${tokenOut.symbol}…`)
  const sources: SourceStatus[] = []
  const routes: SwapRoute[] = []
  const zfi = zfiRoute(network, args, tokenOut.decimals).then(
    (route) => {
      routes.push(route)
      sources.push({ source: 'zFi', status: 'ok', message: null })
    },
    (error: unknown) => {
      sources.push(sourceStatus('zFi', error))
    },
  )
  const aggregators = apiUrl()
    ? swapAggRoutes(network.chainId, args, tokenOut.decimals).then(
        (found) => {
          routes.push(...found)
          sources.push(found.length ? { source: 'aggregators', status: 'ok', message: null } : { source: 'aggregators', status: 'no-route', message: 'No aggregator returned a route' })
        },
        (error: unknown) => {
          sources.push(sourceStatus('aggregators', error))
        },
      )
    : Promise.resolve().then(() => {
        sources.push({ source: 'aggregators', status: 'skipped', message: 'The ETHmetal API is not set: `ethmetal settings api <url>` adds KyberSwap, 1inch, 0x and more' })
      })
  await Promise.all([zfi, aggregators])
  routes.sort(byOutput)
  sources.sort((a, b) => a.source.localeCompare(b.source))
  const [best] = routes
  if (!best) {
    const why = sources.filter((s) => s.status !== 'ok').map((s) => `${s.source}: ${s.message}`)
    throw new AppError('NO_ROUTE', `No route for ${request.amount} ${tokenIn.symbol} to ${tokenOut.symbol} (${why.join('; ')})`)
  }
  return {
    chain,
    chainId: network.chainId,
    from: from.address,
    tokenIn,
    tokenOut,
    amountIn: formatUnits(amountIn, tokenIn.decimals),
    amountInRaw: amountIn.toString(),
    slippage,
    slippageBps,
    routes,
    best,
    sources,
  }
}

export type SwapRequest = QuoteRequest & {
  /** The route to take, by aggregator name (zFi, kyberswap…); the best when omitted. */
  route?: string | undefined
  /** Approve the route's spender for any amount (maxUint256), not just this swap's. */
  approveMax?: boolean | undefined
  estimateGas?: boolean | undefined
}

export type SwapPlan = Plan & { quote: SwapQuote; route: SwapRoute }

/** A swap's plan: an approval first when ERC-20 input needs one, then the swap itself. */
export async function buildSwap(request: SwapRequest): Promise<SwapPlan> {
  const quote = await getSwapQuote(request)
  const wanted = request.route?.trim().toLowerCase()
  const route = wanted ? quote.routes.find((r) => r.aggregator.toLowerCase() === wanted) : quote.best
  if (!route) {
    throw new AppError('NO_ROUTE', `No ${request.route} route for this swap`, { hint: `Routes found: ${quote.routes.map((r) => r.aggregator).join(', ')}` })
  }
  const network = await connect(request.chain, request.rpcUrl)
  const amountIn = BigInt(quote.amountInRaw)
  const { tokenIn, tokenOut, from } = quote
  const calls: Call[] = []
  report(`Reading the ${tokenIn.symbol} balance…`)
  if (tokenIn.address === NATIVE_ADDRESS) {
    const balance = await rpc(() => network.client.getBalance({ address: from }))
    if (balance < amountIn) throw new AppError('INSUFFICIENT_FUNDS', `${from} has ${formatUnits(balance, tokenIn.decimals)} ${tokenIn.symbol}, less than ${quote.amountIn}`)
  } else {
    const [balance, allowance] = await Promise.all([
      rpc(() => network.client.readContract({ address: tokenIn.address, abi: erc20Abi, functionName: 'balanceOf', args: [from] })),
      rpc(() => network.client.readContract({ address: tokenIn.address, abi: erc20Abi, functionName: 'allowance', args: [from, route.approvalTarget] })),
    ])
    if (balance < amountIn) throw new AppError('INSUFFICIENT_FUNDS', `${from} has ${formatUnits(balance, tokenIn.decimals)} ${tokenIn.symbol}, less than ${quote.amountIn}`)
    if (allowance < amountIn) {
      calls.push({
        to: tokenIn.address,
        value: 0n,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [route.approvalTarget, request.approveMax ? maxUint256 : amountIn] }),
        description: `Let ${route.aggregator} (${route.approvalTarget}) spend ${request.approveMax ? 'any amount of' : quote.amountIn} ${tokenIn.symbol} (approve)`,
      })
    }
  }
  const summary = `Swap ${quote.amountIn} ${tokenIn.symbol} for about ${route.amountOut} ${tokenOut.symbol} through ${route.aggregator} (slippage ${quote.slippage}%)`
  calls.push({ to: route.tx.to, value: BigInt(route.tx.value), data: route.tx.data, description: summary, ...(calls.length ? { needs: 0 } : {}) })
  const plan = await preparePlan(network, from, summary, calls, { estimateGas: request.estimateGas ?? true })
  return { ...plan, quote, route }
}
