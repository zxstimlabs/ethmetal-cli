import { z } from 'incur'
import { type Address, encodeFunctionData, erc20Abi, formatUnits, getAddress, type Hex, isAddress, isHex, maxUint256 } from 'viem'
import { ZQUOTER_ABI } from './abis/zquoter-abi'
import { ownerAddress } from './account'
import { API_CHAIN_SLUG, callApi } from './api'
import { type ChainName } from './chains'
import { AppError } from './errors'
import { connect, type Network, rpc, openNetwork } from './network'
import { type Call, type Plan, preparePlan } from './plan'
import { report } from './progress'
import { apiUrl } from './settings'
import { amountFrom, balanceOf, needFunds, networkFee, parseWanted } from './spend'
import { findAsset, knownTokens, NATIVE_ADDRESS, type TokenListToken } from './tokens'
import { uniswapCall, uniswapRoutes, viaText } from './uniswap'

// The web app's Swap page. Quotes come from three sources, side by side:
//
// - Uniswap, on-chain: its own V3 and V2 pools (uniswap.ts).
// - zFi, on-chain: zQuoter's buildBestSwapViaETHMulticall (a view call)
//   weighs many venues (Uniswap V2/V3/V4, SushiSwap, zAMM, Curve, Lido, WETH),
//   with a hop through ETH when that's better, and returns calldata for
//   zRouter with the slippage limit baked in. It fails on some pairs' own
//   pools (ETH and USDC, for one) and then goes a worse way round.
// - Off-chain aggregators (KyberSwap, 0x, Uniswap's API) through the ETHmetal
//   API's POST /swapagg/{chain}, when the API is set.
//
// Routes compare on what arrives, after any fee, and the best is picked unless
// one is named. ERC-20 input needs the route's approval target approved first.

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
  /** "Uniswap V3", "Uniswap V2", "zFi", or the aggregator's name (kyberswap, zerox-swap…). */
  aggregator: string
  /** Expected output, decimal and in tokenOut's smallest unit. */
  amountOut: string
  amountOutRaw: string
  /** What the route goes through, when the source says: the pools, or zFi's winning AMM. */
  via: string | null
  /** Price impact in basis points, when it's known. */
  priceImpactBps: number | null
  /** What the route's operator takes, in basis points: already out of the amounts here. */
  feeBps: number
  /** The address that must be allowed to spend ERC-20 input. */
  approvalTarget: Address
  /** How much of the input it may spend now, decimal and raw: null for ETH, which needs no approval, or when it couldn't be read. */
  allowance: string | null
  allowanceRaw: string | null
  /** Whether an approval has to come first: null when the allowance couldn't be read. */
  needsApproval: boolean | null
  /** The swap transaction: send this. */
  tx: { to: Address; data: Hex; value: string }
}

/**
 * How a source did. `partial`: it has a route, but some of its pools weren't
 * checked, so it may have a better one. `skipped`: it wasn't asked, as it isn't
 * set up or isn't on this chain.
 */
export type SourceStatus = { source: string; status: 'ok' | 'partial' | 'no-route' | 'failed' | 'skipped'; message: string | null }

export type SwapQuote = {
  chain: ChainName
  chainId: number
  /** Who sends the input and receives the output. */
  from: Address
  tokenIn: TokenListToken
  tokenOut: TokenListToken
  amountIn: string
  amountInRaw: string
  /** What the sender holds of tokenIn, decimal and raw: null when it couldn't be read. */
  balance: string | null
  balanceRaw: string | null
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
  /** Decimal amount of tokenIn, a share of what's held ("50%"), or "max". */
  amount: string
  /** Percent; the web app's default for the pair when omitted. */
  slippage?: string | undefined
  rpcUrl?: string | undefined
}

/** How long a quote's calldata stays valid: 20 minutes, as the web app sets it. */
const DEADLINE_SECONDS = 20 * 60
/** Gas to leave for when all the ETH is sold: more than any swap here should take. */
const SWAP_GAS = 400_000n

/** A route before its allowance is known. */
type Offer = Omit<SwapRoute, 'allowance' | 'allowanceRaw' | 'needsApproval'>
/** A source's routes, and what of it couldn't be checked. */
type Offered = { offers: Offer[]; missing: string | null }
type Trade = { from: Address; tokenIn: TokenListToken; tokenOut: TokenListToken; amountIn: bigint; slippageBps: number }

const deadlineFromNow = () => BigInt(Math.floor(Date.now() / 1000) + DEADLINE_SECONDS)

/** Uniswap's best routes in its own pools, as offers. */
async function uniswapOffers(open: () => Network, { from, tokenIn, tokenOut, amountIn, slippageBps }: Trade): Promise<Offered> {
  const { chain, chainId } = open()
  const known = knownTokens(chainId)
  const symbolOf = (address: Address) => known.find((t) => t.address === address)?.symbol ?? address
  const { routes, unchecked } = await uniswapRoutes(open, { tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountIn })
  const missing = unchecked.length ? `not checked: ${unchecked.map((u) => u.what).join(', ')} (${[...new Set(unchecked.map((u) => u.error.message))].join('; ')})` : null
  const offers = routes.map((route) => {
    const minOut = (route.amountOut * BigInt(10_000 - slippageBps)) / 10_000n
    const tx = uniswapCall(chain, route, { tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountIn, minOut, recipient: from, deadline: deadlineFromNow() })
    return {
      aggregator: `Uniswap ${route.version}`,
      amountOut: formatUnits(route.amountOut, tokenOut.decimals),
      amountOutRaw: route.amountOut.toString(),
      via: viaText(route, symbolOf),
      priceImpactBps: route.priceImpactBps,
      feeBps: 0,
      approvalTarget: tx.to,
      tx: { ...tx, value: tx.value.toString() },
    }
  })
  return { offers, missing }
}

/** zFi's best route, from zQuoter. Throws NO_ROUTE when there's none. */
async function zfiOffer(network: Network, args: Trade): Promise<Offer> {
  const code = await rpc(() => network.client.getCode({ address: ZQUOTER }))
  if (!code || code === '0x') throw new AppError('UNSUPPORTED_CHAIN', `zQuoter isn't deployed on ${network.chain}`)
  const result = await rpc(() =>
    network.client.readContract({
      address: ZQUOTER,
      abi: ZQUOTER_ABI,
      functionName: 'buildBestSwapViaETHMulticall',
      // to, refundTo, exactOut, tokenIn, tokenOut, swapAmount, slippageBps, deadline, hookPoolFee, hookTickSpacing, hookAddress
      args: [args.from, args.from, false, args.tokenIn.address, args.tokenOut.address, args.amountIn, BigInt(args.slippageBps), deadlineFromNow(), 0, 0, NATIVE_ADDRESS],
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
    amountOut: formatUnits(best.amountOut, args.tokenOut.decimals),
    amountOutRaw: best.amountOut.toString(),
    via: `${AMM_NAMES[best.source] ?? 'Unknown'}${b.amountOut > 0n ? ' (two hops)' : ''}`,
    priceImpactBps: null,
    feeBps: 0,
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

/** What the API charges on every aggregator's route, as the web app says on its Swap page. */
const API_FEE_BPS = 10

/** The ETHmetal API's aggregator routes. */
async function swapAggOffers(chainId: number, args: Trade): Promise<Offer[]> {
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
    .flatMap((r): Offer[] => {
      let out: bigint
      let value: bigint
      try {
        out = BigInt(r.amountOut)
        value = BigInt(r.transactionValue || '0')
      } catch {
        return []
      }
      // Uniswap's API quotes before the fee, which comes out of the swap. The others quote after it.
      const uniswap = r.name.toLowerCase() === 'uniswap'
      if (uniswap) out -= (out * BigInt(API_FEE_BPS)) / 10_000n
      if (out <= 0n || !isHex(r.data)) return []
      const router = getAddress(r.routerAddress)
      return [
        {
          // Apart from "Uniswap V3" and "Uniswap V2", which are asked directly.
          aggregator: uniswap ? 'uniswap-api' : r.name,
          amountOut: formatUnits(out, args.tokenOut.decimals),
          amountOutRaw: out.toString(),
          via: null,
          priceImpactBps: r.priceImpactBps ?? null,
          feeBps: API_FEE_BPS,
          // The aggregators use one contract as the spender and the swap target.
          approvalTarget: router,
          tx: { to: router, data: r.data, value: value.toString() },
        },
      ]
    })
}

const byOutput = (a: Offer, b: Offer) => {
  const x = BigInt(a.amountOutRaw)
  const y = BigInt(b.amountOutRaw)
  return x === y ? 0 : x > y ? -1 : 1
}

function sourceStatus(source: string, error: unknown): SourceStatus {
  const message = error instanceof Error ? error.message : String(error)
  const code = error instanceof AppError ? error.code : undefined
  return { source, status: code === 'NO_ROUTE' ? 'no-route' : code === 'UNSUPPORTED_CHAIN' ? 'skipped' : 'failed', message }
}

/** Each offer with what its spender may spend already. ETH needs no approval. */
async function withAllowances({ client }: Network, { from, tokenIn, amountIn }: Trade, offers: readonly Offer[]): Promise<SwapRoute[]> {
  if (tokenIn.address === NATIVE_ADDRESS) return offers.map((o) => ({ ...o, allowance: null, allowanceRaw: null, needsApproval: false }))
  const spenders = [...new Set(offers.map((o) => o.approvalTarget))]
  const answers = await client
    .multicall({ contracts: spenders.map((spender) => ({ address: tokenIn.address, abi: erc20Abi, functionName: 'allowance' as const, args: [from, spender] as const })), allowFailure: true })
    // A quote is still a quote: building the swap reads the allowance again, and fails there if it can't.
    .catch(() => [])
  return offers.map((o) => {
    const answer = answers[spenders.indexOf(o.approvalTarget)]
    const allowed = answer?.status === 'success' ? answer.result : null
    return { ...o, allowance: allowed === null ? null : formatUnits(allowed, tokenIn.decimals), allowanceRaw: allowed === null ? null : allowed.toString(), needsApproval: allowed === null ? null : allowed < amountIn }
  })
}

type Answer = { offers: Offer[]; status: SourceStatus; error?: unknown }

/** What a source offers, or how it went when it offers nothing. */
async function ask(source: string, quoting: Promise<Offered>): Promise<Answer> {
  try {
    const { offers, missing } = await quoting
    if (!offers.length) return { offers, status: { source, status: 'no-route', message: 'No aggregator returned a route' } }
    return { offers, status: { source, status: missing ? 'partial' : 'ok', message: missing } }
  } catch (error) {
    return { offers: [], status: sourceStatus(source, error), error }
  }
}

/** Quotes from every source, best first. Fails, saying why, only when no source has one: with NO_ROUTE when they all said so, or else as the one that failed did. */
export async function getSwapQuote(request: QuoteRequest): Promise<SwapQuote> {
  const { chain, rpcUrl } = request
  const from = await ownerAddress(request.from, chain, rpcUrl)
  const [tokenIn, tokenOut] = await Promise.all([findAsset(chain, request.tokenIn, rpcUrl), findAsset(chain, request.tokenOut, rpcUrl)])
  if (tokenIn.address === tokenOut.address) throw new AppError('INVALID_INPUT', `Both sides of the swap are ${tokenIn.symbol}`)
  const wanted = parseWanted(request.amount, tokenIn.decimals, tokenIn.symbol)
  const slippage = request.slippage?.trim().replace(/%$/, '') || defaultSlippage(tokenIn.symbol, tokenOut.symbol)
  const slippageBps = slippageToBps(slippage)
  const network = await connect(chain, rpcUrl)
  report(`Reading the ${tokenIn.symbol} balance…`)
  // Only a share of it needs the balance to be known: a quote for a number is good without it.
  const held = await balanceOf(network, from.address, tokenIn).catch((error: unknown) => {
    if ('exact' in wanted && error instanceof AppError) return null
    throw error
  })
  const amountIn = held === null && 'exact' in wanted ? wanted.exact : await amountFrom(wanted, { owner: from.address, raw: held ?? 0n, symbol: tokenIn.symbol, decimals: tokenIn.decimals }, tokenIn.address === NATIVE_ADDRESS ? () => networkFee(network, SWAP_GAS) : undefined)
  const trade: Trade = { from: from.address, tokenIn, tokenOut, amountIn, slippageBps }
  const amount = formatUnits(amountIn, tokenIn.decimals)

  report(`Getting quotes for ${amount} ${tokenIn.symbol} to ${tokenOut.symbol}…`)
  const skipped: Answer = {
    offers: [],
    status: { source: 'aggregators', status: 'skipped', message: 'The ETHmetal API is not set: `ethmetal settings api <url>` adds KyberSwap, 0x and Uniswap\'s own router' },
  }
  // Asked together, everything would go out as one request, which is as slow as its slowest part.
  const open = () => openNetwork(chain, rpcUrl)
  const answers = await Promise.all([
    ask('Uniswap', uniswapOffers(open, trade)),
    ask('zFi', zfiOffer(open(), trade).then((offer) => ({ offers: [offer], missing: null }))),
    apiUrl() ? ask('aggregators', swapAggOffers(network.chainId, trade).then((offers) => ({ offers, missing: null }))) : skipped,
  ])
  const sources = answers.map((a) => a.status)
  const routes = await withAllowances(network, trade, answers.flatMap((a) => a.offers).toSorted(byOutput))
  const [best] = routes
  if (!best) {
    const why = sources.filter((s) => s.status !== 'ok').map((s) => `${s.source}: ${s.message}`)
    const what = `${amount} ${tokenIn.symbol} to ${tokenOut.symbol} (${why.join('; ')})`
    // A source that failed may have one: that isn't the same as there being none.
    const failed = answers.find((a) => a.status.status === 'failed')?.error
    if (failed instanceof AppError) throw new AppError(failed.code, `Couldn't find out whether there's a route for ${what}`, { retryable: failed.retryable })
    throw new AppError('NO_ROUTE', `No route for ${what}`)
  }
  return {
    chain,
    chainId: network.chainId,
    from: from.address,
    tokenIn,
    tokenOut,
    amountIn: amount,
    amountInRaw: amountIn.toString(),
    balance: held === null ? null : formatUnits(held, tokenIn.decimals),
    balanceRaw: held === null ? null : held.toString(),
    slippage,
    slippageBps,
    routes,
    best,
    sources,
  }
}

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '')

/** A quote's route by name: "zfi", "uniswap-v3", or "uniswap" for the best of Uniswap's. */
export function findRoute(quote: SwapQuote, name: string): SwapRoute {
  const wanted = plain(name)
  const route = quote.routes.find((r) => plain(r.aggregator) === wanted) ?? (wanted ? quote.routes.find((r) => plain(r.aggregator).startsWith(wanted)) : undefined)
  if (!route) throw new AppError('NO_ROUTE', `No ${name.trim()} route for this swap`, { hint: `Routes found: ${quote.routes.map((r) => r.aggregator).join(', ')}` })
  return route
}

export type SwapRequest = QuoteRequest & {
  /** The route to take, by name (Uniswap V3, zFi, kyberswap…); the best when omitted. */
  route?: string | undefined
  /** Approve the route's spender for any amount (maxUint256), not just this swap's. */
  approveMax?: boolean | undefined
  estimateGas?: boolean | undefined
}

export type SwapPlan = Plan & { quote: SwapQuote; route: SwapRoute }

/** A swap's plan: an approval first when ERC-20 input needs one, then the swap itself. */
export async function buildSwap(request: SwapRequest): Promise<SwapPlan> {
  const quote = await getSwapQuote(request)
  const route = request.route?.trim() ? findRoute(quote, request.route) : quote.best
  const network = await connect(request.chain, request.rpcUrl)
  const amountIn = BigInt(quote.amountInRaw)
  const { tokenIn, tokenOut, from } = quote
  const calls: Call[] = []
  // What the quote couldn't read is read again here: without it, there's no telling whether the swap would work.
  const balance = quote.balanceRaw === null ? await balanceOf(network, from, tokenIn) : BigInt(quote.balanceRaw)
  needFunds({ owner: from, raw: balance, symbol: tokenIn.symbol, decimals: tokenIn.decimals }, amountIn)
  if (tokenIn.address !== NATIVE_ADDRESS) {
    const allowance =
      route.allowanceRaw === null ? await rpc(() => network.client.readContract({ address: tokenIn.address, abi: erc20Abi, functionName: 'allowance', args: [from, route.approvalTarget] })) : BigInt(route.allowanceRaw)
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
