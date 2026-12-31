import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { z } from 'incur'
import type { ChainName } from '../src/lib/chains'
import { exact } from '../src/lib/money'
import { loadPortfolio, notices, portfolioOwners } from '../src/lib/portfolio'
import { setRpc, setTokenPricesOn } from '../src/lib/settings'
import { setPriceServer } from '../src/lib/token-prices'
import { addCustomToken } from '../src/lib/tokens'
import { ALICE, appError, errorCode, readCli, runCli, SLOW_TEST_MS, USDC, useTempHome } from './helpers'
import { mockChain } from './mock-chain'
import { BASE_USDC, type Coin, llama, quiet, startWallets, stopAll, stops, usdc } from './portfolio-chains'

// The portfolio against three stand-in chains and a stand-in for DefiLlama.

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)

const UNKNOWN = '0x1111111111111111111111111111111111111111'

afterEach(stopAll)

const all = async (request: { asset?: string; chains?: readonly ChainName[] } = {}) => loadPortfolio({ owners: await portfolioOwners(), ...request })
const usd = (value: bigint | null) => (value === null ? null : exact(value, 18))

describe('the portfolio', () => {
  test('adds up wallets and chains, with shares of each', async () => {
    await startWallets()
    const p = await all()
    // Main: 2 ETH + 1,000 + 500 USDC. Savings: 1 + 1 ETH and 0.5 WETH.
    expect(usd(p.value)).toBe('10500')
    expect(p.complete).toBe(true)
    expect(p.owners.map((o) => [o.owner.label, usd(o.value), o.complete])).toEqual([['Main', '5500', true], ['Savings', '5000', true]])
    expect(p.chains.map((c) => [c.chain, usd(c.value)])).toEqual([['ethereum', '8000'], ['arbitrum', '0'], ['base', '2500']])
    // ETH and USDC on two chains each are one asset each; wrapped ether is its own, at ether's price.
    expect(p.assets.map((a) => [a.symbol, exact(a.amount, a.decimals), usd(a.value), a.chains])).toEqual([
      ['ETH', '4', '8000', ['ethereum', 'base']],
      ['USDC', '1500', '1500', ['ethereum', 'base']],
      ['WETH', '0.5', '1000', ['ethereum']],
    ])
  })

  test('asks each chain once, however many wallets there are', async () => {
    const mocks = await startWallets()
    mocks.base.calls.length = 0
    await all()
    expect(mocks.base.calls).toEqual(['eth_chainId', 'eth_call', 'eth_call'])
  })

  test('a chain that is down is named with the reason, and left out of the total', async () => {
    await startWallets({ down: ['base'] })
    const p = await all()
    expect(usd(p.value)).toBe('8000')
    expect(p.complete).toBe(false)
    expect(p.chains.map((c) => usd(c.value))).toEqual(['8000', '0', null])
    expect(p.owners.map((o) => o.complete)).toEqual([false, false])
    const [notice, ...rest] = notices(p)
    expect(rest).toEqual([])
    expect(notice?.title).toBe("Base couldn't be read")
    expect(notice?.detail).toMatch(/^What Main and Savings hold there isn't in the total\. Couldn't reach localhost:\d+\.$/)
  })

  test('with every chain down, the total is unknown, not zero', async () => {
    await startWallets({ down: ['ethereum', 'arbitrum', 'base'] })
    const p = await all()
    expect(p.value).toBeNull()
    expect(p.asOf).toBeNull()
    // The three failures have a reason each: every stand-in has its own port.
    expect(notices(p).map((n) => n.title)).toEqual(["Ethereum couldn't be read", "Arbitrum couldn't be read", "Base couldn't be read"])
  })

  test('a token that does not answer may be held, so it is named', async () => {
    await startWallets({ brokenUsdc: true })
    const p = await all()
    expect(usd(p.value)).toBe('10000')
    expect(p.complete).toBe(false)
    expect(notices(p)).toEqual([{ title: "USDC on Base didn't answer", detail: "If Main and Savings hold any, it's missing here." }])
  })

  test('one asset across wallets, by symbol or by contract on any chain', async () => {
    await startWallets()
    for (const asset of ['usdc', BASE_USDC]) {
      const p = await all({ asset })
      expect(p.assets.map((a) => a.symbol)).toEqual(['USDC'])
      expect(usd(p.value)).toBe('1500')
      expect(p.owners.map((o) => usd(o.value))).toEqual(['1500', '0'])
    }
    expect((await all({ asset: 'eth' })).assets.map((a) => a.symbol)).toEqual(['ETH'])
    expect(await errorCode(all({ asset: 'NOPE' }))).toBe('NOT_FOUND')
  })
})

describe('token prices', () => {
  test('turned off, tokens have no value and say why; ether keeps its own', async () => {
    await startWallets()
    const asked = llama({})
    setTokenPricesOn(false)
    const p = await all()
    expect(asked).toEqual([])
    expect(usd(p.value)).toBe('9000')
    expect(notices(p)).toEqual([{ title: 'Token prices are off', detail: "USDC isn't in the total." }])
  })

  test('that are unsure, a day old, zero, or for other decimals are not used', async () => {
    await startWallets()
    const bad: Coin[] = [{ price: 1, confidence: 0.79 }, { price: 1, age: 90_000 }, { price: 0 }, { price: 1, decimals: 18 }]
    for (const coin of bad) {
      llama({ [`ethereum:${USDC}`]: coin, [`base:${BASE_USDC}`]: coin })
      const p = await all()
      expect(usd(p.value)).toBe('9000')
      expect(notices(p)).toEqual([{ title: 'No reliable price for USDC', detail: "It isn't in the total." }])
    }
  })

  test('that can not be loaded say so, and nothing else is lost', async () => {
    await startWallets()
    setPriceServer('http://127.0.0.1:1')
    const p = await all()
    expect(usd(p.value)).toBe('9000')
    expect(notices(p)).toEqual([{ title: "Couldn't load the price of USDC", detail: "It isn't in the total. Couldn't reach 127.0.0.1:1 for token prices." }])
  })

  test('are used digit for digit', async () => {
    await startWallets()
    llama({ [`ethereum:${USDC}`]: { price: '0.99979879999999991234' }, [`base:${BASE_USDC}`]: { price: '0.99979879999999991234' } })
    expect((await all({ asset: 'USDC' })).value).toBe(1500n * 99_979_879_999_999_991_234n / 100n)
  })

  test('more than 5% apart split a token into one per chain: a bridged one lost its peg', async () => {
    await startWallets()
    llama({ [`ethereum:${USDC}`]: { price: 1 }, [`base:${BASE_USDC}`]: { price: 0.9 } })
    expect((await all({ asset: 'USDC' })).assets.map((a) => [usd(a.value), a.chains])).toEqual([['1000', ['ethereum']], ['450', ['base']]])
  })
})

describe('an added token', () => {
  test('is read, listed as yours, and its name is made safe to show', async () => {
    await startWallets()
    const extra = mockChain({ tokens: { ...quiet('ethereum'), [USDC]: usdc({}), [UNKNOWN]: { name: 'Free \u001B[31mmoney', symbol: 'FREE\u202E', decimals: 0, balances: { [ALICE]: 7n } } } })
    stops.push(extra.stop)
    await setRpc('ethereum', extra.url)
    await addCustomToken('ethereum', UNKNOWN)
    const p = await all({ chains: ['ethereum'] })
    expect(p.assets.map((a) => [a.symbol, a.name, a.listed, a.value])).toEqual([['FREE', 'Free [31mmoney', false, null]])
    expect(p.value).toBeNull()
  })
})

describe('ethmetal portfolio', () => {
  const Fields = z.looseObject({ totalUsd: z.string().nullable(), complete: z.boolean(), missing: z.array(z.looseObject({ kind: z.string(), chain: z.string(), wallet: z.string().nullable() })) })

  test('gives agents exact strings, and what is missing', async () => {
    await startWallets({ down: ['arbitrum'] })
    const { exit, data } = await runCli(['portfolio'], Fields)
    expect(exit).toBe(0)
    expect(data).toMatchObject({ totalUsd: '10500', complete: false })
    expect(data.missing.map((m) => [m.kind, m.chain, m.wallet])).toEqual([['chain-unread', 'arbitrum', 'Main'], ['chain-unread', 'arbitrum', 'Savings']])
  })

  test('tells a person the total, what is missing first, then where it all is', async () => {
    await startWallets({ down: ['arbitrum'] })
    const text = await readCli('portfolio')
    expect(text).toStartWith('Total of 2 wallets: $10,500.00 (incomplete), as of 1')
    expect(text).toContain("! Arbitrum couldn't be read. What Main and Savings hold there isn't in the total.")
    expect(text).toMatch(/ETH +4 +\$2,000\.00 +\$8,000\.00 +76\.2% +Ethereum, Base/)
    expect(text).toMatch(/Main +\$5,500\.00 +52\.4% +incomplete/)
    expect(text).toMatch(/Arbitrum +unknown +incomplete/)
  })

  test('takes any address for once, and offers to follow it', async () => {
    await startWallets()
    const text = await readCli('portfolio', '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC')
    expect(text).toContain('$0.00')
    expect(text).toContain('Nothing here yet')
    expect(text).toContain('ethmetal wallets add 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC')
  })

  test('without wallets, says how to add one', async () => {
    const error = await appError(portfolioOwners())
    expect(error.code).toBe('NO_WALLETS')
    expect(error.hint).toContain('ethmetal wallets add')
  })
})
