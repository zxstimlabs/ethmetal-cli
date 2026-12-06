import { type Address, BaseError, type Chain, createPublicClient, getAddress, http, type HttpTransport, isAddress, type PublicClient, RpcRequestError } from 'viem'
import { mainnet } from 'viem/chains'
import { normalize } from 'viem/ens'
import { type ChainName, chains } from './chains'
import { AppError } from './errors'
import { hostOf, report } from './progress'
import { rpcUrlFor } from './settings'

/** JSON-RPC error codes for a node that's busy or failing, not refusing the request: asking again may work. */
const TRANSIENT_CODES = new Set([-32603, -32005, -32002])

/** An HTTP status in an error viem raised, if it carries one. */
function statusOf(error: unknown): number | undefined {
  return typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number' ? error.status : undefined
}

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

function rpcError(error: unknown): unknown {
  if (!(error instanceof BaseError)) return error
  const refused = nodeRefusal(error)
  if (refused) return new AppError('RPC_ERROR', `${refused.host} says: ${refused.reason}`, { retryable: false })
  const limited = error.walk((e) => statusOf(e) === 429)
  if (limited) return new AppError('RPC_ERROR', 'The RPC is refusing requests for now (too many requests)', { retryable: true, hint: 'Try again later, or use another RPC: `ethmetal rpc set`.' })
  return new AppError('RPC_ERROR', error.shortMessage, { retryable: true })
}

/**
 * The node's own reason for refusing a request, which viem keeps in the
 * details under a generic message. Not for a node that's busy or failing.
 */
export function nodeRefusal(error: BaseError): { host: string; reason: string } | null {
  const answer = error.walk((e) => e instanceof RpcRequestError)
  if (!(answer instanceof RpcRequestError) || !answer.details || TRANSIENT_CODES.has(answer.code)) return null
  return { host: hostOf(answer.url) || 'The RPC', reason: answer.details }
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

/** A client on one chain's RPC. */
export type Client = PublicClient<HttpTransport, Chain>

export type Network = { chain: ChainName; chainId: number; rpcUrl: string; client: Client }

/**
 * A fee cap of twice the base fee, plus the tip, as ethers and most wallets
 * set it: the base fee can rise 12.5% a block. Only the base fee and the tip
 * are paid.
 */
export const BASE_FEE_MULTIPLIER = 2

/**
 * A client for a chain, on its RPC (an override, the chain's custom RPC, or
 * zxstim-rpc), after checking the RPC really serves that chain: a wrong one
 * would report another chain's balances.
 */
export async function connect(chain: ChainName, rpcOverride?: string): Promise<Network> {
  const rpcUrl = rpcUrlFor(chain, rpcOverride)
  const definition: Chain = { ...chains[chain], fees: { baseFeeMultiplier: BASE_FEE_MULTIPLIER } }
  // Multicall3 batching stays off, as in the web app: commands batch explicitly with multicall().
  const client: Client = createPublicClient({ chain: definition, transport: http(rpcUrl, { batch: true }) })
  report(`Connecting to ${hostOf(rpcUrl)} (${chains[chain].name})…`)
  const chainId = await rpc(() => client.getChainId())
  if (chainId !== chains[chain].id) {
    throw new AppError('CHAIN_MISMATCH', `The RPC is on chain ${chainId}, but ${chain} is chain ${chains[chain].id}`, {
      hint: `Use an RPC for ${chain}: drop --rpc, or check \`ethmetal rpc list\`.`,
    })
  }
  return { chain, chainId, rpcUrl, client }
}

export type Target = { address: Address; ensName: string | null; label: string | null }

/** Looks a name up in the address book: an exact contact name, for using names where an address goes. */
export type NameLookup = (name: string) => { address: string; label: string } | undefined

/**
 * An address from what someone typed: a 0x address, an ENS name (resolved on
 * mainnet), or a name `findName` knows (a contact's).
 */
export async function resolveTarget(target: string, { mainnetRpcUrl, findName }: { mainnetRpcUrl?: string | undefined; findName?: NameLookup } = {}): Promise<Target> {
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
    throw new AppError('INVALID_TARGET', `"${input}" is not a 0x address, an ENS name or a contact`)
  }

  let name: string
  try {
    name = normalize(input)
  } catch {
    throw new AppError('INVALID_TARGET', `"${input}" is not a valid ENS name`)
  }

  report(`Looking up ${name} on ENS…`)
  const client = createPublicClient({ chain: mainnet, transport: http(mainnetRpcUrl ?? rpcUrlFor('ethereum')) })
  const address = await rpc(() => client.getEnsAddress({ name }))
  if (!address) throw new AppError('ENS_NOT_FOUND', `${name} has no address set`)
  return { address, ensName: name, label: null }
}
