import { Box, Text } from 'ink'
import { useEffect, useState } from 'react'
import { type ApprovalKind, buildRevoke, buildRevokeAll, getApprovals, unreadApprovals } from '../../lib/approvals'
import type { Plan } from '../../lib/plan'
import { count } from '../../lib/explain'
import { Form, type FormValues } from '../components/Form'
import { Review } from '../components/Review'
import { moveCursor, ScrollList, useListHeight } from '../components/ScrollList'
import { Busy } from '../components/Spinner'
import { useLoad } from '../data'
import { useKeys } from '../keys'
import { FROM_FIELD, given, usePlanFlow } from '../plan-flow'
import { useAppState, usePanel } from '../state'
import { errorText } from '../util'

/**
 * The account's live approvals among the pairs ethmetal can check (listed
 * tokens and collections against the known spenders), or among every one ever
 * given after a search. Enter revokes one.
 */
export function ApprovalsPanel() {
  const app = useAppState()
  const { active, setHint } = usePanel()
  const flow = usePlanFlow<Plan>()
  const [cursor, setCursor] = useState(0)
  const [tick, setTick] = useState(0)
  const [search, setSearch] = useState(false)
  const owner = app.account?.address
  const [error, setError] = useState<string>()
  const loaded = useLoad(`${owner}:${app.chain}:${search}:${tick}`, () => getApprovals({ target: owner, chain: app.chain, search }), { skip: !owner, onError: (e) => setError(errorText(e)) })
  const approvals = loaded.data?.approvals ?? []
  const listing = !flow.plan && !flow.busy
  const unread = loaded.data && unreadApprovals(loaded.data)
  const height = useListHeight(unread ? 21 : 18, { lines: 2, max: 5 })

  useEffect(() => setHint(listing ? '↑↓ move · enter revoke · a revoke all unlimited · s search them all · r refresh' : undefined), [listing, setHint])

  useKeys(
    (input, key) => {
      const moved = moveCursor(input, key, cursor, approvals.length)
      if (moved !== undefined) return setCursor(moved)
      if (input === 'r') {
        setError(undefined)
        return setTick((t) => t + 1)
      }
      if (input === 's') {
        setError(undefined)
        setCursor(0)
        return setSearch((on) => !on)
      }
      const chosen = approvals[cursor]
      if (key.return && chosen) {
        return flow.run({}, 'Checking the approval…', () => buildRevoke({ chain: app.chain, targets: [{ token: chosen.token, spender: chosen.spender, kind: chosen.kind }] }))
      }
      if (input === 'a' && approvals.some((a) => a.unlimited)) return flow.run({}, 'Checking the approvals…', () => buildRevokeAll({ chain: app.chain, unlimitedOnly: true, search }))
    },
    { isActive: active && listing },
  )

  if (flow.plan) {
    return (
      <Review
        plan={flow.plan}
        onDone={() => {
          flow.back()
          setTick((t) => t + 1)
        }}
      />
    )
  }
  if (flow.busy) return <Busy message={flow.busy} />
  if (!owner) return <Text dimColor>Set the account on the Account page first (e there), or act as one of your wallets (enter in Wallets).</Text>
  if (error) {
    return (
      <Box flexDirection="column">
        <Text color="red">{error}</Text>
        {search && <Text dimColor>s goes back to checking the known spenders.</Text>}
      </Box>
    )
  }
  if (loaded.loading && !loaded.data) return <Busy message={search ? `Searching every approval ever given on ${app.chain}…` : `Checking approvals on ${app.chain}…`} />

  const checked = loaded.data?.checked
  return (
    <Box flexDirection="column" gap={1}>
      {unread && <Text color="yellow">! {unread}</Text>}
      <ScrollList
        index={cursor}
        active={active}
        height={height}
        empty={unread ? <Text dimColor>No live approvals among those that answered.</Text> : <Text color="green">No live approvals found.</Text>}
        items={approvals.map((a) => ({
          key: `${a.token}:${a.spender}:${a.kind}`,
          node: (
            <Box flexDirection="column">
              <Text>
                <Text bold>{a.tokenSymbol}</Text> <Text color={a.unlimited ? 'red' : undefined}>{a.kind === 'erc20' ? (a.allowance ?? `${a.allowanceRaw} units`) : 'all NFTs'}</Text>
                <Text dimColor> · {a.spenderName ?? 'spender'}</Text>
              </Text>
              <Text dimColor>{a.spender}</Text>
            </Box>
          ),
        }))}
      />
      {checked && (
        <Text dimColor>
          {checked.searched
            ? "Searched the chain's events for every approval ever given."
            : `Checked ${count(checked.tokens, 'token')} and ${count(checked.collections, 'collection')} against ${checked.spenders.length} spenders. Revoke any other approval by address (tab).`}
        </Text>
      )}
      {flow.error && <Text color="red">{flow.error}</Text>}
    </Box>
  )
}

const KIND_FIELD = {
  key: 'kind',
  label: 'Which approval',
  kind: 'choice',
  options: [
    { label: 'whichever is live', value: 'any' },
    { label: 'ERC-20 allowance', value: 'erc20' },
    { label: 'ApprovalForAll', value: 'erc721-all' },
  ],
} as const

const kindOf = (value: string | undefined): ApprovalKind | undefined => (value === 'erc20' || value === 'erc721-all' ? value : undefined)

/** Any approval, named by token and spender: one ethmetal doesn't list. */
export function RevokePanel() {
  const app = useAppState()
  const flow = usePlanFlow<Plan>()
  if (flow.plan) return <Review plan={flow.plan} onDone={flow.back} />
  const submit = (v: FormValues) =>
    flow.run(v, 'Checking the approval…', () => buildRevoke({ chain: app.chain, from: given(v, 'from'), targets: [{ token: v.token ?? '', spender: v.spender ?? '', kind: kindOf(v.kind) }] }))
  return (
    <Form
      key={JSON.stringify(flow.values)}
      fields={[
        { key: 'token', label: 'Token or collection (contract address)', kind: 'text' },
        { key: 'spender', label: 'Spender or operator (contract address)', kind: 'text' },
        KIND_FIELD,
        FROM_FIELD,
      ]}
      initial={flow.values}
      onSubmit={submit}
      busy={flow.busy}
      error={flow.error}
      submitLabel="Prepare"
    />
  )
}
