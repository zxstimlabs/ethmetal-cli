import { Box, Text } from 'ink'
import { readTextInput } from '../../lib/input'
import { type BatchAsset, type BatchPlan, buildBatchSend } from '../../lib/batch'
import type { Plan } from '../../lib/plan'
import { buildNftSend, buildSend, MESSAGE_MAX_BYTES } from '../../lib/send'
import { type Field, Form, type FormValues } from '../components/Form'
import { Held, OwnedNfts } from '../components/Held'
import { Review } from '../components/Review'
import { FROM_FIELD, given, usePlanFlow } from '../plan-flow'
import { useAppState } from '../state'

const KIND = { key: 'kind', label: 'What', kind: 'choice', options: [{ label: 'ETH', value: 'native' }, { label: 'Token', value: 'token' }, { label: 'NFT', value: 'nft' }] } as const

function sendFields(values: FormValues): Field[] {
  const to: Field = { key: 'to', label: 'To: address, ENS name or contact', kind: 'text' }
  if (values.kind === 'nft') {
    return [KIND, { key: 'collection', label: 'Collection: address, symbol or name', kind: 'text' }, { key: 'tokenId', label: 'Token id', kind: 'text' }, to, FROM_FIELD]
  }
  if (values.kind === 'token') return [KIND, { key: 'token', label: 'Token: symbol or address', kind: 'text', placeholder: 'USDC' }, { key: 'amount', label: 'Amount: a number, 50% or max', kind: 'text' }, to, FROM_FIELD]
  return [
    KIND,
    { key: 'amount', label: 'Amount of ETH: a number, 50% or max', kind: 'text' },
    to,
    { key: 'message', label: `Message, sent as the data: public on-chain, for good (up to ${MESSAGE_MAX_BYTES} bytes)`, kind: 'text', optional: true },
    FROM_FIELD,
  ]
}

/** Under the send form: what's held of what it sends. */
const sendNote = (v: FormValues) => (v.kind === 'nft' ? <OwnedNfts from={given(v, 'from')} /> : <Held assets={[v.kind === 'token' ? v.token : 'ETH']} from={given(v, 'from')} />)

/** One send: ETH (with an optional message), a token, or an NFT. */
export function SendPanel() {
  const app = useAppState()
  const flow = usePlanFlow<Plan>()
  if (flow.plan) return <Review plan={flow.plan} onDone={flow.back} />
  const submit = (v: FormValues) => {
    const common = { chain: app.chain, from: given(v, 'from'), to: v.to ?? '' }
    if (v.kind === 'nft') return flow.run(v, 'Checking the NFT…', () => buildNftSend({ ...common, collection: v.collection ?? '', tokenId: v.tokenId ?? '' }))
    return flow.run(v, 'Preparing the send…', () => buildSend({ ...common, amount: v.amount ?? '', token: v.kind === 'token' ? given(v, 'token') : undefined, message: v.kind === 'native' ? given(v, 'message') : undefined }))
  }
  return (
    <Box flexDirection="column" gap={1}>
      <Form key={JSON.stringify(flow.values)} fields={sendFields} initial={flow.values} onSubmit={submit} busy={flow.busy} error={flow.error} submitLabel="Prepare" note={sendNote} />
    </Box>
  )
}

const ASSET = { key: 'asset', label: 'What', kind: 'choice', options: [{ label: 'ETH', value: 'native' }, { label: 'Token', value: 'token' }, { label: 'NFTs', value: 'nft' }] } as const

function batchFields(values: FormValues): Field[] {
  const recipients: Field = {
    key: 'recipients',
    label: `Recipients: a file of ${values.asset === 'nft' ? 'recipient,tokenId' : values.each?.trim() ? 'recipient' : 'recipient,amount'} lines, or lines here split by ;`,
    kind: 'text',
    placeholder: values.each?.trim() ? 'alice; bob.eth' : 'alice,1; bob.eth,0.5',
  }
  const each: Field = { key: 'each', label: 'The same amount for everyone (blank: each line has its own)', kind: 'text', optional: true }
  if (values.asset === 'nft') return [ASSET, { key: 'collection', label: 'Collection: address, symbol or name', kind: 'text' }, recipients, FROM_FIELD]
  if (values.asset === 'token') {
    return [
      ASSET,
      { key: 'token', label: 'Token: symbol or address', kind: 'text', placeholder: 'USDC' },
      each,
      recipients,
      { key: 'approve', label: 'Approve the distributor for', kind: 'choice', options: [{ label: 'this batch', value: 'exact' }, { label: 'any amount', value: 'max' }] },
      FROM_FIELD,
    ]
  }
  return [ASSET, each, recipients, FROM_FIELD]
}

/** Under the batch form: what's held of what it sends, and of the ETH the fee takes. */
const batchNote = (v: FormValues) => (v.asset === 'nft' ? <OwnedNfts from={given(v, 'from')} /> : <Held assets={v.asset === 'token' ? [v.token, 'ETH'] : ['ETH']} from={given(v, 'from')} />)

/** The recipients' lines: a file's, or the field's, split at semicolons. */
async function recipientLines(text: string): Promise<string> {
  const trimmed = text.trim()
  if (!/[,\t]/.test(trimmed) && (await Bun.file(trimmed).exists())) return readTextInput(trimmed)
  return trimmed.split(/\s*;\s*/).join('\n')
}

function batchAsset(v: FormValues): BatchAsset {
  if (v.asset === 'nft') return { kind: 'erc721', collection: v.collection ?? '' }
  if (v.asset === 'token') return { kind: 'erc20', token: v.token ?? '' }
  return { kind: 'native' }
}

/** Many recipients in one transaction, through the BatchDistributor. */
export function BatchPanel() {
  const app = useAppState()
  const flow = usePlanFlow<BatchPlan>()
  if (flow.plan) {
    const p = flow.plan
    return <Review plan={p} onDone={flow.back} extra={`${p.recipients.length} recipients · total ${p.total} ${p.asset.symbol} · fee ${p.fee} ETH`} />
  }
  const submit = (v: FormValues) =>
    flow.run(v, 'Reading the recipients…', async () =>
      buildBatchSend({ chain: app.chain, from: given(v, 'from'), text: await recipientLines(v.recipients ?? ''), asset: batchAsset(v), each: given(v, 'each'), approveMax: v.approve === 'max' }),
    )
  return (
    <Box flexDirection="column" gap={1}>
      <Form key={JSON.stringify(flow.values)} fields={batchFields} initial={flow.values} onSubmit={submit} busy={flow.busy} error={flow.error} submitLabel="Prepare" note={batchNote} />
      <Text dimColor>The BatchDistributor charges its fee in ETH. Tokens and NFTs get an approval step first when needed.</Text>
    </Box>
  )
}
