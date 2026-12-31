import { Box, Text } from 'ink'
import { useEffect, useState } from 'react'
import { chainTitles } from '../../lib/chains'
import { count, when } from '../../lib/explain'
import { priceText, shortAmount } from '../../lib/money'
import { type AssetLine, type Notice, notices, type Portfolio, summarize } from '../../lib/portfolio'
import { foldSmall, shareIn, valueText, worth } from '../../lib/portfolio-text'
import { addWallet, moveWallet, removeWallet, renameWallet, type Wallet } from '../../lib/wallets'
import { Form } from '../components/Form'
import { moveCursor, ScrollList, useListHeight } from '../components/ScrollList'
import { Busy } from '../components/Spinner'
import { useKeys } from '../keys'
import { usePortfolio } from '../portfolio'
import { useAppState, usePanel } from '../state'
import { type Status, toneColor, track } from '../util'

/** Everything the wallets hold, together or one at a time, with what each asset is made of. */
export function PortfolioPanel() {
  const { active, setHint } = usePanel()
  const { wallets, data, loading, progress, refresh } = usePortfolio()
  /** The wallet shown, by id; undefined for all of them. */
  const [onlyId, setOnlyId] = useState<string>()
  const [cursor, setCursor] = useState(0)
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const only = wallets.find((w) => w.id === onlyId)
  const portfolio = data && summarize({ ...data, owners: only ? [only] : wallets })
  const { shown, folded, note } = foldSmall(portfolio?.assets ?? [], all)
  const asset = shown[Math.min(cursor, shown.length - 1)]
  // Around the list: the header, tabs, borders, title, total, chains, notices (which may wrap), "more" lines and hints.
  const told = portfolio ? notices(portfolio) : []
  const height = useListHeight(20 + 2 * told.length, { max: 14 })

  useEffect(() => {
    if (!wallets.length) return setHint(undefined)
    if (open) return setHint('esc back')
    setHint([wallets.length > 1 ? '←→ wallet' : '', '↑↓ move · enter where it is · r refresh', folded.length || all ? `s ${all ? 'fold' : 'show'} small ones` : ''].filter(Boolean).join(' · '))
  }, [wallets.length, open, folded.length, all, setHint])

  useKeys(
    (input, key) => {
      if (open) {
        if (key.escape || key.return) setOpen(false)
        return
      }
      const moved = moveCursor(input, key, cursor, shown.length)
      if (moved !== undefined) return setCursor(moved)
      if ((key.leftArrow || key.rightArrow) && wallets.length > 1) {
        const at = wallets.findIndex((w) => w.id === onlyId) + 1
        const stops = wallets.length + 1
        const to = (at + (key.rightArrow ? 1 : -1) + stops) % stops
        setCursor(0)
        return setOnlyId(to === 0 ? undefined : wallets[to - 1]?.id)
      }
      if (input === 'r') return refresh()
      if (input === 's') {
        setCursor(0)
        return setAll((a) => !a)
      }
      if (key.return && asset) setOpen(true)
    },
    { isActive: active && wallets.length > 0 },
  )

  if (!wallets.length) return <Text dimColor>You follow no wallets yet. Press tab, then a, to add one.</Text>
  if (!portfolio) return loading ? <Busy message={progress ?? 'Reading your wallets…'} /> : <Text color="red">Nothing could be read. Press r to try again.</Text>
  if (open && asset) return <Where asset={asset} />

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text>
          {wallets.length > 1 && <Text dimColor>‹ </Text>}
          <Text bold>{only ? only.label : wallets.length === 1 ? wallets[0]?.label : `All ${count(wallets.length, 'wallet')}`}</Text>
          {wallets.length > 1 && <Text dimColor> ›</Text>}
        </Text>
        <Text>
          <Text bold color="green">
            {worth(portfolio.value)}
          </Text>
          {!portfolio.complete && <Text color="yellow"> incomplete</Text>}
          {portfolio.asOf !== null && <Text dimColor> · {when(portfolio.asOf)}</Text>}
          {loading && <Text dimColor> · refreshing…</Text>}
        </Text>
        <ChainShares portfolio={portfolio} />
      </Box>
      <Missing told={told} />
      <ScrollList
        index={Math.min(cursor, shown.length - 1)}
        active={active}
        height={height}
        empty={<Text dimColor>{portfolio.complete ? 'Nothing here yet: no ether, and none of the known tokens.' : 'Nothing else was found.'}</Text>}
        items={shown.map((a) => ({ key: `${a.positions[0]?.asset.id}`, node: <AssetRow asset={a} portfolio={portfolio} /> }))}
      />
      {note && <Text dimColor>{note}</Text>}
    </Box>
  )
}

function ChainShares({ portfolio }: { portfolio: Portfolio }) {
  return (
    <Text dimColor>
      {portfolio.chains.map((c) => `${chainTitles[c.chain]} ${c.value === null ? 'unknown' : shareIn(c.value, portfolio.value) || worth(c.value)}`).join(' · ')}
    </Text>
  )
}

/** What the total leaves out, and why. */
function Missing({ told }: { told: readonly Notice[] }) {
  if (!told.length) return null
  return (
    <Box flexDirection="column">
      {told.map((n) => (
        <Text key={n.title} color="yellow">
          ! {n.title}. {n.detail}
        </Text>
      ))}
    </Box>
  )
}

/** One asset: what it's worth on the right, lined up, and how much of it on the left. */
function AssetRow({ asset, portfolio }: { asset: AssetLine; portfolio: Portfolio }) {
  return (
    <Box justifyContent="space-between" gap={1}>
      <Text wrap="truncate-end">
        <Text bold>{asset.symbol}</Text> <Text dimColor>{shortAmount(asset.amount, asset.decimals)}</Text>
        {!asset.listed && <Text color="yellow"> · added</Text>}
      </Text>
      <Box flexShrink={0}>
        <Text color={asset.value === null ? 'yellow' : undefined}>{valueText(asset.value)}</Text>
        <Box width={8} justifyContent="flex-end">
          <Text dimColor>{shareIn(asset.value, portfolio.value)}</Text>
        </Box>
      </Box>
    </Box>
  )
}

/** One asset, wallet by wallet and chain by chain. */
function Where({ asset }: { asset: AssetLine }) {
  return (
    <Box flexDirection="column" gap={1}>
      <Text>
        <Text bold>{asset.symbol}</Text> <Text dimColor>{asset.name}</Text>
        {asset.price.kind === 'quote' && <Text> · {priceText(asset.price.price)} each</Text>}
      </Text>
      {asset.positions.map((p) => (
        <Box key={`${p.owner.address} ${p.asset.id}`} flexDirection="column">
          <Text>
            <Text bold>{p.owner.label}</Text> on {chainTitles[p.asset.chain]}: {shortAmount(p.amount, p.asset.decimals)} {p.asset.symbol} · {valueText(p.value)}
          </Text>
          {p.asset.address && <Text dimColor>{p.asset.address}</Text>}
        </Box>
      ))}
    </Box>
  )
}

/** The wallets followed: add, rename, reorder and remove them, or act as one. */
export function WalletsPanel() {
  const app = useAppState()
  const { active, setHint } = usePanel()
  const { wallets, data } = usePortfolio()
  const [mode, setMode] = useState<'list' | 'add' | 'rename'>('list')
  const [cursor, setCursor] = useState(0)
  const [confirming, setConfirming] = useState<string>()
  const [status, setStatus] = useState<Status>()
  const [busy, setBusy] = useState<string>()
  const wallet: Wallet | undefined = wallets[Math.min(cursor, wallets.length - 1)]
  const portfolio = data && summarize({ ...data, owners: wallets })
  const height = useListHeight(15, { lines: 2, max: 10 })

  useEffect(() => setHint(mode !== 'list' ? undefined : wallets.length ? 'a add · e rename · J K reorder · enter act as it · x remove' : 'a add a wallet'), [mode, wallets.length, setHint])

  useKeys(
    async (input, key) => {
      const moved = moveCursor(input, key, cursor, wallets.length)
      if (moved !== undefined) {
        setConfirming(undefined)
        return setCursor(moved)
      }
      if (input === 'a') return setMode('add')
      if (!wallet) return
      if (input === 'e') return setMode('rename')
      if (input === 'J' || input === 'K') {
        const to = Math.max(0, Math.min(wallets.length - 1, cursor + (input === 'J' ? 1 : -1)))
        moveWallet(wallet.id, to + 1)
        setCursor(to)
        return app.refresh()
      }
      if (key.return) {
        await app.setAccount(wallet.address)
        return setStatus({ tone: 'ok', text: `Acting as ${wallet.label}: sends, swaps and revokes are built from it` })
      }
      if (input === 'x') {
        if (confirming !== wallet.id) {
          setConfirming(wallet.id)
          return setStatus({ tone: 'info', text: `Stop following ${wallet.label}? Press x again.` })
        }
        removeWallet(wallet.id)
        setConfirming(undefined)
        setCursor((c) => Math.max(0, Math.min(c, wallets.length - 2)))
        setStatus({ tone: 'ok', text: `Removed ${wallet.label}. Nothing happened to the address itself.` })
        app.refresh()
      }
    },
    { isActive: active && mode === 'list' },
  )

  if (mode === 'add') {
    const add = async (address: string, label: string) => {
      const added = await track(setBusy, 'Adding the wallet…', () => addWallet({ address, label: label.trim() || undefined })).finally(() => setBusy(undefined))
      setStatus({ tone: 'ok', text: `Added ${added.label}` })
      setCursor(wallets.length)
      setMode('list')
      app.refresh()
    }
    return (
      <Form
        fields={[
          { key: 'address', label: 'Address or ENS name (resolved now)', kind: 'text' },
          { key: 'label', label: 'Label', kind: 'text', optional: true },
        ]}
        onSubmit={(v) => add(v.address ?? '', v.label ?? '')}
        onCancel={() => setMode('list')}
        busy={busy}
        submitLabel="Add"
      />
    )
  }

  if (mode === 'rename' && wallet) {
    const rename = async (label: string) => {
      const renamed = await Promise.try(() => renameWallet(wallet.id, label))
      setStatus({ tone: 'ok', text: `${wallet.label} is now called ${renamed.label}` })
      setMode('list')
      app.refresh()
    }
    return <Form fields={[{ key: 'label', label: `New label for ${wallet.address}`, kind: 'text' }]} initial={{ label: wallet.label }} onSubmit={(v) => rename(v.label ?? '')} onCancel={() => setMode('list')} submitLabel="Rename" />
  }

  return (
    <Box flexDirection="column" gap={1}>
      <ScrollList
        index={Math.min(cursor, wallets.length - 1)}
        active={active}
        height={height}
        empty={<Text>No wallets yet. Press a to add any address or ENS name. ethmetal only looks: it never asks for a key.</Text>}
        items={wallets.map((w) => {
          const own = portfolio?.owners.find((o) => o.owner.address === w.address)
          return {
            key: w.id,
            node: (
              <Box flexDirection="column">
                <Box justifyContent="space-between" gap={1}>
                  <Text wrap="truncate-end">
                    <Text bold>{w.label}</Text>
                    {w.address === app.account?.address && <Text color="cyan"> · the account</Text>}
                  </Text>
                  {own && (
                    <Box flexShrink={0}>
                      <Text color={own.complete ? undefined : 'yellow'}>
                        {worth(own.value)} {own.complete ? shareIn(own.value, portfolio?.value ?? null) : 'incomplete'}
                      </Text>
                    </Box>
                  )}
                </Box>
                <Text dimColor>{w.address}</Text>
              </Box>
            ),
          }
        })}
      />
      {status && <Text color={toneColor[status.tone]}>{status.text}</Text>}
    </Box>
  )
}
