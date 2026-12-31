import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { z } from 'incur'
import { chartRows } from '../src/lib/chart'
import { AppError } from '../src/lib/errors'
import { EARLIEST, lookUpEthPrice, parseMoment, PRESETS, proveEthPrice } from '../src/lib/eth-price-lookup'
import { setRpc } from '../src/lib/settings'
import { appError, readCli, runCli, SLOW_TEST_MS, useTempHome } from './helpers'
import { MERGE_PRICE, MERGE_TIME, mergeServer } from './merge-server'
import { mockChain } from './mock-chain'
import { stopAll, stops } from './portfolio-chains'

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)
afterEach(stopAll)

async function start(options: Parameters<typeof mergeServer>[0] = {}) {
  const server = mergeServer(options)
  stops.push(server.stop)
  await setRpc('ethereum', server.url)
}

const NOW = Date.UTC(2027, 0, 1) / 1000
const at = (text: string) => parseMoment(text, NOW)
const codeOf = (text: string) => {
  try {
    return at(text)
  } catch (error) {
    return error instanceof AppError ? error.code : String(error)
  }
}

describe('a moment', () => {
  test('is a date, a time or Unix seconds, in UTC unless it names a zone', () => {
    expect([at(''), at('NOW')]).toEqual([NOW, NOW])
    expect([at('1636552800'), at('2021-11-10 14:00'), at('2021-11-10T14:00:00Z'), at('2021-11-10 15:00 +01:00'), at('2021-11-10 21:00+0700')]).toEqual([1_636_552_800, 1_636_552_800, 1_636_552_800, 1_636_552_800, 1_636_552_800])
    expect(at('2021-11-10')).toBe(Date.UTC(2021, 10, 10) / 1000)
  })

  test("that doesn't exist, is still to come, or is before the first pool is refused", () => {
    for (const bad of ['yesterday', '2021-02-30', '2021-13-01', '10/11/2021', '2021-11-10 25:00', '1.5']) expect(codeOf(bad)).toBe('INVALID_INPUT')
    expect(codeOf('2030-01-01')).toBe('INVALID_INPUT')
    expect(codeOf('2018-12-31')).toBe('PRICE_UNAVAILABLE')
    expect(at(String(EARLIEST))).toBe(EARLIEST)
    expect(PRESETS.map((p) => (p.at === null ? 0 : at(String(p.at)))).every((t) => t >= 0)).toBe(true)
  })
})

describe('eth-price', () => {
  const Price = z.looseObject({ priceUsd: z.string(), latest: z.boolean(), block: z.object({ number: z.number(), time: z.string(), hash: z.string() }), proof: z.object({ stateRoot: z.string(), checks: z.array(z.object({ label: z.string(), value: z.string() })) }).nullable() })

  test('finds the block and the pool, and proves the price', async () => {
    await start()
    const { exit, data } = await runCli(['eth-price', String(MERGE_TIME), '--proof'], Price)
    expect(exit).toBe(0)
    expect(data).toMatchObject({ latest: false, block: { number: 15_537_394, time: '2022-09-15T06:42:59.000Z' }, thin: false, source: { kind: 'state' }, pool: { name: 'Uniswap v3 USDC/WETH 0.05%' } })
    expect(data.priceUsd).toStartWith(`${MERGE_PRICE}.`)
    expect(data.proof?.checks.map((c) => c.value)).toEqual(['1982244619494748261826333426841861', '13770977509617598277'])
  })

  test('says it in sentences to a person, with how to prove it', async () => {
    await start()
    // Seven seconds after the block: the price is the block's, and it says so.
    const text = await readCli('eth-price', '2022-09-15 06:43:06')
    expect(text).toStartWith('1 ETH was $1,597.')
    expect(text).toContain('on 15 Sep 2022, 06:42:59 UTC.')
    expect(text).toContain('7 s before the time asked for')
    expect(text).toContain("ethmetal eth-price '2022-09-15 06:43:06' --proof")
    expect(await readCli('eth-price', '2022-09-15 06:42:59', '--proof')).toContain("Proven from the block's state root, on this computer")
  })

  test('refuses a price its proof contradicts', async () => {
    await start({ lie: true })
    const error = await appError(lookUpEthPrice(MERGE_TIME).then(proveEthPrice))
    expect(error.code).toBe('PROOF_FAILED')
    expect(error.message).toContain('liquidity')
    expect((await runCli(['eth-price', String(MERGE_TIME), '--proof'])).exit).toBe(1)
  })

  test('draws a range, and gives agents its points', async () => {
    await start()
    const Chart = z.looseObject({ points: z.array(z.object({ time: z.string(), block: z.number(), priceUsd: z.string() })), changePercent: z.string().nullable() })
    const { data } = await runCli(['eth-price-chart', '1w'], Chart)
    expect(data.points).toHaveLength(33)
    expect(data).toMatchObject({ range: '1w', lowUsd: '2000', highUsd: '2000', changePercent: '+0', missing: 0 })
    const text = await readCli('eth-price-chart', '1w')
    expect(text).toStartWith('ETH: $2,000.00, unchanged over the last week')
    expect(text).toMatch(/\$2,000\.00 │/)
  })

  test('on a server of another chain fails, and names only its host', async () => {
    const base = mockChain({ chainId: 8453 })
    stops.push(base.stop)
    const error = await appError(lookUpEthPrice(MERGE_TIME, `${base.url}?key=SECRET`))
    expect(error.code).toBe('CHAIN_MISMATCH')
    expect(`${error.message} ${error.hint ?? ''}`).not.toContain('SECRET')
  })
})

describe('a chart', () => {
  test('rises from the bottom left to the top right', () => {
    expect(chartRows([{ x: 0, y: 0 }, { x: 1, y: 1 }], 4, 2)).toEqual(['⠀⠀⡠⠊', '⡠⠊⠀⠀'])
  })

  test('of one value is a line across the middle, and one point is a dot', () => {
    expect(chartRows([{ x: 0, y: 5 }, { x: 9, y: 5 }], 3, 1)).toEqual(['⠤⠤⠤'])
    expect(chartRows([{ x: 3, y: 5 }], 2, 1)).toEqual(['⠄⠀'])
  })
})
