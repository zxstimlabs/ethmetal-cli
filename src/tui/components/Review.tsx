import { Box, Text } from 'ink'
import { useState } from 'react'
import { formatEth } from '../../lib/amounts'
import { copyToClipboard } from '../../lib/clipboard'
import { maxNetworkFee, type Plan, planJson } from '../../lib/plan'
import { useKeys } from '../keys'
import { usePanel } from '../state'
import { type Status, toneColor } from '../util'

/** Calldata past this many characters is shortened on screen; `c` copies it whole. */
const DATA_SHOWN = 74

const shorten = (data: string) => (data.length > DATA_SHOWN ? `${data.slice(0, DATA_SHOWN - 12)}…${data.slice(-8)} (${(data.length - 2) / 2} bytes)` : data)

/**
 * A plan's unsigned transactions, in the order to sign them. ethmetal holds no
 * keys: c copies them as JSON for a wallet, esc goes back.
 */
export function Review({ plan, onDone, extra }: { plan: Plan; onDone: () => void; extra?: string | undefined }) {
  const { active } = usePanel()
  const [status, setStatus] = useState<Status>()
  useKeys(
    async (input, key) => {
      if (key.escape || key.return) return onDone()
      if (input === 'c') {
        const copied = await copyToClipboard(planJson(plan))
        setStatus(copied ? { tone: 'ok', text: `Copied ${plan.transactions.length === 1 ? 'the transaction' : `${plan.transactions.length} transactions`} as JSON` } : { tone: 'error', text: 'No clipboard tool found (pbcopy, wl-copy, xclip or xsel)' })
      }
    },
    { isActive: active },
  )
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>{plan.summary}</Text>
      {extra && <Text dimColor>{extra}</Text>}
      <Text>
        From <Text bold>{plan.from}</Text> on {plan.chain}
      </Text>
      {plan.transactions.map((tx) => {
        const fee = maxNetworkFee(tx)
        return (
          <Box key={tx.step} flexDirection="column">
            {plan.transactions.length > 1 && (
              <Text color="cyan">
                Step {tx.step}: {tx.description}
              </Text>
            )}
            <Text>to {tx.to}</Text>
            {tx.value !== '0' && <Text>value {formatEth(tx.value)} ETH</Text>}
            {tx.data !== '0x' && <Text dimColor>data {shorten(tx.data)}</Text>}
            {tx.nonce !== null && (
              <Text dimColor>
                nonce {tx.nonce}
                {tx.gas !== null ? ` · gas ${tx.gas}` : ''}
                {fee !== null ? ` · network fee at most ${fee} ETH` : ''}
              </Text>
            )}
            {tx.note && <Text color="yellow">{tx.note}</Text>}
          </Box>
        )
      })}
      <Text dimColor>Unsigned: ethmetal holds no keys. Sign and send these in order with your wallet.</Text>
      {status ? <Text color={toneColor[status.tone]}>{status.text}</Text> : <Text dimColor>c copy as JSON · esc back</Text>}
    </Box>
  )
}
