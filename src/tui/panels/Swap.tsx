import { Box, Text } from 'ink'
import { useEffect, useState } from 'react'
import { buildSwap, getSwapQuote, type SwapPlan, type SwapQuote } from '../../lib/swap'
import { Form, type FormValues } from '../components/Form'
import { Review } from '../components/Review'
import { moveCursor, ScrollList } from '../components/ScrollList'
import { useKeys } from '../keys'
import { FROM_FIELD, given, usePlanFlow } from '../plan-flow'
import { useAppState, usePanel } from '../state'
import { Busy } from '../components/Spinner'
import { errorText, track } from '../util'

const FIELDS = [
  { key: 'amount', label: 'Amount to sell', kind: 'text' },
  { key: 'tokenIn', label: 'Sell: symbol or address (ETH for ether)', kind: 'text', placeholder: 'ETH' },
  { key: 'tokenOut', label: 'Buy: symbol or address', kind: 'text', placeholder: 'USDC' },
  { key: 'slippage', label: 'Slippage in percent (blank: 0.1 stables, 0.5 majors, else 1.0)', kind: 'text', optional: true },
  { key: 'approve', label: 'Approve the router for', kind: 'choice', options: [{ label: 'this swap', value: 'exact' }, { label: 'any amount', value: 'max' }] },
  FROM_FIELD,
] as const

const request = (chain: SwapQuote['chain'], v: FormValues) => ({
  chain,
  from: given(v, 'from'),
  amount: v.amount ?? '',
  tokenIn: given(v, 'tokenIn') ?? 'ETH',
  tokenOut: v.tokenOut ?? '',
  slippage: given(v, 'slippage'),
})

/**
 * The web app's swap: quotes from zFi on-chain and, with the ETHmetal API,
 * the aggregators; every route best first. Enter on a route builds it.
 */
export function SwapPanel() {
  const app = useAppState()
  const { active, setHint } = usePanel()
  const flow = usePlanFlow<SwapPlan>()
  const [quote, setQuote] = useState<{ values: FormValues; quote: SwapQuote }>()
  const [quoting, setQuoting] = useState<string>()
  const [quoteError, setQuoteError] = useState<string>()
  const [cursor, setCursor] = useState(0)
  // The form's last values, for coming back to it.
  const [values, setValues] = useState<FormValues>({})
  const listing = quote !== undefined && !flow.plan && !flow.busy

  useEffect(() => setHint(listing ? '↑↓ routes · enter build this route · esc new quote' : undefined), [listing, setHint])

  useKeys(
    (input, key) => {
      if (!quote) return
      const moved = moveCursor(input, key, cursor, quote.quote.routes.length)
      if (moved !== undefined) return setCursor(moved)
      if (key.escape) return setQuote(undefined)
      const route = quote.quote.routes[cursor]
      if (key.return && route) {
        return flow.run(quote.values, `Building the ${route.aggregator} swap…`, () =>
          buildSwap({ ...request(app.chain, quote.values), route: route.aggregator, approveMax: quote.values.approve === 'max' }),
        )
      }
    },
    { isActive: active && listing },
  )

  if (flow.plan) return <Review plan={flow.plan} onDone={flow.back} extra={`Quoted: about ${flow.plan.route.amountOut} ${flow.plan.quote.tokenOut.symbol}${flow.plan.route.via ? ` via ${flow.plan.route.via}` : ''}`} />
  if (flow.busy) return <Busy message={flow.busy} />

  if (quote) {
    const q = quote.quote
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>
          {q.amountIn} {q.tokenIn.symbol} → {q.tokenOut.symbol} <Text dimColor>(slippage {q.slippage}%)</Text>
        </Text>
        <ScrollList
          index={cursor}
          active={active}
          height={6}
          items={q.routes.map((r, i) => ({
            key: `${r.aggregator}-${i}`,
            node: (
              <Text>
                <Text bold>{r.amountOut}</Text> {q.tokenOut.symbol} <Text dimColor>· {r.aggregator}{r.via ? ` via ${r.via}` : ''}{r.priceImpactBps !== null ? ` · impact ${(r.priceImpactBps / 100).toFixed(2)}%` : ''}</Text>
              </Text>
            ),
          }))}
        />
        {q.sources.filter((s) => s.status !== 'ok').map((s) => (
          <Text key={s.source} dimColor>
            {s.source}: {s.status === 'skipped' ? '' : `${s.status}, `}
            {s.message}
          </Text>
        ))}
        {flow.error && <Text color="red">{flow.error}</Text>}
      </Box>
    )
  }

  const submit = async (v: FormValues) => {
    setValues(v)
    setQuoteError(undefined)
    try {
      const found = await track(setQuoting, 'Getting quotes…', () => getSwapQuote(request(app.chain, v)))
      setCursor(0)
      setQuote({ values: v, quote: found })
    } catch (e) {
      setQuoteError(errorText(e))
    } finally {
      setQuoting(undefined)
    }
  }
  return <Form key={JSON.stringify(values)} fields={[...FIELDS]} initial={values} onSubmit={submit} busy={quoting} error={quoteError} submitLabel="Quote" />
}
