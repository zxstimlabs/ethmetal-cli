import { formatEther, formatGwei, type Hex } from 'viem'
import { type Approval, type ApprovalsResult, unreadApprovals } from './approvals'
import type { Balance, NftHolding, TokenBalance } from './balances'
import type { BatchPlan, ParseError, ParseResult } from './batch'
import { chainNameOf, chainTitles } from './chains'
import { columns, count } from './explain'
import { type Holdings, nftProblems, pricesMissing, tokenProblems } from './holdings'
import type { Plan } from './plan'
import type { SwapQuote } from './swap'
import type { Contact } from '../types/contact'

// What the menus and the commands show people, as lines of text: pure, so it
// can be tested without a terminal. Addresses are always shown in full: truncated addresses invite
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

/** A plan as a command says it: what it does, each transaction, and how to get them whole. `details` come after the summary. */
export function planText(plan: Plan, details: readonly string[] = []): string {
  return [`${plan.summary}.`, '', ...(details.length ? [...details, ''] : []), ...planLines(plan), '', VIEW_ONLY_NOTICE, 'Add --json for each transaction whole, to copy to it.'].join('\n')
}

/** An address with the ENS name it was given as: "vitalik.eth, 0xd8dA…". Always in full. */
const who = (address: string, ensName: string | null) => (ensName ? `${ensName}, ${address}` : address)

/** A chain id for people: "Base", or the number when it isn't one of ethmetal's. */
const chainText = (id: number) => {
  const name = chainNameOf(id)
  return name ? chainTitles[name] : `chain ${id}`
}

const warnings = (problems: readonly string[]) => (problems.length ? `\n\n${problems.map((problem) => `! ${problem}`).join('\n')}` : '')

/** The native balance in a sentence. */
export function balanceText(b: Balance): string {
  return `${who(b.address, b.ensName)} has ${b.balance} ${b.symbol} on ${chainTitles[b.chain]}${b.valueUsd === null ? '' : `, worth $${b.valueUsd}`}.${warnings(pricesMissing(b.priceProblem))}`
}

type Owner = { address: string; ensName: string | null; chain: Balance['chain'] }

/** The tokens an address holds, and the ones that didn't answer. */
export function tokensText({ address, ensName, chain, tokens, priceProblem }: Owner & { tokens: readonly TokenBalance[]; priceProblem: string | null }): string {
  const held = tokens.filter((t) => t.raw !== null && t.raw !== '0').length
  const rows = tokens.map((t) => [t.balance ?? 'unknown', t.symbol, `${t.name}${t.verified ? '' : ` (added), ${t.address}`}`, t.valueUsd === null ? '' : `$${t.valueUsd}`])
  const problems = tokenProblems({ tokens, priceProblem })
  const what = held ? count(held, 'known token') : 'none of the known tokens'
  return `${who(address, ensName)} holds ${what} on ${chainTitles[chain]}${rows.length ? `:\n\n${columns(rows, { right: [0, 3] })}` : '.'}${warnings(problems)}`
}

/** A collection's NFTs: their ids when it lists them, else how many. */
const nftIds = (n: NftHolding) => (n.count === null ? 'unknown' : n.tokenIds.length ? n.tokenIds.map((id) => `#${id}`).join(' ') : `${n.count} owned`)

/** The NFTs an address owns, and the collections that didn't answer. */
export function nftsText({ address, ensName, chain, collections }: Owner & { collections: readonly NftHolding[] }): string {
  const owning = collections.filter((n) => n.count !== null && n.count !== '0').length
  const what = owning ? `owns NFTs in ${count(owning, 'known collection')}` : 'owns nothing in the known collections'
  return `${who(address, ensName)} ${what} on ${chainTitles[chain]}${collections.length ? `:\n\n${columns(collections.map((n) => [n.name, nftIds(n)]))}` : '.'}${warnings(nftProblems(collections))}`
}

/** An added token or collection, in full. */
export const addedText = (t: { chainId: number; address: string; name: string; symbol: string }) => `${t.name} (${t.symbol}) on ${chainText(t.chainId)}, ${t.address}`

/** The live approvals found, those that couldn't be checked, and what was looked at. */
export function approvalsText(result: ApprovalsResult): string {
  const { owner, chain, approvals, checked } = result
  const unlimited = approvals.filter((a) => a.unlimited).length
  const found = approvals.length ? `${count(approvals.length, 'live approval')} on ${chainTitles[chain]}${unlimited ? `, ${unlimited < approvals.length ? unlimited : approvals.length > 1 ? 'all' : 'and it is'} unlimited (!)` : ''}` : `no live approvals among those checked on ${chainTitles[chain]}`
  const list = approvals.map((a) => `  ${a.unlimited ? '!' : ' '} ${approvalLabel(a)}\n      token ${a.token}\n      spender ${a.spender}`)
  const unread = unreadApprovals(result)
  return [
    `${owner} has ${found}${approvals.length ? `:\n\n${list.join('\n')}` : '.'}${warnings(unread ? [unread] : [])}`,
    `Checked ${count(checked.tokens, 'token')} and ${count(checked.collections, 'collection')} for ${count(checked.spenders.length, 'spender')}. An approval to anyone else isn't shown: add --spender <address> to check for it.`,
  ].join('\n\n')
}

/** A batch's lines, checked: how many can be used, and why the rest can't. */
export function checkedLinesText({ valid, errors }: ParseResult): string {
  const good = `${count(valid.length, 'line')} can be read`
  if (!errors.length) return `${good}, and none is wrong. Names are looked up when the batch is built.`
  return `${good}, and ${count(errors.length, 'line')} can't:\n\n${parseErrorLines(errors, errors.length).map((line) => `  ${line}`).join('\n')}`
}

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
    ...(held.length ? held.map((n) => `  ${n.name}: ${nftIds(n)}`) : [nfts ? '  none found' : '  unknown']),
  ]
}

/** Contacts, each with its address in full, and its note and tags. */
export function contactLines(contacts: Contact[]): string[] {
  return contacts.flatMap((c) => {
    const extra = [c.metadata.note, c.metadata.tags.map((t) => `#${t}`).join(' ')].filter(Boolean).join(' · ')
    return [`${c.name}${c.chain ? ` (on ${chainText(c.chain)} only)` : ''}`, `  ${c.address}`, ...(extra ? [`  ${extra}`] : [])]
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
