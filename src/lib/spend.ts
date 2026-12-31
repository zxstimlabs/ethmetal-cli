import { type Address, erc20Abi, formatUnits } from 'viem'
import { parseAmount } from './amounts'
import { AppError } from './errors'
import { type Network, rpc } from './network'
import { NATIVE_ADDRESS, type TokenListToken } from './tokens'

// How much to send or sell, from what someone wrote: a number, a share of
// what's held ("50%"), or "max". A share is taken from the balance on the
// chain at that moment, exactly, and rounds down.

export type Wanted = { exact: bigint } | { shareBps: bigint }

const SHARE = /^(\d{1,3})(?:\.(\d{1,2}))?\s*%$/

/** What an amount's text asks for. A share still needs the balance: amountFrom. */
export function parseWanted(text: string, decimals: number, symbol: string): Wanted {
  const t = text.trim()
  if (/^(max|all)$/i.test(t)) return { shareBps: 10_000n }
  const share = SHARE.exec(t)
  if (!share) return { exact: parseAmount(t, decimals, symbol) }
  const bps = BigInt(share[1] ?? '0') * 100n + BigInt((share[2] ?? '').padEnd(2, '0'))
  if (bps <= 0n || bps > 10_000n) throw new AppError('INVALID_INPUT', `"${text}" isn't a share of what's held: more than 0%, up to 100%`)
  return { shareBps: bps }
}

/** Why an amount's text can't be used, before the token is known: undefined when it can. */
export function amountProblem(text: string): string | undefined {
  try {
    parseWanted(text, 255, 'It')
    return undefined
  } catch {
    return 'A number above zero like 0.5, a share like 50%, or max'
  }
}

/** What an address holds of a token, or of ether. */
export function balanceOf({ client }: Network, owner: Address, token: Pick<TokenListToken, 'address'>): Promise<bigint> {
  return rpc(() => (token.address === NATIVE_ADDRESS ? client.getBalance({ address: owner }) : client.readContract({ address: token.address, abi: erc20Abi, functionName: 'balanceOf', args: [owner] })))
}

/** Base also charges for posting the transaction to Ethereum, which its gas doesn't count: well under this. */
const BASE_POSTING_FEE = 20_000_000_000_000n

/** The most a transaction using this much gas should cost, with room for the base fee to rise before it's sent. */
export async function networkFee({ client, chain }: Network, gas: bigint): Promise<bigint> {
  const { maxFeePerGas } = await rpc(() => client.estimateFeesPerGas({ type: 'eip1559' }))
  return (gas * maxFeePerGas * 5n) / 4n + (chain === 'base' ? BASE_POSTING_FEE : 0n)
}

type Held = { owner: Address; raw: bigint; symbol: string; decimals: number }

/**
 * The amount in the smallest unit. A share of ether never touches what the
 * network fee needs, so "max" can be sent: pass how to work that fee out.
 */
export async function amountFrom(wanted: Wanted, held: Held, fee?: () => Promise<bigint>): Promise<bigint> {
  if ('exact' in wanted) return wanted.exact
  const share = (held.raw * wanted.shareBps) / 10_000n
  const spendable = fee && share > 0n ? held.raw - (await fee()) : held.raw
  const amount = share < spendable ? share : spendable
  if (amount <= 0n) {
    const has = `${held.owner} has ${formatUnits(held.raw, held.decimals)} ${held.symbol}`
    throw new AppError('INSUFFICIENT_FUNDS', held.raw > 0n && fee ? `${has}, which the network fee would take` : has)
  }
  return amount
}

/** Fails when an address holds less than an amount. */
export function needFunds({ owner, raw, symbol, decimals }: Held, amount: bigint): void {
  if (raw < amount) throw new AppError('INSUFFICIENT_FUNDS', `${owner} has ${formatUnits(raw, decimals)} ${symbol}, less than ${formatUnits(amount, decimals)}`)
}
