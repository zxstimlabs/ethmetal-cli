import { Box, Text } from 'ink'
import { useEffect, useState } from 'react'
import { copyToClipboard } from '../../lib/clipboard'
import { buildSwap, getSwapQuote, type SwapPlan, type SwapQuote } from '../../lib/swap'
import { approvalText, quoteBalanceText, routeLines, routeNotes } from '../../lib/text'
import { Form, type FormValues } from '../components/Form'
import { Held } from '../components/Held'
import { Review } from '../components/Review'
import { moveCursor, ScrollList } from '../components/ScrollList'
import { useKeys } from '../keys'
import { FROM_FIELD, given, usePlanFlow } from '../plan-flow'
import { useAppState, usePanel } from '../state'
import { Busy } from '../components/Spinner'
import { errorText, type Status, toneColor, track } from '../util'

const FIELDS = [
  { key: 'amount', label: 'Amount to sell: a number, 50% or max', kind: 'text' },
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

/** Under the swap form: what's held of both sides. */
const heldNote = (v: FormValues) => <Held assets={[given(v, 'tokenIn') ?? 'ETH', v.tokenOut]} from={given(v, 'from')} />

const warns = (text: string) => text.startsWith('!')

/**
 * The web app's swap: quotes from Uniswap's pools and zFi on-chain and, with
 * the ETHmetal API, the aggregators; every route best first. Enter on a route
 * builds it, i looks inside it, and f turns the pair around.
 */
export function SwapPanel() {
  const app = useAppState()
  const { active, setHint } = usePanel()
  const flow = usePlanFlow<SwapPlan>()
  const [quote, setQuote] = useState<{ values: FormValues; quote: SwapQuote }>()
  const [quoting, setQuoting] = useState<string>()
  const [quoteError, setQuoteError] = useState<string>()
  const [cursor, setCursor] = useState(0)
  const [inspecting, setInspecting] = useState(false)
  const [status, setStatus] = useState<Status>()
  // The form's last values, for coming back to it.
  const [values, setValues] = useState<FormValues>({})
  const listing = quote !== undefined && !flow.plan && !flow.busy

  useEffect(
    () => setHint(!listing ? undefined : inspecting ? '↑↓ routes · c copy · enter build · esc back to the routes' : '↑↓ routes · enter build · i look inside · f turn around · esc new quote'),
    [listing, inspecting, setHint],
  )

  useKeys(
    (input, key) => {
      if (!quote) return
      const moved = moveCursor(input, key, cursor, quote.quote.routes.length)
      setStatus(undefined)
      if (moved !== undefined) return setCursor(moved)
      if (key.escape) return inspecting ? setInspecting(false) : setQuote(undefined)
      if (input === 'i') return setInspecting((on) => !on)
      if (input === 'f') {
        // As the web app's button does: the tokens change places, and the amount is asked for again.
        const { tokenIn = '', tokenOut = '', ...rest } = quote.values
        setValues({ ...rest, amount: '', tokenIn: tokenOut, tokenOut: tokenIn.trim() || 'ETH' })
        setInspecting(false)
        return setQuote(undefined)
      }
      const route = quote.quote.routes[cursor]
      if (!route) return
      if (input === 'c' && inspecting) {
        const { approvalTarget, tx } = route
        return copyToClipboard(JSON.stringify({ route: route.aggregator, approvalTarget, ...tx }, null, 2)).then((copied) =>
          setStatus(copied ? { tone: 'ok', text: 'Copied the route as JSON, its calldata whole' } : { tone: 'error', text: 'No clipboard tool found (pbcopy, wl-copy, xclip or xsel)' }),
        )
      }
      if (key.return) {
        // The amount that was quoted, even for a share of what's held.
        return flow.run(quote.values, `Building the ${route.aggregator} swap…`, () =>
          buildSwap({ ...request(app.chain, quote.values), amount: quote.quote.amountIn, route: route.aggregator, approveMax: quote.values.approve === 'max' }),
        )
      }
    },
    { isActive: active && listing },
  )

  if (flow.plan) return <Review plan={flow.plan} onDone={flow.back} extra={`Quoted: about ${flow.plan.route.amountOut} ${flow.plan.quote.tokenOut.symbol}${flow.plan.route.via ? ` via ${flow.plan.route.via}` : ''}`} />
  if (flow.busy) return <Busy message={flow.busy} />

  if (quote) {
    const q = quote.quote
    const chosen = q.routes[cursor] ?? q.best
    const held = quoteBalanceText(q)
    const approval = approvalText(q, chosen)
    if (inspecting) {
      return (
        <Box flexDirection="column" gap={1}>
          <Text>{routeLines(q, chosen, { whole: false }).join('\n')}</Text>
          {status && <Text color={toneColor[status.tone]}>{status.text}</Text>}
        </Box>
      )
    }
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>
            {q.amountIn} {q.tokenIn.symbol} → {q.tokenOut.symbol} <Text dimColor>(slippage {q.slippage}%)</Text>
          </Text>
          <Text color={warns(held) ? 'yellow' : undefined} dimColor={!warns(held)}>
            {held}
          </Text>
        </Box>
        <ScrollList
          index={cursor}
          active={active}
          height={6}
          items={q.routes.map((r, i) => ({
            key: `${r.aggregator}-${i}`,
            node: (
              <Text>
                <Text bold>{r.amountOut}</Text> {q.tokenOut.symbol} <Text dimColor>· {[`${r.aggregator}${r.via ? ` via ${r.via}` : ''}`, ...routeNotes(q, r)].join(' · ')}</Text>
              </Text>
            ),
          }))}
        />
        {approval && <Text>{approval}</Text>}
        <Box flexDirection="column">
          {q.sources.filter((s) => s.status !== 'ok').map((s) => (
            <Text key={s.source} dimColor>
              {s.source}: {s.status === 'skipped' ? '' : `${s.status}, `}
              {s.message}
            </Text>
          ))}
        </Box>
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
      setInspecting(false)
      setQuote({ values: v, quote: found })
    } catch (e) {
      setQuoteError(errorText(e))
    } finally {
      setQuoting(undefined)
    }
  }
  return <Form key={JSON.stringify(values)} fields={[...FIELDS]} initial={values} onSubmit={submit} busy={quoting} error={quoteError} submitLabel="Quote" note={heldNote} />
}
