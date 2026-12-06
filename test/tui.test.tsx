import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { stripVTControlCharacters } from 'node:util'
import { render } from 'ink-testing-library'
import { maxUint256, parseEther } from 'viem'
import { setAccount } from '../src/lib/account'
import { setRpc } from '../src/lib/settings'
import { ZROUTER } from '../src/lib/swap'
import { App } from '../src/tui/App'
import { ALICE, SCREEN_WAIT_MS, SLOW_TEST_MS, USDC, useTempHome, VITALIK } from './helpers'
import { mockChain } from './mock-chain'

// Every test here drives the app through a whole flow.
setDefaultTimeout(SLOW_TEST_MS)

useTempHome()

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
  const instance = render(<App />)
  // ink-testing-library reports no rows, which makes Ink fall back to the real terminal's size.
  Object.defineProperty(instance.stdout, 'columns', { value: columns, configurable: true })
  Object.defineProperty(instance.stdout, 'rows', { value: 50, configurable: true })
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
      await chain.stop()
    },
  }
}

describe('the app', () => {
  test('starts on Home with no account, and sets one', async () => {
    const app = await renderApp()
    try {
      await app.waitFor('no account')
      expect(app.frame()).toContain('ETHmetal')
      expect(app.frame()).toContain('view-only')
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
      await app.press('2')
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
      await app.press('3')
      await app.waitFor('Amount to sell')
      // Amount → sell → buy → slippage → approve → from → quote.
      await app.press('1', ENTER, 'ETH', ENTER, 'USDC', ENTER, ENTER, ENTER, ENTER)
      await app.waitFor('3000 USDC · zFi via V3')
      expect(app.frame()).toContain('aggregators: The ETHmetal API is not set')
      await app.press(ENTER)
      await app.waitFor('Swap 1 ETH for about 3000 USDC')
      expect(app.frame()).toContain('Quoted: about 3000 USDC via V3')
    } finally {
      await app.done()
    }
  })

  test('lists live approvals and revokes one', async () => {
    await setAccount(VITALIK)
    const app = await renderApp()
    try {
      await app.press('4')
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
      await app.press('6')
      await app.waitFor('Default chain')
      await app.press(ENTER)
      await app.waitFor('The default chain is arbitrum')
      expect(app.frame()).toContain('arbitrum · rpc.zxstim.com')
    } finally {
      await app.done()
    }
  })

  test('shows one panel at a time in a narrow terminal, and tab moves between them', async () => {
    const app = await renderApp(60)
    try {
      await app.press('2')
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
      await app.waitFor('no account')
      await app.press('?')
      await app.waitFor('copy them as JSON')
      await app.press(ESC)
      await app.waitFor('Account (view-only)')
    } finally {
      await app.done()
    }
  })
})
