import { copyToClipboard } from '../lib/clipboard'
import { type Plan, planJson } from '../lib/plan'
import { planLines, VIEW_ONLY_NOTICE } from '../lib/text'
import { choose, p } from './kit'

/**
 * Shows a plan's unsigned transactions, then offers to copy them as JSON,
 * print the JSON, or go back. Nothing is ever signed or sent here.
 */
export async function showPlan(plan: Plan): Promise<void> {
  p.note(planLines(plan).join('\n'), plan.summary)
  p.log.info(VIEW_ONLY_NOTICE)
  for (;;) {
    const next = await choose('What now?', [
      { value: 'copy', label: 'Copy the transactions as JSON', hint: 'to paste into your wallet or a script' },
      { value: 'print', label: 'Print the JSON' },
      { value: 'done', label: 'Back to the menu' },
    ])
    if (next === 'done') return
    const json = planJson(plan)
    if (next === 'print') {
      // Plain stdout, not a note: so it can be selected and copied whole.
      process.stdout.write(`${json}\n`)
      continue
    }
    if (await copyToClipboard(json)) p.log.success(`Copied ${plan.transactions.length === 1 ? 'the transaction' : `${plan.transactions.length} transactions`} to the clipboard`)
    else p.log.warn("Couldn't reach the clipboard here. Print the JSON instead.")
  }
}
