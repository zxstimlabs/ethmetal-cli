import { type Address, encodeFunctionData, erc20Abi, erc721Abi, formatUnits, isAddressEqual, maxUint256 } from 'viem'
import { BatchDistributorAbi } from './abis/batch-distributor-abi'
import { ownerAddress, resolveAddress } from './account'
import { parseAmount, parseTokenId } from './amounts'
import { type ChainName, chains } from './chains'
import { AppError } from './errors'
import { connect, type Network, rpc } from './network'
import { type Call, type Plan, preparePlan } from './plan'
import { report } from './progress'
import { ownerOf } from './send'
import { findNft, findToken, type NftCollection, type TokenListToken } from './tokens'

// The web app's batch sends: ETH, an ERC-20 token or ERC-721 NFTs to many
// recipients in one transaction, through the BatchDistributor contract, which
// charges a small fee in ETH (its fee(), 0.001 ETH when the web app was
// written). Tokens need the distributor approved first: an approval step
// comes before the batch when the allowance (or ApprovalForAll) isn't there.
//
// Recipients are lines of "recipient,amount" (for NFTs, "recipient,tokenId"),
// as the web app's text editor and CSV upload take them; or recipients alone,
// with one amount for everyone ("each"). A recipient can be a
// 0x address, an ENS name or a contact. Blank lines and # comments are
// skipped, and so is a header line that starts with "address".

export const BATCH_DISTRIBUTOR: Address = '0xDC1C1fb0EaA912FfFA2460BB7713E6d1A53661E9'

export type ParsedRecipient = { line: number; recipient: string; amount: string }
export type ParseError = { line: number; text: string; reason: string }
export type ParseResult = { valid: ParsedRecipient[]; errors: ParseError[] }

/**
 * The web app's parseRecipients, with names allowed: checks each line's shape,
 * not its names (resolveRecipients does). With `each`, everyone gets that
 * amount and the lines are recipients alone.
 */
export function parseRecipients(text: string, isNft = false, each?: string): ParseResult {
  const valid: ParsedRecipient[] = []
  const errors: ParseError[] = []
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (i === 0 && /^"?address"?\s*([,\t]|$)/i.test(line)) continue
    const parts = line.split(/\s*[,\t]\s*/)
    const recipient = parts[0]?.replace(/^"|"$/g, '').trim() ?? ''
    const own = parts[1]?.replace(/^"|"$/g, '').trim() ?? ''
    if (each !== undefined && own) {
      errors.push({ line: i + 1, text: line, reason: `Has its own amount, but everyone gets ${each}` })
      continue
    }
    const amount = each ?? own
    if (parts.length > 2 || (each === undefined && parts.length !== 2) || !recipient || !amount) {
      errors.push({ line: i + 1, text: line, reason: isNft ? 'Expected recipient,tokenId' : 'Expected recipient,amount' })
      continue
    }
    if (/^0x/i.test(recipient) && !/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
      errors.push({ line: i + 1, text: line, reason: 'Invalid address' })
      continue
    }
    if (isNft ? !/^\d+$/.test(amount) : !/^\d*\.?\d+$/.test(amount) || Number(amount) <= 0) {
      errors.push({ line: i + 1, text: line, reason: isNft ? 'Token ID must be a non-negative integer' : 'Invalid amount' })
      continue
    }
    valid.push({ line: i + 1, recipient, amount })
  }
  if (isNft) {
    const seen = new Map<string, number>()
    for (const r of valid) {
      const first = seen.get(r.amount)
      if (first !== undefined) errors.push({ line: r.line, text: `${r.recipient},${r.amount}`, reason: `Token ID ${r.amount} is already sent on line ${first}` })
      else seen.set(r.amount, r.line)
    }
  }
  return { valid, errors }
}

export type BatchAsset = { kind: 'native' } | { kind: 'erc20'; token: string } | { kind: 'erc721'; collection: string }

export type BatchRequest = {
  chain: ChainName
  from?: string | undefined
  /** The recipients, one "recipient,amount" line each. */
  text: string
  asset: BatchAsset
  /** One amount for everyone: the lines are then recipients alone. Not for NFTs. */
  each?: string | undefined
  /** Approve the distributor for every token (maxUint256), not just this batch's total. ERC-20 only. */
  approveMax?: boolean | undefined
  rpcUrl?: string | undefined
  estimateGas?: boolean | undefined
}

export type BatchRecipient = { address: Address; name: string | null; amount: string; raw: string }

export type BatchPlan = Plan & {
  asset: { kind: BatchAsset['kind']; address: Address | null; symbol: string; decimals: number | null }
  recipients: BatchRecipient[]
  /** The sum sent, decimal and raw (for NFTs, how many). */
  total: string
  totalRaw: string
  /** The distributor's fee, in ETH and wei. */
  fee: string
  feeWei: string
}

/** Fails when one amount for everyone isn't an amount, or the batch is NFTs, each of which goes to one person. */
export function checkEach(each: string | undefined, isNft: boolean): void {
  if (each === undefined) return
  if (isNft) throw new AppError('INVALID_INPUT', "Everyone can't get the same NFT: write one \"recipient,tokenId\" per line")
  parseAmount(each, 255, 'It')
}

/** Parses the lines and fails with every bad line listed, or none. */
function checkedRecipients(text: string, isNft: boolean, each: string | undefined): ParsedRecipient[] {
  checkEach(each, isNft)
  const { valid, errors } = parseRecipients(text, isNft, each)
  if (errors.length) {
    const shown = errors.slice(0, 5).map((e) => `line ${e.line}: ${e.reason} (${e.text})`)
    throw new AppError('INVALID_INPUT', `${errors.length} line${errors.length === 1 ? '' : 's'} can't be read: ${shown.join('; ')}${errors.length > 5 ? '; …' : ''}`)
  }
  if (!valid.length) throw new AppError('INVALID_INPUT', `No recipients: write one ${each === undefined ? '"recipient,amount"' : 'recipient'} per line`)
  return valid
}

/** The distributor's fee, after checking it's deployed on the chain. */
async function distributorFee(network: Network): Promise<bigint> {
  report('Checking the BatchDistributor…')
  const code = await rpc(() => network.client.getCode({ address: BATCH_DISTRIBUTOR }))
  if (!code || code === '0x') {
    throw new AppError('UNSUPPORTED_CHAIN', `The BatchDistributor (${BATCH_DISTRIBUTOR}) isn't deployed on ${network.chain}`, { hint: 'Batch sends work where it is: ethereum.' })
  }
  return rpc(() => network.client.readContract({ address: BATCH_DISTRIBUTOR, abi: BatchDistributorAbi, functionName: 'fee' }))
}

/**
 * A batch send's plan: approval first when the distributor needs one, then
 * the batch. Checks balances (and, for NFTs, that the sender owns each one)
 * before anything is signed.
 */
export async function buildBatchSend(request: BatchRequest): Promise<BatchPlan> {
  const { chain, rpcUrl, asset } = request
  const isNft = asset.kind === 'erc721'
  const lines = checkedRecipients(request.text, isNft, request.each?.trim())
  const from = await ownerAddress(request.from, chain, rpcUrl)
  report(`Resolving ${lines.length} recipient${lines.length === 1 ? '' : 's'}…`)
  const resolved = await Promise.all(
    lines.map(async (l) => {
      try {
        return { line: l, target: await resolveAddress(l.recipient, chain, rpcUrl) }
      } catch (error) {
        throw new AppError('INVALID_TARGET', `Line ${l.line}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }),
  )
  const network = await connect(chain, rpcUrl)
  const fee = await distributorFee(network)
  const { symbol: nativeSymbol, decimals: nativeDecimals } = chains[chain].nativeCurrency
  const calls: Call[] = []
  const recipients: BatchRecipient[] = []
  let assetInfo: BatchPlan['asset']
  let total = 0n
  let totalText: string
  let summary: string

  if (asset.kind === 'erc721') {
    const collection: NftCollection = await findNft(chain, asset.collection, rpcUrl)
    const ids = resolved.map((r) => parseTokenId(r.line.amount))
    report(`Checking who owns ${ids.length} ${collection.name}…`)
    for (const [i, id] of ids.entries()) {
      const owner = await ownerOf(network.client, collection.address, id)
      if (!isAddressEqual(owner, from.address)) throw new AppError('NOT_OWNER', `${collection.name} #${id} (line ${resolved[i]?.line.line}) belongs to ${owner}, not ${from.address}`)
    }
    const approved = await rpc(() =>
      network.client.readContract({ address: collection.address, abi: erc721Abi, functionName: 'isApprovedForAll', args: [from.address, BATCH_DISTRIBUTOR] }),
    )
    if (!approved) {
      calls.push({
        to: collection.address,
        value: 0n,
        data: encodeFunctionData({ abi: erc721Abi, functionName: 'setApprovalForAll', args: [BATCH_DISTRIBUTOR, true] }),
        description: `Let the BatchDistributor move your ${collection.name} NFTs (setApprovalForAll)`,
      })
    }
    for (const [i, r] of resolved.entries()) recipients.push({ address: r.target.address, name: r.target.ensName ?? r.target.label, amount: r.line.amount, raw: String(ids[i]) })
    total = BigInt(ids.length)
    totalText = String(ids.length)
    summary = `Send ${ids.length} ${collection.name} NFT${ids.length === 1 ? '' : 's'} to ${new Set(recipients.map((r) => r.address)).size} recipients`
    calls.push({
      to: BATCH_DISTRIBUTOR,
      value: fee,
      data: encodeFunctionData({
        abi: BatchDistributorAbi,
        functionName: 'distributeNft',
        args: [collection.address, { txns: recipients.map((r, i) => ({ recipient: r.address, amount: ids[i] ?? 0n })) }],
      }),
      description: summary,
      ...(approved ? {} : { needs: 0 }),
    })
    assetInfo = { kind: 'erc721', address: collection.address, symbol: collection.symbol, decimals: null }
  } else {
    const token: TokenListToken | null = asset.kind === 'erc20' ? await findToken(chain, asset.token, rpcUrl) : null
    const symbol = token?.symbol ?? nativeSymbol
    const decimals = token?.decimals ?? nativeDecimals
    const amounts = resolved.map((r) => parseAmount(r.line.amount, decimals, symbol))
    total = amounts.reduce((sum, a) => sum + a, 0n)
    totalText = formatUnits(total, decimals)
    for (const [i, r] of resolved.entries()) recipients.push({ address: r.target.address, name: r.target.ensName ?? r.target.label, amount: r.line.amount, raw: String(amounts[i]) })
    const txns = recipients.map((r, i) => ({ recipient: r.address, amount: amounts[i] ?? 0n }))
    summary = `Send ${totalText} ${symbol} to ${recipients.length} recipient${recipients.length === 1 ? '' : 's'}`
    report('Reading balances…')
    const eth = await rpc(() => network.client.getBalance({ address: from.address }))
    if (!token) {
      if (eth < total + fee) {
        throw new AppError('INSUFFICIENT_FUNDS', `${from.address} has ${formatUnits(eth, decimals)} ${symbol}, less than ${totalText} plus the ${formatUnits(fee, decimals)} ${symbol} fee`)
      }
      calls.push({ to: BATCH_DISTRIBUTOR, value: total + fee, data: encodeFunctionData({ abi: BatchDistributorAbi, functionName: 'distributeEther', args: [{ txns }] }), description: summary })
      assetInfo = { kind: 'native', address: null, symbol, decimals }
    } else {
      if (eth < fee) throw new AppError('INSUFFICIENT_FUNDS', `${from.address} has ${formatUnits(eth, nativeDecimals)} ${nativeSymbol}, less than the ${formatUnits(fee, nativeDecimals)} ${nativeSymbol} fee`)
      const [balance, allowance] = await Promise.all([
        rpc(() => network.client.readContract({ address: token.address, abi: erc20Abi, functionName: 'balanceOf', args: [from.address] })),
        rpc(() => network.client.readContract({ address: token.address, abi: erc20Abi, functionName: 'allowance', args: [from.address, BATCH_DISTRIBUTOR] })),
      ])
      if (balance < total) throw new AppError('INSUFFICIENT_FUNDS', `${from.address} has ${formatUnits(balance, decimals)} ${symbol}, less than ${totalText}`)
      const needsApproval = allowance < total
      if (needsApproval) {
        const approval = request.approveMax ? maxUint256 : total
        calls.push({
          to: token.address,
          value: 0n,
          data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [BATCH_DISTRIBUTOR, approval] }),
          description: `Let the BatchDistributor spend ${request.approveMax ? 'any amount of' : totalText} ${symbol} (approve)`,
        })
      }
      calls.push({
        to: BATCH_DISTRIBUTOR,
        value: fee,
        data: encodeFunctionData({ abi: BatchDistributorAbi, functionName: 'distributeToken', args: [token.address, { txns }] }),
        description: summary,
        ...(needsApproval ? { needs: 0 } : {}),
      })
      assetInfo = { kind: 'erc20', address: token.address, symbol, decimals }
    }
  }

  const plan = await preparePlan(network, from.address, summary, calls, { estimateGas: request.estimateGas ?? true })
  return {
    ...plan,
    asset: assetInfo,
    recipients,
    total: totalText,
    totalRaw: total.toString(),
    fee: formatUnits(fee, nativeDecimals),
    feeWei: fee.toString(),
  }
}
