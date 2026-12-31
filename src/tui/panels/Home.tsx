import { Box, Text } from 'ink'
import { useEffect, useState } from 'react'
import { forgetRecent, recentAccounts } from '../../lib/account'
import { getHoldings, type Holdings } from '../../lib/holdings'
import { withProgress } from '../../lib/progress'
import { usdText } from '../../lib/text'
import { addCustomToken, removeCustomToken } from '../../lib/tokens'
import { Form } from '../components/Form'
import { moveCursor, ScrollList, useListHeight } from '../components/ScrollList'
import { Busy } from '../components/Spinner'
import { useLoad } from '../data'
import { useKeys } from '../keys'
import { useAppState, usePanel } from '../state'
import { errorText, type Status, toneColor, track } from '../util'

/** The view-only account: set it from an address, ENS name or contact, or a recent one, or clear it. */
export function AccountPanel() {
  const app = useAppState()
  const { active, setHint } = usePanel()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const [status, setStatus] = useState<Status>()
  const [cursor, setCursor] = useState(0)
  // SQLite reads: cheap, and read again on every render. The one in use needs no picking.
  const recent = recentAccounts().filter((r) => r.address !== app.account?.address)
  const height = useListHeight(status ? 21 : 19, { max: 8 })

  useEffect(() => setHint(editing ? undefined : `e set the account · x clear it${recent.length ? ' · ↑↓ enter act as a recent one · d take it off' : ''}`), [editing, recent.length, setHint])

  useKeys(
    async (input, key) => {
      const moved = moveCursor(input, key, cursor, recent.length)
      if (moved !== undefined) return setCursor(moved)
      const chosen = recent[Math.min(cursor, recent.length - 1)]
      if (key.return && chosen) {
        await app.setAccount(chosen.address)
        setCursor(0)
        return setStatus({ tone: 'ok', text: `Acting as ${chosen.ensName ?? chosen.address}` })
      }
      if (input === 'd' && chosen) {
        forgetRecent(chosen.address)
        setCursor((c) => Math.max(0, Math.min(c, recent.length - 2)))
        return setStatus({ tone: 'ok', text: `Took ${chosen.ensName ?? chosen.address} off the list` })
      }
      if (input === 'e') return setEditing(true)
      if (input === 'x' && app.account) {
        await app.setAccount(null)
        setStatus({ tone: 'ok', text: 'Cleared the account' })
      }
    },
    { isActive: active && !editing },
  )

  if (editing) {
    const submit = async (target: string) => {
      setError(undefined)
      try {
        await track(setBusy, 'Setting the account…', () => app.setAccount(target))
        setStatus({ tone: 'ok', text: 'Set the account' })
        setEditing(false)
      } catch (e) {
        setError(errorText(e))
      } finally {
        setBusy(undefined)
      }
    }
    return (
      <Form
        fields={[{ key: 'target', label: 'Address, ENS name or contact to act as', kind: 'text' }]}
        onSubmit={(v) => submit(v.target ?? '')}
        onCancel={() => setEditing(false)}
        busy={busy}
        error={error}
        submitLabel="Set"
      />
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      {app.account ? (
        <Box flexDirection="column">
          <Text bold>{app.account.address}</Text>
          {app.account.ensName && <Text dimColor>{app.account.ensName}</Text>}
        </Box>
      ) : (
        <Text color="yellow">No account yet. Press e to set one: any address, ENS name or contact.</Text>
      )}
      <Text dimColor>
        View-only, like the web app's impersonator: no key needed. Balances default to this address, and sends, swaps and revokes are built from it, unsigned, for your wallet to sign.
      </Text>
      {recent.length > 0 && (
        <Box flexDirection="column">
          <Text bold>Recent</Text>
          <ScrollList
            index={Math.min(cursor, recent.length - 1)}
            active={active}
            height={height}
            items={recent.map((r) => ({
              key: r.address,
              node: (
                <Text>
                  {r.address}
                  {r.ensName && <Text dimColor> · {r.ensName}</Text>}
                </Text>
              ),
            }))}
          />
        </Box>
      )}
      {status && <Text color={toneColor[status.tone]}>{status.text}</Text>}
    </Box>
  )
}

/** ETH, tokens and NFTs of the account, or of an address looked up with l. */
export function BalancesPanel() {
  const app = useAppState()
  const { active, setHint } = usePanel()
  const [other, setOther] = useState<string>()
  const [mode, setMode] = useState<'list' | 'lookup' | 'add'>('list')
  const [tab, setTab] = useState<'tokens' | 'nfts'>('tokens')
  const [cursor, setCursor] = useState(0)
  const [tick, setTick] = useState(0)
  const [status, setStatus] = useState<Status>()
  const [busy, setBusy] = useState<string>()
  const [progress, setProgress] = useState<string>()
  const target = other ?? app.account?.address
  const loaded = useLoad(
    `${target}:${app.chain}:${tick}`,
    async (): Promise<{ ok: true; data: Holdings } | { ok: false; message: string }> => {
      if (!target) return { ok: false, message: 'No account' }
      try {
        return { ok: true, data: await withProgress(setProgress, () => getHoldings({ target, chain: app.chain }, app.lookup)) }
      } catch (e) {
        return { ok: false, message: errorText(e) }
      }
    },
    { skip: !target },
  )

  useEffect(() => setHint(mode === 'list' ? `←→ tokens/NFTs · ↑↓ scroll · r refresh · l look up an address${other ? ' · esc back to the account' : ''} · a add a token · x remove an added one` : undefined), [mode, other, setHint])

  const data = loaded.data?.ok ? loaded.data.data : undefined
  const tokens = data?.tokens ?? []
  const nfts = data?.nfts ?? []
  const rows = tab === 'tokens' ? tokens.length : nfts.length
  const problemRows = data?.problems.length ? data.problems.length * 2 + 1 : 0
  const height = useListHeight(19 + problemRows + (other ? 1 : 0) + (status ? 2 : 0), { max: 8 })

  useKeys(
    (input, key) => {
      const moved = moveCursor(input, key, cursor, rows)
      if (moved !== undefined) return setCursor(moved)
      if (key.leftArrow || key.rightArrow) {
        setCursor(0)
        return setTab((t) => (t === 'tokens' ? 'nfts' : 'tokens'))
      }
      if (input === 'r') return setTick((t) => t + 1)
      if (input === 'l') return setMode('lookup')
      if (input === 'a') return setMode('add')
      if (key.escape && other) return setOther(undefined)
      const token = tab === 'tokens' ? tokens[cursor] : undefined
      if (input === 'x' && token?.custom) {
        removeCustomToken(app.chain, token.address)
        setStatus({ tone: 'ok', text: `Removed ${token.symbol}` })
        setTick((t) => t + 1)
      }
    },
    { isActive: active && mode === 'list' },
  )

  if (mode === 'lookup') {
    return (
      <Form
        fields={[{ key: 'target', label: 'Address, ENS name or contact', kind: 'text' }]}
        onSubmit={(v) => {
          setOther(v.target?.trim() || undefined)
          setCursor(0)
          setMode('list')
        }}
        onCancel={() => setMode('list')}
        submitLabel="Look up"
      />
    )
  }

  if (mode === 'add') {
    const add = async (address: string) => {
      const token = await track(setBusy, 'Reading the token…', () => addCustomToken(app.chain, address)).finally(() => setBusy(undefined))
      setStatus({ tone: 'ok', text: `Added ${token.symbol} (${token.name})` })
      setMode('list')
      setTick((t) => t + 1)
    }
    return <Form fields={[{ key: 'address', label: 'Token contract address', kind: 'text' }]} onSubmit={(v) => add(v.address ?? '')} onCancel={() => setMode('list')} busy={busy} submitLabel="Add" />
  }

  if (!target) return <Text dimColor>Set the account (Account panel, e) or press l to look up any address.</Text>
  if (loaded.loading && !data) return <Busy message={progress ?? `Getting balances on ${app.chain}…`} />
  if (loaded.data && !loaded.data.ok) return <Text color="red">{loaded.data.message}</Text>
  if (!data) return <Busy message="Getting balances…" />

  const { native } = data
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        {other && <Text dimColor>Looking at {native.ensName ?? native.address}</Text>}
        <Text>
          <Text bold>
            {native.balance} {native.symbol}
          </Text>
          {native.valueUsd !== null && <Text dimColor> · {usdText(native.valueUsd, native.wei)}</Text>}
          {loaded.loading && <Text dimColor> · refreshing…</Text>}
        </Text>
      </Box>
      <Text>
        <Text inverse={tab === 'tokens'}> Tokens ({data.tokens ? tokens.length : '?'}) </Text> <Text inverse={tab === 'nfts'}> NFTs ({data.nfts ? nfts.length : '?'}) </Text>
      </Text>
      {data.problems.length > 0 && (
        <Box flexDirection="column">
          {data.problems.map((problem) => (
            <Text key={problem} color="yellow">
              ! {problem}
            </Text>
          ))}
        </Box>
      )}
      {tab === 'tokens' ? (
        <ScrollList
          index={cursor}
          active={active}
          height={height}
          empty={<Text dimColor>{data.tokens ? 'No listed tokens held. Press a to add one by address.' : 'Unknown: press r to try again.'}</Text>}
          items={tokens.map((t) => ({
            key: t.address,
            node: (
              <Text>
                {t.balance === null ? <Text color="yellow">unknown</Text> : <Text bold>{t.balance}</Text>} {t.symbol}
                {t.valueUsd !== null && <Text dimColor> · {usdText(t.valueUsd, t.raw)}</Text>}
                {t.custom && <Text color="yellow"> · added</Text>}
              </Text>
            ),
          }))}
        />
      ) : (
        <ScrollList
          index={cursor}
          active={active}
          height={height}
          empty={<Text dimColor>{data.nfts ? 'No NFTs held in the listed collections.' : 'Unknown: press r to try again.'}</Text>}
          items={nfts.map((n) => ({
            key: n.address,
            node: (
              <Text>
                <Text bold>{n.name}</Text> {n.count === null ? <Text color="yellow">unknown</Text> : <Text dimColor>× {n.count}</Text>}
                {n.tokenIds.length > 0 && <Text dimColor> · #{n.tokenIds.join(', #')}</Text>}
              </Text>
            ),
          }))}
        />
      )}
      {status && <Text color={toneColor[status.tone]}>{status.text}</Text>}
    </Box>
  )
}
