import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { Cli, z } from 'incur'
import { parseEther } from 'viem'
import cli from '../src/cli'
import { renderHelp, SECTIONS, USAGE_COMMANDS } from '../src/help'
import { ALICE, BOB, runCli, SLOW_TEST_MS, USDC, useTempHome, VITALIK } from './helpers'
import { mockChain } from './mock-chain'

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)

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
    const { data } = await runCli(['settings', 'show'])
    expect(data).toEqual({ account: null, chain: 'base', apiUrl: 'http://localhost:8000', ui: 'app' })
  })

  test('fails with a code an agent can act on', async () => {
    const { exit, data } = await runCli(['send', '1', ALICE], ErrorOut)
    expect(exit).toBe(1)
    expect(data.code).toBe('NO_ACCOUNT')
    expect((await runCli(['balance', 'not-a-target'], ErrorOut)).data.code).toBe('INVALID_TARGET')
  })
})

const topLevel = () => renderHelp(cli, []).text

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

  test('no longer mentions SQL queries', () => {
    expect(topLevel()).not.toMatch(/quer(y|ies)|Index Supply/i)
  })
})
