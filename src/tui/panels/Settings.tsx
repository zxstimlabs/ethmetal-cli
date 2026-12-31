import { Box, Text } from 'ink'
import { useEffect, useState } from 'react'
import { type ChainName, chainNames } from '../../lib/chains'
import { hostOf } from '../../lib/progress'
import { apiUrl, listRpcs, loadSettings, publicServersText, resetRpc, setApiUrl, setInteractiveMode, setPublicServersOn, setRpc, setTokenPricesOn, tokenPricesText } from '../../lib/settings'
import { Form } from '../components/Form'
import { moveCursor, ScrollList } from '../components/ScrollList'
import { useKeys } from '../keys'
import { useAppState, usePanel } from '../state'
import { errorText, type Status, toneColor, track } from '../util'

type Row = 'chain' | 'ui' | 'prices' | 'public' | 'api'
const ROWS: Row[] = ['chain', 'ui', 'prices', 'public', 'api']

const nextChain = (chain: ChainName): ChainName => chainNames[(chainNames.indexOf(chain) + 1) % chainNames.length] ?? 'ethereum'

/** The default chain, what `ethmetal` alone opens, token prices, public servers, and the ETHmetal API. */
export function NetworkPanel() {
  const app = useAppState()
  const { active, setHint } = usePanel()
  const [cursor, setCursor] = useState(0)
  const [editing, setEditing] = useState(false)
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState<string>()
  const { ui = 'app', tokenPrices = true, publicServers = true } = loadSettings()
  const api = apiUrl()

  useEffect(() => setHint(editing ? undefined : '↑↓ move · enter change'), [editing, setHint])

  useKeys(
    (input, key) => {
      const moved = moveCursor(input, key, cursor, ROWS.length)
      if (moved !== undefined) return setCursor(moved)
      if (!key.return) return
      const row = ROWS[cursor]
      if (row === 'chain') {
        const next = nextChain(app.chain)
        app.setChain(next)
        return setStatus({ tone: 'ok', text: `The default chain is ${next}` })
      }
      if (row === 'ui') {
        const next = ui === 'app' ? 'menu' : 'app'
        setInteractiveMode(next)
        app.refresh()
        return setStatus({ tone: 'ok', text: `ethmetal alone now opens the ${next === 'app' ? 'full-screen app' : 'menus'}` })
      }
      if (row === 'prices') {
        setTokenPricesOn(!tokenPrices)
        app.refresh()
        return setStatus({ tone: 'ok', text: tokenPricesText(!tokenPrices) })
      }
      if (row === 'public') {
        setPublicServersOn(!publicServers)
        app.refresh()
        return setStatus({ tone: 'ok', text: publicServersText(!publicServers) })
      }
      setEditing(true)
    },
    { isActive: active && !editing },
  )

  if (editing) {
    return (
      <Form
        fields={[{ key: 'url', label: 'ETHmetal API base URL (blank: none)', kind: 'text', optional: true, placeholder: 'http://localhost:8000' }]}
        initial={{ url: api ?? '' }}
        onSubmit={(v) => {
          setError(undefined)
          try {
            setApiUrl(v.url?.trim() || null)
            setEditing(false)
            setStatus({ tone: 'ok', text: v.url?.trim() ? 'Saved the ETHmetal API' : 'Forgot the ETHmetal API' })
            app.refresh()
          } catch (e) {
            setError(errorText(e))
          }
        }}
        onCancel={() => setEditing(false)}
        error={error}
        submitLabel="Save"
      />
    )
  }

  const values: Record<Row, [string, string]> = {
    chain: ['Default chain', `${app.chain}  (enter: next)`],
    ui: ['ethmetal alone opens', ui === 'app' ? 'the full-screen app' : 'the menus'],
    prices: ['Token prices', tokenPrices ? 'on, from DefiLlama' : 'off'],
    public: ['Public servers', publicServers ? "on, when rpc.zxstim.com doesn't answer" : 'off'],
    api: ['ETHmetal API', api ? hostOf(api) : 'not set: swaps quote through zFi only, and no USD values'],
  }
  return (
    <Box flexDirection="column" gap={1}>
      <ScrollList
        index={cursor}
        active={active}
        items={ROWS.map((row) => ({
          key: row,
          node: (
            <Text>
              <Text dimColor>{values[row][0]}: </Text>
              {values[row][1]}
            </Text>
          ),
        }))}
      />
      {process.env.ETHMETAL_API_URL && <Text dimColor>ETHMETAL_API_URL is set, and wins over the saved API.</Text>}
      {status && <Text color={toneColor[status.tone]}>{status.text}</Text>}
    </Box>
  )
}

/** Each chain's RPC: rpc.zxstim.com, or your own. */
export function RpcPanel() {
  const app = useAppState()
  const { active, setHint } = usePanel()
  const [cursor, setCursor] = useState(0)
  const [editing, setEditing] = useState<ChainName>()
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const [status, setStatus] = useState<Status>()
  const rpcs = listRpcs()

  useEffect(() => setHint(editing ? undefined : '↑↓ move · enter use your own · r back to rpc.zxstim.com'), [editing, setHint])

  useKeys(
    (input, key) => {
      const moved = moveCursor(input, key, cursor, rpcs.length)
      if (moved !== undefined) return setCursor(moved)
      const row = rpcs[cursor]
      if (!row) return
      if (key.return) return setEditing(row.chain)
      if (input === 'r' && row.custom) {
        resetRpc(row.chain)
        setStatus({ tone: 'ok', text: `${row.chain} uses rpc.zxstim.com again` })
        app.refresh()
      }
    },
    { isActive: active && !editing },
  )

  if (editing) {
    const save = async (url: string) => {
      setError(undefined)
      try {
        await track(setBusy, `Checking the RPC is on ${editing}…`, () => setRpc(editing, url))
        setStatus({ tone: 'ok', text: `${editing} uses ${hostOf(url)}` })
        setEditing(undefined)
        app.refresh()
      } catch (e) {
        setError(errorText(e))
      } finally {
        setBusy(undefined)
      }
    }
    return <Form fields={[{ key: 'url', label: `RPC URL for ${editing}`, kind: 'text' }]} onSubmit={(v) => save(v.url?.trim() ?? '')} onCancel={() => setEditing(undefined)} busy={busy} error={error} submitLabel="Save" />
  }

  return (
    <Box flexDirection="column" gap={1}>
      <ScrollList
        index={cursor}
        active={active}
        items={rpcs.map((r) => ({
          key: r.chain,
          node: (
            <Box flexDirection="column">
              <Text bold>
                {r.chain}
                {r.custom && <Text color="yellow"> · custom</Text>}
              </Text>
              <Text dimColor>{hostOf(r.url)}</Text>
            </Box>
          ),
        }))}
      />
      {status && <Text color={toneColor[status.tone]}>{status.text}</Text>}
    </Box>
  )
}
