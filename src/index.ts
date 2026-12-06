#!/usr/bin/env bun
import cli from './cli'
import { helpRequest, isBuiltinHelp, renderHelp, terminalStyle } from './help'
import { reserveStdinForProtocol } from './lib/input'

// Three ways in:
// - `ethmetal` in a terminal opens an interactive mode (the full-screen app, or
//   the menus: `ethmetal settings ui` picks), and `ethmetal app` / `ethmetal menu` open either.
// - Everything else (subcommands, flags, pipes, agents, --mcp) is the incur CLI.
const args = process.argv.slice(2)
const terminal = process.stdin.isTTY && process.stdout.isTTY
const mode = args.length === 0 ? 'default' : args.length === 1 && (args[0] === 'app' || args[0] === 'menu') ? args[0] : undefined
// `ethmetal help …`, `--help` after any command, and a bare `ethmetal` without a
// terminal show src/help.ts's pages. incur documents its own built-ins (mcp, skills, completions).
const helpPath = helpRequest(args) ?? (mode === 'default' && !terminal ? [] : null)

if (helpPath && !isBuiltinHelp(helpPath)) {
  const { text, ok } = renderHelp(cli, helpPath, terminalStyle())
  ;(ok ? process.stdout : process.stderr).write(text)
  process.exitCode = ok ? 0 : 1
} else if (helpPath && args[0] === 'help') {
  await cli.serve([...helpPath, '--help'])
} else if (terminal && mode) {
  const { loadSettings } = await import('./lib/settings')
  const { runInteractive } = await import('./interactive')
  await runInteractive(mode === 'default' ? (loadSettings().ui ?? 'app') : mode)
} else {
  // Over MCP, stdin carries the protocol: commands must not read from it.
  if (args.includes('--mcp')) reserveStdinForProtocol()
  await cli.serve()
}
