import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { chainNames } from '../lib/chains'
import { type PortfolioData, readPortfolio } from '../lib/portfolio'
import { withProgress } from '../lib/progress'
import { loadSettings } from '../lib/settings'
import { customTokens } from '../lib/tokens'
import { loadWallets, type Wallet } from '../lib/wallets'
import { useLoad } from './data'

// What the wallets hold, read once for every panel that shows it. Panels come
// and go as pages change, and each reading asks three chains, so it's kept
// here, and read again only when it's old, asked for (r), or no longer fits.

/** Opening a panel with a reading older than this reads again. */
const OLD_MS = 2 * 60_000

type PortfolioState = {
  /** The wallets now, in order. */
  wallets: Wallet[]
  /** Undefined until the first reading lands, and again once it no longer fits the wallets or the settings. */
  data: PortfolioData | undefined
  loading: boolean
  /** What's happening, while a reading runs. */
  progress: string | undefined
  refresh: () => void
  opened: () => void
}

const PortfolioContext = createContext<PortfolioState | null>(null)

/** What a reading depends on. Labels and the order aren't in it: they're put on afterwards. */
function readingKey(wallets: readonly Wallet[]): string {
  const { rpcs, publicServers, tokenPrices } = loadSettings()
  return JSON.stringify([wallets.map((w) => w.address).toSorted(), rpcs, publicServers, tokenPrices, customTokens().map((t) => [t.chainId, t.address])])
}

export function PortfolioProvider({ children }: { children: ReactNode }) {
  // SQLite reads, cheap and synchronous: every change in the app renders this again.
  const wallets = loadWallets()
  const [wanted, setWanted] = useState(false)
  const [turn, setTurn] = useState(0)
  const [progress, setProgress] = useState<string>()
  const readAt = useRef(0)
  const { data, loading } = useLoad(
    readingKey(wallets),
    async () => {
      const read = await withProgress(setProgress, () => readPortfolio({ owners: wallets, chains: chainNames }))
      readAt.current = Date.now()
      return read
    },
    { skip: !wanted || wallets.length === 0, revision: turn },
  )
  const [actions] = useState(() => ({
    refresh: () => setTurn((t) => t + 1),
    opened: () => {
      setWanted(true)
      if (readAt.current && Date.now() - readAt.current > OLD_MS) setTurn((t) => t + 1)
    },
  }))
  return <PortfolioContext.Provider value={{ wallets, data, loading, progress, ...actions }}>{children}</PortfolioContext.Provider>
}

/** The wallets and what they hold, for a panel. The first panel to use it starts the reading. */
export function usePortfolio(): PortfolioState {
  const state = useContext(PortfolioContext)
  if (!state) throw new Error('usePortfolio outside PortfolioProvider')
  const { opened } = state
  useEffect(() => opened(), [opened])
  return state
}
