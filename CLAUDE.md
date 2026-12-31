# CLAUDE.md

ETHmetal for the terminal: wallets and their portfolio, as in the Swift app (`../ethmetal-swift-app`), and the sends, swaps and approvals of unitmetal-web-app (`../../unitmetal-projects/unitmetal-web-app`). One Bun-compiled binary with an Ink app and clack menus for people, and an incur CLI/MCP for agents. **View-only**: it holds no keys and sends nothing; writes come out as unsigned transactions. See README.md for usage and layout.

## Commands

```sh
bun install
bun test                     # all tests; no network
bun test test/tui.test.tsx   # one file
bun run typecheck            # TypeScript 7 (tsc), under Bun
bun run lint                 # oxlint, type-aware, under Bun (tools/lint/oxlint.ts)
bun run dev -- <args>        # run from source
bun run build                # dist/ethmetal for this machine
```

Use Bun only. Never run Node, npm or npx.

## Rules

- **Run `bun run lint` before saying you're done.** An edit hook lints each file you change. Lint errors are instructions: fix the root cause. Never add `oxlint-disable`/`eslint-disable` comments, or loosen `.oxlintrc.json`, without asking.
- **No unsafe `as` casts.** The cast budget (`tools/lint/cast-budget.ts`) is empty: parse with a zod schema or narrow with a type guard.
- **Logic lives in `src/lib/`.** `src/commands/` (incur), `src/tui/` (the app) and `src/menu/` (the menus) are thin layers over it, and none talks to the RPC directly. A new feature is a `lib/` function, then an incur command, then an app panel and a menu item.
- **View-only.** ethmetal never holds or asks for a key. A write (send, batch, swap, revoke) is a `Plan` (`src/lib/plan.ts`): unsigned transactions in signing order, simulated by `estimateGas` when possible (so a send that would fail says why now), with nonce, gas, fees and the serialized EIP-1559 transaction when every field is known. A step that needs an earlier one mined first (an approval) carries `needs` and gets no gas. The account is a saved address (`account set`), like the web app's impersonator; `--from` overrides it.
- **Wallets and the account are two things.** Wallets (`src/lib/wallets.ts`) are the addresses the portfolio adds up, any number of them. The account is the one address transactions are built from.
- **A missing number is never zero.** What couldn't be read or priced is a `Gap` (`src/lib/portfolio.ts`): named with its reason, left out of the total, and the total says it's incomplete. Don't turn a failure into `[]`, `0` or `null` without saying so.
- **No floating point in an amount or a value.** Use `src/lib/money.ts`: bigints, and prices as digits and a scale.
- **Servers** (`src/lib/servers.ts`, `rpc-transport.ts`): your own alone, or rpc.zxstim.com and then the public ones. The transport batches requests, checks each server's chain, and moves to the next on failure. Errors and screens name a server's host, never its URL.
- **Clean outside text.** Names and symbols from contracts and other servers go through `plainText()` (`src/lib/plain-text.ts`).
- **Sentences for people, fields for agents.** Every command's run is `explained(() => said(fields, text))` (`src/commands/explain.ts`). Text shared by the three modes lives in `src/lib` (`text.ts`, `portfolio-text.ts`, `eth-price-text.ts`).
- **ETH's price** (`src/lib/eth-price/`, `eth-price-lookup.ts`) comes from Uniswap's pools at a block, with a Merkle proof on demand. The engine is ported from ethmetal-web-app, with its fixtures: change it there too.
- **No indexer.** Index Supply, which the web app used for SQL queries and approval discovery, is gone. Approvals are found on-chain (`src/lib/approvals.ts`): listed and added tokens and collections against `knownSpenders(chain)` plus any `--spender`; any other pair is revoked by naming it. `--search` (`src/lib/approval-search.ts`) reads the chain's events for every pair, which only a server that takes the whole range allows: fail and say so, never return a partial list.
- **Swaps** (`src/lib/swap.ts`) ask every source at once and take the best: Uniswap's pools (`uniswap.ts`, on-chain, all chains), zFi (Ethereum) and the API's aggregators. A route's `amountOut` is what arrives, after its operator's fee. Adding a source means adding its spender to `knownSpenders`.
- **Amounts to spend** go through `src/lib/spend.ts`: a number, a share (`50%`) or `max`. A share of ETH never touches the network fee. Menus and the app build with the amount that was quoted, not the share again.
- **The ETHmetal API is optional** (`settings api`, or `ETHMETAL_API_URL`): aggregator swap routes (`POST /swapagg/{chain}`) and USD prices (`GET /prices/{chain}`). Without it, swaps quote through Uniswap and zFi, and balances take their prices from Uniswap (ETH) and DefiLlama (tokens held), as the portfolio does. Tests never reach a real API or RPC: `useTempHome` points them at a closed port.
- **Storage is one SQLite database,** `~/.ethmetal/ethmetal.db` (`src/lib/store.ts`): JSON documents shaped like the web app's localStorage keys, each checked against a zod schema on read. Dev builds use `~/.ethmetal-dev`; `ETHMETAL_HOME` overrides both. Every read-then-write goes in one `transact()` or `updateDoc()`, whose function is synchronous: do network calls first. A schema change is a new step at the end of `MIGRATIONS`; never edit one that has shipped.
- **Help comes from the commands.** `ethmetal help` and `--help` (`src/help.ts`) render incur's command tree: every argument and option needs a `.describe()`, and a new top-level command also goes in `SECTIONS`. `test/cli.test.ts` checks the listing.
- **Expected failures throw `AppError`** (`src/lib/errors.ts`) with a code from `AppErrorCode`. Agents rely on the codes staying stable.
- **Amounts are strings** (decimal and wei) in every output. Never JSON numbers.
- **Always show full addresses.** Only calldata may be shortened on screen; copying gives it whole.
- **MCP read/write split.** Read-only commands carry `mcp: { annotations: { readOnlyHint: true } }`. Commands that build transactions stay write tools.
- **Never prompt when stdout isn't a TTY.** Agents would hang.
- **Say what is happening.** Anything that waits calls `report()` (`src/lib/progress.ts`) with a message ending in "…". The CLI shows it as a stderr spinner, the app and the menus as loaders.
- **Verify in a real binary.** Check UI and packaging changes with `bun run build`, not just `bun test`.

## What enforces each rule

| Rule | Enforced by |
| --- | --- |
| Lint clean before done | `.claude/hooks/lint-edited.ts` (each edit), `lint-on-stop.ts` (each turn), CI `bun run lint` |
| No unsafe `as` casts | `typescript/no-unsafe-type-assertion` and the empty `tools/lint/cast-budget.ts` |
| Slow tests share one time limit | `agent/test-time-limit`: `SLOW_TEST_MS` (`test/helpers.ts`) |
| Logic in `src/lib/`; layers don't call the RPC | `no-restricted-imports` per layer in `.oxlintrc.json` |
| Works on Linux, macOS and Windows | CI runs on all three (`.github/workflows/ci.yml`) |
| Never prompt without a terminal | Every test runs without one (`useTempHome`) |
| Top-level commands in `SECTIONS`; a description for every option | `test/cli.test.ts` |
| Every command answers in sentences | `test/explain.test.ts` |
| Expected failures are `AppError`s with a stable code | The `AppErrorCode` union |
| Plans simulate and fail early | `test/plans.test.ts` against `test/mock-chain.ts` |
| Read-then-write in one `transact()`; migrations only appended | Judgment |
| Amounts are strings; full addresses; `readOnlyHint`; `report()` | Judgment |
| Verify UI and packaging in a real binary | Judgment |

## Build gotchas (scripts/build.ts)

- **Build releases on macOS**: cross-compiled macOS binaries carry an invalid Bun signature, and the script re-signs them, ad-hoc for now.
- **Don't re-enable** dotenv/bunfig autoload, incur's `update`, or Ink's devtools import.
- **Supply chain.** The user's global bunfig has `minimumReleaseAge` = 3 days, so `bun add` may pick an older version than npm's latest. That's intended.
