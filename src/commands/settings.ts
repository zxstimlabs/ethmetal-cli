import { Cli, z } from 'incur'
import { chainNames } from '../lib/chains'
import { AppError } from '../lib/errors'
import { apiUrl, defaultChain, listRpcs, loadSettings, resetRpc, setApiUrl, setDefaultChain, setInteractiveMode, setRpc } from '../lib/settings'
import { readOnly } from './shared'

const settingsSchema = z.object({
  account: z.string().nullable().describe('The account ethmetal acts as'),
  chain: z.enum(chainNames).describe('The default chain'),
  apiUrl: z.string().nullable().describe('The ETHmetal API, for aggregators and prices'),
  ui: z.enum(['app', 'menu']).describe('What `ethmetal` alone opens'),
})

function shown() {
  const s = loadSettings()
  return { account: s.account ?? null, chain: defaultChain(), apiUrl: apiUrl() ?? null, ui: s.ui ?? 'app' }
}

export const settings = Cli.create('settings', { description: 'The default chain, the ETHmetal API, and what `ethmetal` alone opens' })

settings.command('show', {
  description: 'Show the settings',
  mcp: readOnly,
  output: settingsSchema,
  run: shown,
})

settings.command('chain', {
  description: 'Set the chain commands and the app use by default',
  args: z.object({ chain: z.enum(chainNames).describe('The chain') }),
  output: settingsSchema,
  run: ({ args }) => {
    setDefaultChain(args.chain)
    return shown()
  },
})

settings.command('api', {
  description:
    "Set the ETHmetal API (the web app's VITE_UNITMETAL_API_URL): off-chain swap aggregators (KyberSwap, 1inch, 0x…) and USD prices. Without it, swaps quote through zFi only. ETHMETAL_API_URL overrides it",
  args: z.object({ url: z.string().describe('The API\'s base URL, or "off" to forget it') }),
  output: settingsSchema,
  examples: [{ args: { url: 'http://localhost:8000' }, description: 'A local unitmetal-api' }],
  run: ({ args }) => {
    setApiUrl(args.url === 'off' ? null : args.url)
    return shown()
  },
})

settings.command('ui', {
  description: 'Choose what `ethmetal` with no arguments opens: the full-screen app, or the menus',
  args: z.object({ mode: z.enum(['app', 'menu']).describe('app or menu') }),
  output: settingsSchema,
  run: ({ args }) => {
    setInteractiveMode(args.mode)
    return shown()
  },
})

const rpcSchema = z.object({ chain: z.enum(chainNames), chainId: z.number(), url: z.string(), custom: z.boolean().describe('A custom RPC, not rpc.zxstim.com') })

export const rpc = Cli.create('rpc', { description: "Which RPC each chain uses: rpc.zxstim.com, or your own" })

rpc.command('list', {
  description: "Show each chain's RPC",
  mcp: readOnly,
  output: z.object({ rpcs: z.array(rpcSchema) }),
  run: () => ({ rpcs: listRpcs() }),
})

rpc.command('set', {
  description: "Use your own RPC for a chain. It's asked for its chain id first, so one chain's RPC can't be saved for another",
  args: z.object({ chain: z.enum(chainNames).describe('The chain'), url: z.string().describe('The RPC URL (http or https)') }),
  output: rpcSchema,
  run: async ({ args }) => {
    await setRpc(args.chain, args.url)
    const entry = listRpcs().find((r) => r.chain === args.chain)
    if (!entry) throw new AppError('NOT_FOUND', `No RPC for ${args.chain}`)
    return entry
  },
})

rpc.command('reset', {
  description: 'Go back to rpc.zxstim.com for a chain',
  args: z.object({ chain: z.enum(chainNames).describe('The chain') }),
  output: rpcSchema,
  run: ({ args }) => {
    resetRpc(args.chain)
    const entry = listRpcs().find((r) => r.chain === args.chain)
    if (!entry) throw new AppError('NOT_FOUND', `No RPC for ${args.chain}`)
    return entry
  },
})
