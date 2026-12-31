# ethmetal

ETHmetal for the terminal, for people and for AI agents, on Ethereum, Arbitrum and Base. Follow any number of wallets see what they hold together in US dollars, look up ETH's price at any moment since 2019, and prepare sends, batch sends, swaps and token approvals.

ethmetal is **view-only**. It holds no keys and sends nothing. Wallets are addresses it looks at. It acts as an address you give it, like the web app's impersonator, and every write (a send, a batch send, a swap, a revoke) comes out as **unsigned transactions** for your wallet to sign. Each one is simulated first, so a transaction that would fail says why before you sign anything.

Three ways to use it, one set of features:

- `ethmetal`: a full-screen app: Portfolio, the web app's pages (Account, Send, Swap, Revoke, Contacts), ETH's price, and Settings.
- `ethmetal menu`: menus, one question at a time.
- `ethmetal <command>`: a CLI for scripts and agents, with `--json`, `--llms` and `--mcp`.

## Install from source

```sh
bun install
bun run build        # dist/ethmetal
```

This build keeps its data in `~/.ethmetal-dev`, apart from a release build's `~/.ethmetal`. To use one folder with both, set `ETHMETAL_HOME`.

Or run it from source: `bun run dev -- <args>`.

## Usage

```sh
ethmetal wallets add vitalik.eth                   # follow an address, by ENS name
ethmetal wallets add 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe --label "Ethereum Foundation"
ethmetal wallets                                   # also: rename, move, remove
ethmetal portfolio                                 # all your wallets together, in dollars
ethmetal portfolio vitalik.eth                     # one wallet, or any address
ethmetal portfolio --asset USDC                    # one asset, across wallets and chains

ethmetal eth-price                                 # ETH's price now, from Uniswap's pools
ethmetal eth-price '2021-11-10 14:05' --proof      # at a past moment (UTC), proven
ethmetal eth-price-chart 1y                        # 1d, 1w, 1m, 1y or all

ethmetal account set vitalik.eth     # act as an address (view-only, no key)
ethmetal balance                     # ETH
ethmetal tokens                      # listed tokens held, and the ones you added
ethmetal nfts                        # NFTs in the listed collections

ethmetal send 0.05 alice.eth                       # unsigned: ETH
ethmetal send 25 bob --token USDC                  # unsigned: a token, to a contact
ethmetal send 0.01 alice.eth -m "gm"               # ETH with a message (public, on-chain)
ethmetal send-nft BAYC 1234 alice.eth              # unsigned: an NFT

ethmetal batch payroll.csv --token USDC            # many recipients, one transaction
ethmetal batch -r alice,0.1 -r bob.eth,0.2         # lines inline
ethmetal batch-check payroll.csv                   # check the lines, no network

ethmetal quote 1 ETH USDC                          # every route, best first
ethmetal swap 1000 USDC ETH --slippage 0.3         # unsigned: approve (if needed), then swap

ethmetal approvals                                 # live approvals found on-chain
ethmetal revoke <token> <spender>                  # unsigned: revoke one
ethmetal revoke-all --unlimited-only               # unsigned: revoke the unlimited ones

ethmetal contacts add alice alice.eth --tags friends
ethmetal settings chain base                       # default chain
ethmetal settings public-servers off               # ask rpc.zxstim.com only
ethmetal settings token-prices off                 # no prices from DefiLlama
ethmetal rpc set ethereum https://my-node.example  # your own RPC (checked first)
```

`--chain` (`-c`) picks a chain for one command, and `--from` acts as another address for one command: an address, an ENS name, a contact or a wallet's label. `ethmetal help` lists every command; `ethmetal help <command>` shows its options and examples.

At a terminal, commands answer in sentences, with long calldata shortened. Scripts and agents get every field, whole, and so do you with `--json`.

### The portfolio

The portfolio adds up ether and 166 known tokens on the three chains, plus the tokens you add (`ethmetal token add <address> --chain base`). Tokens it doesn't know aren't shown.

- **A missing number is never zero.** A chain that didn't answer, or a token without a reliable price, is named with the reason and left out of the total, and the total says it's incomplete.
- **Amounts are exact.** No floating point touches a balance or a value.
- **Prices.** Ether's comes from Uniswap's pools, read on Ethereum. Tokens' come from DefiLlama, which gets their contracts and never your addresses. A price it's unsure of, or a day old, isn't used.

### ETH's price

`ethmetal eth-price` reads the price from Uniswap's own pools of USDC and ETH on Ethereum, at the last block before the moment you ask for, back to January 2019. It takes the deepest pool at that block, says which one, and warns when it held under $100,000. No price service is involved.

`--proof` checks the pool's values against the block's state root with a Merkle proof, on your computer, and fails if they disagree. The state root itself comes from the server: compare the block's hash with another source to rule that out too. A past moment needs a server that keeps old state, as rpc.zxstim.com does.

### Servers

Each chain asks rpc.zxstim.com, then public servers when it doesn't answer (`ethmetal rpc list` names them). Your own server (`ethmetal rpc set`) is used alone. Every server is checked to be on the right chain, and errors name its host, never its URL, which may hold a key. A server sees the addresses it's asked about.

### Unsigned transactions

Commands that write print a plan. Its fields, as scripts and agents get them:

```yaml
summary: Swap 1000 USDC for about 0.3 ETH through zFi (slippage 0.3%)
transactions:
  - step: 1            # sign and send in this order
    description: Let zFi (0x000000000000FB114709235f1ccBFfb925F600e4) spend 1000 USDC (approve)
    to, value, data    # what any wallet needs
    nonce, gas, maxFeePerGas, maxPriorityFeePerGas
    serialized         # the whole unsigned EIP-1559 transaction, for raw signers
  - step: 2
    gas: null          # needs step 1 mined first: let the wallet estimate it then
```

In the app and the menus, `c` copies the transactions as JSON. `--no-estimate` skips the simulation and leaves the nonce, gas and fees to the wallet.

### The ETHmetal API (optional)

`ethmetal settings api <url>` (or `ETHMETAL_API_URL`) points ethmetal at an ETHmetal API (the web app's `VITE_UNITMETAL_API_URL`). It adds off-chain aggregators to swap quotes (KyberSwap, 1inch, 0x and others) and USD values to balances. Without it, swaps quote through zFi on-chain (every Uniswap version, SushiSwap, Curve, zAMM and others) and values are left out.

### Approvals

The web app found approvals with Index Supply, which no longer exists. ethmetal checks on-chain instead, in a few multicalls: every listed and added token's allowance, and every known collection's ApprovalForAll, for the spenders ethmetal itself asks approval for (zRouter, the BatchDistributor) and Permit2, plus any `--spender` you pass. Revoke any other approval by naming it: `ethmetal revoke <token> <spender>`.

### For agents

Every command takes `--json` (or `--format yaml|md|jsonl`) and fails with a stable error code. `ethmetal --llms` describes every command, `ethmetal --mcp` runs an MCP server over stdio, and `ethmetal mcp add` adds it to your agents. Read-only commands are marked read-only for MCP; commands that build transactions are write tools, so clients ask first, even though they only return unsigned transactions.

### Data

Wallets, settings, the account, contacts and added tokens live in one SQLite database, `~/.ethmetal/ethmetal.db` (`~/.ethmetal-dev` for dev builds, or `$ETHMETAL_HOME`). There are no keys to keep.

## Development

```sh
bun test             # no network: a mock chain stands in (test/mock-chain.ts)
bun run typecheck
bun run lint
```

### Layout

```
src/
  index.ts       entry: the app, the menus, or the CLI
  cli.ts         the incur CLI
  help.ts        ethmetal help, rendered from the command tree
  commands/      incur commands: thin layer over lib
  lib/           the logic: wallets, portfolio, prices, ETH's price (eth-price/), servers, balances, send, batch, swap, approvals, plans, storage
  tui/           the Ink app
  menu/          the clack menus
  data/          the web app's token and NFT lists, and the portfolio's checked tokens
test/            bun tests, with a mock JSON-RPC chain
tools/lint/      oxlint runner and project rules
```

### Contracts

| | Address |
| --- | --- |
| BatchDistributor | `0xDC1C1fb0EaA912FfFA2460BB7713E6d1A53661E9` |
| zQuoter | `0x9909861aa515afbce9d36c532eae7e0ebf804034` |
| zRouter | `0x000000000000FB114709235f1ccBFfb925F600e4` |

ethmetal checks that a contract is deployed on the chain before using it.
