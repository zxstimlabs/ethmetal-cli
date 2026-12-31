import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { Cli } from 'incur'
import { maxUint256, parseEther } from 'viem'
import cli from '../src/cli'
import { isExplained, shellWord } from '../src/commands/explain'
import { PERMIT2 } from '../src/lib/approvals'
import { andList, columns, count, someOf, utc, when } from '../src/lib/explain'
import { setRpc } from '../src/lib/settings'
import { ZROUTER } from '../src/lib/swap'
import { ALICE, BOB, readCli, runCli, SLOW_TEST_MS, USDC, useTempHome, VITALIK } from './helpers'
import { mockChain } from './mock-chain'
import { llama, stopAll, stops } from './portfolio-chains'

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)
afterEach(stopAll)

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** Every command that runs in incur's command tree, with its path. */
function leaves(map: unknown = Cli.toCommands.get(cli), prefix: string[] = []): [string, Record<string, unknown>][] {
  if (!(map instanceof Map)) return []
  return [...map.entries()].flatMap(([name, entry]: [unknown, unknown]): [string, Record<string, unknown>][] => {
    const path = [...prefix, String(name)]
    if (!isRecord(entry) || '_alias' in entry) return []
    return '_group' in entry ? leaves(entry.commands, path) : [[path.join(' '), entry]]
  })
}

// These print text of their own (help) or open a UI, and fail for anything else (app, menu).
const OWN_OUTPUT = ['app', 'menu', 'help']

test('every command explains its result to people in sentences, through explained()', () => {
  const all = leaves()
  expect(all.length).toBeGreaterThan(30)
  expect(all.filter(([path, e]) => !OWN_OUTPUT.includes(path) && !isExplained(e.run)).map(([path]) => path)).toEqual([])
})

/** A chain where VITALIK holds ETH and USDC, with two unlimited approvals; `broken` makes USDC not answer. */
async function start({ broken = false } = {}) {
  const chain = mockChain({
    balances: { [VITALIK]: parseEther('2') },
    tokens: { [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: { [VITALIK]: 50_000_000n }, allowances: { [`${VITALIK}:${ZROUTER}`]: maxUint256, [`${VITALIK}:${PERMIT2}`]: maxUint256 }, broken } },
    quote: { amountOut: 3_000_000_000n, source: 3 },
    etherPrice: 2000n,
  })
  stops.push(() => chain.stop())
  llama({ [`ethereum:${USDC}`]: { price: 1 } })
  await setRpc('ethereum', chain.url)
}

describe('at a terminal, a person reads sentences', () => {
  test('about balances, with what did not answer', async () => {
    await start()
    expect(await readCli('balance', VITALIK)).toBe(`${VITALIK} has 2 ETH on Ethereum, worth $4,000.00.\n\nNext:\n  ethmetal portfolio ${VITALIK}  # all it holds, on every chain, in dollars\n`)
    expect(await readCli('tokens', VITALIK)).toStartWith(`${VITALIK} holds 1 known token on Ethereum:\n\n  50  USDC  USDCoin  $50.00\n\nNext:`)
    expect(await readCli('nfts', VITALIK)).toStartWith(`${VITALIK} owns nothing in the known collections on Ethereum.\n`)
    await stopAll()
    await start({ broken: true })
    const text = await readCli('tokens', VITALIK)
    expect(text).toContain('holds none of the known tokens on Ethereum:\n\n  unknown  USDC  USDCoin')
    expect(text).toContain("! USDC didn't answer, so it may be held.")
  })

  test('about unsigned transactions: what they do, each with its addresses in full, and how to get them whole', async () => {
    await start()
    const send = await readCli('send', '10', ALICE, '--token', 'USDC', '--from', VITALIK)
    expect(send).toStartWith(`Send 10 USDC to ${ALICE}.\n\nFrom ${VITALIK} on ethereum (chain 1)\n\nStep 1: `)
    expect(send).toContain(`  to     ${USDC}`)
    expect(send).toContain('holds no keys and sends nothing')
    expect(send).toContain('Add --json for each transaction whole')
    const batch = await readCli('batch', '-r', `${ALICE},0.1`, '-r', `${BOB},0.25`, '--from', VITALIK)
    expect(batch).toContain(`0.1 ETH  → ${ALICE}\n0.25 ETH → ${BOB}\n\n0.35 ETH to 2 recipients`)
  })

  test('about approvals and quotes, with a next command that works as it is', async () => {
    await start()
    const text = await readCli('approvals', VITALIK)
    expect(text).toStartWith(`${VITALIK} has 2 live approvals on Ethereum, all unlimited (!):`)
    expect(text).toContain(`      spender ${ZROUTER}`)
    const suggested = /ethmetal (revoke 0x\S+ 0x\S+ --from 0x\S+)/.exec(text)?.[1]
    expect((await runCli((suggested ?? '').split(' '))).exit).toBe(0)
    expect(await readCli('approvals', ALICE)).toStartWith(`${ALICE} has no live approvals among those checked on Ethereum.`)

    const quote = await readCli('quote', '1', 'ETH', 'USDC', '--from', VITALIK)
    expect(quote).toContain('2 ETH held.')
    expect(quote).toContain(`ethmetal swap 1 ETH USDC --from ${VITALIK}`)
    // One route, whole: the swap suggested takes it.
    const inside = await readCli('quote', '50%', 'USDC', 'ETH', '--route', 'zfi', '--from', VITALIK)
    expect(inside).toMatch(new RegExp(`^zFi: 25 USDC to about [\\s\\S]*  approve     ${ZROUTER}[\\s\\S]*no approval needed`))
    expect(inside).toContain(`ethmetal swap 50% USDC ETH --route zFi --from ${VITALIK}`)
    const takeBack = /ethmetal (revoke 0x\S+ 0x\S+ --from 0x\S+)  # take back what zFi may spend/.exec(inside)?.[1]
    expect((await runCli((takeBack ?? '').split(' '))).exit).toBe(0)
  })

  test('about contacts, added tokens and batch lines', async () => {
    await start()
    expect(await readCli('contacts', 'list')).toStartWith('No contacts yet.')
    expect(await readCli('contacts', 'add', 'Bob B', BOB, '--chain', '8453')).toContain(`  Bob B (on Base only)\n    ${BOB}`)
    expect(await readCli('contacts', 'list', 'bob')).toStartWith('1 contact matching "bob":')
    expect(await readCli('contacts', 'remove', 'Bob B')).toBe(`Removed Bob B, ${BOB}.\n`)
    expect(await readCli('token', 'list')).toStartWith("You haven't added any tokens.")
    expect(await readCli('batch-check', '-r', `${ALICE},1`, '-r', 'bob.eth,x')).toBe('1 line can be read, and 1 line can\'t:\n\n  line 2: Invalid amount  (bob.eth,x)\n')
  })

  test('about recent accounts, and how to go back to one', async () => {
    expect(await readCli('account', 'recent')).toStartWith('No recent accounts yet.')
    await readCli('account', 'set', ALICE)
    await readCli('account', 'set', BOB)
    const text = await readCli('account', 'recent')
    expect(text).toMatch(new RegExp(`^2 recent accounts, the latest first:\\n\\n  ${BOB}  .*:\\d\\d\\n  ${ALICE}  .*:\\d\\d\\n`))
    expect(text).toContain(`ethmetal account set ${ALICE}`)
    expect(await readCli('account', 'forget', ALICE)).toBe(`Took ${ALICE} off the recent accounts.\n`)
    expect((await runCli(['account', 'recent'])).data).toMatchObject({ accounts: [{ address: BOB, ensName: null }] })
  })

  test('and --json, or no terminal, still gives the fields', async () => {
    await start()
    expect(JSON.parse(await readCli('balance', VITALIK, '--json'))).toMatchObject({ address: VITALIK, balance: '2', priceProblem: null })
    expect((await runCli(['balance', VITALIK])).data).toMatchObject({ balance: '2' })
  })
})

describe('words for people', () => {
  test('a label is one shell word in a suggested command', () => {
    expect([shellWord('Main'), shellWord('Main · 2'), shellWord("Bob's"), shellWord('base:0xabc')]).toEqual(['Main', "'Main · 2'", `'Bob'\\''s'`, 'base:0xabc'])
  })

  test('counts and lists', () => {
    expect([count(1, 'wallet'), count(2, 'wallet'), count(2, 'wallet is', 'wallets are')]).toEqual(['1 wallet', '2 wallets', '2 wallets are'])
    expect([andList([]), andList(['a']), andList(['a', 'b']), andList(['a', 'b', 'c'])]).toEqual(['', 'a', 'a and b', 'a, b and c'])
    expect(someOf(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c and 2 more')
  })

  test('columns line up, numbers on the right, without trailing spaces', () => {
    expect(columns([['a', 'bb', ''], ['ccc', 'd', 'e']])).toBe('  a    bb\n  ccc  d   e')
    expect(columns([['1', 'x'], ['20', 'y']], { right: [0] })).toBe('   1  x\n  20  y')
  })

  test('a moment on the chain is told in UTC, any other on this clock, with the same month names on every system', () => {
    expect(utc(1_663_224_179)).toBe('15 Sep 2022, 06:42:59 UTC')
    expect(when(new Date(2026, 8, 7, 9, 5).getTime() / 1000)).toBe('7 Sep 2026, 09:05')
  })
})
