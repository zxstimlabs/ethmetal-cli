import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { Cli, z } from 'incur'
import { maxUint256, parseEther } from 'viem'
import cli from '../src/cli'
import { helpRequest, renderHelp, SECTIONS, USAGE_COMMANDS } from '../src/help'
import { PERMIT2 } from '../src/lib/approvals'
import { BATCH_DISTRIBUTOR } from '../src/lib/batch'
import { ZROUTER } from '../src/lib/swap'
import { ALICE, BOB, runCli, SLOW_TEST_MS, USDC, useTempHome, VITALIK } from './helpers'
import { mockChain } from './mock-chain'

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)

const BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D'

let chain: ReturnType<typeof mockChain> | undefined
afterEach(async () => {
  await chain?.stop()
  chain = undefined
})

function start() {
  chain = mockChain({
    balances: { [VITALIK]: parseEther('2') },
    tokens: { [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: { [VITALIK]: 50_000_000n } } },
  })
  return chain.url
}

const ErrorOut = z.object({ code: z.string(), message: z.string() })
const PlanOut = z.looseObject({
  from: z.string(),
  summary: z.string(),
  transactions: z.array(z.looseObject({ step: z.number(), to: z.string(), value: z.string(), data: z.string(), gas: z.string().nullable() })),
})

describe('the CLI', () => {
  test('sets the account and reads its balance', async () => {
    const rpc = start()
    expect((await runCli(['account', 'set', VITALIK])).data).toEqual({ address: VITALIK, ensName: null })
    const { exit, data } = await runCli(['balance', '--rpc', rpc], z.looseObject({ address: z.string(), balance: z.string() }))
    expect(exit).toBe(0)
    expect(data).toMatchObject({ address: VITALIK, balance: '2' })
  })

  test('builds a send as unsigned transactions', async () => {
    const rpc = start()
    const { exit, data } = await runCli(['send', '10', ALICE, '--token', 'USDC', '--from', VITALIK, '--rpc', rpc], PlanOut)
    expect(exit).toBe(0)
    expect(data.summary).toBe(`Send 10 USDC to ${ALICE}`)
    expect(data.transactions).toHaveLength(1)
    expect(data.transactions[0]).toMatchObject({ step: 1, to: USDC, value: '0', gas: '60000' })
  })

  test('takes batch recipients inline, and checks them without the network', async () => {
    const { data } = await runCli(['batch-check', '-r', `${ALICE},1`, '-r', 'bob.eth,x'], z.object({ valid: z.array(z.unknown()), errors: z.array(z.object({ reason: z.string() })) }))
    expect(data.valid).toHaveLength(1)
    expect(data.errors.map((e) => e.reason)).toEqual(['Invalid amount'])
  })

  test('keeps contacts, and sends to them by name', async () => {
    const rpc = start()
    await runCli(['contacts', 'add', 'bob', BOB, '--tags', 'friends'])
    const { data: list } = await runCli(['contacts', 'list', 'friends'], z.object({ contacts: z.array(z.looseObject({ name: z.string() })) }))
    expect(list.contacts.map((c) => c.name)).toEqual(['bob'])
    const { data } = await runCli(['send', '0.1', 'bob', '--from', VITALIK, '--rpc', rpc, '--no-estimate'], PlanOut)
    expect(data.transactions[0]).toMatchObject({ to: BOB, gas: null })
  })

  test('changes settings', async () => {
    await runCli(['settings', 'chain', 'base'])
    await runCli(['settings', 'api', 'http://localhost:8000'])
    await runCli(['settings', 'public-servers', 'off'])
    await runCli(['settings', 'token-prices', 'off'])
    const { data } = await runCli(['settings', 'show'])
    expect(data).toEqual({ account: null, chain: 'base', apiUrl: 'http://localhost:8000', publicServers: false, tokenPrices: false, ui: 'app' })
  })

  test('revokes every live approval, or only the unlimited ones', async () => {
    chain = mockChain({
      tokens: {
        [USDC]: { name: 'USD Coin', symbol: 'USDC', decimals: 6, balances: {}, allowances: { [`${VITALIK}:${ZROUTER}`]: maxUint256, [`${VITALIK}:${BATCH_DISTRIBUTOR}`]: 5_000_000n } },
      },
      nfts: { [BAYC]: { name: 'BoredApeYachtClub', symbol: 'BAYC', owners: {}, approvedForAll: [`${VITALIK}:${PERMIT2}`] } },
    })
    const at = ['--from', VITALIK, '--rpc', chain.url]
    const all = await runCli(['revoke-all', ...at], PlanOut)
    expect(all.exit).toBe(0)
    expect(all.data.summary).toBe('Revoke 3 approvals')
    expect(all.data.transactions.map((t) => [t.step, t.to])).toEqual([
      [1, BAYC],
      [2, USDC],
      [3, USDC],
    ])
    const unlimited = await runCli(['revoke-all', '--unlimited-only', ...at], PlanOut)
    expect(unlimited.data.transactions.map((t) => t.to)).toEqual([BAYC, USDC])
    // Nothing live: says so, with a code.
    const none = await runCli(['revoke-all', '--from', ALICE, '--rpc', chain.url], ErrorOut)
    expect(none.exit).toBe(1)
    expect(none.data.code).toBe('NOT_FOUND')
  })

  test('adds tokens and collections that are not listed, and removes them', async () => {
    const TOKEN = '0x1111111111111111111111111111111111111111'
    const COLLECTION = '0x2222222222222222222222222222222222222222'
    chain = mockChain({
      tokens: { [TOKEN]: { name: 'Test Token', symbol: 'TST', decimals: 18, balances: { [VITALIK]: parseEther('3') } } },
      nfts: { [COLLECTION]: { name: 'Test Collection', symbol: 'TSTC', owners: { '1': VITALIK } } },
    })
    const rpc = ['--rpc', chain.url]
    const Token = z.looseObject({ address: z.string(), symbol: z.string() })
    expect((await runCli(['token', 'add', TOKEN, ...rpc], Token)).data).toMatchObject({ address: TOKEN, symbol: 'TST', name: 'Test Token', decimals: 18 })
    expect((await runCli(['token', 'add', TOKEN, ...rpc], ErrorOut)).data.code).toBe('DUPLICATE')
    expect((await runCli(['token', 'list'], z.object({ tokens: z.array(Token) }))).data.tokens.map((t) => t.symbol)).toEqual(['TST'])
    // An added token shows in balances, marked as added.
    const held = await runCli(['tokens', VITALIK, ...rpc], z.looseObject({ tokens: z.array(z.looseObject({ symbol: z.string(), balance: z.string(), custom: z.boolean() })) }))
    expect(held.data.tokens.map((t) => [t.symbol, t.balance, t.custom])).toEqual([['TST', '3', true]])
    // An address that isn't a token, or isn't an address.
    expect((await runCli(['token', 'add', BOB, ...rpc], ErrorOut)).data.code).toBe('NOT_FOUND')
    expect((await runCli(['token', 'add', '0x123', ...rpc], ErrorOut)).data.code).toBe('INVALID_INPUT')

    expect((await runCli(['nft', 'add', COLLECTION, ...rpc], Token)).data).toMatchObject({ address: COLLECTION, symbol: 'TSTC', standard: 'ERC721' })
    expect((await runCli(['nft', 'list'], z.object({ collections: z.array(Token) }))).data.collections.map((c) => c.symbol)).toEqual(['TSTC'])

    expect((await runCli(['token', 'remove', TOKEN], Token)).data.symbol).toBe('TST')
    expect((await runCli(['token', 'remove', TOKEN], ErrorOut)).data.code).toBe('NOT_FOUND')
    expect((await runCli(['nft', 'remove', COLLECTION], Token)).data.symbol).toBe('TSTC')
    expect((await runCli(['nft', 'list'], z.object({ collections: z.array(Token) }))).data.collections).toEqual([])
  })

  test('fails with a code an agent can act on', async () => {
    const { exit, data } = await runCli(['send', '1', ALICE], ErrorOut)
    expect(exit).toBe(1)
    expect(data.code).toBe('NO_ACCOUNT')
    expect((await runCli(['balance', 'not-a-target'], ErrorOut)).data.code).toBe('INVALID_TARGET')
  })
})

const topLevel = () => renderHelp(cli, []).text

/** Every command's path, groups included. */
function paths(map: unknown = Cli.toCommands.get(cli), prefix: string[] = []): string[][] {
  if (!(map instanceof Map)) return []
  return [...map.entries()].flatMap(([name, entry]: [unknown, unknown]) => {
    if (typeof entry !== 'object' || entry === null || '_alias' in entry) return []
    const path = [...prefix, String(name)]
    return [path, ...('commands' in entry ? paths(entry.commands, path) : [])]
  })
}

describe('help', () => {
  test('lists every command once, in a section or the usage lines', () => {
    const listed = [...SECTIONS.flatMap((s) => s.commands.map(([name]) => name.split(' ')[0] ?? '')), ...USAGE_COMMANDS]
    const registered = [...(Cli.toCommands.get(cli)?.keys() ?? [])]
    expect(registered.length).toBeGreaterThan(15)
    expect(registered.toSorted()).toEqual(listed.filter((name) => registered.includes(name)).toSorted())
    expect(new Set(listed).size).toBe(listed.length)
    expect(topLevel()).toContain('View-only')
  })

  test("shows a command's options and examples", () => {
    const { text, ok } = renderHelp(cli, ['batch'])
    expect(ok).toBe(true)
    expect(text).toContain('--approve-max')
    expect(text).toContain('payroll.csv')
  })

  test('suggests the nearest command for a typo', () => {
    const { text, ok } = renderHelp(cli, ['swp'])
    expect(ok).toBe(false)
    expect(text).toContain('ethmetal help swap')
  })

  test('fits the width it is given, apart from commands and words that cannot break', () => {
    for (const width of [60, 80, 100]) {
      for (const path of [[], ...paths()]) {
        for (const line of renderHelp(cli, path, { width, color: false }).text.split('\n')) {
          if (line.length <= width || line.trimStart().startsWith('ethmetal ')) continue
          expect({ path, line, words: line.trim().split(' ').length }).toEqual({ path, line, words: 1 })
        }
      }
    }
  })

  test('says what every argument and option is for', () => {
    // An option without a description would be the last thing on its line.
    for (const path of paths()) {
      const { text } = renderHelp(cli, path)
      expect({ path, bare: text.split('\n').filter((line) => /^ {2}(--[\w-]+(, -\w)?( <[^>]+>)?|<?\w+>?)$/.test(line)) }).toEqual({ path, bare: [] })
    }
  })

  test('tells which command a --help is about', () => {
    expect([helpRequest(['help']), helpRequest(['--help'])]).toEqual([[], []])
    expect(helpRequest(['send', '1', 'bob', '--help'])).toEqual(['send', '1', 'bob'])
    expect(helpRequest(['wallets', 'add', '--label', 'x', '-h'])).toEqual(['wallets', 'add'])
    expect(helpRequest(['balance', 'vitalik.eth'])).toBeNull()
  })

  test('no longer mentions SQL queries', () => {
    expect(topLevel()).not.toMatch(/quer(y|ies)|Index Supply/i)
  })
})
