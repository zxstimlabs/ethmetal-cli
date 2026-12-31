import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { z } from 'incur'
import { parseEther } from 'viem'
import { setRpcServer } from '../src/lib/chains'
import { connect, openNetwork, rpc } from '../src/lib/network'
import { type Server, serversFor, setPublicServers } from '../src/lib/servers'
import { setPublicServersOn, setRpc } from '../src/lib/settings'
import { ALICE, appError, SLOW_TEST_MS, useTempHome, VITALIK } from './helpers'
import { mockChain } from './mock-chain'

// Which servers are asked, in what order, and what a failure says. Every
// server here is a local stand-in: rpc.zxstim.com's, and the public ones'.

useTempHome()
setDefaultTimeout(SLOW_TEST_MS)

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

const as = (url: string, options: Partial<Server> = {}): Server => ({ url, batch: 50, history: true, proofs: true, ...options })

function chain(options: Parameters<typeof mockChain>[0] = {}) {
  const mock = mockChain({ balances: { [VITALIK]: parseEther('3') }, ...options })
  stops.push(mock.stop)
  return mock
}

const Call = z.object({ id: z.number(), method: z.string() })

/** A server that answers however `reply` says, counting the requests in each batch it gets. */
function server(reply: (calls: z.infer<typeof Call>[]) => Response) {
  const batches: number[] = []
  const running = Bun.serve({
    port: 0,
    async fetch(req) {
      const calls = z.union([z.array(Call), Call.transform((c) => [c])]).parse(await req.json())
      batches.push(calls.length)
      return reply(calls)
    },
  })
  stops.push(() => running.stop(true))
  return { url: running.url.href, batches }
}

const down = () => server(() => new Response('bad gateway', { status: 502 }))
/** rpc.zxstim.com at this URL, for every chain. */
const first = (url: string) => setRpcServer(url)

const balance = (rpcUrl?: string) => rpc(() => openNetwork('ethereum', rpcUrl).client.getBalance({ address: VITALIK }))

describe('servers', () => {
  test('when the first is down, the next one answers', async () => {
    first(down().url)
    const backup = chain()
    setPublicServers({ ethereum: [as(backup.url)] })
    expect(await balance()).toBe(parseEther('3'))
  })

  test('one on the wrong chain is passed over, whatever it says', async () => {
    const wrong = chain({ chainId: 8453, balances: { [VITALIK]: parseEther('99') } })
    first(wrong.url)
    setPublicServers({ ethereum: [as(chain().url)] })
    expect(await balance()).toBe(parseEther('3'))
  })

  test('alone and on the wrong chain, it says so', async () => {
    const error = await appError(connect('ethereum', chain({ chainId: 8453 }).url))
    expect(error.code).toBe('CHAIN_MISMATCH')
    expect(error.message).toMatch(/^localhost:\d+ is on base, not ethereum$/)
  })

  test('a chain id is asked for once, along with the first requests', async () => {
    const mock = chain()
    first(mock.url)
    await balance()
    await balance()
    expect(mock.calls).toEqual(['eth_chainId', 'eth_getBalance', 'eth_getBalance'])
  })

  test('a revert is the answer: no other server is asked', async () => {
    first(chain({ contracts: { [ALICE]: '0x6080604052' } }).url)
    const backup = chain()
    setPublicServers({ ethereum: [as(backup.url)] })
    const error = await appError(rpc(() => openNetwork('ethereum').client.call({ to: ALICE, data: '0x01' })))
    expect(error.message).toContain('revert')
    expect(backup.calls).toEqual([])
  })

  test('your own server is used alone, even when it fails', async () => {
    const own = down()
    const backup = chain()
    first(backup.url)
    setPublicServers({ ethereum: [as(backup.url)] })
    expect((await appError(balance(own.url))).message).toMatch(/^localhost:\d+ answered HTTP 502$/)
    expect(backup.calls).toEqual([])
  })

  test('with public servers off, only rpc.zxstim.com is asked', () => {
    setPublicServers({ ethereum: [as('https://public.example')] })
    expect(serversFor('ethereum').map((s) => s.url)).toEqual(['http://127.0.0.1:1/rpc/ethereum', 'https://public.example'])
    setPublicServersOn(false)
    expect(serversFor('ethereum').map((s) => s.url)).toEqual(['http://127.0.0.1:1/rpc/ethereum'])
  })

  test('only those that keep old state, or give proofs, are asked for them', () => {
    setPublicServers({ ethereum: [as('https://full.example', { history: false, proofs: false }), as('https://archive.example', { proofs: false })] })
    expect(serversFor('ethereum', undefined, { history: true }).map((s) => s.url)).toEqual(['http://127.0.0.1:1/rpc/ethereum', 'https://archive.example'])
    expect(serversFor('ethereum', undefined, { proofs: true }).map((s) => s.url)).toEqual(['http://127.0.0.1:1/rpc/ethereum'])
  })

  test('a batch refused as too big is sent again in halves', async () => {
    const small = server((calls) =>
      calls.length > 3
        ? Response.json({ id: null, error: { code: -32600, message: 'batch too large' } }, { status: 400 })
        : Response.json(calls.map((c) => ({ id: c.id, result: c.method === 'eth_chainId' ? '0x1' : '0x5' }))),
    )
    const { client } = openNetwork('ethereum', small.url)
    const all = await Promise.all(Array.from({ length: 6 }, () => client.getBalance({ address: VITALIK })))
    expect(all).toEqual([5n, 5n, 5n, 5n, 5n, 5n])
    expect(small.batches[0]).toBe(7)
    expect(Math.max(...small.batches.slice(2))).toBeLessThanOrEqual(3)
  })

  test('a failure names the host, never the URL and the key in it', async () => {
    const busy = server(() => new Response('slow down', { status: 429 }))
    for (const url of [`${busy.url}v2/SECRET-KEY`, 'http://127.0.0.1:1/v2/SECRET-KEY']) {
      const error = await appError(balance(url))
      expect(error.retryable).toBe(true)
      expect(error.message).toMatch(/localhost:\d+ is refusing requests|Couldn't reach 127\.0\.0\.1:1/)
      expect(`${error.message} ${error.hint ?? ''}`).not.toContain('SECRET')
      expect((await appError(setRpc('ethereum', url))).message).not.toContain('SECRET')
    }
  })

  test("a server's own words are shown without control characters", async () => {
    const rude = server((calls) => Response.json(calls.map((c) => (c.method === 'eth_chainId' ? { id: c.id, result: '0x1' } : { id: c.id, error: { code: -32000, message: 'no\u001B[2J\n thanks' } }))))
    expect((await appError(balance(rude.url))).message).toMatch(/^localhost:\d+ says: no \[2J thanks$/)
  })
})
