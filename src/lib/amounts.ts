import { formatUnits, parseUnits } from 'viem'
import { AppError } from './errors'

/**
 * A positive decimal amount in a token's smallest unit: "1.5" with 6 decimals
 * is 1500000n. Refuses more decimals than the token has, rather than round.
 */
export function parseAmount(text: string, decimals: number, symbol: string): bigint {
  const value = text.trim()
  if (!/^\d*\.?\d+$/.test(value) && !/^\d+\.$/.test(value)) throw new AppError('INVALID_INPUT', `"${text}" isn't an amount: write it like 1.5`)
  const fraction = value.split('.')[1] ?? ''
  if (fraction.length > decimals) throw new AppError('INVALID_INPUT', `${symbol} has ${decimals} decimals, so "${text}" has too many`)
  const amount = parseUnits(value.replace(/\.$/, ''), decimals)
  if (amount <= 0n) throw new AppError('INVALID_INPUT', 'The amount must be more than 0')
  return amount
}

/** A non-negative whole number, such as an NFT's token id. */
export function parseTokenId(text: string): bigint {
  const value = text.trim().replace(/^#/, '')
  if (!/^\d+$/.test(value)) throw new AppError('INVALID_INPUT', `"${text}" isn't a token id: it must be a whole number`)
  return BigInt(value)
}

/** Wei (a decimal string or a bigint) in ETH, as a decimal string: for showing a plan's values. */
export function formatEth(wei: string | bigint): string {
  return formatUnits(BigInt(wei), 18)
}
