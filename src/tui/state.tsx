import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react'
import { clearAccount, currentAccount, setAccount } from '../lib/account'
import type { getBalance } from '../lib/balances'
import type { ChainName } from '../lib/chains'
import type { Target } from '../lib/network'
import { defaultChain, setDefaultChain } from '../lib/settings'
import { errorText } from './util'

/**
 * What every panel shares: the view-only account, the chain, and the problem
 * line. `refresh` re-reads them after a change, and panels that show chain
 * data reload on `revision`. `fail` shows a failure no panel caught on the
 * problem line, until the next key.
 */
export type AppState = {
  revision: number
  refresh: () => void
  /** The address ethmetal acts as: reads default to it, and plans are from it. */
  account: Target | undefined
  /** Sets the account from an address, ENS name or contact; null clears it. */
  setAccount: (target: string | null) => Promise<void>
  chain: ChainName
  setChain: (chain: ChainName) => void
  /** What last failed outside a panel's own status line, until the next key. */
  problem: string | undefined
  fail: (error: unknown) => void
  dismissProblem: () => void
  /** Balance lookup. Tests pass a fake. */
  lookup?: typeof getBalance | undefined
}

const AppStateContext = createContext<AppState | null>(null)

export function useAppState(): AppState {
  const state = useContext(AppStateContext)
  if (!state) throw new Error('useAppState outside AppStateProvider')
  return state
}

export function AppStateProvider({ children, lookup }: { children: ReactNode; lookup?: typeof getBalance | undefined }) {
  const [revision, setRevision] = useState(0)
  // Settings are SQLite reads: cheap and synchronous, so refresh reads them again.
  const [account, setAccountState] = useState<Target | undefined>(() => currentAccount())
  const [chain, setChainState] = useState<ChainName>(() => defaultChain())
  const [problem, setProblem] = useState<string>()

  const fail = useCallback((error: unknown) => setProblem(errorText(error)), [])
  const dismissProblem = useCallback(() => setProblem(undefined), [])
  const refresh = useCallback(() => {
    setAccountState(currentAccount())
    setRevision((r) => r + 1)
  }, [])

  const changeAccount = useCallback(
    async (target: string | null) => {
      if (target === null) clearAccount()
      else await setAccount(target)
      refresh()
    },
    [refresh],
  )

  const setChain = useCallback(
    (next: ChainName) => {
      setDefaultChain(next)
      setChainState(next)
      refresh()
    },
    [refresh],
  )

  const value = useMemo<AppState>(
    () => ({ revision, refresh, account, setAccount: changeAccount, chain, setChain, problem, fail, dismissProblem, lookup }),
    [revision, refresh, account, changeAccount, chain, setChain, problem, fail, dismissProblem, lookup],
  )
  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>
}

/** What a panel's body gets from the app. */
export type PanelApi = {
  /** The panel has the keys. */
  active: boolean
  /** The columns its content has. */
  width: number
  /** A field in the panel is taking keys: letters and digits stop being shortcuts. */
  setTyping: (typing: boolean) => void
  /** Keys for the hint line while this panel is active; undefined restores the default. */
  setHint: (hint: string | undefined) => void
}

export const PanelContext = createContext<PanelApi>({ active: false, width: 76, setTyping: () => {}, setHint: () => {} })

export function usePanel(): PanelApi {
  return useContext(PanelContext)
}
