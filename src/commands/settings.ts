import { Cli, z } from 'incur'
import { type ChainName, chainNames, chainTitles } from '../lib/chains'
import { AppError } from '../lib/errors'
import { andList, columns } from '../lib/explain'
import { hostOf } from '../lib/progress'
import { serversFor } from '../lib/servers'
import {
  apiUrl,
  defaultChain,
  listRpcs,
  loadSettings,
  publicServersText,
  resetRpc,
  setApiUrl,
  setDefaultChain,
  setInteractiveMode,
  setPublicServersOn,
  setRpc,
  setTokenPricesOn,
  tokenPricesText,
} from '../lib/settings'
import { explained, said } from './explain'
import { readOnly } from './shared'

const settingsSchema = z.object({
  account: z.string().nullable().describe('The account ethmetal acts as'),
  chain: z.enum(chainNames).describe('The default chain'),
  publicServers: z.boolean().describe("Whether public servers are asked when rpc.zxstim.com doesn't answer"),
  tokenPrices: z.boolean().describe('Whether tokens are priced, by DefiLlama'),
  apiUrl: z.string().nullable().describe('The ETHmetal API, for aggregators and prices'),
  ui: z.enum(['app', 'menu']).describe('What `ethmetal` alone opens'),
})

function fields(): z.infer<typeof settingsSchema> {
  const { account = null, publicServers = true, tokenPrices = true, ui = 'app' } = loadSettings()
  return { account, chain: defaultChain(), publicServers, tokenPrices, apiUrl: apiUrl() ?? null, ui }
}

const uiText = (ui: 'app' | 'menu') => (ui === 'app' ? 'the full-screen app' : 'the menus')

export const settings = Cli.create('settings', { description: 'The default chain, public servers, token prices, the ETHmetal API, and what `ethmetal` alone opens' })

settings.command('show', {
  description: 'Show the settings',
  mcp: readOnly,
  output: settingsSchema,
  run: explained(() => {
    const s = fields()
    const rows = [
      ['Account', s.account ?? 'none'],
      ['Default chain', chainTitles[s.chain]],
      ['Public servers', s.publicServers ? "on, asked when rpc.zxstim.com doesn't answer" : 'off'],
      ['Token prices', s.tokenPrices ? 'on, from DefiLlama' : 'off'],
      ['ETHmetal API', s.apiUrl ? hostOf(s.apiUrl) : 'none: swaps quote through Uniswap and zFi'],
      ['ethmetal opens', uiText(s.ui)],
    ]
    return said(s, { text: `Settings:\n${columns(rows)}`, next: [{ command: 'rpc list', description: 'the server each chain uses' }] })
  }),
})

settings.command('chain', {
  description: 'Set the chain commands and the app use by default',
  args: z.object({ chain: z.enum(chainNames).describe('The chain') }),
  output: settingsSchema,
  run: explained(({ args }) => {
    setDefaultChain(args.chain)
    return said(fields(), `Commands use ${chainTitles[args.chain]} by default now. --chain picks another for one command.`)
  }),
})

const onOff = z.object({ state: z.enum(['on', 'off']).describe('on or off') })

settings.command('public-servers', {
  description: "Turn public servers on or off: they're asked when rpc.zxstim.com doesn't answer, and see the addresses asked about. A chain with your own server asks only that one",
  args: onOff,
  output: settingsSchema,
  run: explained(({ args }) => {
    setPublicServersOn(args.state === 'on')
    return said(fields(), publicServersText(args.state === 'on'))
  }),
})

settings.command('token-prices', {
  description: 'Turn token prices from DefiLlama on or off. ETH keeps its price either way, from Uniswap',
  args: onOff,
  output: settingsSchema,
  run: explained(({ args }) => {
    setTokenPricesOn(args.state === 'on')
    return said(fields(), tokenPricesText(args.state === 'on'))
  }),
})

settings.command('api', {
  description:
    "Set the ETHmetal API (the web app's VITE_UNITMETAL_API_URL): off-chain swap aggregators (KyberSwap, 0x…) and prices for balances. Without it, swaps quote through Uniswap and zFi. ETHMETAL_API_URL overrides it",
  args: z.object({ url: z.string().describe('The API\'s base URL, or "off" to forget it') }),
  output: settingsSchema,
  examples: [{ args: { url: 'http://localhost:8000' }, description: 'A local unitmetal-api' }],
  run: explained(({ args }) => {
    setApiUrl(args.url === 'off' ? null : args.url)
    const url = apiUrl()
    if (args.url !== 'off') return said(fields(), `Swaps also ask the aggregators behind ${hostOf(url ?? args.url)} now.`)
    return said(fields(), url ? `Forgot the saved API, but ETHMETAL_API_URL still sets ${hostOf(url)}.` : 'Forgot the ETHmetal API: swaps quote through Uniswap and zFi.')
  }),
})

settings.command('ui', {
  description: 'Choose what `ethmetal` with no arguments opens: the full-screen app, or the menus',
  args: z.object({ mode: z.enum(['app', 'menu']).describe('app or menu') }),
  output: settingsSchema,
  run: explained(({ args }) => {
    setInteractiveMode(args.mode)
    return said(fields(), `ethmetal alone opens ${uiText(args.mode)} now.`)
  }),
})

const rpcSchema = z.object({ chain: z.enum(chainNames), chainId: z.number(), url: z.string(), custom: z.boolean().describe('A custom RPC, not rpc.zxstim.com') })

function entryFor(chain: ChainName) {
  const entry = listRpcs().find((r) => r.chain === chain)
  if (!entry) throw new AppError('NOT_FOUND', `No RPC for ${chain}`)
  return entry
}

/** The servers a chain asks, in order. Hosts only: a URL may hold a key. */
const askedFor = (chain: ChainName) => serversFor(chain).map((s) => hostOf(s.url))

export const rpc = Cli.create('rpc', { description: 'Which RPC each chain uses: rpc.zxstim.com, or your own' })

rpc.command('list', {
  description: "Show each chain's RPC",
  mcp: readOnly,
  output: z.object({ rpcs: z.array(rpcSchema) }),
  run: explained(() => {
    const rpcs = listRpcs()
    const rows = rpcs.map((r) => {
      const [first = '', ...rest] = askedFor(r.chain)
      return [chainTitles[r.chain], first, r.custom ? 'your own, used alone' : rest.length ? `then ${andList(rest)}` : 'used alone']
    })
    return said({ rpcs }, { text: `The server each chain asks:\n${columns(rows)}`, next: [{ command: 'rpc set ethereum <url>', description: 'use your own' }] })
  }),
})

rpc.command('set', {
  description: "Use your own RPC for a chain. It's asked for its chain id first, so one chain's RPC can't be saved for another",
  args: z.object({ chain: z.enum(chainNames).describe('The chain'), url: z.string().describe('The RPC URL (http or https)') }),
  output: rpcSchema,
  run: explained(async ({ args }) => {
    await setRpc(args.chain, args.url)
    const entry = entryFor(args.chain)
    return said(entry, { text: `${chainTitles[args.chain]} asks ${hostOf(entry.url)} now, and no other server.`, next: [{ command: `rpc reset ${args.chain}`, description: 'go back to rpc.zxstim.com' }] })
  }),
})

rpc.command('reset', {
  description: 'Go back to rpc.zxstim.com for a chain',
  args: z.object({ chain: z.enum(chainNames).describe('The chain') }),
  output: rpcSchema,
  run: explained(({ args }) => {
    resetRpc(args.chain)
    const [first = '', ...rest] = askedFor(args.chain)
    return said(entryFor(args.chain), `${chainTitles[args.chain]} asks ${first} again${rest.length ? `, then ${andList(rest)}` : ''}.`)
  }),
})
