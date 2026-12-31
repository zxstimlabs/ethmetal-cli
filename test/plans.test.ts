import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { decodeFunctionData, erc20Abi, erc721Abi, getAddress, type Hex, hexToString, maxUint256, parseEther, parseTransaction, toFunctionSelector } from 'viem'
import { BatchDistributorAbi } from '../src/lib/abis/batch-distributor-abi'
import { setAccount } from '../src/lib/account'
import { buildRevoke, buildRevokeAll, getApprovals, knownSpenders, PERMIT2, unreadApprovals } from '../src/lib/approvals'
import { getAssetBalances, getBalance, getNftHoldings, getTokenBalances } from '../src/lib/balances'
import { BATCH_DISTRIBUTOR, buildBatchSend } from '../src/lib/batch'
import { addContact } from '../src/lib/contacts'
import { getHoldings } from '../src/lib/holdings'
import { setRpc, setTokenPricesOn } from '../src/lib/settings'
import { buildNftSend, buildSend } from '../src/lib/send'
import { buildSwap, findRoute, getSwapQuote, ZQUOTER, ZROUTER } from '../src/lib/swap'
import { unansweredLines } from '../src/lib/text'
import { findNft, findToken } from '../src/lib/tokens'
import { impactBps, swapRouterAbi, UNISWAP, uniswapCall, v3Path } from '../src/lib/uniswap'
import { ALICE, appError, BOB, errorCode, expectValue, SLOW_TEST_MS, USDC, useTempHome, VITALIK, WETH } from './helpers'
import { stringContaining } from './matchers'
import { mockChain, type MockLogs, type MockPool } from './mock-chain'
import { llama, stopAll } from './portfolio-chains'

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)

const BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D'
const FEE = parseEther('0.001')
/** An address as calldata has it. */
const word = (address: string) => address.toLowerCase().slice(2).padStart(64, '0')
/** A batch of reads (Multicall3's aggregate3) that has this in it: an address or a function's selector. */
const batchWith = (part: string) => (data: string) => data.startsWith('0x82ad56cb') && data.includes(part.toLowerCase().replace(/^0x/, ''))

let chain: ReturnType<typeof mockChain> | undefined
afterEach(async () => {
  await chain?.stop()
  chain = undefined
  await stopAll()
})

function start(options: Parameters<typeof mockChain>[0] = {}) {
  chain = mockChain({
    balances: { [VITALIK]: parseEther('10') },
    tokens: {
      [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: { [VITALIK]: 1_000_000_000n } },
      [WETH]: { name: 'Wrapped Ether', symbol: 'WETH', decimals: 18, balances: {} },
    },
    nfts: { [BAYC]: { name: 'BoredApeYachtClub', symbol: 'BAYC', owners: { '7': VITALIK, '8': VITALIK, '9': ALICE } } },
    distributorFee: FEE,
    ...options,
  })
  return { chain: 'ethereum' as const, rpcUrl: chain.url }
}

describe('balances', () => {
  test("ETH, in dollars by Uniswap's pools, or with why there's no price", async () => {
    const at = start({ etherPrice: 2000n })
    // The price is Ethereum's, whichever chain and server the balance is from.
    const unpriced = await getBalance({ target: VITALIK, ...at })
    expect(unpriced).toMatchObject({ address: VITALIK, symbol: 'ETH', balance: '10', wei: parseEther('10').toString(), priceUsd: null, valueUsd: null })
    expect(unpriced.priceProblem).toBeTruthy()
    await setRpc('ethereum', at.rpcUrl)
    expect(await getBalance({ target: VITALIK, ...at })).toMatchObject({ priceUsd: '2000', valueUsd: '20000.00', priceProblem: null })
  })

  test('tokens are priced by DefiLlama without the API, only those held, and not when prices are off', async () => {
    const at = start()
    const asked = llama({ [`ethereum:${USDC}`]: { price: 0.9998 } })
    expect((await getTokenBalances({ owner: VITALIK, ...at })).tokens).toMatchObject([{ symbol: 'USDC', priceUsd: '0.9998', valueUsd: '999.80' }])
    expect(asked).toHaveLength(1)
    expect(asked[0]?.toLowerCase()).toEndWith(`ethereum:${USDC.toLowerCase()}`)
    setTokenPricesOn(false)
    expect(await getTokenBalances({ owner: VITALIK, ...at })).toMatchObject({ priceProblem: null, tokens: [{ priceUsd: null, valueUsd: null }] })
    expect(asked).toHaveLength(1)
  })

  test('of the assets a form names', async () => {
    const at = start()
    expect((await getAssetBalances({ target: VITALIK, ...at, assets: ['ETH', 'usdc', WETH] })).map((b) => [b.symbol, b.balance])).toEqual([['ETH', '10'], ['USDC', '1000'], ['WETH', '0']])
  })

  test('tokens held, among the listed ones', async () => {
    const at = start()
    const { tokens } = await getTokenBalances({ owner: VITALIK, ...at })
    expect(tokens.map((t) => [t.symbol, t.balance])).toEqual([['USDC', '1000']])
  })

  test('NFTs held, with their ids', async () => {
    const at = start()
    const held = await getNftHoldings({ owner: VITALIK, ...at })
    expect(held.map((c) => [c.symbol, c.tokenIds])).toEqual([['BAYC', ['7', '8']]])
  })

  test("aren't said to be something else when the server is too slow to say", async () => {
    const unlisted = { token: '0x1111111111111111111111111111111111111111', nft: '0x2222222222222222222222222222222222222222' }
    const slow = start({ slowFor: batchWith(toFunctionSelector('symbol()')) })
    expect(await appError(findToken('ethereum', unlisted.token, slow.rpcUrl))).toMatchObject({ code: 'RPC_ERROR', retryable: true })
    expect(await appError(findNft('ethereum', unlisted.nft, slow.rpcUrl))).toMatchObject({ code: 'RPC_ERROR', retryable: true })
    await chain?.stop()
    const ids = start({ slowFor: batchWith(toFunctionSelector('tokenOfOwnerByIndex(address,uint256)')) })
    expect(await errorCode(getNftHoldings({ owner: VITALIK, ...ids }))).toBe('RPC_ERROR')
    // One that answers and isn't a token is still told apart.
    await chain?.stop()
    expect(await errorCode(findToken('ethereum', unlisted.token, start().rpcUrl))).toBe('NOT_FOUND')
  })

  test('that do not answer are named, never dropped or shown as zero', async () => {
    chain = mockChain({
      balances: { [VITALIK]: 1n },
      tokens: { [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: {}, broken: true } },
      nfts: { [BAYC]: { name: 'BoredApeYachtClub', symbol: 'BAYC', owners: {}, broken: true } },
    })
    const at = { chain: 'ethereum' as const, rpcUrl: chain.url }
    const held = await getHoldings({ target: VITALIK, ...at })
    expect(held.tokens?.map((t) => [t.symbol, t.balance])).toEqual([['USDC', null]])
    expect(held.nfts?.map((n) => [n.symbol, n.count])).toEqual([['BAYC', null]])
    expect(held.problems).toEqual(["USDC didn't answer, so it may be held.", "Bored Ape Yacht Club didn't answer, so it may be held.", "Prices couldn't be loaded. Couldn't reach 127.0.0.1:1."])

    const { approvals, unread } = await getApprovals({ target: VITALIK, ...at })
    expect(approvals).toEqual([])
    expect(unread.map((u) => [u.tokenSymbol, u.spenderName])).toEqual(knownSpenders('ethereum').map((s) => ['USDC', s.name]))
    expect(unreadApprovals({ unread })).toBe("6 approvals couldn't be checked, so they may be live: USDC didn't answer.")
    expect((await appError(buildRevokeAll({ ...at, from: VITALIK }))).hint).toContain("couldn't be checked")
  })

  test('of the checked tokens on Base are found by symbol', async () => {
    expect((await findToken('base', 'usdc')).address).toBe('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')
  })
})

describe('a send', () => {
  test('of ETH is one unsigned transaction, estimated and serialized', async () => {
    const at = start()
    await setAccount(VITALIK)
    const plan = await buildSend({ ...at, to: ALICE, amount: '0.5' })
    expect(plan).toMatchObject({ chain: 'ethereum', chainId: 1, from: VITALIK, summary: `Send 0.5 ETH to ${ALICE}` })
    const [tx] = plan.transactions
    expect(tx).toMatchObject({ step: 1, to: ALICE, value: parseEther('0.5').toString(), data: '0x', nonce: 7, gas: '21000', note: null })
    const parsed = parseTransaction(tx?.serialized ?? '0x')
    expect(parsed).toMatchObject({ type: 'eip1559', chainId: 1, nonce: 7, to: ALICE.toLowerCase(), value: parseEther('0.5'), gas: 21_000n })
  })

  test('can carry a message, to a contact', async () => {
    const at = start()
    await addContact({ name: 'alice', address: ALICE })
    const plan = await buildSend({ ...at, from: VITALIK, to: 'alice', amount: '0.1', message: 'gm' })
    expect(plan.summary).toBe('Send 0.1 ETH to alice with a message')
    expect(hexToString(plan.transactions[0]?.data ?? '0x')).toBe('gm')
  })

  test('of a token is a transfer call', async () => {
    const at = start()
    const plan = await buildSend({ ...at, from: VITALIK, to: BOB, amount: '25', token: 'USDC' })
    const [tx] = plan.transactions
    expectValue(tx?.to).toBe(USDC)
    expect(decodeFunctionData({ abi: erc20Abi, data: tx?.data ?? '0x' })).toEqual({ functionName: 'transfer', args: [BOB, 25_000_000n] })
  })

  test('without estimates leaves the nonce, gas and fees to the wallet', async () => {
    const at = start()
    const plan = await buildSend({ ...at, from: VITALIK, to: ALICE, amount: '1', estimateGas: false })
    expect(plan.transactions[0]).toMatchObject({ nonce: null, gas: null, serialized: null })
  })

  test('needs the funds, and an account', async () => {
    const at = start()
    expect(await errorCode(buildSend({ ...at, from: VITALIK, to: ALICE, amount: '11' }))).toBe('INSUFFICIENT_FUNDS')
    expect(await errorCode(buildSend({ ...at, from: VITALIK, to: ALICE, amount: '2000', token: 'USDC' }))).toBe('INSUFFICIENT_FUNDS')
    expect(await errorCode(buildSend({ ...at, to: ALICE, amount: '1' }))).toBe('NO_ACCOUNT')
    expect(await errorCode(buildSend({ ...at, from: VITALIK, to: ALICE, amount: '1', token: 'USDC', message: 'hi' }))).toBe('INVALID_INPUT')
  })

  test("of a share or everything keeps back what the network fee needs, for ETH only", async () => {
    const at = start()
    expect((await buildSend({ ...at, from: VITALIK, to: BOB, amount: '25%', token: 'USDC' })).summary).toBe(`Send 250 USDC to ${BOB}`)
    expect((await buildSend({ ...at, from: VITALIK, to: BOB, amount: 'max', token: 'USDC' })).summary).toBe(`Send 1000 USDC to ${BOB}`)
    expect((await buildSend({ ...at, from: VITALIK, to: ALICE, amount: '50%' })).transactions[0]?.value).toBe(parseEther('5').toString())
    const [all] = (await buildSend({ ...at, from: VITALIK, to: ALICE, amount: 'max' })).transactions
    const kept = parseEther('10') - BigInt(all?.value ?? 0)
    // The gas at the most it may cost, and a quarter more.
    expect(kept).toBe((BigInt(all?.gas ?? 0) * BigInt(all?.maxFeePerGas ?? 0) * 5n) / 4n)
    expect(await errorCode(buildSend({ ...at, from: VITALIK, to: ALICE, amount: '150%' }))).toBe('INVALID_INPUT')
    expect(await errorCode(buildSend({ ...at, from: ALICE, to: BOB, amount: 'max' }))).toBe('INSUFFICIENT_FUNDS')
    expect(await errorCode(buildSend({ ...at, from: ALICE, to: BOB, amount: 'max', token: 'USDC' }))).toBe('INSUFFICIENT_FUNDS')
  })

  test('of an NFT checks who owns it', async () => {
    const at = start()
    const plan = await buildNftSend({ ...at, from: VITALIK, to: BOB, collection: 'BAYC', tokenId: '7' })
    expect(decodeFunctionData({ abi: erc721Abi, data: plan.transactions[0]?.data ?? '0x' })).toEqual({ functionName: 'safeTransferFrom', args: [VITALIK, BOB, 7n] })
    expect(await errorCode(buildNftSend({ ...at, from: VITALIK, to: BOB, collection: 'BAYC', tokenId: '9' }))).toBe('NOT_OWNER')
    expect(await errorCode(buildNftSend({ ...at, from: VITALIK, to: BOB, collection: 'BAYC', tokenId: '404' }))).toBe('NOT_FOUND')
  })

  test('that the recipient would refuse says it is a contract, or delegated to one', async () => {
    const CONTRACT = '0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe'
    const DELEGATED = '0x7702770277027702770277027702770277027702'
    const at = start({ contracts: { [CONTRACT]: '0x6080604052', [DELEGATED]: `0xef0100${'11'.repeat(20)}` } })
    // Plain ETH is taken; with a message (data), the contract refuses it.
    expect((await buildSend({ ...at, from: VITALIK, to: CONTRACT, amount: '1' })).transactions).toHaveLength(1)
    const message = await appError(buildSend({ ...at, from: VITALIK, to: CONTRACT, amount: '1', message: 'gm' }))
    expect(message.code).toBe('TX_REVERTED')
    expect(message.hint).toBe(`${getAddress(CONTRACT)} is a contract, and it refuses ETH sent with a message. Send it without a message.`)
    // A safe NFT transfer needs the recipient to accept ERC-721s.
    const nft = await appError(buildNftSend({ ...at, from: VITALIK, to: DELEGATED, collection: 'BAYC', tokenId: '7' }))
    expect(nft.code).toBe('TX_REVERTED')
    expect(nft.hint).toBe(
      `${getAddress(DELEGATED)} is an account delegated to a contract (EIP-7702), and it refuses this NFT: a safe transfer needs it to accept ERC-721 tokens (onERC721Received).`,
    )
  })
})

describe('a batch send', () => {
  test('of ETH pays the total plus the fee, in one call', async () => {
    const at = start()
    const plan = await buildBatchSend({ ...at, from: VITALIK, text: `${ALICE},1\n${BOB},0.5`, asset: { kind: 'native' } })
    expect(plan).toMatchObject({ total: '1.5', fee: '0.001', summary: 'Send 1.5 ETH to 2 recipients' })
    const [tx] = plan.transactions
    expect(tx).toMatchObject({ to: BATCH_DISTRIBUTOR, value: (parseEther('1.5') + FEE).toString(), note: null })
    expect(decodeFunctionData({ abi: BatchDistributorAbi, data: tx?.data ?? '0x' }).functionName).toBe('distributeEther')
  })

  test('of a token approves the distributor first, and leaves the send for the wallet to estimate', async () => {
    const at = start()
    const plan = await buildBatchSend({ ...at, from: VITALIK, text: `${ALICE},10\n${BOB},5`, asset: { kind: 'erc20', token: 'USDC' } })
    const [approve, send] = plan.transactions
    expect(decodeFunctionData({ abi: erc20Abi, data: approve?.data ?? '0x' })).toEqual({ functionName: 'approve', args: [BATCH_DISTRIBUTOR, 15_000_000n] })
    expect(approve).toMatchObject({ step: 1, nonce: 7, gas: '60000' })
    expect(send).toMatchObject({ step: 2, nonce: 8, gas: null, value: FEE.toString(), serialized: null })
    expect(send?.note).toContain('step 1')
  })

  test('of a token skips the approval when the allowance covers it, and can approve any amount', async () => {
    const allowed = start({
      tokens: { [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: { [VITALIK]: 1_000_000_000n }, allowances: { [`${VITALIK}:${BATCH_DISTRIBUTOR}`]: 100_000_000n } } },
    })
    const plan = await buildBatchSend({ ...allowed, from: VITALIK, text: `${ALICE},10`, asset: { kind: 'erc20', token: 'USDC' } })
    expect(plan.transactions.map((t) => t.gas)).toEqual(['60000'])
    await chain?.stop()
    const fresh = start()
    const max = await buildBatchSend({ ...fresh, from: VITALIK, text: `${ALICE},10`, asset: { kind: 'erc20', token: 'USDC' }, approveMax: true })
    expect(decodeFunctionData({ abi: erc20Abi, data: max.transactions[0]?.data ?? '0x' }).args).toEqual([BATCH_DISTRIBUTOR, maxUint256])
  })

  test('of NFTs checks each is owned, and approves the collection', async () => {
    const at = start()
    const plan = await buildBatchSend({ ...at, from: VITALIK, text: `${ALICE},7\n${BOB},8`, asset: { kind: 'erc721', collection: 'BAYC' } })
    expect(decodeFunctionData({ abi: erc721Abi, data: plan.transactions[0]?.data ?? '0x' })).toEqual({ functionName: 'setApprovalForAll', args: [BATCH_DISTRIBUTOR, true] })
    expect(plan.total).toBe('2')
    expect(await errorCode(buildBatchSend({ ...at, from: VITALIK, text: `${ALICE},9`, asset: { kind: 'erc721', collection: 'BAYC' } }))).toBe('NOT_OWNER')
  })

  test('can give everyone the same amount, to recipients alone', async () => {
    const at = start()
    const plan = await buildBatchSend({ ...at, from: VITALIK, text: `address\n${ALICE}\n${BOB},\n`, asset: { kind: 'erc20', token: 'USDC' }, each: '20' })
    expect(plan).toMatchObject({ total: '40', summary: 'Send 40 USDC to 2 recipients' })
    const own = await appError(buildBatchSend({ ...at, from: VITALIK, text: `${ALICE}\n${BOB},5`, asset: { kind: 'native' }, each: '1' }))
    expect([own.code, own.message + (own.hint ?? '')]).toEqual(['INVALID_INPUT', stringContaining('Has its own amount, but everyone gets 1')])
    expect(await errorCode(buildBatchSend({ ...at, from: VITALIK, text: ALICE, asset: { kind: 'native' }, each: '0' }))).toBe('INVALID_INPUT')
    expect(await errorCode(buildBatchSend({ ...at, from: VITALIK, text: ALICE, asset: { kind: 'erc721', collection: 'BAYC' }, each: '1' }))).toBe('INVALID_INPUT')
  })

  test("refuses bad lines, and a chain without the distributor", async () => {
    const at = start()
    expect(await errorCode(buildBatchSend({ ...at, from: VITALIK, text: `${ALICE},x`, asset: { kind: 'native' } }))).toBe('INVALID_INPUT')
    expect(await errorCode(buildBatchSend({ ...at, from: VITALIK, text: `nobody,1`, asset: { kind: 'native' } }))).toBe('INVALID_TARGET')
    await chain?.stop()
    const none = start({ distributor: false })
    expect(await errorCode(buildBatchSend({ ...none, from: VITALIK, text: `${ALICE},1`, asset: { kind: 'native' } }))).toBe('UNSUPPORTED_CHAIN')
  })
})

describe('a swap', () => {
  test('is quoted through zFi, and needs no approval from ETH', async () => {
    const at = start({ quote: { amountOut: 3_000_000_000n, source: 3 } })
    const quote = await getSwapQuote({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' })
    expect(quote).toMatchObject({ amountIn: '1', slippage: '0.5', slippageBps: 50 })
    expect(quote.best).toMatchObject({ aggregator: 'zFi', amountOut: '3000', via: 'V3', approvalTarget: ZROUTER })
    expect(quote.sources).toContainEqual({ source: 'aggregators', status: 'skipped', message: stringContaining('ETHmetal API') })
    const plan = await buildSwap({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' })
    expect(plan.transactions).toHaveLength(1)
    expect(plan.transactions[0]).toMatchObject({ to: ZROUTER, value: parseEther('1').toString() })
  })

  test('from a token approves the router first', async () => {
    const at = start({ quote: { amountOut: parseEther('0.3') } })
    const plan = await buildSwap({ ...at, from: VITALIK, tokenIn: 'USDC', tokenOut: 'ETH', amount: '1000' })
    const [approve, swap] = plan.transactions
    expect(decodeFunctionData({ abi: erc20Abi, data: approve?.data ?? '0x' })).toEqual({ functionName: 'approve', args: [ZROUTER, 1_000_000_000n] })
    expect(swap).toMatchObject({ to: ZROUTER, gas: null })
  })

  test('takes aggregator routes from the ETHmetal API, best first', async () => {
    const at = start({ quote: { amountOut: 2_900_000_000n } })
    const router = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'
    const api = Bun.serve({
      port: 0,
      fetch: () => Response.json({ routes: { kyber: { name: 'kyberswap', amountOut: '3010000000', routerAddress: router, data: '0xabcdef', transactionValue: '1000000000000000000' } } }),
    })
    process.env.ETHMETAL_API_URL = api.url.href
    try {
      const quote = await getSwapQuote({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' })
      expect(quote.routes.map((r) => [r.aggregator, r.amountOut])).toEqual([
        ['kyberswap', '3010'],
        ['zFi', '2900'],
      ])
      const plan = await buildSwap({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1', route: 'zfi' })
      expectValue(plan.route.aggregator).toBe('zFi')
    } finally {
      delete process.env.ETHMETAL_API_URL
      await api.stop(true)
    }
  })

  const M = 1_000_000n
  const ETHER = parseEther('1')

  test("goes through Uniswap's own pools when they give more than zFi, and says what each gives", async () => {
    const at = start({
      quote: { amountOut: 1_500_000_000n },
      pools: [
        { version: 'V3', fee: 500, tokens: [WETH, USDC], reserves: [10_000n * ETHER, 20_000_000n * M] },
        { version: 'V3', fee: 3000, tokens: [WETH, USDC], reserves: [100n * ETHER, 200_000n * M] },
        { version: 'V2', tokens: [WETH, USDC], reserves: [1_000n * ETHER, 2_000_000n * M] },
      ],
    })
    const quote = await getSwapQuote({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' })
    expect(quote.routes.map((r) => [r.aggregator, r.amountOut, r.via, r.priceImpactBps])).toEqual([
      ['Uniswap V3', '1999.800019', '0.05% pool', 1],
      ['Uniswap V2', '1998.001998', 'one pool', 10],
      ['zFi', '1500', 'V3', null],
    ])
    // Nobody is approved for ether, and what's held is known.
    expect(quote).toMatchObject({ balance: '10', best: { approvalTarget: UNISWAP.ethereum.router, allowance: null, needsApproval: false, feeBps: 0 } })
    expect(findRoute(quote, 'uniswap').aggregator).toBe('Uniswap V3')
    expect(findRoute(quote, 'uniswap-v2').aggregator).toBe('Uniswap V2')
    expect(() => findRoute(quote, 'kyberswap')).toThrow('No kyberswap route')

    const plan = await buildSwap({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' })
    expect(plan.transactions).toHaveLength(1)
    // Estimated, so it runs: SwapRouter02's call pays at least the quote less the slippage.
    expect(plan.transactions[0]).toMatchObject({ to: UNISWAP.ethereum.router, value: ETHER.toString(), gas: '60000' })
    const [deadline, calls] = decodeRouter(plan.transactions[0]?.data)
    expect(Number(deadline)).toBeGreaterThan(Date.now() / 1000)
    expect(calls).toEqual([
      { functionName: 'exactInputSingle', args: [{ tokenIn: WETH, tokenOut: USDC, fee: 500, recipient: VITALIK, amountIn: ETHER, amountOutMinimum: (1_999_800_019n * 9950n) / 10_000n, sqrtPriceLimitX96: 0n }] },
    ])
  })

  test('to ETH unwraps it for the account, after approving Uniswap for what is sold', async () => {
    const pools = [{ version: 'V2' as const, tokens: [WETH, USDC] as [string, string], reserves: [1_000n * ETHER, 2_000_000n * M] as [bigint, bigint] }]
    const at = start({ pools })
    const plan = await buildSwap({ ...at, from: VITALIK, tokenIn: 'USDC', tokenOut: 'ETH', amount: '50%' })
    expect(plan.quote).toMatchObject({ amountIn: '500', balance: '1000', best: { allowance: '0', needsApproval: true } })
    expect(plan.transactions.map((t) => [t.to, t.gas])).toEqual([[USDC, '60000'], [UNISWAP.ethereum.router, null]])
    const [, calls] = decodeRouter(plan.transactions[1]?.data)
    const router = '0x0000000000000000000000000000000000000002'
    expect(calls).toMatchObject([
      { functionName: 'swapExactTokensForTokens', args: [500n * M, expect.any(BigInt), [USDC, WETH], router] },
      { functionName: 'unwrapWETH9', args: [expect.any(BigInt), VITALIK] },
    ])

    await chain?.stop()
    // Approved for it already: one step, which the chain runs.
    const allowed = start({ pools, tokens: { [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: { [VITALIK]: 1_000n * M }, allowances: { [`${VITALIK}:${UNISWAP.ethereum.router}`]: maxUint256 } } } })
    const again = await buildSwap({ ...allowed, from: VITALIK, tokenIn: 'USDC', tokenOut: 'ETH', amount: 'max' })
    expect(again.transactions.map((t) => t.gas)).toEqual(['60000'])
    expect(again.quote.best.needsApproval).toBe(false)
  })

  test('goes through a second pool when that gives more, or is the only way', async () => {
    const DAI = '0x6B175474E89094C44Da98b954EedeAC495271d0F'
    const at = start({
      pools: [
        { version: 'V3', fee: 10_000, tokens: [WETH, DAI], reserves: [1n * ETHER, 1_000n * ETHER] },
        { version: 'V3', fee: 500, tokens: [WETH, USDC], reserves: [10_000n * ETHER, 20_000_000n * M] },
        { version: 'V3', fee: 100, tokens: [USDC, DAI], reserves: [20_000_000n * M, 20_000_000n * ETHER] },
      ],
    })
    const plan = await buildSwap({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'DAI', amount: '1' })
    expect(plan.route).toMatchObject({ aggregator: 'Uniswap V3', via: 'USDC, 0.05% and 0.01% pools' })
    const [, calls] = decodeRouter(plan.transactions[0]?.data)
    expect(calls).toMatchObject([{ functionName: 'exactInput', args: [{ path: v3Path([WETH, USDC, DAI], [500, 100]).toLowerCase(), recipient: VITALIK }] }])
    expect(plan.transactions[0]?.gas).toBe('60000')
  })

  test('of all the ETH held leaves the network fee, and needs what it sells', async () => {
    const at = start({ quote: { amountOut: 3_000_000_000n } })
    const max = await getSwapQuote({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: 'max' })
    expect(BigInt(max.amountInRaw)).toBeLessThan(parseEther('10'))
    expect(BigInt(max.amountInRaw)).toBeGreaterThan(parseEther('9.98'))
    // A quote is still worth having without the funds. A swap isn't.
    expect(await getSwapQuote({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '11' })).toMatchObject({ balance: '10' })
    expect(await errorCode(buildSwap({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '11' }))).toBe('INSUFFICIENT_FUNDS')
  })

  test("price impact is a trade's price against a smaller one's", () => {
    expect(impactBps({ in: 1_000n * M, out: 990n * M }, { in: M, out: M })).toBe(100)
    expect(impactBps({ in: M, out: M }, { in: M, out: M })).toBe(0)
    expect(impactBps({ in: M, out: M }, { in: 1n, out: 1n })).toBeNull()
  })

  test('refuses to build a route without tokens', () => {
    expect(() => uniswapCall('ethereum', { version: 'V2', tokens: [], fees: [], amountOut: 1n, priceImpactBps: null }, { tokenIn: WETH, tokenOut: USDC, amountIn: 1n, minOut: 1n, recipient: VITALIK, deadline: 1n })).toThrow('at least two tokens')
  })

  test("a server too slow for the quotes isn't taken for one without pools", async () => {
    const pools: MockPool[] = [{ version: 'V3', fee: 500, tokens: [WETH, USDC], reserves: [10_000n * ETHER, 20_000_000n * M] }]
    const ask = { from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' }
    const slow = start({ pools, slowFor: batchWith(UNISWAP.ethereum.quoter) })
    const error = await appError(getSwapQuote({ ...slow, ...ask }))
    expect(error).toMatchObject({ code: 'RPC_ERROR', retryable: true })
    expect(error.message).not.toContain('no pool')

    await chain?.stop()
    // V2's answer alone may be a worse price than V3's, so the quote says what's missing.
    const half = start({ pools: [...pools, { version: 'V2', fee: 3_000, tokens: [WETH, USDC], reserves: [10n * ETHER, 20_000n * M] }], quote: { amountOut: 1_500n * M }, slowFor: batchWith(UNISWAP.ethereum.quoter) })
    const quote = await getSwapQuote({ ...half, ...ask })
    expect(quote.routes.map((r) => r.aggregator)).toEqual(['Uniswap V2', 'zFi'])
    expect(quote.sources).toContainEqual({ source: 'Uniswap', status: 'partial', message: stringContaining("not checked: the pair's own V3 pools") })
    expect(quote.sources).toContainEqual({ source: 'Uniswap', status: 'partial', message: stringContaining('timed out') })
  })

  test('one slow source or hub costs only itself, and is named', async () => {
    const pools: MockPool[] = [{ version: 'V3', fee: 500, tokens: [WETH, USDC], reserves: [10_000n * ETHER, 20_000_000n * M] }]
    const ask = { from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' }
    const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7'
    const quoter = batchWith(UNISWAP.ethereum.quoter)
    const viaUsdt = start({ pools, quote: { amountOut: 1_500n * M }, slowFor: (data) => quoter(data) && data.includes(USDT.slice(2)) })
    const quote = await getSwapQuote({ ...viaUsdt, ...ask })
    expect(quote.best).toMatchObject({ aggregator: 'Uniswap V3', via: '0.05% pool' })
    const uniswap = quote.sources.find((s) => s.source === 'Uniswap')
    expect(uniswap?.status).toBe('partial')
    expect(uniswap?.message).toStartWith('not checked: V3 routes through USDT (')
    expect(unansweredLines(quote)).toEqual([`! A better route may be missing. Uniswap: ${uniswap?.message}`])

    // What a server answers late holds up its whole request, so none carries two of these. V2's paths are one search.
    const parts = [ZQUOTER.toLowerCase(), `${word(WETH)}${word(USDC)}`, `${word(WETH)}${word(USDT)}`]
    const v2 = UNISWAP.ethereum.v2?.toLowerCase().slice(2) ?? 'none'
    const carried = (chain?.requests ?? []).filter((body) => !body.includes(v2)).map((body) => parts.filter((part) => body.includes(part)).length)
    expect(Math.max(...carried)).toBe(1)
    expect(carried.filter((n) => n === 1).length).toBeGreaterThanOrEqual(3)

    await chain?.stop()
    const zfi = start({ pools, quote: { amountOut: 1_500n * M }, slowFor: (data) => !data.startsWith('0x82ad56cb') && data.includes(`${word(VITALIK)}${word(VITALIK)}`) })
    const without = await getSwapQuote({ ...zfi, ...ask })
    expect(without.routes.map((r) => r.aggregator)).toEqual(['Uniswap V3'])
    expect(without.sources).toContainEqual({ source: 'zFi', status: 'failed', message: stringContaining('timed out') })
  })

  test("a node that fails isn't taken for a contract that refuses", async () => {
    const send = start({ slowFor: (data) => data.startsWith(toFunctionSelector('ownerOf(uint256)')) })
    const owner = await appError(buildNftSend({ ...send, from: VITALIK, to: ALICE, collection: BAYC, tokenId: '7' }))
    expect(owner).toMatchObject({ code: 'RPC_ERROR', retryable: true })
    expect(owner.message).toMatch(/^localhost:\d+ failed to answer: request timed out$/)

    await chain?.stop()
    const gas = start({ slowFor: (data) => data === '0x' })
    expect(await appError(buildSend({ ...gas, from: VITALIK, to: ALICE, amount: '1' }))).toMatchObject({ code: 'RPC_ERROR', retryable: true })
  })

  test("a source that isn't on the chain is skipped, and doesn't hide that there's no route", async () => {
    chain = mockChain({ chainId: 8453, balances: { [VITALIK]: ETHER } })
    const error = await appError(getSwapQuote({ chain: 'base', rpcUrl: chain.url, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' }))
    expect(error.code).toBe('NO_ROUTE')
    expect(error.message).toContain("zQuoter isn't deployed on base")
  })

  test('says when no source has a route', async () => {
    const at = start({ quote: { amountOut: 0n } })
    expect(await errorCode(getSwapQuote({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' }))).toBe('NO_ROUTE')
    expect(await errorCode(getSwapQuote({ ...at, from: VITALIK, tokenIn: 'USDC', tokenOut: 'USDC', amount: '1' }))).toBe('INVALID_INPUT')
  })
})

/** SwapRouter02's calls inside its multicall, and the deadline. */
function decodeRouter(data: Hex | undefined) {
  const { functionName, args } = decodeFunctionData({ abi: swapRouterAbi, data: data ?? '0x' })
  if (functionName !== 'multicall') throw new Error(`Not a multicall: ${functionName}`)
  return [args[0], args[1].map((inner) => decodeFunctionData({ abi: swapRouterAbi, data: inner }))] as const
}

const UNKNOWN_SPENDER = '0x9999999999999999999999999999999999999999'
const UNLISTED = '0x8888888888888888888888888888888888888888'

/** Approvals to a spender nobody knows, one of them for a token on no list. */
const elsewhere = (logs: MockLogs) =>
  start({
    logs,
    tokens: {
      [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: {}, allowances: { [`${VITALIK}:${ZROUTER}`]: maxUint256, [`${VITALIK}:${UNKNOWN_SPENDER}`]: 7_000_000n, [`${ALICE}:${UNKNOWN_SPENDER}`]: 1n } },
      [UNLISTED]: { name: 'Odd\u202E Coin', symbol: 'ODD', decimals: 2, balances: {}, allowances: { [`${VITALIK}:${UNKNOWN_SPENDER}`]: 1_234n, [`${VITALIK}:${PERMIT2}`]: 0n } },
    },
    nfts: { [BAYC]: { name: 'BoredApeYachtClub', symbol: 'BAYC', owners: {}, approvedForAll: [`${VITALIK}:${UNKNOWN_SPENDER}`] } },
  })

const listed = (r: Awaited<ReturnType<typeof getApprovals>>) => r.approvals.map((a) => [a.tokenSymbol, a.spenderName, a.allowance, a.spender])
const byName = (a: (string | null)[], b: (string | null)[]) => a.join().localeCompare(b.join())

function approved() {
  return start({
    tokens: {
      [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: {}, allowances: { [`${VITALIK}:${ZROUTER}`]: maxUint256, [`${VITALIK}:${BATCH_DISTRIBUTOR}`]: 5_000_000n } },
    },
    nfts: { [BAYC]: { name: 'BoredApeYachtClub', symbol: 'BAYC', owners: {}, approvedForAll: [`${VITALIK}:${PERMIT2}`] } },
  })
}

describe('approvals', () => {
  test("are found among the known spenders, unlimited first", async () => {
    const at = approved()
    const result = await getApprovals({ target: VITALIK, ...at })
    expectValue(result.checked.spenders).toEqual(knownSpenders('ethereum').map((s) => s.address))
    expect(result.checked.searched).toBe(false)
    expect(result.approvals.map((a) => [a.tokenSymbol, a.spenderName, a.allowance, a.unlimited])).toEqual([
      ['BAYC', 'Permit2 (Uniswap)', null, true],
      ['USDC', 'zRouter (zFi swaps)', 'unlimited', true],
      ['USDC', 'BatchDistributor (batch sends)', '5', false],
    ])
  })

  test("are all found by searching the chain's events, where the server allows it", async () => {
    const all = [
      ['BAYC', null, null, UNKNOWN_SPENDER],
      ['USDC', 'zRouter (zFi swaps)', 'unlimited', ZROUTER],
      ['ODD', null, '12.34', UNKNOWN_SPENDER],
      ['USDC', null, '7', UNKNOWN_SPENDER],
    ]
    const at = elsewhere({ most: 100 })
    // Without the search, only the known spender's shows.
    expect(listed(await getApprovals({ target: VITALIK, ...at }))).toEqual(all.slice(1, 2))
    const found = await getApprovals({ target: VITALIK, ...at, search: true })
    expect(found.checked.searched).toBe(true)
    expect(listed(found).toSorted(byName)).toEqual(all.toSorted(byName))
    expect(found.approvals.find((a) => a.tokenSymbol === 'ODD')?.tokenName).toBe('Odd Coin')
    expect((await buildRevokeAll({ ...at, from: VITALIK, search: true })).transactions).toHaveLength(4)

    // A server that stops at one result is asked for fewer blocks at a time.
    await chain?.stop()
    const small = elsewhere({ most: 1 })
    expect(listed(await getApprovals({ target: VITALIK, ...small, search: true })).toSorted(byName)).toEqual(all.toSorted(byName))
    expect(chain?.calls.filter((c) => c === 'eth_getLogs').length).toBeGreaterThan(3)
  })

  test("aren't searched for by a server that won't, which says so rather than finding none", async () => {
    const refused = await appError(getApprovals({ target: VITALIK, ...elsewhere('refused'), search: true }))
    expect(refused.code).toBe('RPC_ERROR')
    expect(refused.message).toContain("doesn't search a whole chain")
    expect(refused.hint).toContain('ethmetal rpc set ethereum')
  })

  test('are revoked one by one, after checking each is live', async () => {
    const at = approved()
    const plan = await buildRevoke({ ...at, from: VITALIK, targets: [{ token: USDC, spender: ZROUTER }, { token: BAYC, spender: PERMIT2 }] })
    expect(plan.transactions.map((t) => decodeFunctionData({ abi: [...erc20Abi, ...erc721Abi], data: t.data }))).toEqual([
      { functionName: 'approve', args: [ZROUTER, 0n] },
      { functionName: 'setApprovalForAll', args: [PERMIT2, false] },
    ])
    expect(plan.transactions.map((t) => t.nonce)).toEqual([7, 8])
    expect(await errorCode(buildRevoke({ ...at, from: VITALIK, targets: [{ token: WETH, spender: ZROUTER }] }))).toBe('NOT_FOUND')
  })

  test("aren't taken for gone when the server is too slow to say", async () => {
    const slow = start({ slowFor: batchWith(toFunctionSelector('allowance(address,address)')) })
    expect(await appError(buildRevoke({ ...slow, from: VITALIK, targets: [{ token: USDC, spender: ZROUTER }] }))).toMatchObject({ code: 'RPC_ERROR', retryable: true })
  })

  test('can all be revoked, or only the unlimited ones', async () => {
    const at = approved()
    expect((await buildRevokeAll({ ...at, from: VITALIK })).transactions).toHaveLength(3)
    expect((await buildRevokeAll({ ...at, from: VITALIK, unlimitedOnly: true })).summary).toBe('Revoke 2 approvals')
  })
})
