import { type Cli, z } from 'incur'
import { chainNames } from '../lib/chains'
import { exact, percent, USD_DECIMALS } from '../lib/money'
import { type Gap, loadPortfolio, type Part, type Portfolio, portfolioOwners, type PriceState } from '../lib/portfolio'
import { portfolioText } from '../lib/portfolio-text'
import { loadWallets } from '../lib/wallets'
import { explained, type Next, said } from './explain'
import { readOnly } from './shared'

const usd = (value: bigint | null) => (value === null ? null : exact(value, USD_DECIMALS))
const valueUsd = z.string().nullable().describe('In US dollars. Null when unknown: a missing number is never zero')
const share = z.string().nullable().describe('Percent of the total')
const complete = z.boolean().describe('False when something is missing from it: see `missing`')

const portfolioSchema = z.object({
  totalUsd: valueUsd,
  complete,
  asOf: z.string().nullable().describe('When the oldest of the balances was read (ISO 8601)'),
  wallets: z.array(z.object({ label: z.string(), address: z.string(), valueUsd, share, complete })),
  chains: z.array(z.object({ chain: z.enum(chainNames), valueUsd, share, complete })),
  assets: z
    .array(
      z.object({
        symbol: z.string(),
        name: z.string(),
        amount: z.string().describe('Added up over wallets and chains'),
        priceUsd: z.string().nullable(),
        priceSource: z.enum(['uniswap', 'defillama']).nullable(),
        valueUsd,
        share,
        listed: z.boolean().describe('False for a token you added yourself'),
        holdings: z.array(z.object({ wallet: z.string(), address: z.string(), chain: z.enum(chainNames), contract: z.string().nullable().describe('Null for ether'), amount: z.string(), raw: z.string(), valueUsd })),
      }),
    )
    .describe('The most valuable first, then those without a value'),
  missing: z
    .array(
      z.object({
        kind: z.enum(['chain-unread', 'token-unread', 'no-price', 'prices-off', 'price-failed']),
        chain: z.enum(chainNames),
        wallet: z.string().nullable(),
        assets: z.array(z.string()).describe('Token symbols, when it is about tokens'),
        reason: z.string().nullable(),
      }),
    )
    .describe('What the total leaves out, and why'),
})

const priceOf = (price: PriceState) => (price.kind === 'quote' ? { priceUsd: exact(price.price.digits, price.price.scale), priceSource: price.source } : { priceUsd: null, priceSource: null })

function missing(gap: Gap): z.infer<typeof portfolioSchema>['missing'][number] {
  if (gap.kind === 'chain') return { kind: 'chain-unread', chain: gap.chain, wallet: gap.owner.label, assets: [], reason: gap.message }
  if (gap.kind === 'unreadable') return { kind: 'token-unread', chain: gap.chain, wallet: gap.owner.label, assets: gap.assets.map((a) => a.symbol), reason: null }
  const kind = gap.price.kind === 'off' ? 'prices-off' : gap.price.kind === 'failed' ? 'price-failed' : 'no-price'
  return { kind, chain: gap.asset.chain, wallet: null, assets: [gap.asset.symbol], reason: gap.price.kind === 'failed' ? gap.price.message : null }
}

function fields(p: Portfolio): z.infer<typeof portfolioSchema> {
  const shareOf = (value: bigint | null) => (value === null || p.value === null ? null : percent(value, p.value))
  const part = (own: Part) => ({ valueUsd: usd(own.value), share: shareOf(own.value), complete: own.complete })
  return {
    totalUsd: usd(p.value),
    complete: p.complete,
    asOf: p.asOf === null ? null : new Date(p.asOf * 1000).toISOString(),
    wallets: p.owners.map((o) => ({ label: o.owner.label, address: o.owner.address, ...part(o) })),
    chains: p.chains.map((c) => ({ chain: c.chain, ...part(c) })),
    assets: p.assets.map((a) => ({
      symbol: a.symbol,
      name: a.name,
      amount: exact(a.amount, a.decimals),
      ...priceOf(a.price),
      valueUsd: usd(a.value),
      share: shareOf(a.value),
      listed: a.listed,
      holdings: a.positions.map((h) => ({ wallet: h.owner.label, address: h.owner.address, chain: h.asset.chain, contract: h.asset.address, amount: exact(h.amount, h.asset.decimals), raw: h.amount.toString(), valueUsd: usd(h.value) })),
    })),
    missing: p.gaps.map(missing),
  }
}

export function registerPortfolioCommands(cli: Cli.Cli) {
  cli.command('portfolio', {
    description:
      'What your wallets hold, added up in US dollars: ether and known tokens on Ethereum, Arbitrum and Base, with shares by wallet and by chain. Whatever could not be read or priced is named and left out of the total. A token it does not know is added with `ethmetal token add`',
    args: z.object({ wallet: z.string().optional().describe('Only this wallet: its label, or any address or ENS name (default: all your wallets)') }),
    options: z.object({
      asset: z.string().optional().describe('Only this asset, across wallets and chains: a symbol or a contract address'),
      chain: z.enum(chainNames).optional().describe('Only this chain (default: all of them)'),
      all: z.boolean().optional().describe('List assets worth under $1 too, at a terminal. They are always counted, and always in the fields'),
    }),
    alias: { asset: 'a', chain: 'c' },
    mcp: readOnly,
    output: portfolioSchema,
    examples: [
      { description: 'All your wallets together' },
      { args: { wallet: 'vitalik.eth' }, description: 'One wallet, or any address' },
      { options: { asset: 'USDC' }, description: 'One asset, across wallets and chains' },
    ],
    run: explained(async ({ args, options }) => {
      const owners = await portfolioOwners(args.wallet)
      const portfolio = await loadPortfolio({ owners, chains: options.chain ? [options.chain] : undefined, asset: options.asset })
      const next: Next[] = []
      const [only] = owners
      if (args.wallet && only && !loadWallets().some((w) => w.address === only.address)) next.push({ command: `wallets add ${only.address}`, description: 'keep following it' })
      return said(fields(portfolio), { text: portfolioText(portfolio, { asset: options.asset, all: options.all ?? false, foldHint: ' (--all lists them)' }), next })
    }),
  })
}
