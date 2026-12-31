import { type Balance, type BalanceRequest, getBalance, getNftHoldings, getTokenBalances, type NftHolding, type TokenBalance } from './balances'
import { chainTitles } from './chains'
import { AppError } from './errors'
import { someOf } from './explain'

// One address on one chain: ether, tokens and NFTs, for the app's and the
// menus' Balances. A part that can't be read is null and named in `problems`:
// an empty list would say there's nothing there.

export type Holdings = {
  native: Balance
  tokens: TokenBalance[] | null
  nfts: NftHolding[] | null
  /** What couldn't be read, and why. */
  problems: string[]
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: string }

async function attempt<T>(read: Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await read }
  } catch (error) {
    if (error instanceof AppError) return { ok: false, reason: error.message }
    throw error
  }
}

/** Tokens or collections that didn't answer: they may be held. */
const silent = (names: readonly string[]) => (names.length ? [`${someOf(names)} didn't answer, so ${names.length === 1 ? 'it' : 'they'} may be held.`] : [])

/** What a person has to know about a list of tokens: which didn't answer, and why there are no prices. */
export const tokenProblems = ({ tokens, priceProblem }: { tokens: readonly TokenBalance[]; priceProblem: string | null }): string[] => [
  ...silent(tokens.flatMap((t) => (t.raw === null ? [t.symbol] : []))),
  ...pricesMissing(priceProblem),
]

/** Which collections didn't answer. */
export const nftProblems = (collections: readonly NftHolding[]): string[] => silent(collections.flatMap((n) => (n.count === null ? [n.name] : [])))

/** Why there are no prices, when the ETHmetal API was asked and failed. */
export const pricesMissing = (problem: string | null): string[] => (problem ? [`Prices couldn't be loaded. ${problem}.`] : [])

export async function getHoldings({ target, chain, rpcUrl }: BalanceRequest, lookup: typeof getBalance = getBalance): Promise<Holdings> {
  const native = await lookup({ target, chain, rpcUrl })
  const at = { owner: native.address, chain, rpcUrl }
  const [tokens, nfts] = await Promise.all([attempt(getTokenBalances(at)), attempt(getNftHoldings(at))])
  return {
    native,
    tokens: tokens.ok ? tokens.value.tokens : null,
    nfts: nfts.ok ? nfts.value.filter((n) => n.count !== '0') : null,
    problems: [
      ...(tokens.ok ? tokenProblems({ tokens: tokens.value.tokens, priceProblem: null }) : [`Tokens on ${chainTitles[chain]} couldn't be read. ${tokens.reason}.`]),
      ...(nfts.ok ? nftProblems(nfts.value) : [`NFTs on ${chainTitles[chain]} couldn't be read. ${nfts.reason}.`]),
      ...pricesMissing(native.priceProblem ?? (tokens.ok ? tokens.value.priceProblem : null)),
    ],
  }
}
