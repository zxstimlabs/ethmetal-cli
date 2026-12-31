import { type Address, BaseError, type Chain, ContractFunctionExecutionError, createPublicClient, type CustomTransport, getAddress, isAddress, type PublicClient, RpcRequestError } from 'viem'
import { normalize } from 'viem/ens'
import { type ChainName, chains } from './chains'
import { AppError } from './errors'
import { plainText } from './plain-text'
import { hostOf, report } from './progress'
import { serverTransport } from './rpc-transport'
import { type Needs, serversFor } from './servers'

/**
 * JSON-RPC error codes for a node that's failing, not refusing the request:
 * asking again may work. One that's busy (-32005) is told apart before this,
 * in rpc-transport.ts: what's left with that code is about the request.
 */
const TRANSIENT_CODES = new Set([-32603, -32002])

/**
 * Turns viem's transport and RPC errors into coded ones: an RPC_ERROR, in the
 * node's own words when it refused the request, which asking again won't
 * change, and retryable when the RPC couldn't be reached or was busy.
 */
export async function rpc<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    throw rpcError(error)
  }
}

/**
 * A multicall's answers, when the server gave them. With allowFailure, viem
 * gives a request that failed as a whole (a server too slow for it, say) as
 * each of its calls failing, just as for a contract that isn't there. This
 * throws that failure instead, for reads where a failed call means something:
 * use it inside rpc().
 */
export function answered<T extends readonly { error?: Error | undefined }[]>(answers: T): T {
  // A call's own failure names the call. The whole request's names Multicall3's.
  const failed = answers.find(({ error }) => error instanceof ContractFunctionExecutionError && error.functionName === 'aggregate3')
  if (failed) throw failed.error
  return answers
}

function rpcError(error: unknown): unknown {
  // A number that isn't one, in an answer the server got wrong.
  if (error instanceof SyntaxError) return new AppError('RPC_ERROR', "The server sent an answer that makes no sense", { retryable: true })
  if (!(error instanceof BaseError)) return error
  // Servers that couldn't be reached, were busy or are on the wrong chain (rpc-transport.ts).
  const known = error.walk((e) => e instanceof AppError)
  if (known instanceof AppError) return known
  const failing = nodeFailure(error)
  if (failing) return new AppError('RPC_ERROR', `${failing.host} failed to answer: ${failing.reason}`, { retryable: true })
  const refused = nodeRefusal(error)
  if (refused) return new AppError('RPC_ERROR', `${refused.host} says: ${refused.reason}`, { retryable: false })
  return new AppError('RPC_ERROR', plainText(error.shortMessage), { retryable: true })
}

/**
 * The node's own reason for failing, such as running out of time. viem calls
 * that a contract's revert, but it says nothing about the contract. Some nodes
 * do report a revert with the same code, in so many words.
 */
function nodeFailure(error: BaseError): { host: string; reason: string } | null {
  const answer = error.walk((e) => e instanceof RpcRequestError)
  if (!(answer instanceof RpcRequestError) || !answer.details || !TRANSIENT_CODES.has(answer.code) || /revert/i.test(answer.details)) return null
  return { host: hostOf(answer.url) || 'The server', reason: plainText(answer.details) }
}

/**
 * The node's own reason for refusing a request, which viem keeps in the
 * details under a generic message. Not for a node that's busy or failing.
 */
export function nodeRefusal(error: BaseError): { host: string; reason: string } | null {
  const answer = error.walk((e) => e instanceof RpcRequestError)
  if (!(answer instanceof RpcRequestError) || !answer.details || TRANSIENT_CODES.has(answer.code)) return null
  return { host: hostOf(answer.url) || 'The server', reason: plainText(answer.details) }
}

/**
 * Gas estimates simulate the transaction, so they fail when it would: say so,
 * with the reason. Not enough ETH for the value and the gas is its own code.
 */
export async function estimate<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof BaseError) {
      const text = `${error.shortMessage} ${error.details ?? ''}`
      if (/insufficient funds/i.test(text)) {
        throw new AppError('INSUFFICIENT_FUNDS', "The account doesn't have enough ETH for this transaction and its network fee")
      }
      if (/revert|execution/i.test(text)) throw new AppError('TX_REVERTED', `This transaction would fail: ${error.shortMessage}`)
    }
    throw rpcError(error)
  }
}

/** A client on one chain's servers. */
export type Client = PublicClient<CustomTransport, Chain>

export type Network = { chain: ChainName; chainId: number; client: Client }

/**
 * A fee cap of twice the base fee, plus the tip, as ethers and most wallets
 * set it: the base fee can rise 12.5% a block. Only the base fee and the tip
 * are paid.
 */
export const BASE_FEE_MULTIPLIER = 2

/**
 * A client for a chain, on its servers (servers.ts). Nothing is asked yet.
 * Each server's chain is checked along with its first answers.
 */
export function openNetwork(chain: ChainName, rpcOverride?: string, needs?: Needs): Network {
  const definition: Chain = { ...chains[chain], fees: { baseFeeMultiplier: BASE_FEE_MULTIPLIER } }
  // Multicall3 batching stays off, as in the web app: commands batch explicitly with multicall().
  const client: Client = createPublicClient({ chain: definition, transport: serverTransport(serversFor(chain, rpcOverride, needs), chain) })
  return { chain, chainId: chains[chain].id, client }
}

/** openNetwork, after making sure a server answers for the chain. */
export async function connect(chain: ChainName, rpcOverride?: string, needs?: Needs): Promise<Network> {
  const network = openNetwork(chain, rpcOverride, needs)
  const [first] = serversFor(chain, rpcOverride, needs)
  if (first) report(`Connecting to ${hostOf(first.url)} (${chains[chain].name})…`)
  await rpc(() => network.client.getChainId())
  return network
}

export type Target = { address: Address; ensName: string | null; label: string | null }

/** Looks a name up in the address book: an exact contact name, for using names where an address goes. */
export type NameLookup = (name: string) => { address: string; label: string } | undefined

/**
 * What someone typed, as far as it can be told without the network: an
 * address, a name `findName` knows, or an ENS name still to look up. Throws
 * when it's none of them, so a prompt can say so right away.
 */
export function parseTarget(target: string, findName?: NameLookup): Target | { ensName: string; address: null } {
  const input = target.trim()
  if (isAddress(input)) return { address: getAddress(input), ensName: null, label: null }

  if (/^0x[0-9a-fA-F]{40}$/.test(input)) {
    throw new AppError('INVALID_TARGET', `${input} has an invalid checksum`, {
      hint: 'Check the address for typos, or pass it all lowercase to skip the checksum.',
    })
  }
  if (!input.includes('.')) {
    const named = findName?.(input)
    if (named) return { address: getAddress(named.address), ensName: null, label: named.label }
    throw new AppError('INVALID_TARGET', `"${input}" is not a 0x address, an ENS name, a contact or a wallet`)
  }

  try {
    return { ensName: normalize(input), address: null }
  } catch {
    throw new AppError('INVALID_TARGET', `"${input}" is not a valid ENS name`)
  }
}

/**
 * An address from what someone typed: a 0x address, an ENS name (resolved on
 * mainnet), or a name `findName` knows (a contact's, or a wallet's label).
 */
export async function resolveTarget(target: string, { mainnetRpcUrl, findName }: { mainnetRpcUrl?: string | undefined; findName?: NameLookup } = {}): Promise<Target> {
  const parsed = parseTarget(target, findName)
  if (parsed.address !== null) return parsed
  const name = parsed.ensName

  report(`Looking up ${name} on ENS…`)
  const { client } = openNetwork('ethereum', mainnetRpcUrl)
  const address = await rpc(() => client.getEnsAddress({ name }))
  if (!address) throw new AppError('ENS_NOT_FOUND', `${name} has no address set`)
  return { address, ensName: name, label: null }
}
