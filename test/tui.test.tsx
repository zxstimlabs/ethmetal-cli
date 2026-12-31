import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { stripVTControlCharacters } from 'node:util'
import { render } from 'ink-testing-library'
import { maxUint256, parseEther } from 'viem'
import { setAccount } from '../src/lib/account'
import { CHECKED_TOKENS } from '../src/lib/checked-tokens'
import { addContact } from '../src/lib/contacts'
import { setRpc } from '../src/lib/settings'
import { ZROUTER } from '../src/lib/swap'
import { App } from '../src/tui/App'
import { ALICE, SCREEN_WAIT_MS, SLOW_TEST_MS, USDC, useTempHome, VITALIK } from './helpers'
import { mergeServer } from './merge-server'
import { mockChain } from './mock-chain'
import { startWallets, stopAll } from './portfolio-chains'

// Every test here drives the app through a whole flow.
setDefaultTimeout(SLOW_TEST_MS)

useTempHome()
afterEach(stopAll)

const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))
const ENTER = '\r'
const ESC = '\u001B'
const TAB = '\t'

/** Renders the app at a fixed terminal size, with a mock chain as mainnet's RPC. */
async function renderApp(columns = 100, extra: Parameters<typeof mockChain>[0] = {}) {
  const chain = mockChain({
    balances: { [VITALIK]: parseEther('10') },
    tokens: { [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: { [VITALIK]: 2_500_000n }, allowances: { [`${VITALIK}:${ZROUTER}`]: maxUint256 } } },
    quote: { amountOut: 3_000_000_000n, source: 3 },
    ...extra,
  })
  await setRpc('ethereum', chain.url)
  return drive(columns, () => chain.stop())
}

/** Renders the app, with ways to press keys and read the screen. */
async function drive(columns: number, stop: () => unknown = () => {}, rows = 50) {
  const instance = render(<App />)
  // ink-testing-library reports no rows, which makes Ink fall back to the real terminal's size.
  Object.defineProperty(instance.stdout, 'columns', { value: columns, configurable: true })
  Object.defineProperty(instance.stdout, 'rows', { value: rows, configurable: true })
  instance.stdout.emit('resize')
  await tick()
  const frame = () => stripVTControlCharacters(instance.lastFrame() ?? '')
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      instance.stdin.write(key)
      await tick()
    }
  }
  const waitFor = async (text: string) => {
    const end = Date.now() + SCREEN_WAIT_MS
    while (!frame().includes(text)) {
      if (Date.now() > end) throw new Error(`Timed out waiting for "${text}". Last frame:\n${frame()}`)
      await tick(30)
    }
  }
  return {
    frame,
    press,
    waitFor,
    done: async () => {
      instance.unmount()
      await stop()
    },
  }
}

describe('the portfolio in the app', () => {
  test('starts on Wallets when there are none, and adds one', async () => {
    const app = await renderApp()
    try {
      await app.waitFor('No wallets yet. Press a')
      await app.press('a', VITALIK, ENTER, 'Main', ENTER)
      await app.waitFor('Added Main')
      expect(app.frame()).toContain(VITALIK)
    } finally {
      await app.done()
    }
  })

  test('shows every wallet together, one at a time, and where an asset is', async () => {
    const mocks = await startWallets()
    const app = await drive(120)
    try {
      await app.waitFor('$10,500.00')
      expect(app.frame()).toContain('All 2 wallets')
      expect(app.frame()).toMatch(/ETH 4 +\$8,000\.00 +76\.2%/)
      expect(app.frame()).toMatch(/Savings +\$5,000\.00 47\.6%/)
      const asked = mocks.base.calls.length
      await app.press('\u001B[C')
      await app.waitFor('$5,500.00 ·')
      // One wallet is worked out from what was read: nothing is asked again.
      expect(mocks.base.calls.length).toBe(asked)
      await app.press(ENTER)
      await app.waitFor('Main on Ethereum: 2 ETH · $4,000.00')
      await app.press(ESC)
      await app.waitFor('‹ Main ›')
    } finally {
      await app.done()
    }
  })

  test('says what is missing, and shows no zero for it', async () => {
    await startWallets({ down: ['base'] })
    const app = await drive(120)
    try {
      await app.waitFor("! Base couldn't be read.")
      expect(app.frame()).toContain('$8,000.00 incomplete')
      expect(app.frame()).toContain('Base unknown')
    } finally {
      await app.done()
    }
  })

  test('renames, reorders and removes a wallet, and acts as one', async () => {
    await startWallets()
    const app = await drive(60)
    try {
      await app.press(TAB)
      await app.waitFor('Savings')
      await app.press('J')
      await app.waitFor('Savings')
      expect(app.frame().indexOf('Savings')).toBeLessThan(app.frame().indexOf('Main'))
      await app.press(ENTER)
      await app.waitFor('Acting as Main')
      await app.waitFor('Main · the account')
      await app.press('e', ' two', ENTER)
      await app.waitFor('Main is now called Main two')
      await app.press('x')
      await app.waitFor('Stop following Main two?')
      await app.press('x')
      await app.waitFor('Removed Main two')
    } finally {
      await app.done()
    }
  })
})

describe('ETH price in the app', () => {
  test('goes to a past moment, proves it, takes a typed one, and draws the chart', async () => {
    const server = mergeServer()
    await setRpc('ethereum', server.url)
    const app = await drive(140, server.stop)
    try {
      await app.press('7')
      await app.waitFor('$2,000.00, unchanged over the last 30 days')
      await app.press('\u001B[C')
      await app.waitFor('$1,597.51 for 1 ETH')
      expect(app.frame()).toContain('15,537,394, 15 Sep 2022, 06:42:59 UTC')
      await app.press('p')
      await app.waitFor('✓ liquidity (slot 4): 13770977509617598277')
      await app.press('t', '2018-01-01', ENTER)
      await app.waitFor("There's no price before 21 Jan 2019")
      await app.press(ESC)
      await app.press(TAB, '\u001B[D')
      await app.waitFor('$2,000.00, unchanged over the last week')
    } finally {
      await app.done()
    }
  })
})

test('every page fits an 80 by 24 terminal, with an account and long lists', async () => {
  // Twelve tokens held, each with an unlimited approval, and one that doesn't answer.
  const held = CHECKED_TOKENS.filter((t) => t.chainId === 1).slice(0, 13)
  const tokens = Object.fromEntries(held.map((t, i) => [t.address, { name: t.name, symbol: t.symbol, decimals: t.decimals, balances: { [VITALIK]: 10n ** 18n }, allowances: { [`${VITALIK}:${ZROUTER}`]: maxUint256 }, broken: i === 12 }]))
  const chain = mockChain({ balances: { [VITALIK]: parseEther('10') }, tokens })
  await setRpc('ethereum', chain.url)
  await setAccount(VITALIK)
  // Ten recent accounts too, the one in use the latest.
  for (let i = 1; i <= 9; i++) await setAccount(`0x${String(i).repeat(40)}`)
  await setAccount(VITALIK)
  for (let i = 0; i < 9; i++) await addContact({ name: `Contact ${i}`, address: `0x${String(i + 1).repeat(40)}`, tags: ['friends'], note: 'A note' })
  const app = await drive(80, () => chain.stop(), 24)
  const tall: string[] = []
  const check = (where: string) => {
    const lines = app.frame().split('\n').length
    if (lines > 24 || !app.frame().includes('ETHmetal')) tall.push(`${where}: ${lines} rows\n${app.frame()}`)
  }
  const visit = async (page: string, shows: string, ...keys: string[]) => {
    // Escape first: a form's text field would take the digit.
    await app.press(ESC, page, ...keys)
    await app.waitFor(shows)
    if (shows === '↓') await app.press('j', 'j', 'j', 'j', 'j')
    check(`page ${page} ${keys.length ? 'second' : 'first'} panel`)
  }
  try {
    await visit('2', 'View-only, like the web app')
    await visit('2', '↓', TAB)
    await visit('3', 'Batch send')
    await visit('4', 'Slippage')
    await visit('5', '↓')
    await visit('5', 'Revoke by address', TAB)
    await visit('6', '↓')
    await visit('8', 'Default chain')
    await visit('8', 'RPC', TAB)
    expect(tall).toEqual([])
  } finally {
    await app.done()
  }
})

test('a proof takes the place of the facts on a short terminal, so the page still fits', async () => {
  const server = mergeServer()
  await setRpc('ethereum', server.url)
  const app = await drive(80, server.stop, 24)
  try {
    await app.press('7', '\u001B[C')
    await app.waitFor('$1,597.51 for 1 ETH')
    await app.press('p')
    await app.waitFor("Proven from the block's state root")
    expect(app.frame()).toContain('ETHmetal')
    expect(app.frame()).not.toContain('Contract:')
    expect(app.frame().split('\n').length).toBeLessThanOrEqual(24)
    await app.press('p')
    await app.waitFor('Contract:')
  } finally {
    await app.done()
  }
})

describe('the app', () => {
  test('sets the account on its page', async () => {
    const app = await renderApp()
    try {
      await app.waitFor('No wallets yet')
      // Only the pages that act as an address say there's none yet.
      expect(app.frame()).not.toContain('no address to act as')
      expect(app.frame()).toContain('ETHmetal')
      expect(app.frame()).toContain('view-only')
      await app.press('2')
      await app.waitFor('no address to act as yet (Account › e)')
      await app.press('e', VITALIK, ENTER)
      await app.waitFor('Set the account')
      // The balances panel loads the account's.
      await app.waitFor('10 ETH')
      await app.waitFor('2.5 USDC')
      expect(app.frame()).toContain(VITALIK)
    } finally {
      await app.done()
    }
  })

  test('prepares a send, and shows it unsigned', async () => {
    await setAccount(VITALIK)
    const app = await renderApp()
    try {
      await app.press('3')
      await app.waitFor('Amount of ETH')
      // What (ETH) → amount → to → message → from → prepare.
      await app.press(ENTER, '0.5', ENTER, ALICE, ENTER, ENTER, ENTER)
      await app.waitFor('Send 0.5 ETH to')
      expect(app.frame()).toContain(`to ${ALICE}`)
      expect(app.frame()).toContain('Unsigned: ethmetal holds no keys')
      expect(app.frame()).toContain('nonce 7 · gas 21000')
      await app.press(ESC)
      await app.waitFor('Amount of ETH')
    } finally {
      await app.done()
    }
  })

  test('quotes a swap and builds the chosen route', async () => {
    await setAccount(VITALIK)
    const app = await renderApp()
    try {
      await app.press('4')
      await app.waitFor('Amount to sell')
      // Amount → sell → buy → slippage → approve → from → quote.
      await app.press('1', ENTER, 'ETH', ENTER, 'USDC', ENTER, ENTER, ENTER, ENTER)
      await app.waitFor('3000 USDC · zFi via V3')
      expect(app.frame()).toContain('aggregators: The ETHmetal API is not set')
      expect(app.frame()).toContain('10 ETH held.')
      // Inside the route: who to approve, and where the transaction goes.
      await app.press('i')
      await app.waitFor('raw output')
      expect(app.frame()).toMatch(new RegExp(` to +${ZROUTER}`))
      await app.press(ESC)
      await app.waitFor('3000 USDC · zFi via V3')
      await app.press(ENTER)
      await app.waitFor('Swap 1 ETH for about 3000 USDC')
      expect(app.frame()).toContain('Quoted: about 3000 USDC via V3')
    } finally {
      await app.done()
    }
  })

  test('says what is held of both sides of a swap, and turns the pair around', async () => {
    await setAccount(VITALIK)
    const app = await renderApp()
    try {
      await app.press('4')
      await app.waitFor('Amount to sell')
      await app.press('1', ENTER, 'ETH', ENTER, 'USDC')
      await app.waitFor('10 ETH and 2.5 USDC held')
      await app.press(ENTER, ENTER, ENTER, ENTER)
      await app.waitFor('3000 USDC · zFi via V3')
      await app.press('f')
      // The other way round, with the amount to be asked for again.
      await app.waitFor('2.5 USDC and 10 ETH held')
      await app.press('50%', ENTER, ENTER, ENTER, ENTER, ENTER, ENTER)
      await app.waitFor('1.25 USDC → ETH')
      expect(app.frame()).toContain('any amount of USDC now: no approval needed')
    } finally {
      await app.done()
    }
  })

  test('goes back to an account used before, and takes one off the list', async () => {
    await setAccount(ALICE)
    await setAccount(VITALIK)
    const app = await renderApp()
    try {
      await app.press('2')
      await app.waitFor('Recent')
      expect(app.frame()).toContain(ALICE)
      await app.press(ENTER)
      await app.waitFor(`acting as ${ALICE}`)
      await app.press('d')
      await app.waitFor('off the list')
      expect(app.frame()).not.toContain('Recent')
    } finally {
      await app.done()
    }
  })

  test("says why a server can't search for every approval, and goes back", async () => {
    await setAccount(VITALIK)
    const app = await renderApp()
    try {
      await app.press('5')
      await app.waitFor('zRouter (zFi swaps)')
      await app.press('s')
      await app.waitFor('s goes back to checking the known spenders')
      expect(app.frame()).toContain("doesn't search a whole chain")
      await app.press('s')
      await app.waitFor('zRouter (zFi swaps)')
    } finally {
      await app.done()
    }
  })

  test('lists live approvals and revokes one', async () => {
    await setAccount(VITALIK)
    const app = await renderApp()
    try {
      await app.press('5')
      await app.waitFor('zRouter (zFi swaps)')
      expect(app.frame()).toContain('unlimited')
      await app.press(ENTER)
      await app.waitFor('(approve 0)')
    } finally {
      await app.done()
    }
  })

  test('changes the default chain in Settings', async () => {
    const app = await renderApp()
    try {
      await app.press('8')
      await app.waitFor('Default chain')
      await app.press(ENTER)
      await app.waitFor('The default chain is arbitrum')
      expect(app.frame()).toContain('arbitrum · 127.0.0.1:1') // Tests have no real server (useTempHome)
      await app.press('j', 'j', ENTER)
      await app.waitFor('Token prices are off')
      await app.press('j', ENTER)
      await app.waitFor('Public servers are off')
    } finally {
      await app.done()
    }
  })

  test('shows one panel at a time in a narrow terminal, and tab moves between them', async () => {
    const app = await renderApp(60)
    try {
      await app.press('3')
      await app.waitFor('Amount of ETH')
      expect(app.frame()).not.toContain('Recipients')
      await app.press(TAB)
      await app.waitFor('Recipients')
      expect(app.frame()).not.toContain('Amount of ETH')
    } finally {
      await app.done()
    }
  })

  test('shows the keys with ?', async () => {
    const app = await renderApp()
    try {
      await app.waitFor('No wallets yet')
      await app.press('?')
      await app.waitFor('copy them as JSON')
      await app.press(ESC)
      await app.waitFor('No wallets yet')
    } finally {
      await app.done()
    }
  })
})
