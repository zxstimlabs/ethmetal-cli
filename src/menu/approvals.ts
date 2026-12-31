import { isAddress } from 'viem'
import { type Approval, buildRevoke, getApprovals, KNOWN_SPENDER_NAMES, unreadApprovals } from '../lib/approvals'
import { approvalLabel, checkedText } from '../lib/text'
import { ask, choose, type MenuState, needAccount, p, run } from './kit'
import { showPlan } from './plan'

const checkAddress = (v: string) => (isAddress(v.trim(), { strict: false }) ? undefined : 'A 0x contract address')
const checkOptionalAddress = (v: string) => (v.trim() ? checkAddress(v) : undefined)

type Pick = { kind: 'one'; approval: Approval } | { kind: 'many'; unlimitedOnly: boolean } | { kind: 'back' }

/**
 * The web app's Revoke page, on-chain: the account's live approvals among the
 * listed tokens and collections, for the known spenders (and any you add);
 * revoke one, the unlimited ones or all. Any other approval is revoked by
 * naming its token and spender.
 */
export async function approvalsMenu(state: MenuState): Promise<void> {
  const from = await needAccount(state)
  const action = await choose('Approvals', [
    { value: 'list', label: 'Find live approvals', hint: KNOWN_SPENDER_NAMES },
    { value: 'search', label: 'Search for every approval ever given', hint: 'needs a server that searches a whole chain, such as your own node' },
    { value: 'named', label: 'Revoke one by naming it…', hint: 'token and spender addresses' },
  ])
  if (action === 'named') {
    const token = await ask('Token or collection: contract address', { validate: checkAddress })
    const spender = await ask('Spender or operator: contract address', { validate: checkAddress })
    const plan = await run('Checking the approval…', () => buildRevoke({ chain: state.chain, from, targets: [{ token, spender }] }), () => 'Ready to sign in your wallet')
    return showPlan(plan)
  }
  const everything = action === 'search'
  const extra = everything ? '' : await ask('Also check a spender (contract address, blank for none)', { optional: true, validate: checkOptionalAddress })
  const result = await run(
    `Checking approvals on ${state.chain}…`,
    () => getApprovals({ target: from, chain: state.chain, spenders: extra ? [extra] : [], search: everything }),
    (r) => `${r.approvals.length} live approval${r.approvals.length === 1 ? '' : 's'}`,
  )
  const { approvals } = result
  const unread = unreadApprovals(result)
  if (unread) p.log.warn(unread)
  if (!approvals.length) {
    p.log.info(`None live. ${everything ? checkedText(result.checked) : `Checked ${KNOWN_SPENDER_NAMES}${extra ? ' and the one you added' : ''}. Any other approval can be revoked by naming it.`}`)
    return
  }
  p.note(approvals.map((a) => `${a.unlimited ? '! ' : '  '}${approvalLabel(a)}\n    ${a.token} → ${a.spender}`).join('\n'), 'Live approvals (! unlimited)')
  const unlimited = approvals.filter((a) => a.unlimited).length
  const pick = await choose<Pick>('Revoke which?', [
    ...approvals.map((a): { value: Pick; label: string; hint: string } => ({ value: { kind: 'one', approval: a }, label: approvalLabel(a), hint: a.spender })),
    ...(unlimited && unlimited < approvals.length ? [{ value: { kind: 'many', unlimitedOnly: true } satisfies Pick, label: `The ${unlimited} unlimited ones` }] : []),
    ...(approvals.length > 1 ? [{ value: { kind: 'many', unlimitedOnly: false } satisfies Pick, label: `All ${approvals.length}`, hint: 'one transaction each' }] : []),
    { value: { kind: 'back' }, label: 'None, back to the menu' },
  ])
  if (pick.kind === 'back') return
  const chosen = pick.kind === 'one' ? [pick.approval] : approvals.filter((a) => !pick.unlimitedOnly || a.unlimited)
  const plan = await run(
    `Building ${chosen.length === 1 ? 'the revoke' : `${chosen.length} revokes`}…`,
    () => buildRevoke({ chain: state.chain, from, targets: chosen.map((a) => ({ token: a.token, spender: a.spender, kind: a.kind })) }),
    () => 'Ready to sign in your wallet',
  )
  await showPlan(plan)
}
