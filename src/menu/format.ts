import { formatEther, formatGwei, type Hex } from 'viem'
import type { Approval } from '../lib/approvals'
import type { BatchPlan, ParseError } from '../lib/batch'
import type { Holdings } from '../lib/holdings'
import type { Plan } from '../lib/plan'
import type { SwapQuote } from '../lib/swap'
import type { Contact } from '../types/contact'

// What the menus show, as lines of text: pure, so it can be tested without a
// terminal. Addresses are always shown in full: truncated addresses invite
// address poisoning. Only calldata is shortened, and only on screen.

/** Calldata for the screen: whole when short, else its start, end and length. The JSON copy is always whole. */
export function shortData(data: Hex, max = 74): string {
  if (data.length <= max) return data
  const bytes = (data.length - 2) / 2
  return `${data.slice(0, 42)}…${data.slice(-8)} (${bytes} bytes)`
}

const gwei = (wei: string) => `${formatGwei(BigInt(wei))} gwei`

/** A plan: who it's from, then each unsigned transaction, in the order to sign them. */
export function planLines(plan: Plan): string[] {
  const lines = [`From ${plan.from} on ${plan.chain} (chain ${plan.chainId})`]
  for (const tx of plan.transactions) {
    lines.push('', `Step ${tx.step}: ${tx.description}`, `  to     ${tx.to}`, `  value  ${formatEther(BigInt(tx.value))} ETH`, `  data   ${shortData(tx.data)}`)
    if (tx.nonce !== null && tx.gas !== null && tx.maxFeePerGas !== null && tx.maxPriorityFeePerGas !== null) {
      lines.push(`  nonce ${tx.nonce} · gas ${tx.gas} · max fee ${gwei(tx.maxFeePerGas)} · tip ${gwei(tx.maxPriorityFeePerGas)}`)
    } else if (tx.nonce !== null) {
      lines.push(`  nonce ${tx.nonce}${tx.maxFeePerGas !== null ? ` · max fee ${gwei(tx.maxFeePerGas)}` : ''}`)
    }
    if (tx.note) lines.push(`  ${tx.note}`)
  }
  return lines
}

/** Said with every plan: ethmetal signs nothing. */
export const VIEW_ONLY_NOTICE = 'ethmetal holds no keys and sends nothing. Sign and send these in order with your wallet.'

/** A quote's routes, best first, then how each source did. */
export function quoteLines(quote: SwapQuote): string[] {
  const symbol = quote.tokenOut.symbol
  const routes = quote.routes.map((r, i) => {
    const via = r.via ? ` via ${r.via}` : ''
    const impact = r.priceImpactBps === null ? '' : ` · price impact ${(r.priceImpactBps / 100).toFixed(2)}%`
    return `${i === 0 ? '★' : ' '} ${r.aggregator}: ${r.amountOut} ${symbol}${via}${impact}`
  })
  const sources = quote.sources.map((s) => `  ${s.source}: ${s.status}${s.message ? ` (${s.message})` : ''}`)
  return [`${quote.amountIn} ${quote.tokenIn.symbol} to ${symbol}, slippage ${quote.slippage}%`, '', ...routes, '', 'Sources', ...sources]
}

/** One approval, for a list. */
export function approvalLabel(a: Approval): string {
  const what = a.kind === 'erc20' ? `${a.allowance ?? '?'} ${a.tokenSymbol}` : `all ${a.tokenSymbol} (${a.tokenName})`
  return `${what} → ${a.spenderName ?? a.spender}`
}

const usd = (value: string | null) => (value === null ? '' : `  $${value}`)

/** An address's balances: the native currency, tokens and NFTs. */
export function balanceLines({ native, tokens, nfts, problems }: Holdings): string[] {
  const held = nfts?.filter((n) => n.count !== '0') ?? []
  return [
    native.address,
    `${native.balance} ${native.symbol}${usd(native.valueUsd)}`,
    ...problems.map((problem) => `! ${problem}`),
    '',
    'Tokens',
    ...(tokens?.length ? tokens.map((t) => `  ${t.balance ?? 'unknown'} ${t.symbol}  ${t.name}${t.verified ? '' : ' (added)'}${usd(t.valueUsd)}`) : [tokens ? '  none on the list' : '  unknown']),
    '',
    'NFTs',
    ...(held.length ? held.map((n) => `  ${n.name}: ${n.tokenIds.length ? n.tokenIds.map((id) => `#${id}`).join(' ') : n.count === null ? 'unknown' : `${n.count} owned`}`) : [nfts ? '  none found' : '  unknown']),
  ]
}

/** Contacts, each with its address in full, and its note and tags. */
export function contactLines(contacts: Contact[]): string[] {
  return contacts.flatMap((c) => {
    const extra = [c.metadata.note, c.metadata.tags.map((t) => `#${t}`).join(' ')].filter(Boolean).join(' · ')
    return [`${c.name}${c.chain ? ` (chain ${c.chain})` : ''}`, `  ${c.address}`, ...(extra ? [`  ${extra}`] : [])]
  })
}

/**
 * A batch's recipients, each with its address in full and what it gets, then
 * the total and the distributor's fee: the calldata is shortened on screen, so
 * this is where who gets what is shown.
 */
export function batchLines(batch: BatchPlan, nativeSymbol: string): string[] {
  const unit = batch.asset.kind === 'erc721' ? '' : ` ${batch.asset.symbol}`
  const what = (amount: string) => (batch.asset.kind === 'erc721' ? `${batch.asset.symbol} #${amount}` : `${amount}${unit}`)
  // Amounts padded to the longest, so the addresses line up and an 80-column terminal still fits a name.
  const width = Math.max(0, ...batch.recipients.map((r) => what(r.amount).length))
  return [
    ...batch.recipients.map((r) => `${what(r.amount).padEnd(width)} → ${r.address}${r.name ? ` (${r.name})` : ''}`),
    '',
    `${batch.asset.kind === 'erc721' ? `${batch.total} NFTs` : `${batch.total}${unit}`} to ${batch.recipients.length} recipient${batch.recipients.length === 1 ? '' : 's'}, plus the distributor's fee of ${batch.fee} ${nativeSymbol}`,
  ]
}

/**
 * Text wrapped at spaces to lines of at most `width` columns, so a long message
 * keeps the menus' guide bar instead of running into the terminal's edge. A
 * word longer than the width, such as an address, is never split.
 */
export function wrapWords(text: string, width: number): string {
  return text
    .split('\n')
    .map((paragraph) => {
      const lines: string[] = []
      let line = ''
      for (const word of paragraph.split(' ')) {
        if (line && line.length + 1 + word.length > width) {
          lines.push(line)
          line = word
        } else {
          line = line ? `${line} ${word}` : word
        }
      }
      return [...lines, line].join('\n')
    })
    .join('\n')
}

/** A batch's unreadable lines, at most `max` of them. */
export function parseErrorLines(errors: ParseError[], max = 10): string[] {
  const shown = errors.slice(0, max).map((e) => `line ${e.line}: ${e.reason}  (${e.text})`)
  return errors.length > max ? [...shown, `…and ${errors.length - max} more`] : shown
}
