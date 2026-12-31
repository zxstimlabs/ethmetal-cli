import { afterEach, describe, expect, mock, setDefaultTimeout, test } from 'bun:test'
import { getAddress, maxUint256, parseEther } from 'viem'
import { PERMIT2 } from '../src/lib/approvals'
import { BATCH_DISTRIBUTOR } from '../src/lib/batch'
import { addContact, loadContacts } from '../src/lib/contacts'
import { recentAccounts, setAccount } from '../src/lib/account'
import { loadSettings, setRpc } from '../src/lib/settings'
import { loadWallets } from '../src/lib/wallets'
import { ZROUTER } from '../src/lib/swap'
import { customTokens } from '../src/lib/tokens'
import { ALICE, BOB, SLOW_TEST_MS, USDC, useTempHome, VITALIK, WETH } from './helpers'
import { mockChain } from './mock-chain'
import { mergeServer } from './merge-server'
import { startWallets, stopAll, stops } from './portfolio-chains'

// The menus' flows, walked through end to end against the mock chain. clack
// is replaced by a script: each prompt takes the next answer, text goes
// through the prompt's own validate (a rejected answer is recorded, and the
// next answer is tried, as a person would retype), and everything the menus
// show is recorded in `shown`, to check.

type Answer = { pick: string; typed?: string | undefined } | { type: string } | { confirm: boolean } | 'esc'
type Option = { value: number; label?: string | undefined; hint?: string | undefined }

const CANCEL = Symbol('clack:cancel')
const script: Answer[] = []
const shown: string[] = []

/** An option, by the start of its label; for a searchable list, after typing `search`. An empty label is Enter: whatever is first. */
const pick = (label: string, search?: string): Answer => ({ pick: label, typed: search })
const type = (text: string): Answer => ({ type: text })
const confirm = (value: boolean): Answer => ({ confirm: value })
const ESC = 'esc'

/** A message as one line: no colors, and the menus' wrapping undone. */
const clean = (text: string) => Bun.stripANSI(text).replace(/\n│ {2}/g, ' ').replace(/\n/g, ' ')

function next(prompt: string): Answer {
  const answer = script.shift()
  if (answer === undefined) throw new Error(`Nothing scripted for "${prompt}"`)
  return answer
}

function choice(message: string, options: Option[] | ((this: { userInput: string }) => Option[])): number | typeof CANCEL {
  const answer = next(message)
  if (answer === ESC) {
    shown.push(`? ${message} → esc`)
    return CANCEL
  }
  if (!('pick' in answer)) throw new Error(`"${message}" is a list, but the script answers ${JSON.stringify(answer)}`)
  const filter = answer.typed
  const listed = typeof options === 'function' ? options.call({ userInput: filter ?? '' }) : options
  const found = listed.find((o) => o.label?.startsWith(answer.pick))
  if (!found) throw new Error(`"${message}" lists no "${answer.pick}": ${listed.map((o) => o.label).join(' | ')}`)
  if (filter) shown.push(`? ${message} (typed "${filter}": ${listed.map((o) => o.label).join(' | ')})`)
  shown.push(`? ${message} → ${found.label ?? ''}`)
  return found.value
}

function textAnswer(message: string, validate?: (value: string | undefined) => string | Error | undefined): string | typeof CANCEL {
  for (;;) {
    const answer = next(message)
    if (answer === ESC) return CANCEL
    if (!('type' in answer)) throw new Error(`"${message}" asks for text, but the script answers ${JSON.stringify(answer)}`)
    const problem = validate?.(answer.type)
    if (problem === undefined) {
      shown.push(`? ${message} → ${answer.type}`)
      return answer.type
    }
    shown.push(`! ${message}: "${answer.type}" → ${String(problem)}`)
  }
}

const logTo = (kind: string) => (message: string) => shown.push(`${kind}: ${clean(message)}`)

void mock.module('@clack/prompts', () => ({
  CANCEL_SYMBOL: CANCEL,
  S_BAR: '│',
  isCancel: (value: unknown) => value === CANCEL,
  select: async (o: { message: string; options: Option[] }) => choice(o.message, o.options),
  autocomplete: async (o: { message: string; options: (this: { userInput: string }) => Option[] }) => choice(o.message, o.options),
  text: async (o: { message: string; validate?: (value: string | undefined) => string | Error | undefined }) => textAnswer(o.message, o.validate),
  path: async (o: { message: string }) => textAnswer(o.message),
  confirm: async (o: { message: string }) => {
    const answer = next(o.message)
    if (answer === ESC) return CANCEL
    if (!('confirm' in answer)) throw new Error(`"${o.message}" asks yes or no, but the script answers ${JSON.stringify(answer)}`)
    shown.push(`? ${o.message} → ${answer.confirm ? 'yes' : 'no'}`)
    return answer.confirm
  },
  spinner: () => ({
    start: () => {},
    message: () => {},
    stop: (message: string) => shown.push(`✓ ${clean(message)}`),
    error: (message: string) => shown.push(`✗ ${clean(message)}`),
    cancel: (message: string) => shown.push(`✗ ${clean(message)}`),
  }),
  log: { message: logTo('log'), info: logTo('info'), success: logTo('success'), warn: logTo('warn'), error: logTo('error') },
  note: (body: string, title = '') => shown.push(`[${title}]\n${Bun.stripANSI(body)}`),
  intro: () => {},
  outro: (message: string) => shown.push(`bye: ${message}`),
}))

// Imported after the mock, so every menu prompts through the script.
const { runMenu } = await import('../src/menu/index')
const { balancesMenu, batchMenu, sendMenu } = await import('../src/menu/funds')
const { swapMenu } = await import('../src/menu/swap')
const { approvalsMenu } = await import('../src/menu/approvals')
const { contactsMenu, settingsMenu } = await import('../src/menu/settings')
const { ethPriceMenu } = await import('../src/menu/eth-price')
const { portfolioMenu, walletsMenu } = await import('../src/menu/portfolio')

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)

const BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D'

let chain: ReturnType<typeof mockChain> | undefined
afterEach(async () => {
  await chain?.stop()
  chain = undefined
  await stopAll()
  script.length = 0
  shown.length = 0
})

/** The mock chain as ethereum's RPC; the account set unless `account` is false. */
async function start({ account = true }: { account?: boolean } = {}) {
  chain = mockChain({
    balances: { [VITALIK]: parseEther('10') },
    tokens: {
      [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: { [VITALIK]: 1_000_000_000n }, allowances: { [`${VITALIK}:${ZROUTER}`]: maxUint256, [`${VITALIK}:${BATCH_DISTRIBUTOR}`]: 5_000_000n } },
      [WETH]: { name: 'Wrapped Ether', symbol: 'WETH', decimals: 18, balances: { [VITALIK]: parseEther('1') }, allowances: { [`${VITALIK}:${PERMIT2}`]: maxUint256 } },
    },
    nfts: { [BAYC]: { name: 'BoredApeYachtClub', symbol: 'BAYC', owners: { '7': VITALIK } } },
    quote: { amountOut: 3_000_000_000n },
    etherPrice: 2000n,
  })
  await setRpc('ethereum', chain.url)
  if (account) await setAccount(VITALIK)
  return { chain: 'ethereum' as const, account: account ? getAddress(VITALIK) : undefined }
}

/** Runs a flow with these answers, and checks it used every one. */
async function walk(flow: () => Promise<unknown>, ...answers: Answer[]): Promise<string> {
  script.push(...answers)
  await flow()
  expect(script).toEqual([])
  return shown.join('\n')
}

describe('wallets and portfolio in the menus', () => {
  test('the portfolio: every wallet, then where one asset is', async () => {
    await startWallets()
    const out = await walk(portfolioMenu, pick('All 2 wallets'), pick('USDC'), pick('Back to the menu'))
    expect(out).toContain('✓ Total of 2 wallets: $10,500.00, as of')
    expect(out).toMatch(/USDC +1,500 +\$1\.00 +\$1,500\.00 +14\.3%/)
    expect(out).toContain('Main on base: 500 USDC, $500.00')
  })

  test('without a wallet, the portfolio starts by adding one', async () => {
    const out = await walk(portfolioMenu, type('0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96046'), type(VITALIK.toLowerCase()), type(''), pick('Wallet 1'))
    expect(out).toMatch(/^! Address or ENS name.*: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96046" → .* has an invalid checksum/m)
    expect(out).toContain(`✓ Added Wallet 1: ${VITALIK}`)
    // No server answers in this test: said once, and no total made up.
    expect(out).toContain("! Ethereum, Arbitrum and Base couldn't be read.")
    expect(out).toContain('Total of Wallet 1: unknown (incomplete)')
  })

  test('wallets: rename, move, act as one and remove', async () => {
    await startWallets()
    const state = { chain: 'ethereum' as const, account: undefined }
    await walk(() => walletsMenu(state), pick('Rename one…'), pick('Main'), type('Savings'), type('Cold'))
    await walk(() => walletsMenu(state), pick('Move one…'), pick('Savings'), pick('1'))
    await walk(() => walletsMenu(state), pick('Act as one…'), pick('Cold'))
    const out = await walk(() => walletsMenu(state), pick('Remove one…'), pick('Savings'), confirm(true))
    expect(out).toContain('! New label: "Savings"')
    expect(out).toContain('Savings is number 1 now')
    expect(out).toContain(`Acting as Cold: ${VITALIK}`)
    expect(loadWallets().map((w) => w.label)).toEqual(['Cold'])
  })

  test('ETH price: a past moment, proven, one typed wrong first, and a chart', async () => {
    const server = mergeServer()
    stops.push(server.stop)
    await setRpc('ethereum', server.url)
    const out = await walk(ethPriceMenu, pick('The Merge'), pick('Prove it'))
    expect(out).toContain('✓ 1 ETH was $1,597.51 on 15 Sep 2022, 06:42:59 UTC')
    expect(out).toContain('✓ sqrtPriceX96 (slot 0)')
    expect(await walk(ethPriceMenu, pick('Another moment…'), type('someday'), type('2022-09-15 06:42:59'), pick('Back to the menu'))).toContain('"someday" isn\'t a time')
    expect(await walk(ethPriceMenu, pick('A chart…'), pick('The last week'))).toMatch(/\$2,000\.00 │/)
  })

  test('settings: public servers and token prices, on or off', async () => {
    const state = { chain: 'ethereum' as const, account: undefined }
    await walk(() => settingsMenu(state), pick('Public servers'), confirm(false))
    const out = await walk(() => settingsMenu(state), pick('Token prices'), confirm(false))
    expect(out).toContain('Public servers are off')
    expect(out).toContain('Token prices are off')
    expect(loadSettings()).toMatchObject({ publicServers: false, tokenPrices: false })
  })
})

describe('the menus', () => {
  test('set the account from the top, show its balances, and quit', async () => {
    await start({ account: false })
    const out = await walk(
      runMenu,
      pick('Account…'),
      pick('Set the account…'),
      type(VITALIK),
      pick('Balances'),
      pick('The account'),
      pick('Back to the menu'),
      pick('Send'),
      ESC, // esc goes back to the top menu
      pick('Quit'),
    )
    expect(out).toContain(`✓ Acting as ${VITALIK}`)
    expect(out).toContain(`? ${VITALIK} on ethereum. What would you like to do? → Balances`)
    expect(out).toContain('1000 USDC  USDCoin')
    expect(out).toContain('? What do you want to send? → esc')
    expect(out).toContain('bye: Bye.')
  })

  test('send ETH to a contact, by name, after asking for the account', async () => {
    const state = await start({ account: false })
    await addContact({ name: 'alice', address: ALICE })
    const out = await walk(
      () => sendMenu(state),
      type(VITALIK), // no account yet: set it here
      pick('ETH'),
      pick('alice'),
      type('lots'), // not an amount: asked again
      type('0.5'),
      type('gm'),
      pick('Back to the menu'),
    )
    expect(out).toContain('! Amount of ETH (10 held: a number, a share like 50%, or max): "lots" → A number above zero like 0.5, a share like 50%, or max')
    expect(out).toContain('[Send 0.5 ETH to alice with a message]')
    expect(out).toContain(`  to     ${ALICE}`)
    expect(out).toContain('info: ethmetal holds no keys and sends nothing.')
  })

  test('send a held token, found by typing part of its name', async () => {
    const state = await start()
    const out = await walk(() => sendMenu(state), pick('A token'), pick('', 'usd'), type(BOB), type('25'), pick('Back to the menu'))
    // "Another token…" stays listed whatever is typed, after what matches, so Enter takes the match.
    expect(out).toContain('? Which token? Type to narrow the list (typed "usd": USDC | Another token…)')
    expect(out).toContain('? Amount of USDC (1000 held: a number, a share like 50%, or max) → 25')
    expect(out).toContain(`[Send 25 USDC to ${BOB}]`)
  })

  test('batch typed lines, checking each one as it is typed, and show who gets what', async () => {
    const state = await start()
    const out = await walk(
      () => batchMenu(state),
      pick('ETH'),
      type(''),
      pick('Show me an example'),
      pick('Type them here'),
      type(`${ALICE},1`),
      type('bob,two'), // a bad line is caught on the spot, not after the blank line
      type(`${BOB},2`),
      type(''),
      pick('Back to the menu'),
    )
    expect(out).toContain('[recipients.csv]\n# One line each.')
    expect(out).toContain('! Line 2: recipient,amount (blank to finish): "bob,two" → Invalid amount')
    expect(out).toContain(`1 ETH → ${ALICE}`)
    expect(out).toContain(`2 ETH → ${BOB}`)
    expect(out).toContain("3 ETH to 2 recipients, plus the distributor's fee of 0.001 ETH")
    expect(out).toContain('[Send 3 ETH to 2 recipients]')
  })

  test('batch the same amount to everyone, from recipients alone', async () => {
    const state = await start()
    const out = await walk(() => batchMenu(state), pick('A token'), pick('', 'usdc'), type('none'), type('20'), pick('Type them here'), type(`${ALICE},5`), type(ALICE), type(BOB), type(''), confirm(false), pick('Back to the menu'))
    expect(out).toContain('! The same amount for everyone?')
    // A plan's summary too long for the box's title goes inside it.
    expect(await walk(() => sendMenu(state), pick('ETH'), type(BOB), type('0.123456789012345678'), type('gm'), pick('Back to the menu'))).toContain(`[]\nSend 0.123456789012345678 ETH to ${BOB} with a message\n\nFrom`)
    expect(out).toContain('Has its own amount, but everyone gets 20')
    expect(out).toContain("40 USDC to 2 recipients, plus the distributor's fee")
  })

  test('batch NFTs from a collection held, with its ids to hand', async () => {
    const state = await start()
    const out = await walk(() => batchMenu(state), pick('NFTs'), pick('Bored Ape'), pick('Type them here'), type(`${ALICE},7`), type(''), pick('Back to the menu'))
    expect(out).toMatch(/\[Your Bored ?Ape ?Yacht ?Club\]\n#7/)
    expect(out).toContain(`BAYC #7 → ${ALICE}`)
  })

  test('swap from ETH through the best route, after looking inside it', async () => {
    const state = await start()
    const out = await walk(() => swapMenu(state), pick('', 'eth'), pick('', 'usdc'), type('1'), pick('0.5%'), pick('Look inside a route…'), pick('Best: zFi'), pick('Back to the menu'))
    expect(out).toContain('? Amount of ETH to sell (10 held: a number, a share like 50%, or max) → 1')
    expect(out).toContain('★ zFi: 3000 USDC via V3')
    expect(out).toMatch(new RegExp(`\\[Route\\]\\nzFi: 1 ETH to about 3000 USDC[\\s\\S]* to +${ZROUTER}`))
    expect(out).toContain('[Swap 1 ETH for about 3000 USDC through zFi (slippage 0.5%)]')
    // From ETH, there is nothing to approve: one step.
    expect(out).not.toContain('Step 2')
  })

  test('swap half of a held token, with slippage of its own, saying an approval comes first', async () => {
    const state = await start()
    const out = await walk(() => swapMenu(state), pick('WETH'), pick('Another token…'), type(USDC), type('50%'), pick('Another…'), type('2'), pick('Best: zFi'), confirm(false), pick('Back to the menu'))
    expect(out).toContain('0.5 WETH to USDC, slippage 2')
    expect(out).toContain('zFi may spend 0 WETH now, so an approval comes first.')
    expect(out).toContain('[Swap 0.5 WETH for about 3000 USDC through zFi (slippage 2%)]')
    expect(out).toContain('Step 2')
  })

  test('go back to an account used before, and take one off the list', async () => {
    const state = await start()
    await setAccount(ALICE)
    await setAccount(BOB)
    const { accountMenu } = await import('../src/menu/settings')
    const out = await walk(() => accountMenu({ ...state, account: getAddress(BOB) }), pick('Go back to a recent one…'), pick(VITALIK))
    expect(out).toContain(`✓ Acting as ${VITALIK}`)
    await walk(() => accountMenu({ ...state, account: getAddress(VITALIK) }), pick('Take one off the recent list…'), pick(ALICE))
    expect(recentAccounts().map((r) => r.address)).toEqual([VITALIK, BOB].map((a) => getAddress(a)))
  })

  test('find live approvals and revoke the unlimited ones', async () => {
    const state = await start()
    const out = await walk(() => approvalsMenu(state), pick('Find live approvals'), type(''), pick('The 2 unlimited ones'), pick('Back to the menu'))
    expect(out).toContain('✓ 3 live approvals')
    expect(out).toContain('[Revoke 2 approvals]')
    expect(out).toContain(`Revoke ${ZROUTER}'s allowance for USDC (approve 0)`)
    expect(out).toContain(`Revoke ${PERMIT2}'s allowance for WETH (approve 0)`)
  })

  test('refuse a token address with a typo when it is typed, then add the token', async () => {
    const state = await start()
    const out = await walk(() => balancesMenu(state), pick('The account'), pick('Add a token…'), type('0x123'), type(WETH))
    expect(out).toContain(`! Contract address: "0x123" → 0x123 isn't a valid 0x address (42 characters)`)
    expect(out).toContain('success: Added Wrapped Ether (WETH).')
    expect(customTokens().map((t) => t.symbol)).toEqual(['WETH'])
  })

  test('check a new contact’s name first, and ask before deleting one', async () => {
    await start()
    await addContact({ name: 'alice', address: ALICE })
    const out = await walk(contactsMenu, pick('Add a contact…'), type('Alice'), type('bob'), type(BOB), type(''), type('friends'), type(''))
    expect(out).toContain(`! Name: "Alice" → alice (${ALICE}) is already in the address book`)
    expect(out).toContain(`success: Added bob: ${BOB}`)
    await walk(contactsMenu, pick('Delete a contact…'), pick('bob'), confirm(false))
    expect(loadContacts().map((c) => c.name)).toEqual(['alice', 'bob'])
    await walk(contactsMenu, pick('Delete a contact…'), pick('bob'), confirm(true))
    expect(loadContacts().map((c) => c.name)).toEqual(['alice'])
  })
})
