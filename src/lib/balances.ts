import { type Address, erc20Abi, erc721Abi, formatUnits, parseAbi } from 'viem'
import { ownerAddress, resolveAddress } from './account'
import { type ChainName, chains } from './chains'
import { answered, connect, rpc } from './network'
import { getPrices, usdValue } from './prices'
import { report } from './progress'
import { balanceOf } from './spend'
import { findAsset, knownNfts, knownTokens, NATIVE_ADDRESS } from './tokens'

// The web app's Home page: the native balance, ERC-20 balances from the token
// list and the user's tokens, with USD values,
// and NFTs from the known collections. One multicall per kind.

export type Balance = {
  /** Checksummed address the balance belongs to. */
  address: Address
  /** The ENS name `address` was resolved from, if one was given. */
  ensName: string | null
  chain: ChainName
  chainId: number
  symbol: string
  /** Decimal string in the native unit, e.g. "1.5". */
  balance: string
  /** Integer string in wei. Amounts are strings so no precision is lost. */
  wei: string
  /** USD price and value, when there's a price. */
  priceUsd: string | null
  valueUsd: string | null
  /** Why there's no price, when a source was asked and failed. */
  priceProblem: string | null
}

export type BalanceRequest = {
  /** A 0x address, an ENS name or a contact's name. */
  target: string
  chain: ChainName
  /** RPC URL for `chain`. Defaults to the chain's custom RPC, then zxstim-rpc. */
  rpcUrl?: string | undefined
}

export async function getBalance({ target, chain, rpcUrl }: BalanceRequest): Promise<Balance> {
  const { address, ensName } = await resolveAddress(target, chain, rpcUrl)
  const network = await connect(chain, rpcUrl)
  const { nativeCurrency } = chains[chain]
  report(`Reading the ${nativeCurrency.symbol} balance…`)
  const [wei, { prices, problem }] = await Promise.all([rpc(() => network.client.getBalance({ address })), getPrices(chain, [{ address: NATIVE_ADDRESS, decimals: nativeCurrency.decimals }])])
  const price = prices.get(NATIVE_ADDRESS) ?? null
  return {
    address,
    ensName,
    chain,
    chainId: network.chainId,
    symbol: nativeCurrency.symbol,
    balance: formatUnits(wei, nativeCurrency.decimals),
    wei: wei.toString(),
    priceUsd: price,
    valueUsd: price === null ? null : usdValue(wei, nativeCurrency.decimals, price),
    priceProblem: problem,
  }
}

export type TokenBalance = {
  address: Address
  name: string
  symbol: string
  decimals: number
  /** Decimal string, or null when the read failed. */
  balance: string | null
  /** Integer string in the token's smallest unit, or null when the read failed. */
  raw: string | null
  /** USD price and value, when there's a price. */
  priceUsd: string | null
  valueUsd: string | null
  /** On the bundled list. */
  verified: boolean
  /** Added by the user. Shown even at zero. */
  custom: boolean
}

/**
 * ERC-20 balances, as the web app shows them: listed tokens with a balance,
 * and every custom token, even at zero. `all` keeps listed tokens at zero too.
 * One that doesn't answer is kept, with a null balance: it may be held.
 */
export async function getTokenBalances({
  owner,
  chain,
  rpcUrl,
  all = false,
}: {
  owner: Address
  chain: ChainName
  rpcUrl?: string | undefined
  all?: boolean | undefined
}): Promise<{ tokens: TokenBalance[]; priceProblem: string | null }> {
  const { client, chainId } = await connect(chain, rpcUrl)
  const tokens = knownTokens(chainId)
  if (!tokens.length) return { tokens: [], priceProblem: null }
  report(`Reading ${tokens.length} token balances…`)
  const results = await rpc(() =>
    client.multicall({
      contracts: tokens.map((t) => ({ address: t.address, abi: erc20Abi, functionName: 'balanceOf' as const, args: [owner] as const })),
      allowFailure: true,
    }),
  )
  // Only what's held is priced: nobody needs to know the price of the rest.
  const { prices, problem } = await getPrices(
    chain,
    tokens.filter((_t, i) => (results[i]?.result ?? 0n) > 0n),
  )
  const balances = tokens
    .map((t, i): TokenBalance => {
      const r = results[i]
      const raw = r?.status === 'success' ? r.result : null
      const price = prices.get(t.address.toLowerCase()) ?? null
      return {
        address: t.address,
        name: t.name,
        symbol: t.symbol,
        decimals: t.decimals,
        balance: raw === null ? null : formatUnits(raw, t.decimals),
        raw: raw === null ? null : raw.toString(),
        priceUsd: price,
        valueUsd: price === null || raw === null ? null : usdValue(raw, t.decimals, price),
        verified: t.verified,
        custom: t.custom,
      }
    })
    .filter((t) => all || t.custom || t.raw !== '0')
  return { tokens: balances, priceProblem: problem }
}

export type AssetBalance = { address: Address; name: string; symbol: string; decimals: number; balance: string; raw: string }

/** What an address (or the account) holds of some assets, by symbol or address: for the forms that spend them. */
export async function getAssetBalances({ target, chain, assets, rpcUrl }: { target?: string | undefined; chain: ChainName; assets: readonly string[]; rpcUrl?: string | undefined }): Promise<AssetBalance[]> {
  const owner = await ownerAddress(target, chain, rpcUrl)
  const found = await Promise.all(assets.map((query) => findAsset(chain, query, rpcUrl)))
  const network = await connect(chain, rpcUrl)
  report(`Reading ${found.length === 1 ? 'the balance' : `${found.length} balances`}…`)
  const balances = await Promise.all(found.map((asset) => balanceOf(network, owner.address, asset)))
  return found.map(({ chainId: _chainId, ...asset }, i) => {
    const raw = balances[i] ?? 0n
    return { ...asset, balance: formatUnits(raw, asset.decimals), raw: raw.toString() }
  })
}

const enumerableAbi = parseAbi(['function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)'])

/** The most token ids read per collection. */
const MAX_IDS = 100

export type NftHolding = {
  address: Address
  name: string
  symbol: string
  /** How many the owner has, or null when the read failed. */
  count: string | null
  /** Token ids found through ERC-721 Enumerable (at most 100). Empty for other collections. */
  tokenIds: string[]
  /** Whether the collection lists an owner's tokens (ERC-721 Enumerable). */
  enumerable: boolean
  verified: boolean
  custom: boolean
}

/**
 * NFTs owned, from the known collections. Like the web app, token ids come
 * from ERC-721 Enumerable; other collections show only how many are owned.
 * A collection that doesn't answer is kept, with a null count.
 */
export async function getNftHoldings({ owner, chain, rpcUrl }: { owner: Address; chain: ChainName; rpcUrl?: string | undefined }): Promise<NftHolding[]> {
  const { client, chainId } = await connect(chain, rpcUrl)
  const collections = knownNfts(chainId)
  if (!collections.length) return []
  report(`Checking ${collections.length} NFT collections…`)
  const counts = await rpc(() =>
    client.multicall({
      contracts: collections.map((c) => ({ address: c.address, abi: erc721Abi, functionName: 'balanceOf' as const, args: [owner] as const })),
      allowFailure: true,
    }),
  )
  const holdings = collections.map((c, i) => {
    const r = counts[i]
    return { collection: c, count: r?.status === 'success' ? r.result : null }
  })
  const owned = holdings.filter((h) => h.count !== null && h.count > 0n)
  const idCalls = owned.flatMap((h) =>
    Array.from({ length: Math.min(Number(h.count), MAX_IDS) }, (_, index) => ({
      address: h.collection.address,
      abi: enumerableAbi,
      functionName: 'tokenOfOwnerByIndex' as const,
      args: [owner, BigInt(index)] as const,
    })),
  )
  if (idCalls.length) report(`Reading the ids of ${idCalls.length} NFTs…`)
  const ids = idCalls.length ? await rpc(async () => answered(await client.multicall({ contracts: idCalls, allowFailure: true }))) : []

  let offset = 0
  return holdings
    .filter((h) => h.collection.custom || h.count !== 0n)
    .map(({ collection, count }): NftHolding => {
      let tokenIds: string[] = []
      let enumerable = true
      if (count !== null && count > 0n) {
        const mine = ids.slice(offset, offset + Math.min(Number(count), MAX_IDS))
        offset += mine.length
        enumerable = mine.every((r) => r.status === 'success')
        tokenIds = enumerable ? mine.map((r) => String(r.result)) : []
      }
      return {
        address: collection.address,
        name: collection.name,
        symbol: collection.symbol,
        count: count === null ? null : count.toString(),
        tokenIds,
        enumerable,
        verified: collection.verified,
        custom: collection.custom,
      }
    })
}
