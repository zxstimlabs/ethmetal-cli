import { chainTitles } from './chains'
import { columns, count, when } from './explain'
import { dollars, priceText, shareText, shortAmount, USD_DECIMALS } from './money'
import { type AssetLine, notices, type Part, type Portfolio } from './portfolio'

// The portfolio as text, for the CLI and the menus, and its numbers as words,
// for the app too. What's missing comes right after the total, so nobody reads
// the total without it.

/** A value, or "unknown": a missing number is never shown as zero. */
export const worth = (value: bigint | null): string => (value === null ? 'unknown' : dollars(value))

/** A part's share of the total: nothing when either is unknown. */
export const shareIn = (value: bigint | null, total: bigint | null): string => (value === null || total === null ? '' : shareText(value, total))

const ONE_DOLLAR = 10n ** BigInt(USD_DECIMALS)

/** The assets to list, and those worth under a dollar, folded away unless `all`. They're always counted. */
export function foldSmall(assets: readonly AssetLine[], all: boolean): { shown: AssetLine[]; folded: AssetLine[]; note: string | null } {
  const small = assets.filter((a) => a.value !== null && a.value < ONE_DOLLAR)
  if (all || small.length <= 2 || small.length === assets.length) return { shown: [...assets], folded: [], note: null }
  const together = dollars(small.reduce((sum, a) => sum + (a.value ?? 0n), 0n))
  return { shown: assets.filter((a) => !small.includes(a)), folded: small, note: `and ${small.length} more under $1 each, worth ${together} together` }
}

/** What's said of an asset's value. */
export const valueText = (value: bigint | null): string => (value === null ? 'no value' : dollars(value))

type Shape = {
  /** The asset asked for, when it was only one. */
  asset?: string | undefined
  /** Lists assets worth under $1 too. */
  all?: boolean
  /** Leaves out the chains of each asset, for a narrow place. */
  narrow?: boolean
  /** How to see the folded assets, said after them. */
  foldHint?: string
}

function assetLines(p: Portfolio, { all = false, narrow = false, foldHint = '' }: Shape): string {
  const { shown, note } = foldSmall(p.assets, all)
  const row = (a: AssetLine) => [
    a.symbol,
    shortAmount(a.amount, a.decimals),
    a.price.kind === 'quote' ? priceText(a.price.price) : '',
    valueText(a.value),
    shareIn(a.value, p.value),
    ...(narrow ? [] : [a.chains.map((c) => chainTitles[c]).join(', ')]),
  ]
  const table = columns([['Asset', 'Amount', 'Price', 'Value', 'Share', ...(narrow ? [] : ['On'])], ...shown.map(row)], { right: [1, 2, 3, 4] })
  return note ? `${table}\n  ${note}${foldHint}` : table
}

function partLines(title: string, total: bigint | null, parts: readonly (Part & { name: string })[]): string {
  return `${title}\n${columns(parts.map((part) => [part.name, worth(part.value), shareIn(part.value, total), part.complete ? '' : 'incomplete']), { right: [1, 2] })}`
}

/** "Total of 2 wallets: $8,001,239.43 (incomplete), as of 31 Dec 2026, 23:44". */
export function headline(p: Portfolio, asset?: string): string {
  const [only] = p.owners
  const whose = p.owners.length === 1 && only ? only.owner.label : count(p.owners.length, 'wallet')
  const what = asset === undefined ? `Total of ${whose}` : `${p.assets[0]?.symbol ?? asset.toUpperCase()} in ${whose}`
  return `${what}: ${worth(p.value)}${p.complete ? '' : ' (incomplete)'}${p.asOf === null ? '' : `, as of ${when(p.asOf)}`}`
}

/** The whole portfolio: the total, what's missing from it, the assets, then where they are. */
export function portfolioText(p: Portfolio, shape: Shape = {}): string {
  const { asset } = shape
  const [only] = p.owners
  const address = p.owners.length === 1 && only && only.owner.label !== only.owner.address ? `\n${only.owner.address}` : ''
  const blocks = [headline(p, asset) + address]
  const told = notices(p)
  if (told.length) blocks.push(told.map((n) => `! ${n.title}. ${n.detail}`).join('\n'))
  if (p.assets.length) blocks.push(assetLines(p, shape))
  else if (p.complete) blocks.push(asset === undefined ? 'Nothing here yet: no ether, and none of the known tokens.' : 'None held.')
  if (asset !== undefined && p.assets.length) {
    const rows = p.assets.flatMap((a) => a.positions.map((h) => [h.owner.label, chainTitles[h.asset.chain], `${shortAmount(h.amount, h.asset.decimals)} ${h.asset.symbol}`, valueText(h.value)]))
    blocks.push(`Where it is\n${columns(rows, { right: [2, 3] })}`)
  }
  if (p.owners.length > 1) blocks.push(partLines('By wallet', p.value, p.owners.map((o) => ({ ...o, name: o.owner.label }))))
  if (p.chains.length > 1) blocks.push(partLines('By chain', p.value, p.chains.map((c) => ({ ...c, name: chainTitles[c.chain] }))))
  return blocks.join('\n\n')
}
