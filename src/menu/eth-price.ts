import type { EthPriceResult } from '../lib/eth-price'
import { chartRanges, loadPriceChart, lookUpEthPrice, nowSeconds, parseMoment, PRESETS, proveEthPrice, rangeTitles } from '../lib/eth-price-lookup'
import { chartLines, priceHeadline, priceText, seriesHeadline } from '../lib/eth-price-text'
import { utc } from '../lib/explain'
import { ask, choose, p, run, validator } from './kit'

type Pick = { kind: 'at'; at: number | null } | { kind: 'typed' } | { kind: 'chart' } | { kind: 'back' }

/** ETH's price now or at a past moment, proven if you like, and its chart. */
export async function ethPriceMenu(): Promise<void> {
  const pick = await choose<Pick>("ETH's price", [
    ...PRESETS.map(({ name, at }) => ({ value: { kind: 'at' as const, at }, label: name, ...(at === null ? {} : { hint: utc(at) }) })),
    { value: { kind: 'typed' }, label: 'Another moment…', hint: 'any since January 2019' },
    { value: { kind: 'chart' }, label: 'A chart…' },
    { value: { kind: 'back' }, label: 'Back' },
  ])
  if (pick.kind === 'back') return
  if (pick.kind === 'chart') return chart()
  const at = pick.kind === 'at' ? pick.at : parseMoment(await ask('When? A date, a date and time (UTC), or Unix seconds', { placeholder: '2021-11-10 14:05', validate: validator((v) => parseMoment(v)) }))
  const result = await run('Finding the block…', () => lookUpEthPrice(at ?? nowSeconds()), priceHeadline)
  p.note(priceText(result, null), 'ETH price')
  await offerProof(result)
}

async function offerProof(result: EthPriceResult): Promise<void> {
  const next = await choose('Anything else?', [
    { value: 'done', label: 'Back to the menu' },
    { value: 'prove', label: 'Prove it', hint: "check the pool's values against the block, with a Merkle proof" },
  ])
  if (next === 'done') return
  const proof = await run('Getting the proof…', () => proveEthPrice(result), () => 'The proof holds')
  p.note(priceText(result, proof), 'ETH price, proven')
}

async function chart(): Promise<void> {
  const range = await choose('Over what?', chartRanges.map((r) => ({ value: r, label: rangeTitles[r].replace(/^./, (c) => c.toUpperCase()) })), '1m')
  const series = await run('Reading 33 moments…', () => loadPriceChart(range), (s) => seriesHeadline(s, range))
  // The note's border and padding take six columns.
  p.note(chartLines(series, Math.min(100, (process.stdout.columns || 80) - 6), 12).join('\n'), 'ETH price')
}
