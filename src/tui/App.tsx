import { Box, Text, useApp, useWindowSize } from 'ink'
import { type ReactNode, useRef, useState } from 'react'
import type { getBalance } from '../lib/balances'
import { hostOf } from '../lib/progress'
import { rpcUrlFor } from '../lib/settings'
import { loadWallets } from '../lib/wallets'
import { Help } from './components/Help'
import { Logo } from './components/Logo'
import { Panel } from './components/Panel'
import { TabBar } from './components/TabBar'
import { useKeys } from './keys'
import { APP_PADDING, fitsSideBySide, PANEL_CHROME, PANEL_GAP, PANEL_IDS, type PanelId, pages } from './pages'
import { ContactsPanel } from './panels/Contacts'
import { EthChartPanel, EthPricePanel } from './panels/EthPrice'
import { AccountPanel, BalancesPanel } from './panels/Home'
import { PortfolioPanel, WalletsPanel } from './panels/Portfolio'
import { ApprovalsPanel, RevokePanel } from './panels/Revoke'
import { BatchPanel, SendPanel } from './panels/Send'
import { NetworkPanel, RpcPanel } from './panels/Settings'
import { SwapPanel } from './panels/Swap'
import { PortfolioProvider } from './portfolio'
import { AppStateProvider, type PanelApi, PanelContext, useAppState } from './state'

export type AppProps = {
  /** Balance lookup. Tests pass a fake; the app uses the RPC. */
  lookup?: typeof getBalance
}

export function App({ lookup }: AppProps) {
  return (
    <AppStateProvider lookup={lookup}>
      <PortfolioProvider>
        <Shell />
      </PortfolioProvider>
    </AppStateProvider>
  )
}

/** Each panel's body. A Record, so a new panel id can't be left out. */
const PANEL_BODIES: Record<PanelId, () => ReactNode> = {
  portfolio: () => <PortfolioPanel />,
  wallets: () => <WalletsPanel />,
  price: () => <EthPricePanel />,
  chart: () => <EthChartPanel />,
  account: () => <AccountPanel />,
  balances: () => <BalancesPanel />,
  send: () => <SendPanel />,
  batch: () => <BatchPanel />,
  swap: () => <SwapPanel />,
  approvals: () => <ApprovalsPanel />,
  revoke: () => <RevokePanel />,
  contacts: () => <ContactsPanel />,
  network: () => <NetworkPanel />,
  rpc: () => <RpcPanel />,
}

type Nav = { page: number; panel: number; help: boolean }
type PanelControls = Omit<PanelApi, 'active' | 'width'>

/** The app opens on the portfolio, or on Wallets while there are none to show. */
const firstPanel = (): Nav => ({ page: 0, panel: loadWallets().length ? 0 : 1, help: false })

/**
 * Keys work at three levels: number keys pick a page, Tab picks a panel on it,
 * and the active panel handles everything else. While a panel has a field
 * taking keys ("typing"), letters and digits go into it and only Tab stays
 * global; esc stops typing.
 */
function Shell() {
  const { exit } = useApp()
  const app = useAppState()
  const { columns } = useWindowSize()
  const [nav, setNavState] = useState<Nav>(firstPanel)
  // Several keys can arrive in one read, before React re-renders. The key handler
  // reads and writes refs so each key sees what the previous one did.
  const navRef = useRef(nav)
  const setNav = (update: Partial<Nav>) => {
    navRef.current = { ...navRef.current, ...update }
    setNavState(navRef.current)
  }
  const [typingBy, setTypingBy] = useState<Partial<Record<PanelId, boolean>>>({})
  const typingRef = useRef(typingBy)
  const [hints, setHints] = useState<Partial<Record<PanelId, string>>>({})

  // Stable per panel, so panels can use them in effects.
  const [apis] = useState(
    (): Partial<Record<PanelId, PanelControls>> =>
      Object.fromEntries(
        PANEL_IDS.map((id) => [
          id,
          {
            setTyping: (typing: boolean) => {
              if (Boolean(typingRef.current[id]) === typing) return
              typingRef.current = { ...typingRef.current, [id]: typing }
              setTypingBy(typingRef.current)
            },
            setHint: (text: string | undefined) => setHints((h) => (h[id] === text ? h : { ...h, [id]: text })),
          },
        ]),
      ),
  )

  const page = pages[nav.page] ?? pages[0]
  const panel = page.panels[nav.panel] ?? page.panels[0]
  const typing = Boolean(typingBy[panel.id]) && !nav.help
  const sideBySide = fitsSideBySide(columns, page.panels.length, page.panelWidth)

  const beside = sideBySide ? page.panels.length : 1
  const width = Math.floor((columns - APP_PADDING - PANEL_GAP * (beside - 1)) / beside) - PANEL_CHROME

  useKeys((input, key) => {
    if (app.problem) app.dismissProblem()
    const current = navRef.current
    const currentPage = pages[current.page] ?? pages[0]
    // Tab works everywhere, including while typing.
    if (key.tab) {
      const count = currentPage.panels.length
      return setNav({ panel: (current.panel + (key.shift ? -1 : 1) + count) % count, help: false })
    }
    const currentPanel = currentPage.panels[current.panel] ?? currentPage.panels[0]
    if (typingRef.current[currentPanel.id] && !current.help) return
    if (key.escape) setNav({ help: false })
    else if (input === '?') setNav({ help: !current.help })
    else if (input === 'q') exit()
    else if (/^[1-9]$/.test(input) && Number(input) <= pages.length) setNav({ page: Number(input) - 1, panel: 0, help: false })
  })

  const noop: PanelControls = { setTyping: () => {}, setHint: () => {} }
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text>
        <Logo />
        <Text dimColor>
          {'  '}
          {app.chain} · {hostOf(rpcUrlFor(app.chain))}
        </Text>
        {app.account && <Text>{'  '}acting as {app.account.ensName ?? app.account.address}</Text>}
        {!app.account && page.needsAccount && <Text color="yellow">{'  '}no address to act as yet (Account › e)</Text>}
        <Text dimColor>{'  '}view-only</Text>
      </Text>
      <TabBar items={pages.map((p) => p.label)} active={nav.page} numbered />
      {app.problem && <Text color="red">{app.problem}</Text>}

      <Box flexDirection="column" marginTop={1}>
        {nav.help && <Help />}
        {/* Hidden rather than unmounted while help is open, so typed text and results survive. */}
        <Box display={nav.help ? 'none' : 'flex'} flexDirection="column">
          {!sideBySide && page.panels.length > 1 && <TabBar items={page.panels.map((p) => p.title)} active={nav.panel} />}
          <Box gap={1}>
            {page.panels.map((def, i) => (
              <Panel key={def.id} title={def.title} active={i === nav.panel} hidden={!sideBySide && i !== nav.panel}>
                <PanelContext.Provider value={{ active: i === nav.panel && !nav.help, width, ...(apis[def.id] ?? noop) }}>{PANEL_BODIES[def.id]()}</PanelContext.Provider>
              </Panel>
            ))}
          </Box>
        </Box>
      </Box>

      <Text dimColor>{hint({ help: nav.help, typing, panelHint: hints[panel.id], panelCount: page.panels.length })}</Text>
    </Box>
  )
}

function hint({ help, typing, panelHint, panelCount }: { help: boolean; typing: boolean; panelHint: string | undefined; panelCount: number }) {
  if (help) return 'esc close'
  const tab = panelCount > 1 ? 'tab next panel' : undefined
  if (typing) return ['typing', 'esc stop', tab].filter(Boolean).join(' · ')
  return [panelHint, `1-${pages.length} pages`, tab, '? keys', 'q quit'].filter(Boolean).join(' · ')
}
