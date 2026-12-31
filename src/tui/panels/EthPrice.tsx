import { Box, Text, useWindowSize } from 'ink'
import { useEffect, useState } from 'react'
import type { EthPriceResult, ReadingProof } from '../../lib/eth-price'
import { chartRanges, loadPriceChart, lookUpEthPrice, nowSeconds, parseMoment, PRESETS, proveEthPrice } from '../../lib/eth-price-lookup'
import { chartLines, priceFacts, priceWarnings, PROOF_NOTE, proofFacts, seriesHeadline } from '../../lib/eth-price-text'
import { utc } from '../../lib/explain'
import { dollars } from '../../lib/money'
import { withProgress } from '../../lib/progress'
import { Form } from '../components/Form'
import { useListHeight } from '../components/ScrollList'
import { Busy } from '../components/Spinner'
import { useLoad } from '../data'
import { useKeys } from '../keys'
import { usePanel } from '../state'
import { errorText, track } from '../util'

/** The place after or before `at`, going round. */
const next = (count: number, at: number, by: number) => (at + by + count) % count

/** ETH's price now, or at any moment since 2019, and its proof. */
export function EthPricePanel() {
  const { active, setHint } = usePanel()
  const [preset, setPreset] = useState(0)
  /** A moment typed in, instead of a preset. */
  const [typed, setTyped] = useState<number>()
  const [editing, setEditing] = useState(false)
  const [turn, setTurn] = useState(0)
  const [progress, setProgress] = useState<string>()
  const [error, setError] = useState<{ key: string; text: string }>()
  const [proof, setProof] = useState<{ of: EthPriceResult; proof: ReadingProof }>()
  const [folded, setFolded] = useState(false)
  const [proving, setProving] = useState<string>()
  const at = typed ?? PRESETS[preset]?.at ?? null
  const key = `${at ?? 'now'} ${turn}`
  // Only its own keys look it up again: another setting changing says nothing about this price.
  const { data: result, loading } = useLoad(key, () => withProgress(setProgress, () => lookUpEthPrice(at ?? nowSeconds())), { revision: 0, onError: (e) => setError({ key, text: errorText(e) }) })
  const proven = result && proof?.of === result ? proof.proof : undefined
  // The proof and the facts together are taller than a short terminal: there, one takes the other's place.
  const { rows } = useWindowSize()
  const showProof = proven && !folded
  const showFacts = !showProof || rows >= 34

  useEffect(() => setHint(editing ? undefined : `←→ moment · t type a time · p ${proven ? (folded ? 'show the proof' : 'hide the proof') : 'prove it'} · r again`), [editing, proven, folded, setHint])

  useKeys(
    async (input, k) => {
      if (k.leftArrow || k.rightArrow) {
        setTyped(undefined)
        return setPreset((i) => next(PRESETS.length, i, k.rightArrow ? 1 : -1))
      }
      if (input === 't') return setEditing(true)
      if (input === 'r') return setTurn((t) => t + 1)
      if (input === 'p' && proven) return setFolded((f) => !f)
      if (input === 'p' && result && !proving) {
        setError(undefined)
        setFolded(false)
        try {
          setProof({ of: result, proof: await track(setProving, 'Getting the proof…', () => proveEthPrice(result)) })
        } catch (e) {
          setError({ key, text: errorText(e) })
        } finally {
          setProving(undefined)
        }
      }
    },
    { isActive: active && !editing },
  )

  if (editing) {
    const look = async (text: string) => {
      const moment = await Promise.try(() => parseMoment(text))
      setTyped(moment)
      setEditing(false)
    }
    return <Form fields={[{ key: 'when', label: 'A date, a date and time (UTC), or Unix seconds', kind: 'text', placeholder: '2021-11-10 14:05' }]} onSubmit={(v) => look(v.when ?? '')} onCancel={() => setEditing(false)} submitLabel="Look up" />
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Text>
        <Text dimColor>‹ </Text>
        <Text bold>{typed === undefined ? PRESETS[preset]?.name : utc(typed)}</Text>
        <Text dimColor> ›</Text>
      </Text>
      {loading && <Busy message={progress ?? 'Finding the block…'} />}
      {error?.key === key && <Text color="red">{error.text}</Text>}
      {result && (
        <>
          <Text>
            <Text bold color="green">
              {dollars(result.price)}
            </Text>
            <Text dimColor> for 1 ETH</Text>
          </Text>
          {priceWarnings(result).map((w) => (
            <Text key={w} color="yellow">
              ! {w}
            </Text>
          ))}
          {showFacts && <Facts facts={priceFacts(result)} />}
          {proving && <Busy message={proving} />}
          {showProof && (
            <Box flexDirection="column">
              <Text color="green">Proven from the block's state root, on this computer</Text>
              <Facts facts={proofFacts(proven)} />
              <Text dimColor>{PROOF_NOTE}</Text>
            </Box>
          )}
        </>
      )}
    </Box>
  )
}

function Facts({ facts }: { facts: [string, string][] }) {
  return (
    <Box flexDirection="column">
      {facts.map(([label, value]) => (
        <Text key={label}>
          <Text dimColor>{label}: </Text>
          {value}
        </Text>
      ))}
    </Box>
  )
}

/** ETH's price over a range, drawn. */
export function EthChartPanel() {
  const { active, setHint, width } = usePanel()
  const [at, setAt] = useState(2)
  const [turn, setTurn] = useState(0)
  const [error, setError] = useState<string>()
  const range = chartRanges[at] ?? '1m'
  const { data: series, loading } = useLoad(`${range} ${turn}`, () => loadPriceChart(range), { revision: 0, onError: (e) => setError(errorText(e)) })
  const height = useListHeight(17, { max: 14 })

  useEffect(() => setHint('←→ range · r again'), [setHint])

  useKeys(
    (input, key) => {
      if (key.leftArrow || key.rightArrow) {
        setError(undefined)
        return setAt((i) => next(chartRanges.length, i, key.rightArrow ? 1 : -1))
      }
      if (input === 'r') {
        setError(undefined)
        setTurn((t) => t + 1)
      }
    },
    { isActive: active },
  )

  return (
    <Box flexDirection="column" gap={1}>
      <Text>
        {chartRanges.map((r) => (
          <Text key={r} inverse={r === range} dimColor={r !== range}>
            {` ${r === 'all' ? 'All' : r.toUpperCase()} `}
          </Text>
        ))}
      </Text>
      {loading && !series && <Busy message="Reading 33 moments from Uniswap's pools…" />}
      {error && <Text color="red">{error}</Text>}
      {series && (
        <>
          <Text bold>{seriesHeadline(series, range)}</Text>
          <Box flexDirection="column">
            {chartLines(series, width, height).map((line, i) => (
              <Text key={i} color={i < height ? 'cyan' : undefined} dimColor={i >= height} wrap="truncate-end">
                {line}
              </Text>
            ))}
          </Box>
        </>
      )}
    </Box>
  )
}
