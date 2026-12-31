import { describe, expect, test } from 'bun:test'
import { getAddress, parseEther, parseGwei } from 'viem'
import type { Approval } from '../src/lib/approvals'
import type { Balance, NftHolding } from '../src/lib/balances'
import type { BatchPlan } from '../src/lib/batch'
import type { Plan } from '../src/lib/plan'
import { amountProblem } from '../src/lib/spend'
import type { SwapQuote } from '../src/lib/swap'
import type { TokenListToken } from '../src/lib/tokens'
import { approvalLabel, balanceLines, batchLines, contactLines, parseErrorLines, planLines, quoteLines, shortData, usdText, wrapWords } from '../src/lib/text'
import { ALICE, USDC, VITALIK } from './helpers'

const ROUTER = getAddress('0x000000000000FB114709235f1ccBFfb925F600e4')

const plan: Plan = {
  chain: 'ethereum',
  chainId: 1,
  from: VITALIK,
  summary: 'Send 10 USDC to alice',
  transactions: [
    {
      step: 1,
      description: 'Approve',
      chainId: 1,
      from: VITALIK,
      to: USDC,
      value: '0',
      data: '0x095ea7b3',
      nonce: 7,
      gas: '60000',
      maxFeePerGas: parseGwei('21').toString(),
      maxPriorityFeePerGas: parseGwei('1').toString(),
      serialized: '0x02',
      note: null,
    },
    {
      step: 2,
      description: 'Send',
      chainId: 1,
      from: VITALIK,
      to: ALICE,
      value: parseEther('0.5').toString(),
      data: `0x${'ab'.repeat(100)}`,
      nonce: 8,
      gas: null,
      maxFeePerGas: parseGwei('21').toString(),
      maxPriorityFeePerGas: parseGwei('1').toString(),
      serialized: null,
      note: "Gas can't be estimated until step 1 is mined",
    },
  ],
}

/** A batch of USDC or BAYC to alice, then vitalik.eth: one recipient per amount. */
const batch = (kind: 'erc20' | 'erc721', amounts: string[]): BatchPlan => ({
  ...plan,
  asset: { kind, address: USDC, symbol: kind === 'erc20' ? 'USDC' : 'BAYC', decimals: kind === 'erc20' ? 6 : null },
  recipients: amounts.map((amount, i) => ({ address: i ? VITALIK : ALICE, name: i ? 'vitalik.eth' : null, amount, raw: amount })),
  total: kind === 'erc20' ? '12.5' : '2',
  totalRaw: '0',
  fee: '0.001',
  feeWei: '1000000000000000',
})

describe('menu display', () => {
  test('shortens only long calldata, saying how long it is', () => {
    expect(shortData('0x1234')).toBe('0x1234')
    const long = shortData(`0x${'ab'.repeat(100)}`)
    expect(long).toEndWith('(100 bytes)')
    expect(long.length).toBeLessThan(80)
  })

  test('shows each step of a plan, with addresses in full and its fees or note', () => {
    const text = planLines(plan).join('\n')
    expect(text).toContain(`From ${VITALIK} on ethereum (chain 1)`)
    expect(text).toContain(`Step 1: Approve\n  to     ${USDC}\n  value  0 ETH`)
    expect(text).toContain('nonce 7 · gas 60000 · max fee 21 gwei · tip 1 gwei')
    expect(text).toContain(`  to     ${ALICE}\n  value  0.5 ETH`)
    expect(text).toContain("nonce 8 · max fee 21 gwei\n  Gas can't be estimated until step 1 is mined")
  })

  test('marks the best route first, and says how each source did', () => {
    const token: TokenListToken = { chainId: 1, address: USDC, name: 'USD Coin', symbol: 'USDC', decimals: 6 }
    const route = { aggregator: 'zFi', amountOut: '3000', amountOutRaw: '3000000000', via: 'V3', priceImpactBps: null, feeBps: 0, approvalTarget: ROUTER, allowance: null, allowanceRaw: null, needsApproval: false, tx: { to: ROUTER, data: '0x', value: '0' } } as const
    const quote: SwapQuote = {
      chain: 'ethereum',
      chainId: 1,
      from: VITALIK,
      tokenIn: { ...token, address: getAddress('0x0000000000000000000000000000000000000000'), name: 'Ether', symbol: 'ETH', decimals: 18 },
      tokenOut: token,
      amountIn: '1',
      amountInRaw: '1000000000000000000',
      balance: '2.5',
      balanceRaw: '2500000000000000000',
      slippage: '0.5',
      slippageBps: 50,
      routes: [route, { ...route, aggregator: 'kyberswap', amountOut: '2990', amountOutRaw: '2990000000', via: null, priceImpactBps: 12, feeBps: 10 }],
      best: route,
      sources: [
        { source: 'aggregators', status: 'ok', message: null },
        { source: 'zFi', status: 'ok', message: null },
      ],
    }
    expect(quoteLines(quote)).toEqual([
      '1 ETH to USDC, slippage 0.5%',
      '2.5 ETH held.',
      '',
      '★ zFi: 3000 USDC via V3',
      '  kyberswap: 2990 USDC · price impact 0.12% · after a 0.10% fee · 0.33% less',
      '',
      'Sources',
      '  aggregators: ok',
      '  zFi: ok',
    ])
  })

  test('labels approvals by amount and spender', () => {
    const base: Approval = { kind: 'erc20', token: USDC, tokenName: 'USD Coin', tokenSymbol: 'USDC', spender: ROUTER, spenderName: 'zRouter (zFi swaps)', allowance: 'unlimited', allowanceRaw: '1', unlimited: true }
    expect(approvalLabel(base)).toBe('unlimited USDC → zRouter (zFi swaps)')
    expect(approvalLabel({ ...base, kind: 'erc721-all', tokenSymbol: 'BAYC', tokenName: 'Bored Ape Yacht Club', spenderName: null, allowance: null })).toBe(`all BAYC (Bored Ape Yacht Club) → ${ROUTER}`)
  })

  test('lists balances, skipping collections held at zero', () => {
    const native: Balance = { address: VITALIK, ensName: null, chain: 'ethereum', chainId: 1, symbol: 'ETH', balance: '2', wei: '2', priceUsd: '3000', valueUsd: '6000.00', priceProblem: null }
    const nft: NftHolding = { address: USDC, name: 'Apes', symbol: 'APE', count: '0', tokenIds: [], enumerable: true, verified: true, custom: false }
    expect(balanceLines({ native, tokens: [], nfts: [nft, { ...nft, name: 'Punks', count: '2', tokenIds: ['1', '2'] }], problems: [] })).toEqual([
      VITALIK,
      '2 ETH  $6,000.00',
      '',
      'Tokens',
      '  none on the list',
      '',
      'NFTs',
      '  Punks: #1 #2',
    ])
    // A part that couldn't be read says so: it's never an empty list.
    expect(balanceLines({ native, tokens: null, nfts: null, problems: ["Tokens on Ethereum couldn't be read. It timed out."] })).toEqual([
      VITALIK,
      '2 ETH  $6,000.00',
      "! Tokens on Ethereum couldn't be read. It timed out.",
      '',
      'Tokens',
      '  unknown',
      '',
      'NFTs',
      '  unknown',
    ])
  })

  test('writes values in dollars, and never a small one as nothing', () => {
    expect([usdText('1234.5', '1'), usdText('0.00', '1'), usdText('0.00', '0'), usdText(null, '1')]).toEqual(['$1,234.50', '<$0.01', '$0.00', ''])
  })

  test('lists contacts with their notes and tags', () => {
    expect(contactLines([{ id: '1', name: 'alice', address: ALICE, chain: null, metadata: { tags: ['friends'], version: '0.0.1', note: 'met at devcon' } }])).toEqual([
      'alice',
      `  ${ALICE}`,
      '  met at devcon · #friends',
    ])
  })

  test("caps a batch's unreadable lines", () => {
    const errors = Array.from({ length: 12 }, (_, i) => ({ line: i + 1, text: 'x', reason: 'Invalid amount' }))
    const lines = parseErrorLines(errors)
    expect(lines).toHaveLength(11)
    expect(lines.at(-1)).toBe('…and 2 more')
  })

  test("lists a batch's recipients in full, with the total and the fee", () => {
    expect(batchLines(batch('erc20', ['10', '2.5']), 'ETH')).toEqual([
      `10 USDC  → ${ALICE}`,
      `2.5 USDC → ${VITALIK} (vitalik.eth)`,
      '',
      "12.5 USDC to 2 recipients, plus the distributor's fee of 0.001 ETH",
    ])
    expect(batchLines(batch('erc721', ['7', '8']), 'ETH')).toEqual([
      `BAYC #7 → ${ALICE}`,
      `BAYC #8 → ${VITALIK} (vitalik.eth)`,
      '',
      "2 NFTs to 2 recipients, plus the distributor's fee of 0.001 ETH",
    ])
  })

  test('wraps long messages at spaces, never splitting an address', () => {
    expect(wrapWords('one two three four', 9)).toBe('one two\nthree\nfour')
    expect(wrapWords(`send to ${VITALIK} now`, 20)).toBe(`send to\n${VITALIK}\nnow`)
    expect(wrapWords('short\nlines stay', 20)).toBe('short\nlines stay')
  })

  test('takes only positive amounts, shares and max', () => {
    for (const good of ['0.5', '.5', '50%', '12.5 %', '100%', 'max', 'All']) expect(amountProblem(good)).toBeUndefined()
    for (const bad of ['0', '-1', 'abc', '', '0%', '101%', '-5%', '%']) expect(amountProblem(bad)).toBeDefined()
  })
})
