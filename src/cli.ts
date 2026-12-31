import { Cli, z } from 'incur'
import { account } from './commands/account'
import { registerApprovalCommands } from './commands/approvals'
import { registerAssetCommands } from './commands/assets'
import { contacts } from './commands/contacts'
import { registerEthPriceCommands } from './commands/eth-price'
import { registerPortfolioCommands } from './commands/portfolio'
import { registerSendCommands } from './commands/send'
import { rpc, settings } from './commands/settings'
import { registerSwapCommands } from './commands/swap'
import { wallets } from './commands/wallets'
import { renderHelp } from './help'
import { AppError } from './lib/errors'
import { isServingMcp } from './lib/input'
import { createSpinner, type Spinner, withProgress } from './lib/progress'
import { VERSION } from './version'

const cli = Cli.create('ethmetal', {
  version: VERSION,
  description:
    'ETHmetal for humans and agents: balances, sends, batch sends, swaps and approvals, view-only (unsigned transactions for your wallet). Run with no arguments in a terminal to open the interactive UI; `ethmetal help` lists every command.',
  // incur's updater polls the npm registry and runs `npm i -g <package.json name>`. ethmetal isn't published there.
  update: false,
})

// Progress for people at a terminal: a spinner on stderr with what's happening
// now, from the lib's progress reports. It appears on the first report, so
// instant commands draw nothing, and never for agents or MCP.
cli.use(async (_c, next) => {
  if (!process.stderr.isTTY || isServingMcp()) return next()
  let spinner: Spinner | undefined
  try {
    await withProgress((message) => {
      spinner ??= createSpinner(message)
      spinner.update(message)
    }, next)
  } finally {
    spinner?.stop()
  }
})

// The interactive modes, listed for --help and --llms. src/index.ts opens them
// at a terminal; anywhere else they explain themselves.
for (const [name, description] of [
  ['app', 'Open the full-screen app, laid out like the web app (needs a terminal)'],
  ['menu', 'Open the menus: one question at a time, with selectors and submenus (needs a terminal)'],
] as const) {
  cli.command(name, {
    description,
    mcp: false,
    run: () => {
      throw new AppError('TTY_REQUIRED', `\`ethmetal ${name}\` is for people at a terminal`, {
        hint: 'Agents and scripts use the subcommands (`ethmetal help` lists them), or --mcp.',
      })
    },
  })
}

// src/index.ts shows these pages before incur parses anything; this listing is
// for --llms, completions and `ethmetal --json help`.
cli.command('help', {
  description: 'Every command, grouped by what it is for; or what one command does, with its options: ethmetal help swap',
  args: z.object({ command: z.array(z.string()).optional().describe('A command, e.g. swap or contacts add') }),
  mcp: false,
  run: ({ args }) => {
    const { text, ok } = renderHelp(cli, args.command ?? [])
    if (!ok) throw new AppError('INVALID_INPUT', text.trim())
    return text
  },
})

cli.command(wallets).command(account).command(contacts).command(settings).command(rpc)
registerPortfolioCommands(cli)
registerEthPriceCommands(cli)
registerAssetCommands(cli)
registerSendCommands(cli)
registerSwapCommands(cli)
registerApprovalCommands(cli)

export default cli
