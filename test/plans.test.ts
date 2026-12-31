import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { decodeFunctionData, erc20Abi, erc721Abi, getAddress, hexToString, maxUint256, parseEther, parseTransaction } from 'viem'
import { BatchDistributorAbi } from '../src/lib/abis/batch-distributor-abi'
import { setAccount } from '../src/lib/account'
import { buildRevoke, buildRevokeAll, getApprovals, KNOWN_SPENDERS, PERMIT2, unreadApprovals } from '../src/lib/approvals'
import { getBalance, getNftHoldings, getTokenBalances } from '../src/lib/balances'
import { BATCH_DISTRIBUTOR, buildBatchSend } from '../src/lib/batch'
import { addContact } from '../src/lib/contacts'
import { getHoldings } from '../src/lib/holdings'
import { buildNftSend, buildSend } from '../src/lib/send'
import { buildSwap, getSwapQuote, ZROUTER } from '../src/lib/swap'
import { findToken } from '../src/lib/tokens'
import { ALICE, appError, BOB, errorCode, expectValue, SLOW_TEST_MS, USDC, useTempHome, VITALIK, WETH } from './helpers'
import { stringContaining } from './matchers'
import { mockChain } from './mock-chain'

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)

const BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D'
const FEE = parseEther('0.001')

let chain: ReturnType<typeof mockChain> | undefined
afterEach(async () => {
  await chain?.stop()
  chain = undefined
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
  test('ETH, with no USD value when the API is not set', async () => {
    const at = start()
    expect(await getBalance({ target: VITALIK, ...at })).toMatchObject({ address: VITALIK, symbol: 'ETH', balance: '10', wei: parseEther('10').toString(), priceUsd: null, valueUsd: null })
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
    expect(held.problems).toEqual(["USDC didn't answer, so it may be held.", "Bored Ape Yacht Club didn't answer, so it may be held."])

    const { approvals, unread } = await getApprovals({ target: VITALIK, ...at })
    expect(approvals).toEqual([])
    expect(unread.map((u) => [u.tokenSymbol, u.spenderName])).toEqual(KNOWN_SPENDERS.map((s) => ['USDC', s.name]))
    expect(unreadApprovals({ unread })).toBe("3 approvals couldn't be checked, so they may be live: USDC didn't answer.")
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

  test('says when no source has a route', async () => {
    const at = start({ quote: { amountOut: 0n } })
    expect(await errorCode(getSwapQuote({ ...at, from: VITALIK, tokenIn: 'ETH', tokenOut: 'USDC', amount: '1' }))).toBe('NO_ROUTE')
    expect(await errorCode(getSwapQuote({ ...at, from: VITALIK, tokenIn: 'USDC', tokenOut: 'USDC', amount: '1' }))).toBe('INVALID_INPUT')
  })
})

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
    expectValue(result.checked.spenders).toEqual(KNOWN_SPENDERS.map((s) => s.address))
    expect(result.approvals.map((a) => [a.tokenSymbol, a.spenderName, a.allowance, a.unlimited])).toEqual([
      ['BAYC', 'Permit2 (Uniswap)', null, true],
      ['USDC', 'zRouter (zFi swaps)', 'unlimited', true],
      ['USDC', 'BatchDistributor (batch sends)', '5', false],
    ])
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

  test('can all be revoked, or only the unlimited ones', async () => {
    const at = approved()
    expect((await buildRevokeAll({ ...at, from: VITALIK })).transactions).toHaveLength(3)
    expect((await buildRevokeAll({ ...at, from: VITALIK, unlimitedOnly: true })).summary).toBe('Revoke 2 approvals')
  })
})
