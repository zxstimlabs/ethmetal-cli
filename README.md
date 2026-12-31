# ethmetal

ETHmetal for the terminal, for people and for AI agents, on Ethereum, Arbitrum and Base. Follow any number of wallets, see what they hold together in US dollars, look up ETH's price at any moment since 2019, and prepare sends, batch sends, swaps and token approvals.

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
ethmetal account recent              # the ones used lately, to go back to
ethmetal balance                     # ETH
ethmetal tokens                      # listed tokens held, and the ones you added
ethmetal nfts                        # NFTs in the listed collections

ethmetal send 0.05 alice.eth                       # unsigned: ETH
ethmetal send 25 bob --token USDC                  # unsigned: a token, to a contact
ethmetal send max alice.eth                        # all of it, less the network fee; or 50%
ethmetal send 0.01 alice.eth -m "gm"               # ETH with a message (public, on-chain)
ethmetal send-nft BAYC 1234 alice.eth              # unsigned: an NFT

ethmetal batch payroll.csv --token USDC            # many recipients, one transaction
ethmetal batch -r alice,0.1 -r bob.eth,0.2         # lines inline
ethmetal batch team.txt --each 50 --token USDC     # the same amount for everyone
ethmetal batch-check payroll.csv                   # check the lines, no network

ethmetal quote 1 ETH USDC                          # every route, best first
ethmetal quote 1 ETH USDC --route uniswap-v3       # inside one: who to approve, its calldata
ethmetal swap 1000 USDC ETH --slippage 0.3         # unsigned: approve (if needed), then swap
ethmetal swap 50% USDC ETH                         # half of what's held

ethmetal approvals                                 # live approvals to known spenders
ethmetal approvals --search                        # every one ever given (needs your own server)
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
summary: Swap 1000 USDC for about 0.63 ETH through Uniswap V3 (slippage 0.3%)
transactions:
  - step: 1            # sign and send in this order
    description: Let Uniswap V3 (0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45) spend 1000 USDC (approve)
    to, value, data    # what any wallet needs
    nonce, gas, maxFeePerGas, maxPriorityFeePerGas
    serialized         # the whole unsigned EIP-1559 transaction, for raw signers
  - step: 2
    gas: null          # needs step 1 mined first: let the wallet estimate it then
```

In the app and the menus, `c` copies the transactions as JSON. `--no-estimate` skips the simulation and leaves the nonce, gas and fees to the wallet.

### Swaps

A quote asks every source at once and lists the routes best first, each with its price impact and how much less it gives than the best:

- **Uniswap**, on all three chains: the best route through V3's pools, directly or by way of ETH, USDC or USDT, and on Ethereum the best through V2's. ethmetal reads the pools itself, so no price service is involved, and there's no fee besides the pools' own.
- **zFi**, on Ethereum: SushiSwap, Curve, zAMM and others.
- **Aggregators**, when the ETHmetal API is set (below). Its fee of 0.1% is taken off before routes are compared.

Each source is asked by itself, and so is each token Uniswap's routes go through, so one that's slow doesn't hold up the others' answers for good. What couldn't be checked is named, since a better route may be missing.

`--route` takes another route than the best. In `swap` and `send`, an amount can be a share of what's held (`50%`) or `max`. For ETH, `max` leaves enough for the network fee.

### The ETHmetal API (optional)

`ethmetal settings api <url>` (or `ETHMETAL_API_URL`) points ethmetal at an ETHmetal API (the web app's `VITE_UNITMETAL_API_URL`). It adds off-chain aggregators to swap quotes (KyberSwap, 0x and Uniswap's own router), and its prices are used for balances. Without it, swaps quote through Uniswap and zFi, and balances are priced as the portfolio is.

### Approvals

The web app found approvals with Index Supply, which no longer exists. ethmetal checks on-chain instead, in a few multicalls: every listed and added token's allowance, and every known collection's ApprovalForAll, for the spenders swaps and batches here ask approval for (Uniswap's router, zRouter, KyberSwap's router, 0x's AllowanceHolder, the BatchDistributor) and Permit2, plus any `--spender` you pass.

`--search` finds the rest, from the chain's own events, and checks which are still live. It needs a server that searches a whole chain at once, such as your own node (`ethmetal rpc set`): the public ones look at a few thousand blocks at most, and ethmetal says so rather than show an incomplete list. You can also revoke any approval by naming it: `ethmetal revoke <token> <spender>`.

### For agents

Every command takes `--json` (or `--format yaml|md|jsonl`) and fails with a stable error code. `ethmetal --llms` describes every command, `ethmetal --mcp` runs an MCP server over stdio, and `ethmetal mcp add` adds it to your agents. Read-only commands are marked read-only for MCP; commands that build transactions are write tools, so clients ask first, even though they only return unsigned transactions.

### Data

Wallets, settings, the account and the ones used lately, contacts and added tokens live in one SQLite database, `~/.ethmetal/ethmetal.db` (`~/.ethmetal-dev` for dev builds, or `$ETHMETAL_HOME`). There are no keys to keep.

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
| Uniswap SwapRouter02 | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` (Base: `0x2626664c2603336E57B271c5C0b26F421741e481`) |
| Uniswap QuoterV2 | `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` (Base: `0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a`) |
| Uniswap V2 router, for quotes | `0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D` |

ethmetal checks that a contract is deployed on the chain before using it.
