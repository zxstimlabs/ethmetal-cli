import { logoLine } from '../tui/logo'
import { errorText } from '../tui/util'
import { approvalsMenu } from './approvals'
import { ethPriceMenu } from './eth-price'
import { balancesMenu, batchMenu, sendMenu } from './funds'
import { Back, choose, loadMenuState, type MenuState, p, Shown } from './kit'
import { accountMenu, contactsMenu, settingsMenu } from './settings'
import { portfolioMenu, walletsMenu } from './portfolio'
import { swapMenu } from './swap'

type Action = 'portfolio' | 'wallets' | 'price' | 'balances' | 'send' | 'batch' | 'swap' | 'approvals' | 'contacts' | 'account' | 'settings' | 'app' | 'quit'

const actions: Record<Exclude<Action, 'app' | 'quit'>, (state: MenuState) => Promise<void>> = {
  portfolio: portfolioMenu,
  wallets: walletsMenu,
  price: ethPriceMenu,
  balances: balancesMenu,
  send: sendMenu,
  batch: batchMenu,
  swap: swapMenu,
  approvals: approvalsMenu,
  contacts: contactsMenu,
  account: accountMenu,
  settings: settingsMenu,
}

/**
 * Menu mode: one question at a time, with selectors and submenus. Esc goes
 * back a level; at the top it quits. Returns 'app' to open the full-screen app.
 */
export async function runMenu(): Promise<'app' | undefined> {
  p.intro(logoLine(!process.env.NO_COLOR))
  for (;;) {
    let action: Action
    let state: MenuState
    try {
      state = loadMenuState()
      const where = state.account ? `${state.account} on ${state.chain}` : `No account set, ${state.chain}`
      action = await choose<Action>(`${where}. What would you like to do?`, [
        { value: 'portfolio', label: 'Portfolio', hint: 'what your wallets hold, in dollars' },
        { value: 'wallets', label: 'Wallets…', hint: 'add, rename, reorder, remove' },
        { value: 'price', label: 'ETH price…', hint: 'now, or any moment since 2019, and a chart' },
        { value: 'balances', label: 'Balances', hint: 'ETH, tokens and NFTs of one address, on one chain' },
        { value: 'send', label: 'Send', hint: 'ETH, a token or an NFT' },
        { value: 'batch', label: 'Batch send', hint: 'to many recipients, in one transaction' },
        { value: 'swap', label: 'Swap', hint: 'zFi, plus aggregators with the ETHmetal API' },
        { value: 'approvals', label: 'Approvals', hint: 'find and revoke' },
        { value: 'contacts', label: 'Address book…' },
        { value: 'account', label: 'Account…', hint: state.account ? 'change or forget' : 'the address ethmetal acts as, view-only' },
        { value: 'settings', label: 'Settings…', hint: 'chain, servers, prices, the ETHmetal API' },
        { value: 'app', label: 'Open the full-screen app' },
        { value: 'quit', label: 'Quit' },
      ])
    } catch (error) {
      if (!(error instanceof Back)) p.log.error(errorText(error))
      break
    }
    if (action === 'quit') break
    if (action === 'app') return 'app'
    try {
      await actions[action](state)
    } catch (error) {
      // Esc goes back to this menu; errors already on a spinner aren't repeated.
      if (error instanceof Back || error instanceof Shown) continue
      p.log.error(errorText(error))
    }
  }
  p.outro('Bye. In a shell, ethmetal help lists every command.')
  return undefined
}
