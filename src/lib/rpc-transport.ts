import { z } from 'incur'
import { type CustomTransport, custom, RpcRequestError } from 'viem'
import { type ChainName, chainNameOf, chains } from './chains'
import { AppError } from './errors'
import { plainText } from './plain-text'
import { hostOf, report } from './progress'
import type { Server } from './servers'

// A viem transport over several servers. Requests made together go out as one
// batch. Each server is asked for its chain id along with its first batch, and
// nothing it says counts until that's right: a server on the wrong chain would
// report another chain's balances. What one server can't answer goes to the
// next. Failures name a server's host, never its URL, which may hold a key.

const TIMEOUT_MS = 15_000
/** How long a server that failed is passed over, while there are others. */
const REST_MS = 60_000
const RETRY_AFTER_MS = 600
/** Batches in flight at once to one server, when it takes only small ones. */
const PARALLEL = 4

const Answer = z.object({
  id: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }).nullish(),
})
type Answer = z.infer<typeof Answer>

type Request = { method: string; params: unknown }

/** Why a server's answer to one request is no use. `weight` is how much it explains, for picking one to show. */
type Failure = { error: Error; transient: boolean; weight: number; rests: boolean }
type Outcome = { result: unknown } | { failure: Failure; final: boolean }

type Health = { onRightChain: boolean; restsUntil: number; batch: number }
const health = new Map<string, Health>()

/** For tests: forget what's known about every server. */
export function forgetServers(): void {
  health.clear()
}

function healthOf(server: Server): Health {
  const known = health.get(server.url)
  if (known) return known
  const fresh = { onRightChain: false, restsUntil: 0, batch: server.batch }
  health.set(server.url, fresh)
  return fresh
}

const failure = (message: string, options: { transient: boolean; weight: number; hint?: string }): Failure => ({
  error: new AppError('RPC_ERROR', message, { retryable: options.transient, ...(options.hint ? { hint: options.hint } : {}) }),
  transient: options.transient,
  weight: options.weight,
  rests: true,
})

const limited = (host: string) =>
  failure(`${host} is refusing requests for now: too many requests`, { transient: true, weight: 2, hint: 'Try again later, or use your own server: `ethmetal rpc set`.' })

const LIMIT = /rate.?limit|too many requests|quota/i
/** The server found more logs than it gives in one answer: fewer blocks may fit. Some say it with the code for too many requests. */
export const TOO_MANY_RESULTS = /more than [\d,]+ (results|logs)|too many (results|logs)|max(imum)? (results|logs)|response size/i
/** The server lacks the state at that block, or refused a range of logs: more telling than any other failure. */
const TELLING = /missing trie node|historical state|state .*(not available|unavailable|pruned)|archive|pruned|block range|range (is )?too (large|big|wide)/i

/** What a server's refusal of one request means. A revert is the contract's answer: every server would say the same. */
function refusal(server: Server, request: Request, { code, message, data }: NonNullable<Answer['error']>): Outcome {
  const host = hostOf(server.url)
  const tooMany = TOO_MANY_RESULTS.test(message)
  if (!tooMany && (code === 429 || code === -32005 || LIMIT.test(message))) return { failure: limited(host), final: false }
  const error = new RpcRequestError({
    body: { method: request.method, params: request.params },
    error: { code, message: plainText(message), ...(data === undefined ? {} : { data }) },
    // viem puts this in the error's text.
    url: `https://${host}`,
  })
  const final = code === 3 || /revert|insufficient funds/i.test(message)
  return { failure: { error, transient: code === -32603 || code === -32002, weight: tooMany || TELLING.test(message) ? 4 : 3, rests: false }, final }
}

function parseAnswers(text: string): Answer[] | undefined {
  try {
    const parsed = z.union([z.array(Answer), Answer]).safeParse(JSON.parse(text))
    if (!parsed.success) return undefined
    return Array.isArray(parsed.data) ? parsed.data : [parsed.data]
  } catch {
    return undefined
  }
}

/** One HTTP request. A batch the server refuses as a whole is sent again in halves. */
async function post(server: Server, requests: readonly Request[]): Promise<Outcome[]> {
  const host = hostOf(server.url)
  const all = (f: Failure): Outcome[] => requests.map(() => ({ failure: f, final: false }))
  const calls = requests.map((r, i) => ({ jsonrpc: '2.0', id: i + 1, method: r.method, params: r.params ?? [] }))
  let status: number
  let text: string
  try {
    const response = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(calls.length === 1 ? calls[0] : calls),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    status = response.status
    text = await response.text()
  } catch (error) {
    const slow = error instanceof Error && error.name === 'TimeoutError'
    return all(failure(slow ? `${host} took too long to answer` : `Couldn't reach ${host}`, { transient: true, weight: 0 }))
  }
  if (status === 429) return all(limited(host))

  const answers = parseAnswers(text)
  const answersAll = answers !== undefined && answers.length === requests.length && answers.every((a) => typeof a.id === 'number')
  if (!answersAll && requests.length > 1 && (status === 400 || status === 413 || answers?.length === 1)) {
    const only = answers?.[0]?.error
    if (only && (only.code === 429 || only.code === -32005 || LIMIT.test(only.message))) return all(limited(host))
    const half = Math.ceil(requests.length / 2)
    healthOf(server).batch = half
    return [...(await post(server, requests.slice(0, half))), ...(await post(server, requests.slice(half)))]
  }
  if (!answers) {
    if (status >= 400) return all(failure(`${host} answered HTTP ${status}`, { transient: status >= 500, weight: 2 }))
    return all(failure(`${host} sent an answer that makes no sense`, { transient: false, weight: 1 }))
  }
  return requests.map((request, i): Outcome => {
    const answer = answers.find((a) => a.id === i + 1) ?? (requests.length === 1 ? answers[0] : undefined)
    if (answer?.error) return refusal(server, request, answer.error)
    if (answer?.result === undefined) return { failure: failure(`${host} left a request unanswered`, { transient: false, weight: 1 }), final: false }
    return { result: answer.result }
  })
}

const CHAIN_ID: Request = { method: 'eth_chainId', params: [] }

/** What a server said its chain id is, or why that rules it out. */
function checkChain(server: Server, chain: ChainName, outcome: Outcome | undefined): Failure | undefined {
  const host = hostOf(server.url)
  if (outcome && 'failure' in outcome) return outcome.failure
  const id = typeof outcome?.result === 'string' ? Number(outcome.result) : Number.NaN
  if (id === chains[chain].id) return undefined
  if (!Number.isSafeInteger(id)) return failure(`${host} didn't say which chain it is on`, { transient: false, weight: 1 })
  return {
    error: new AppError('CHAIN_MISMATCH', `${host} is on ${chainNameOf(id) ?? `chain ${id}`}, not ${chain}`, { hint: `Use a server for ${chain}: drop --rpc, or check \`ethmetal rpc list\`.` }),
    transient: false,
    weight: 3,
    rests: true,
  }
}

/** Asks one server, in batches it takes, checking its chain along with the first. */
async function ask(server: Server, chain: ChainName, requests: readonly Request[]): Promise<Outcome[]> {
  const state = healthOf(server)
  const outcomes: Outcome[] = requests.map((r) => (r === CHAIN_ID ? { result: `0x${chains[chain].id.toString(16)}` } : { failure: failure('Not asked', { transient: false, weight: 0 }), final: false }))
  const waiting = requests.flatMap((r, i) => (r === CHAIN_ID ? [] : [i]))
  const keep = (at: readonly number[], answers: readonly Outcome[]) => {
    for (const [i, index] of at.entries()) {
      const outcome = answers[i]
      if (outcome) outcomes[index] = outcome
    }
  }
  const pick = (at: readonly number[]) => at.flatMap((i) => requests[i] ?? [])

  if (!state.onRightChain) {
    const first = waiting.splice(0, Math.max(state.batch - 1, 0))
    const [chainId, ...answers] = await post(server, [CHAIN_ID, ...pick(first)])
    const wrong = checkChain(server, chain, chainId)
    if (wrong) {
      if (wrong.rests) state.restsUntil = Date.now() + REST_MS
      return requests.map(() => ({ failure: wrong, final: false }))
    }
    state.onRightChain = true
    keep(first, answers)
  }

  const worker = async () => {
    while (waiting.length) {
      const next = waiting.splice(0, state.batch)
      keep(next, await post(server, pick(next)))
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker))
  if (outcomes.some((o) => 'failure' in o && o.failure.rests)) state.restsUntil = Date.now() + REST_MS
  return outcomes
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Every request's outcome, asking the servers in turn, and all of them once more for what a moment may fix. */
async function askAll(servers: readonly Server[], chain: ChainName, requests: readonly Request[]): Promise<Outcome[]> {
  const best: (Outcome | undefined)[] = requests.map(() => undefined)
  let pending = requests.map((_, i) => i)
  for (let round = 0; round < 2 && pending.length; round++) {
    if (round > 0) await wait(RETRY_AFTER_MS)
    const awake = servers.filter((s) => healthOf(s).restsUntil <= Date.now())
    for (const [n, server] of (awake.length ? awake : servers).entries()) {
      if (!pending.length) break
      if (n > 0) report(`Asking ${hostOf(server.url)} instead…`)
      const outcomes = await ask(server, chain, pending.flatMap((i) => requests[i] ?? []))
      const asked = pending
      pending = []
      for (const [i, index] of asked.entries()) {
        const outcome = outcomes[i]
        const before = best[index]
        if (!outcome) continue
        if ('result' in outcome || outcome.final) best[index] = outcome
        else {
          // Of several servers' failures, the one that explains the most is the one to show.
          if (!before || !('failure' in before) || outcome.failure.weight > before.failure.weight) best[index] = outcome
          pending.push(index)
        }
      }
    }
    pending = pending.filter((i) => {
      const outcome = best[i]
      return outcome !== undefined && 'failure' in outcome && outcome.failure.transient
    })
  }
  return best.map((o) => o ?? { failure: failure(`No server for ${chain} can answer this`, { transient: false, weight: 0, hint: 'Turn public servers on (`ethmetal settings public-servers on`), or use your own: `ethmetal rpc set`.' }), final: false })
}

/** A transport that asks these servers, in order. */
export function serverTransport(servers: readonly Server[], chain: ChainName): CustomTransport {
  type Waiting = { request: Request; resolve: (result: unknown) => void; reject: (error: Error) => void }
  let queue: Waiting[] = []
  const flush = async () => {
    const batch = queue
    queue = []
    const outcomes = await askAll(servers, chain, batch.map((w) => w.request))
    for (const [i, w] of batch.entries()) {
      const outcome = outcomes[i]
      if (outcome && 'result' in outcome) w.resolve(outcome.result)
      else w.reject(outcome?.failure.error ?? new Error('unanswered'))
    }
  }
  return custom(
    {
      request: ({ method, params }: Request) =>
        new Promise((resolve, reject) => {
          queue.push({ request: method === 'eth_chainId' ? CHAIN_ID : { method, params }, resolve, reject })
          // Whatever else is asked before this task ends goes out with it.
          if (queue.length === 1) setTimeout(() => void flush(), 0)
        }),
    },
    // Trying again, and elsewhere, is done here.
    { retryCount: 0 },
  )
}
