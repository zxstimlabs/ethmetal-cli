import type { Address } from 'viem'
import { currentAccount, resolveAddress } from './account'
import { type Asset, ether, isEther, portfolioTokens } from './assets'
import { type ChainBalances, readChain } from './chain-balances'
import { type ChainName, chainNames, chainTitles } from './chains'
import { AppError } from './errors'
import { getLatestPrice } from './eth-price'
import { andList, count, someOf } from './explain'
import { perUnit, type Price, valueOf } from './money'
import { openNetwork, rpc } from './network'
import { report } from './progress'
import { loadSettings } from './settings'
import { getTokenPrices } from './token-prices'
import { findWallet, loadWallets, type Wallet } from './wallets'

// Everything the wallets hold, added up in dollars. A number that's missing is
// never taken for zero: what couldn't be read, or has no price, is a gap, left
// out of the total and named with its reason, and a total with gaps says it's
// incomplete. Amounts and values are exact (money.ts).

/** What's known of an asset's price. */
export type PriceState =
  | { kind: 'quote'; price: Price; source: 'uniswap' | 'defillama'; /** Unix seconds. */ asOf: number }
  /** Nobody asked has a price for it, or none good enough. */
  | { kind: 'none' }
  /** Token prices are turned off. */
  | { kind: 'off' }
  | { kind: 'failed'; message: string }

/** Whose holdings: a saved wallet, or an address given for once. */
export type Owner = Pick<Wallet, 'label' | 'address'>

/** One owner's amount of one asset. `value` is in 10⁻¹⁸ dollars, or null without a price. */
export type Position = { owner: Owner; asset: Asset; amount: bigint; price: PriceState; value: bigint | null }

/** Something the total leaves out, or isn't sure of. */
export type Gap =
  | { kind: 'chain'; chain: ChainName; owner: Owner; message: string }
  /** These tokens didn't answer, so they may or may not be held. */
  | { kind: 'unreadable'; chain: ChainName; owner: Owner; assets: Asset[] }
  /** Held, with no price to value it. */
  | { kind: 'unpriced'; asset: Asset; price: PriceState }

/** The same asset added up over owners and chains. */
export type AssetLine = {
  symbol: string
  name: string
  /** The most valuable first. */
  positions: Position[]
  amount: bigint
  decimals: number
  /** Null when any of it has no price. */
  value: bigint | null
  price: PriceState
  chains: ChainName[]
  listed: boolean
}

/** A part of the total. `value` is null when it's unknown, and `complete` is false when something is missing from it. */
export type Part = { value: bigint | null; complete: boolean }

export type Portfolio = Part & {
  owners: (Part & { owner: Owner })[]
  chains: (Part & { chain: ChainName })[]
  assets: AssetLine[]
  gaps: Gap[]
  /** When the oldest of the balances was read, in Unix seconds. Null when none was. */
  asOf: number | null
}

export type Readings = ReadonlyMap<ChainName, ReadonlyMap<Address, ChainBalances | AppError>>

/** What was read, before adding it up: summarize() makes a portfolio of it, for all its owners or some. */
export type PortfolioData = { owners: readonly Owner[]; chains: readonly ChainName[]; readings: Readings; prices: ReadonlyMap<string, PriceState> }

/** The most valuable first, then what has no value, by symbol. */
function byValue(a: { value: bigint | null; symbol: string }, b: { value: bigint | null; symbol: string }): number {
  if (a.value !== null && b.value !== null && a.value !== b.value) return a.value > b.value ? -1 : 1
  if ((a.value === null) !== (b.value === null)) return a.value === null ? 1 : -1
  return a.symbol.toLowerCase().localeCompare(b.symbol.toLowerCase())
}

const positionsByValue = (positions: readonly Position[]) =>
  positions
    .map((p) => ({ p, value: p.value, symbol: p.asset.symbol }))
    .toSorted(byValue)
    .map(({ p }) => p)

/**
 * Whether prices within a group agree, give or take 5%. A bridged token that
 * lost its peg isn't the same asset any more, whatever the list says.
 */
function agree(positions: readonly Position[]): boolean {
  const prices = positions.flatMap((p) => (p.price.kind === 'quote' ? [perUnit(p.price.price)] : [])).toSorted((a, b) => (a < b ? -1 : 1))
  const [low] = prices
  const high = prices.at(-1)
  return low === undefined || high === undefined || high * 100n <= low * 105n
}

const groupBy = (positions: readonly Position[], key: (asset: Asset) => string): Position[][] => [...Map.groupBy(positions, (p) => key(p.asset)).values()]

function lineOf(all: readonly Position[]): AssetLine[] {
  const positions = positionsByValue(all)
  // Named after its first home: Ethereum's token before a bridged one's.
  const first = positions.toSorted((a, b) => chainNames.indexOf(a.asset.chain) - chainNames.indexOf(b.asset.chain))[0]
  if (!first) return []
  // The same token can have other decimals on another chain, so add up in the finest unit.
  const decimals = Math.max(...positions.map((p) => p.asset.decimals))
  const values = positions.flatMap((p) => (p.value === null ? [] : [p.value]))
  return [
    {
      symbol: first.asset.symbol,
      name: first.asset.name,
      positions,
      amount: positions.reduce((sum, p) => sum + p.amount * 10n ** BigInt(decimals - p.asset.decimals), 0n),
      decimals,
      value: values.length === positions.length ? values.reduce((a, b) => a + b, 0n) : null,
      price: positions.find((p) => p.value === null)?.price ?? first.price,
      chains: chainNames.filter((chain) => positions.some((p) => p.asset.chain === chain)),
      listed: positions.every((p) => p.asset.listed),
    },
  ]
}

/** Adds up what was read. It works everything out from scratch, so it can't drift from it. */
export function summarize({ owners, chains, readings, prices }: PortfolioData): Portfolio {
  const positions: Position[] = []
  const gaps: Gap[] = []
  let asOf: number | null = null
  for (const owner of owners) {
    for (const chain of chains) {
      const read = readings.get(chain)?.get(owner.address)
      if (!read || read instanceof AppError) {
        gaps.push({ kind: 'chain', chain, owner, message: read?.message ?? 'It was not asked' })
        continue
      }
      asOf = asOf === null ? read.asOf : Math.min(asOf, read.asOf)
      if (read.unreadable.length) gaps.push({ kind: 'unreadable', chain, owner, assets: read.unreadable })
      for (const { asset, amount } of read.holdings) {
        if (amount === 0n) continue
        const price = prices.get(asset.id) ?? { kind: 'none' }
        positions.push({ owner, asset, amount, price, value: price.kind === 'quote' ? valueOf(amount, asset.decimals, price.price) : null })
      }
    }
  }
  const unpriced = new Map(positions.flatMap((p) => (p.value === null ? [[p.asset.id, p] as const] : [])))
  for (const { asset, price } of unpriced.values()) gaps.push({ kind: 'unpriced', asset, price })

  /** Some of the positions added up: unknown, not zero, when there's something but none of it has a value. */
  const part = (own: readonly Position[], missing: readonly Gap[]): Part => {
    const values = own.flatMap((p) => (p.value === null ? [] : [p.value]))
    const unread = missing.some((g) => g.kind === 'chain')
    return { value: values.length === 0 && (unread || own.length > 0) ? null : values.reduce((a, b) => a + b, 0n), complete: missing.length === 0 && values.length === own.length }
  }
  const elsewhere = (g: Gap) => g.kind === 'unpriced'
  return {
    ...part(positions, gaps),
    owners: owners.map((owner) => ({
      owner,
      ...part(
        positions.filter((p) => p.owner === owner),
        gaps.filter((g) => !elsewhere(g) && 'owner' in g && g.owner === owner),
      ),
    })),
    chains: chains.map((chain) => ({
      chain,
      ...part(
        positions.filter((p) => p.asset.chain === chain),
        gaps.filter((g) => !elsewhere(g) && 'chain' in g && g.chain === chain),
      ),
    })),
    assets: groupBy(positions, (a) => a.group)
      .flatMap((group) => (agree(group) ? [group] : groupBy(group, (a) => a.id)))
      .flatMap(lineOf)
      .toSorted(byValue),
    gaps,
    asOf,
  }
}

const messageOf = (error: unknown): string => {
  if (error instanceof AppError) return error.message
  throw error
}

/** Ether's price now, from Uniswap's pools on Ethereum. */
async function etherPrice(): Promise<PriceState> {
  try {
    const point = await rpc(() => getLatestPrice(openNetwork('ethereum').client))
    return { kind: 'quote', price: { digits: point.price, scale: 18 }, source: 'uniswap', asOf: Number(point.timestamp) }
  } catch (error) {
    return { kind: 'failed', message: messageOf(error) }
  }
}

/** Every held asset's price, or why it has none. */
async function pricesOf(assets: readonly Asset[], ethers: Promise<PriceState>): Promise<Map<string, PriceState>> {
  const tokens = assets.filter((a) => !isEther(a))
  const states = new Map<string, PriceState>()
  if (tokens.length) {
    if (loadSettings().tokenPrices === false) for (const t of tokens) states.set(t.id, { kind: 'off' })
    else {
      report(`Getting the prices of ${count(tokens.length, 'token')}…`)
      try {
        const quotes = await getTokenPrices(tokens)
        for (const t of tokens) {
          const quote = quotes.get(t.id)
          states.set(t.id, quote ? { kind: 'quote', price: quote.price, source: 'defillama', asOf: quote.asOf } : { kind: 'none' })
        }
      } catch (error) {
        const failed: PriceState = { kind: 'failed', message: messageOf(error) }
        for (const t of tokens) states.set(t.id, failed)
      }
    }
  }
  const price = await ethers
  for (const a of assets) if (isEther(a)) states.set(a.id, price)
  return states
}

/** The known assets a query names, by symbol or contract, and the same ones on other chains. */
function matchAssets(query: string, known: readonly Asset[]): Asset[] {
  const q = query.trim().toLowerCase()
  const groups = new Set(known.filter((a) => a.symbol.toLowerCase() === q || a.address?.toLowerCase() === q).map((a) => a.group))
  if (!groups.size) {
    throw new AppError('NOT_FOUND', `"${query.trim()}" isn't ether or a token the portfolio knows`, { hint: 'Add it by its contract address: `ethmetal token add <address> --chain <chain>`.' })
  }
  return known.filter((a) => groups.has(a.group))
}

export type PortfolioRequest = {
  owners: readonly Owner[]
  /** Every chain when left out. */
  chains?: readonly ChainName[] | undefined
  /** Only this asset, by symbol or contract address. */
  asset?: string | undefined
}

/** Reads what the owners hold, and its prices. What can't be read becomes a gap, so this fails only when asked for something unknown. */
export async function readPortfolio({ owners, chains = chainNames, asset }: PortfolioRequest): Promise<PortfolioData> {
  const known = chains.flatMap((chain) => [ether(chain), ...portfolioTokens(chain)])
  const wanted = asset === undefined ? known : matchAssets(asset, known)
  const wantedIds = new Set(wanted.map((a) => a.id))
  report(`Reading ${count(owners.length, 'wallet')} on ${andList(chains.map((c) => chainTitles[c]))}…`)
  // Asked for along with the balances: nearly every wallet holds some.
  const ethers = wanted.some(isEther) ? etherPrice() : Promise.resolve<PriceState>({ kind: 'none' })
  const read = await Promise.all(
    chains.map(async (chain) => {
      const results = await readChain(chain, owners.map((o) => o.address), wanted.filter((a) => a.chain === chain && a.address !== null))
      return [chain, results] as const
    }),
  )
  // Ether comes with every read, asked for or not.
  const readings: Readings = new Map(
    read.map(([chain, results]) => [
      chain,
      new Map([...results].map(([owner, r]) => [owner, r instanceof AppError ? r : { ...r, holdings: r.holdings.filter((h) => wantedIds.has(h.asset.id)) }])),
    ]),
  )
  const held = new Map<string, Asset>()
  for (const results of readings.values()) {
    for (const r of results.values()) if (!(r instanceof AppError)) for (const h of r.holdings) if (h.amount > 0n) held.set(h.asset.id, h.asset)
  }
  return { owners, chains, readings, prices: await pricesOf([...held.values()], ethers) }
}

/** Reads what the owners hold, and adds it up. */
export const loadPortfolio = async (request: PortfolioRequest): Promise<Portfolio> => summarize(await readPortfolio(request))

/** Whose holdings to show: one wallet (or any address or name), or every wallet when none is given. */
export async function portfolioOwners(query?: string): Promise<Owner[]> {
  if (query?.trim()) {
    try {
      return [findWallet(query)]
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'NOT_FOUND') throw error
    }
    const { address, ensName, label } = await resolveAddress(query)
    // An ENS name or a contact may lead to a wallet that's saved.
    return [loadWallets().find((w) => w.address === address) ?? { label: ensName ?? label ?? address, address }]
  }
  const wallets = loadWallets()
  if (wallets.length) return wallets
  throw new AppError('NO_WALLETS', 'You follow no wallets yet', { hint: `Add one: \`ethmetal wallets add ${currentAccount()?.address ?? '<address or ENS name>'}\`. ethmetal only looks: it never asks for a key.` })
}

// ── What's missing, in words ────────────────────────────────────────────────

export type Notice = { title: string; detail: string }

/** Items under the same key, in the order the keys first came. */
function merge<T, V>(items: readonly T[], key: (item: T) => string, value: (item: T) => V): { first: T; values: V[] }[] {
  return [...Map.groupBy(items, key).values()].flatMap((group) => {
    const [first] = group
    return first === undefined ? [] : [{ first, values: [...new Set(group.map(value))] }]
  })
}

const holds = (owners: readonly string[]) => `${someOf(owners)} ${owners.length === 1 ? 'holds' : 'hold'}`

/** The gaps as text. Those with the same cause are told once: being offline breaks every chain alike. */
export function notices({ gaps }: Pick<Portfolio, 'gaps'>): Notice[] {
  const perChain = merge(gaps.filter((g) => g.kind === 'chain'), (g) => `${g.chain}\n${g.message}`, (g) => g.owner.label)
  const chains = merge(perChain, (c) => `${c.first.message}\n${c.values.join('\n')}`, (c) => chainTitles[c.first.chain]).map(
    ({ first, values }): Notice => ({ title: `${someOf(values)} couldn't be read`, detail: `What ${holds(first.values)} there isn't in the total. ${first.first.message}.` }),
  )
  const prices = merge(gaps.filter((g) => g.kind === 'unpriced'), (g) => (g.price.kind === 'failed' ? `failed\n${g.price.message}` : g.price.kind), (g) => g.asset.symbol).map(({ first, values }): Notice => {
    const one = values.length === 1
    if (first.price.kind === 'off') return { title: 'Token prices are off', detail: `${someOf(values)} ${one ? "isn't" : "aren't"} in the total.` }
    const left = `${one ? "It isn't" : "They aren't"} in the total.`
    return first.price.kind === 'failed'
      ? { title: `Couldn't load the price of ${someOf(values)}`, detail: `${left} ${first.price.message}.` }
      : { title: `No reliable price for ${someOf(values)}`, detail: left }
  })
  const tokens = merge(gaps.filter((g) => g.kind === 'unreadable'), (g) => g.assets.map((a) => a.id).join('\n'), (g) => g.owner.label).map(
    ({ first, values }): Notice => ({ title: `${someOf(first.assets.map((a) => a.symbol))} on ${chainTitles[first.chain]} didn't answer`, detail: `If ${holds(values)} any, it's missing here.` }),
  )
  return [...chains, ...prices, ...tokens]
}
