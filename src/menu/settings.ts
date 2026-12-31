import { clearAccount, forgetRecent, recentAccounts, setAccount } from '../lib/account'
import { type ChainName, chainNames, chains } from '../lib/chains'
import { addContact, checkContactName, loadContacts, removeContact, searchContacts } from '../lib/contacts'
import { hostOf } from '../lib/progress'
import { apiUrl, type InteractiveMode, listRpcs, loadSettings, publicServersText, resetRpc, setApiUrl, setDefaultChain, setInteractiveMode, setPublicServersOn, setRpc, setTokenPricesOn, tokenPricesText, validateUrl } from '../lib/settings'
import { contactLines } from '../lib/text'
import { ask, choose, type MenuState, p, run, validator, yes } from './kit'

const checkUrl = (v: string) => validateUrl(v) ?? undefined

/** The account: the address ethmetal acts as, view-only, like the web app's impersonator. */
export async function accountMenu(state: MenuState): Promise<void> {
  if (state.account) p.note(state.account, 'The account')
  else p.log.info('No account is set. ethmetal acts as an address, view-only: no key needed. Reads default to it, and transactions are built from it, unsigned, for your wallet to sign.')
  // The one in use needs no picking.
  const recent = recentAccounts().filter((r) => r.address !== state.account)
  const recentChoices = recent.map((r) => ({ value: r.address, label: r.ensName ?? r.address, ...(r.ensName ? { hint: r.address } : {}) }))
  const action = await choose('Account', [
    { value: 'set', label: state.account ? 'Change the account…' : 'Set the account…', hint: 'address, ENS name or contact' },
    ...(recent.length ? [{ value: 'recent', label: 'Go back to a recent one…', hint: recent.length === 1 ? '1 address' : `${recent.length} addresses` }, { value: 'forget', label: 'Take one off the recent list…' }] : []),
    ...(state.account ? [{ value: 'clear', label: 'Forget the account' }] : []),
    { value: 'back', label: 'Back' },
  ])
  if (action === 'back') return
  if (action === 'clear') {
    clearAccount()
    p.log.success('Forgot the account')
    return
  }
  if (action === 'forget') {
    const gone = forgetRecent(await choose('Take which off?', recentChoices))
    p.log.success(`Took ${gone.ensName ?? gone.address} off the recent list`)
    return
  }
  const target = action === 'recent' ? await choose('Act as which?', recentChoices) : await ask('Address, ENS name or contact', { placeholder: 'vitalik.eth' })
  const resolved = await run(`Resolving ${target}…`, () => setAccount(target), (t) => `Acting as ${t.address}`)
  if (resolved.ensName) p.log.info(`${resolved.ensName} is ${resolved.address}`)
}

export async function contactsMenu(): Promise<void> {
  const action = await choose('Address book', [
    { value: 'list', label: 'Show contacts', hint: 'or search' },
    { value: 'add', label: 'Add a contact…' },
    { value: 'remove', label: 'Delete a contact…' },
  ])
  if (action === 'list') {
    const query = await ask('Search (blank for all)', { optional: true })
    const found = searchContacts(query)
    if (!found.length) return p.log.info(query ? 'No contacts match.' : 'No contacts yet.')
    return p.note(contactLines(found).join('\n'), 'Contacts')
  }
  if (action === 'add') {
    // Checked first: a name that's taken is said now, not after every other answer.
    const name = await ask('Name', { placeholder: 'alice', validate: validator(checkContactName) })
    const address = await ask('Address or ENS name (resolved now)')
    const chain = await ask('Chain id (blank: any chain)', { optional: true, validate: (v) => (!v.trim() || /^\d+$/.test(v.trim()) ? undefined : 'A numeric chain id') })
    const tags = await ask('Tags, comma-separated', { optional: true })
    const note = await ask('Note', { optional: true })
    const added = await run(`Adding ${name}…`, () => addContact({ name, address, chain: chain ? Number(chain) : null, tags: tags.split(','), note }))
    return p.log.success(`Added ${added.name}: ${added.address}`)
  }
  const contacts = loadContacts()
  if (!contacts.length) return p.log.info('No contacts yet.')
  const picked = await choose('Delete which contact?', [...contacts.map((c) => ({ value: c, label: c.name, hint: c.address })), { value: null, label: 'None, back' }])
  if (!picked || !(await yes(`Delete ${picked.name} (${picked.address})?`, false))) return
  const removed = removeContact(picked.id)
  p.log.success(`Deleted ${removed.name}`)
}

type SettingsAction = 'chain' | 'ui' | 'api' | 'rpc' | 'prices' | 'public' | 'back'

export async function settingsMenu(state: MenuState): Promise<void> {
  const settings = loadSettings()
  const api = apiUrl()
  const { tokenPrices = true, publicServers = true } = settings
  const custom = listRpcs().filter((r) => r.custom).length
  const action = await choose<SettingsAction>('Settings', [
    { value: 'chain', label: 'Default chain', hint: state.chain },
    { value: 'ui', label: 'What `ethmetal` alone opens', hint: settings.ui === 'menu' ? 'these menus' : 'the full-screen app' },
    { value: 'api', label: 'ETHmetal API', hint: api ? hostOf(api) : 'not set: swaps quote through Uniswap and zFi' },
    { value: 'rpc', label: 'RPCs', hint: custom ? `${custom} custom` : 'rpc.zxstim.com for every chain' },
    { value: 'public', label: 'Public servers', hint: publicServers ? "on, when rpc.zxstim.com doesn't answer" : 'off' },
    { value: 'prices', label: 'Token prices', hint: tokenPrices ? 'on, from DefiLlama' : 'off' },
    { value: 'back', label: 'Back' },
  ])
  switch (action) {
    case 'back':
      return
    case 'chain': {
      const chain = await choose<ChainName>(
        'Default chain',
        chainNames.map((c) => ({ value: c, label: chains[c].name, hint: `chain ${chains[c].id}` })),
        state.chain,
      )
      setDefaultChain(chain)
      return p.log.success(`Commands and the app use ${chains[chain].name} by default`)
    }
    case 'ui': {
      const mode = await choose<InteractiveMode>(
        'Running `ethmetal` with no arguments opens',
        [
          { value: 'app', label: 'The full-screen app' },
          { value: 'menu', label: 'These menus' },
        ],
        settings.ui ?? 'app',
      )
      setInteractiveMode(mode)
      return p.log.success(mode === 'menu' ? '`ethmetal` opens the menus' : '`ethmetal` opens the full-screen app')
    }
    case 'api':
      return apiMenu(api)
    case 'rpc':
      return rpcMenu()
    case 'public': {
      const on = await yes("Ask public servers when rpc.zxstim.com doesn't answer? They see the addresses asked about.", publicServers)
      setPublicServersOn(on)
      return p.log.success(publicServersText(on))
    }
    case 'prices': {
      const on = await yes('Get token prices from DefiLlama? It gets the tokens’ contracts, never your addresses.', tokenPrices)
      setTokenPricesOn(on)
      return p.log.success(tokenPricesText(on))
    }
  }
}

async function apiMenu(current: string | undefined): Promise<void> {
  p.log.info('The ETHmetal API (unitmetal-api) adds off-chain swap aggregators (KyberSwap, 0x…) to the quotes, and its prices are used for balances. Without it, swaps quote through Uniswap and zFi.')
  if (process.env.ETHMETAL_API_URL) p.log.warn(`ETHMETAL_API_URL is set (${hostOf(process.env.ETHMETAL_API_URL)}): it wins over the saved URL.`)
  const action = await choose('ETHmetal API', [
    { value: 'set', label: current ? 'Change the URL…' : 'Set the URL…' },
    ...(loadSettings().apiUrl ? [{ value: 'clear', label: 'Forget the saved URL' }] : []),
    { value: 'back', label: 'Back' },
  ])
  if (action === 'back') return
  if (action === 'clear') {
    setApiUrl(null)
    return p.log.success('Forgot the ETHmetal API')
  }
  const url = await ask("The API's base URL", { placeholder: 'http://localhost:8000', initial: current, validate: checkUrl })
  setApiUrl(url)
  p.log.success(`Using the ETHmetal API at ${hostOf(apiUrl() ?? url)}`)
}

async function rpcMenu(): Promise<void> {
  const rpcs = listRpcs()
  p.note(rpcs.map((r) => `${r.chain.padEnd(9)} ${hostOf(r.url)}${r.custom ? '  (custom)' : ''}`).join('\n'), 'RPCs')
  const pick = await choose('Change which chain’s RPC?', [...rpcs.map((r) => ({ value: r.chain, label: chains[r.chain].name, hint: hostOf(r.url) })), { value: null, label: 'None, back' }])
  if (!pick) return
  const info = rpcs.find((r) => r.chain === pick)
  if (info?.custom && (await yes(`Go back to rpc.zxstim.com for ${pick}?`, false))) {
    resetRpc(pick)
    return p.log.success(`${pick} uses rpc.zxstim.com again`)
  }
  const url = await ask(`RPC URL for ${pick} (http or https)`, { validate: checkUrl })
  await run(`Checking ${hostOf(url)}…`, () => setRpc(pick, url), (saved) => `${pick} uses ${hostOf(saved)}`)
}
