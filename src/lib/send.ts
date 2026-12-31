import { type Address, encodeFunctionData, erc20Abi, erc721Abi, formatUnits, isAddressEqual, stringToHex } from 'viem'
import { ownerAddress, resolveAddress } from './account'
import { parseTokenId } from './amounts'
import { type ChainName, chains } from './chains'
import { AppError } from './errors'
import { type Client, connect, estimate, type Network, rpc, type Target } from './network'
import { type Call, type Plan, preparePlan } from './plan'
import { report } from './progress'
import { amountFrom, balanceOf, needFunds, networkFee, parseWanted } from './spend'
import { findNft, findToken, nativeToken } from './tokens'

// The web app's Send page, single sends: ETH (optionally with a message as
// its data), an ERC-20 token, or an ERC-721 NFT. Each comes out as a plan
// (plan.ts): the unsigned transaction to sign elsewhere.

export type SendRequest = {
  chain: ChainName
  /** The sender: an address, ENS name or contact; the saved account when omitted. */
  from?: string | undefined
  /** The recipient: an address, ENS name or contact. */
  to: string
  /** Decimal amount in the token's unit, a share of what's held ("50%"), or "max". */
  amount: string
  /** Token symbol or contract address; the native currency when omitted. */
  token?: string | undefined
  /** Text to send with ETH as the transaction's data. Public on-chain, for good. */
  message?: string | undefined
  rpcUrl?: string | undefined
  /** Prepare the nonce, gas and fees (default). Off, only to, value and data. */
  estimateGas?: boolean | undefined
}

/** The web app's send forms' limit for a message, in bytes of UTF-8. */
export const MESSAGE_MAX_BYTES = 1024

export async function buildSend(request: SendRequest): Promise<Plan> {
  const { chain, rpcUrl } = request
  const from = await ownerAddress(request.from, chain, rpcUrl)
  const to = await resolveAddress(request.to, chain, rpcUrl)
  const network = await connect(chain, rpcUrl)
  const recipient = to.ensName ?? to.label ?? to.address
  let call: Call
  let summary: string
  if (!request.token) {
    if (request.message !== undefined && new TextEncoder().encode(request.message).length > MESSAGE_MAX_BYTES) {
      throw new AppError('INVALID_INPUT', `The message is longer than ${MESSAGE_MAX_BYTES} bytes`)
    }
    const eth = nativeToken(chain)
    const { symbol, decimals } = eth
    const wanted = parseWanted(request.amount, decimals, symbol)
    report(`Reading the ${symbol} balance…`)
    const held = { owner: from.address, raw: await balanceOf(network, from.address, eth), symbol, decimals }
    const data = request.message ? stringToHex(request.message) : '0x'
    const value = await amountFrom(wanted, held, async () => {
      // One wei stands in for the amount: what it costs to send doesn't depend on it.
      const gas = await estimate(() => network.client.estimateGas({ account: from.address, to: to.address, value: 1n, data }))
      return networkFee(network, gas)
    }).catch((error: unknown) => explainRefusal(network, to, request.message ? `${symbol} sent with a message` : symbol, error))
    needFunds(held, value)
    summary = `Send ${formatUnits(value, decimals)} ${symbol} to ${recipient}${request.message ? ' with a message' : ''}`
    call = { to: to.address, value, data, description: summary }
  } else {
    if (request.message) throw new AppError('INVALID_INPUT', 'A message goes only with ETH, not with a token')
    const token = await findToken(chain, request.token, rpcUrl)
    const wanted = parseWanted(request.amount, token.decimals, token.symbol)
    report(`Reading the ${token.symbol} balance…`)
    const held = { owner: from.address, raw: await balanceOf(network, from.address, token), symbol: token.symbol, decimals: token.decimals }
    const amount = await amountFrom(wanted, held)
    needFunds(held, amount)
    summary = `Send ${formatUnits(amount, token.decimals)} ${token.symbol} to ${recipient}`
    call = { to: token.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to.address, amount] }), description: summary }
    return preparePlan(network, from.address, summary, [call], { estimateGas: request.estimateGas ?? true })
  }
  const what = request.message ? `${chains[chain].nativeCurrency.symbol} sent with a message` : chains[chain].nativeCurrency.symbol
  return preparePlan(network, from.address, summary, [call], { estimateGas: request.estimateGas ?? true }).catch((error: unknown) =>
    explainRefusal(network, to, what, error, request.message ? 'Send it without a message.' : undefined),
  )
}

/**
 * A send that would revert, explained when the recipient has code: a contract,
 * or an account delegated to one (EIP-7702), that refuses what is sent. Any
 * other error, or a recipient without code, is thrown as it was.
 */
async function explainRefusal(network: Network, to: Target, what: string, error: unknown, advice?: string): Promise<never> {
  if (!(error instanceof AppError) || error.code !== 'TX_REVERTED') throw error
  const code = await rpc(() => network.client.getCode({ address: to.address })).catch(() => undefined)
  if (!code || code === '0x') throw error
  const who = to.ensName ?? to.label ?? to.address
  const kind = code.startsWith(EIP7702_PREFIX) ? 'an account delegated to a contract (EIP-7702)' : 'a contract'
  throw new AppError('TX_REVERTED', error.message, { hint: [`${who} is ${kind}, and it refuses ${what}.`, advice].filter(Boolean).join(' ') })
}

/** The code of an account delegated under EIP-7702 starts with this, then the delegate's address. */
const EIP7702_PREFIX = '0xef0100'

export type NftSendRequest = {
  chain: ChainName
  from?: string | undefined
  to: string
  /** Collection: contract address, symbol or name. */
  collection: string
  tokenId: string
  rpcUrl?: string | undefined
  estimateGas?: boolean | undefined
}

/** An NFT, sent with safeTransferFrom after checking the sender owns it. */
export async function buildNftSend(request: NftSendRequest): Promise<Plan> {
  const { chain, rpcUrl } = request
  const from = await ownerAddress(request.from, chain, rpcUrl)
  const to = await resolveAddress(request.to, chain, rpcUrl)
  const collection = await findNft(chain, request.collection, rpcUrl)
  const tokenId = parseTokenId(request.tokenId)
  const network = await connect(chain, rpcUrl)
  report(`Checking who owns ${collection.name} #${tokenId}…`)
  const owner = await ownerOf(network.client, collection.address, tokenId)
  if (!isAddressEqual(owner, from.address)) {
    throw new AppError('NOT_OWNER', `${collection.name} #${tokenId} belongs to ${owner}, not ${from.address}`)
  }
  const summary = `Send ${collection.name} #${tokenId} to ${to.ensName ?? to.label ?? to.address}`
  const call: Call = {
    to: collection.address,
    value: 0n,
    data: encodeFunctionData({ abi: erc721Abi, functionName: 'safeTransferFrom', args: [from.address, to.address, tokenId] }),
    description: summary,
  }
  return preparePlan(network, from.address, summary, [call], { estimateGas: request.estimateGas ?? true }).catch((error: unknown) =>
    explainRefusal(network, to, 'this NFT: a safe transfer needs it to accept ERC-721 tokens (onERC721Received)', error),
  )
}

/** An NFT's owner, or NOT_FOUND when the collection says it doesn't exist (the call reverts). */
export async function ownerOf(client: Client, collection: Address, tokenId: bigint): Promise<Address> {
  try {
    return await rpc(() => client.readContract({ address: collection, abi: erc721Abi, functionName: 'ownerOf', args: [tokenId] }))
  } catch (error) {
    if (!(error instanceof AppError) || !/revert/i.test(error.message)) throw error
    throw new AppError('NOT_FOUND', `Token #${tokenId} doesn't exist in ${collection}, or the collection isn't an ERC-721`)
  }
}
