import { type Address, encodeFunctionData, erc20Abi, erc721Abi, formatUnits } from 'viem'
import { ownerAddress } from './account'
import { type ApprovalPair, searchApprovals } from './approval-search'
import { BATCH_DISTRIBUTOR } from './batch'
import { type ChainName } from './chains'
import { AppError } from './errors'
import { count, someOf } from './explain'
import { answered, connect, type Network, rpc } from './network'
import { type Call, type Plan, preparePlan } from './plan'
import { plainText } from './plain-text'
import { report } from './progress'
import { ZROUTER } from './swap'
import { checkAddress, knownNfts, knownTokens } from './tokens'
import { UNISWAP } from './uniswap'

// The web app's Revoke page, on-chain only. The web app found every pair an
// owner ever approved with an indexer; that indexer is gone, so ethmetal
// checks the pairs it can name, in a few multicalls: every listed and added
// token's allowance, and every known collection's ApprovalForAll, for each
// known spender (the contracts swaps and batches here ask approval for, and
// Permit2) plus any spender passed in. With a server that allows it, a search
// of the chain's events finds every other pair too (approval-search.ts). And
// any pair can be revoked by naming it: `ethmetal revoke <token> <spender>`.
//
// Revoking one is approve(spender, 0), or setApprovalForAll(operator, false).

/** Uniswap's Permit2: the same address on every chain. */
export const PERMIT2: Address = '0x000000000022D473030F116dDEE9F6B43aC78BA3'

/** The aggregators' own contracts, which swaps through the ETHmetal API ask approval for: the same on every chain. */
const KYBERSWAP_ROUTER: Address = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'
const ZEROX_ALLOWANCE_HOLDER: Address = '0x0000000000001fF3684f28c67538d4D072C22734'

/** The spenders checked on a chain by default. */
export const knownSpenders = (chain: ChainName): { address: Address; name: string }[] => [
  { address: UNISWAP[chain].router, name: 'Uniswap router (swaps)' },
  { address: ZROUTER, name: 'zRouter (zFi swaps)' },
  { address: KYBERSWAP_ROUTER, name: 'KyberSwap router (swaps)' },
  { address: ZEROX_ALLOWANCE_HOLDER, name: '0x AllowanceHolder (swaps)' },
  { address: BATCH_DISTRIBUTOR, name: 'BatchDistributor (batch sends)' },
  { address: PERMIT2, name: 'Permit2 (Uniswap)' },
]

/** Their names, without what each is for: "Uniswap router, zRouter, …". */
export const KNOWN_SPENDER_NAMES = knownSpenders('ethereum')
  .map((s) => s.name.replace(/ \(.*\)$/, ''))
  .join(', ')

/** Calldata per eth_call: about 120 allowances. */
const BATCH_BYTES = 8192

/** Allowances from here up read as unlimited: MAX_UINT256, Permit2's MAX_UINT160, and other sentinels. */
export const UNLIMITED_THRESHOLD = 2n ** 200n

export type ApprovalKind = 'erc20' | 'erc721-all'

export type Approval = {
  kind: ApprovalKind
  token: Address
  tokenName: string
  tokenSymbol: string
  spender: Address
  /** The spender's name, for a known one. */
  spenderName: string | null
  /**
   * ERC-20 only: the allowance, decimal ("unlimited" past the threshold) and
   * raw. Both null for ApprovalForAll, and the decimal one for a token that
   * doesn't say its decimals.
   */
  allowance: string | null
  allowanceRaw: string | null
  /** An allowance so large it reads as "any amount", or an ApprovalForAll. */
  unlimited: boolean
}

/** An approval the token didn't answer about: it may be live. */
export type UnreadApproval = Pick<Approval, 'kind' | 'token' | 'tokenSymbol' | 'spender' | 'spenderName'>

export type ApprovalsResult = {
  owner: Address
  chain: ChainName
  chainId: number
  approvals: Approval[]
  /** The ones that couldn't be checked. */
  unread: UnreadApproval[]
  /** What was checked: how many tokens and collections, against which spenders, and whether the chain's events were searched for the rest. */
  checked: { tokens: number; collections: number; spenders: Address[]; searched: boolean }
}

/** What's said of the approvals that couldn't be checked, or null when all were. */
export function unreadApprovals({ unread }: Pick<ApprovalsResult, 'unread'>): string | null {
  if (!unread.length) return null
  const tokens = [...new Set(unread.map((u) => u.tokenSymbol))]
  return `${count(unread.length, 'approval')} couldn't be checked, so ${unread.length === 1 ? 'it' : 'they'} may be live: ${someOf(tokens)} didn't answer.`
}

type Spender = { address: Address; name: string | null }
type Named = { address: Address; name: string; symbol: string }
type Pairs = { erc20: { token: Named & { decimals: number | null }; spender: Spender }[]; nfts: { collection: Named; spender: Spender }[] }

/** The pairs a search found, besides those already to be checked, with the name of each contract that isn't listed read from it. */
async function foundPairs({ client }: Network, found: readonly ApprovalPair[], spenders: readonly Spender[], checked: Pairs): Promise<Pairs> {
  const known = new Set([...checked.erc20.map((p) => `erc20 ${p.token.address} ${p.spender.address}`), ...checked.nfts.map((p) => `erc721-all ${p.collection.address} ${p.spender.address}`)])
  const fresh = found.filter((p) => !known.has(`${p.kind} ${p.token} ${p.spender}`))
  const named = new Map<Address, Named & { decimals: number | null }>([
    ...checked.erc20.map((p) => [p.token.address, p.token] as const),
    ...checked.nfts.map((p) => [p.collection.address, { ...p.collection, decimals: null }] as const),
  ])
  const contracts = [...new Set(fresh.map((p) => p.token))].filter((address) => !named.has(address))
  if (contracts.length) report(`Reading the names of ${count(contracts.length, 'contract')}…`)
  const readNames = () =>
    client.multicall({
      contracts: contracts.flatMap((address) => [
        { address, abi: erc20Abi, functionName: 'name' as const },
        { address, abi: erc20Abi, functionName: 'symbol' as const },
        { address, abi: erc20Abi, functionName: 'decimals' as const },
      ]),
      allowFailure: true,
      batchSize: BATCH_BYTES,
    })
  const answers = contracts.length ? await rpc(readNames) : []
  const text = (answer: (typeof answers)[number] | undefined, max: number) => (answer?.status === 'success' && typeof answer.result === 'string' ? plainText(answer.result, max) : '')
  for (const [i, address] of contracts.entries()) {
    const symbol = text(answers[i * 3 + 1], 20) || address
    const decimals = answers[i * 3 + 2]
    named.set(address, { address, symbol, name: text(answers[i * 3], 60) || symbol, decimals: decimals?.status === 'success' && typeof decimals.result === 'number' ? decimals.result : null })
  }
  const spenderOf = (address: Address) => spenders.find((s) => s.address === address) ?? { address, name: null }
  const pairs = fresh.flatMap((p) => {
    const token = named.get(p.token)
    return token ? [{ kind: p.kind, token, spender: spenderOf(p.spender) }] : []
  })
  return {
    erc20: pairs.filter((p) => p.kind === 'erc20'),
    nfts: pairs.flatMap((p) => (p.kind === 'erc721-all' ? [{ collection: p.token, spender: p.spender }] : [])),
  }
}

/** The spenders to check: the known ones, then any others given (deduplicated). */
function spendersToCheck(chain: ChainName, extra: string[]): Spender[] {
  const list: Spender[] = knownSpenders(chain)
  for (const input of extra) {
    const address = checkAddress(input)
    if (!list.some((s) => s.address === address)) list.push({ address, name: null })
  }
  return list
}

/**
 * The owner's live approvals among the pairs ethmetal can name (see the top
 * of this file), unlimited ones first.
 */
export async function getApprovals({
  target,
  chain,
  spenders = [],
  search = false,
  rpcUrl,
}: {
  target?: string | undefined
  chain: ChainName
  /** More spenders to check, besides the known ones. */
  spenders?: string[] | undefined
  /** Also look through the chain's events for every approval ever given. Needs a server that allows it. */
  search?: boolean | undefined
  rpcUrl?: string | undefined
}): Promise<ApprovalsResult> {
  const owner = await ownerAddress(target, chain, rpcUrl)
  const checkedSpenders = spendersToCheck(chain, spenders)
  const network = await connect(chain, rpcUrl)
  const tokens = knownTokens(network.chainId)
  const collections = knownNfts(network.chainId)
  const named: Pairs = {
    erc20: tokens.flatMap((token) => checkedSpenders.map((spender) => ({ token, spender }))),
    nfts: collections.flatMap((collection) => checkedSpenders.map((spender) => ({ collection, spender }))),
  }
  const others = search ? await foundPairs(network, await searchApprovals(network, owner.address), checkedSpenders, named) : { erc20: [], nfts: [] }
  const erc20Pairs = [...named.erc20, ...others.erc20]
  const nftPairs = [...named.nfts, ...others.nfts]
  report(`Checking ${erc20Pairs.length + nftPairs.length} approvals…`)
  const [allowances, flags] = await Promise.all([
    erc20Pairs.length
      ? rpc(() =>
          network.client.multicall({
            contracts: erc20Pairs.map((p) => ({ address: p.token.address, abi: erc20Abi, functionName: 'allowance' as const, args: [owner.address, p.spender.address] as const })),
            allowFailure: true,
            batchSize: BATCH_BYTES,
          }),
        )
      : [],
    nftPairs.length
      ? rpc(() =>
          network.client.multicall({
            contracts: nftPairs.map((p) => ({ address: p.collection.address, abi: erc721Abi, functionName: 'isApprovedForAll' as const, args: [owner.address, p.spender.address] as const })),
            allowFailure: true,
            batchSize: BATCH_BYTES,
          }),
        )
      : [],
  ])
  const approvals: Approval[] = [
    ...erc20Pairs.flatMap((p, i): Approval[] => {
      const r = allowances[i]
      if (r?.status !== 'success' || r.result === 0n) return []
      const unlimited = r.result >= UNLIMITED_THRESHOLD
      return [
        {
          kind: 'erc20',
          token: p.token.address,
          tokenName: p.token.name,
          tokenSymbol: p.token.symbol,
          spender: p.spender.address,
          spenderName: p.spender.name,
          allowance: unlimited ? 'unlimited' : p.token.decimals === null ? null : formatUnits(r.result, p.token.decimals),
          allowanceRaw: r.result.toString(),
          unlimited,
        },
      ]
    }),
    ...nftPairs.flatMap((p, i): Approval[] => {
      const r = flags[i]
      if (r?.status !== 'success' || !r.result) return []
      return [
        {
          kind: 'erc721-all',
          token: p.collection.address,
          tokenName: p.collection.name,
          tokenSymbol: p.collection.symbol,
          spender: p.spender.address,
          spenderName: p.spender.name,
          allowance: null,
          allowanceRaw: null,
          unlimited: true,
        },
      ]
    }),
  ].toSorted((a, b) => Number(b.unlimited) - Number(a.unlimited) || a.tokenSymbol.localeCompare(b.tokenSymbol))
  const unread: UnreadApproval[] = [
    ...erc20Pairs.flatMap((p, i) => (allowances[i]?.status === 'success' ? [] : [{ kind: 'erc20' as const, token: p.token.address, tokenSymbol: p.token.symbol, spender: p.spender.address, spenderName: p.spender.name }])),
    ...nftPairs.flatMap((p, i) => (flags[i]?.status === 'success' ? [] : [{ kind: 'erc721-all' as const, token: p.collection.address, tokenSymbol: p.collection.symbol, spender: p.spender.address, spenderName: p.spender.name }])),
  ]
  return {
    owner: owner.address,
    chain,
    chainId: network.chainId,
    approvals,
    unread,
    checked: { tokens: tokens.length, collections: collections.length, spenders: checkedSpenders.map((s) => s.address), searched: search },
  }
}

export type RevokeTarget = { token: string; spender: string; kind?: ApprovalKind | undefined }

export type RevokeRequest = {
  chain: ChainName
  from?: string | undefined
  /** The approvals to revoke. */
  targets: RevokeTarget[]
  rpcUrl?: string | undefined
  estimateGas?: boolean | undefined
}

/** The revoke call for one approval: approve(spender, 0) or setApprovalForAll(operator, false). */
function revokeCall(kind: ApprovalKind, token: Address, spender: Address, label: string): Call {
  return kind === 'erc20'
    ? { to: token, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, 0n] }), description: `Revoke ${spender}'s allowance for ${label} (approve 0)` }
    : { to: token, value: 0n, data: encodeFunctionData({ abi: erc721Abi, functionName: 'setApprovalForAll', args: [spender, false] }), description: `Revoke ${spender}'s approval for all ${label} (setApprovalForAll false)` }
}

/**
 * A plan that revokes approvals, one transaction each. Each is checked on
 * the chain first: an approval that isn't live is an error, not a wasted fee.
 * Without a kind, it's an ERC-20 allowance or an ApprovalForAll, whichever
 * is live.
 */
export async function buildRevoke(request: RevokeRequest): Promise<Plan> {
  const { chain, rpcUrl } = request
  if (!request.targets.length) throw new AppError('INVALID_INPUT', 'Nothing to revoke')
  const from = await ownerAddress(request.from, chain, rpcUrl)
  const network = await connect(chain, rpcUrl)
  const targets = request.targets.map((t) => ({ token: checkAddress(t.token), spender: checkAddress(t.spender), kind: t.kind }))
  report(`Checking ${targets.length === 1 ? 'the approval' : `${targets.length} approvals`}…`)
  const checks = await rpc(async () =>
    answered(
      await network.client.multicall({
        contracts: targets.flatMap((t) => [
          { address: t.token, abi: erc20Abi, functionName: 'allowance' as const, args: [from.address, t.spender] as const },
          { address: t.token, abi: erc721Abi, functionName: 'isApprovedForAll' as const, args: [from.address, t.spender] as const },
          { address: t.token, abi: erc20Abi, functionName: 'symbol' as const },
        ]),
        allowFailure: true,
      }),
    ),
  )
  const calls = targets.map((t, i) => {
    const [allowance, all, symbol] = [checks[i * 3], checks[i * 3 + 1], checks[i * 3 + 2]]
    const hasAllowance = allowance?.status === 'success' && typeof allowance.result === 'bigint' && allowance.result > 0n
    const hasAll = all?.status === 'success' && all.result === true
    const kind: ApprovalKind | null = t.kind ?? (hasAllowance ? 'erc20' : hasAll ? 'erc721-all' : null)
    // A token answers for its allowance and a collection for its ApprovalForAll. Neither answering says nothing about what's live.
    if (allowance?.status !== 'success' && all?.status !== 'success') {
      throw new AppError('NOT_FOUND', `${t.token} didn't answer as a token or an NFT collection on ${chain}, so its approval couldn't be checked`, { hint: 'Check the address and the chain.' })
    }
    if (!kind || (kind === 'erc20' && !hasAllowance) || (kind === 'erc721-all' && !hasAll)) {
      const what = kind === 'erc721-all' ? 'ApprovalForAll' : kind === 'erc20' ? 'allowance' : 'approval'
      throw new AppError('NOT_FOUND', `${t.spender} has no live ${what} on ${t.token} from ${from.address}`)
    }
    const label = symbol?.status === 'success' && typeof symbol.result === 'string' ? plainText(symbol.result, 20) || t.token : t.token
    return revokeCall(kind, t.token, t.spender, label)
  })
  const [only] = calls
  const summary = calls.length === 1 && only ? only.description : `Revoke ${calls.length} approvals`
  return preparePlan(network, from.address, summary, calls, { estimateGas: request.estimateGas ?? true })
}

/** A plan that revokes every live approval found, or only the unlimited ones. */
export async function buildRevokeAll(
  request: Omit<RevokeRequest, 'targets'> & { unlimitedOnly?: boolean | undefined; spenders?: string[] | undefined; search?: boolean | undefined },
): Promise<Plan> {
  const result = await getApprovals({ target: request.from, chain: request.chain, spenders: request.spenders, search: request.search, rpcUrl: request.rpcUrl })
  const unread = unreadApprovals(result)
  const chosen = result.approvals.filter((a) => !request.unlimitedOnly || a.unlimited)
  if (!chosen.length) throw new AppError('NOT_FOUND', request.unlimitedOnly ? 'No unlimited approvals to revoke' : 'No live approvals to revoke', unread ? { hint: unread } : {})
  const plan = await buildRevoke({ ...request, targets: chosen.map((a) => ({ token: a.token, spender: a.spender, kind: a.kind })) })
  return unread ? { ...plan, summary: `${plan.summary}. ${unread}` } : plan
}
