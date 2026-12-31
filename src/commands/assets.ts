import { Cli, z } from 'incur'
import { ownerAddress } from '../lib/account'
import { getBalance, getNftHoldings, getTokenBalances } from '../lib/balances'
import { chainNames, chains } from '../lib/chains'
import { count } from '../lib/explain'
import { addCustomNft, addCustomToken, customNfts, customTokens, removeCustomNft, removeCustomToken } from '../lib/tokens'
import { addedText, balanceText, nftsText, tokensText } from '../lib/text'
import { explained, type Next, said, shellWord } from './explain'
import { chainFrom, chainOption, onChain, readOnly, rpcOption, tokenSchema } from './shared'

const targetArg = z.string().optional().describe('0x address, ENS name or contact (default: the account)')

const ownerSchema = {
  address: z.string().describe('Checksummed address'),
  ensName: z.string().nullable().describe('ENS name the address was resolved from'),
  chain: z.enum(chainNames),
}

const usd = {
  priceUsd: z.string().nullable().describe('USD price, when the ETHmetal API is set and has one'),
  valueUsd: z.string().nullable().describe('USD value, to the cent'),
}

const priceProblem = z.string().nullable().describe('Why prices are missing, when the ETHmetal API was asked and failed')

const nftSchema = z.object({ chainId: z.number(), address: z.string(), name: z.string(), symbol: z.string(), standard: z.string() })

/** The whole of what an address holds, on every chain. */
const everything = (target: string): Next => ({ command: `portfolio ${shellWord(target)}`, description: 'all it holds, on every chain, in dollars' })

export function registerAssetCommands(cli: Cli.Cli) {
  cli.command('balance', {
    description: 'Show the native balance (ETH) of an address, ENS name or contact',
    args: z.object({ target: targetArg }),
    options: z.object({ chain: chainOption, rpc: rpcOption }),
    alias: { chain: 'c' },
    mcp: { annotations: { title: 'Get balance', readOnlyHint: true } },
    output: z.object({
      ...ownerSchema,
      chainId: z.number(),
      symbol: z.string().describe('Native currency symbol'),
      balance: z.string().describe('Balance in the native unit, as a decimal string'),
      wei: z.string().describe('Balance in wei, as an integer string'),
      ...usd,
      priceProblem,
    }),
    examples: [
      { args: { target: 'vitalik.eth' }, description: 'Balance on your default chain' },
      { args: { target: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }, options: { chain: 'base' }, description: 'Balance on Base' },
    ],
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const target = args.target ?? (await ownerAddress(undefined, chain)).address
      const balance = await getBalance({ target, chain, rpcUrl: options.rpc })
      return said(balance, { text: balanceText(balance), next: [everything(target)] })
    }),
  })

  cli.command('tokens', {
    description: 'Show ERC-20 balances: listed tokens held, and every token added with `ethmetal token add`',
    args: z.object({ target: targetArg }),
    options: z.object({ chain: chainOption, rpc: rpcOption, all: z.boolean().optional().describe('Include listed tokens at zero') }),
    alias: { chain: 'c' },
    mcp: readOnly,
    output: z.object({
      ...ownerSchema,
      tokens: z.array(
        z.object({
          address: z.string(),
          name: z.string(),
          symbol: z.string(),
          decimals: z.number(),
          balance: z.string().nullable().describe('Decimal string; null when the read failed'),
          raw: z.string().nullable().describe('Integer string in the smallest unit'),
          ...usd,
          verified: z.boolean().describe('On the bundled token list'),
          custom: z.boolean().describe('Added with `ethmetal token add`'),
        }),
      ),
      priceProblem,
    }),
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const owner = await ownerAddress(args.target, chain, options.rpc)
      const held = await getTokenBalances({ owner: owner.address, chain, rpcUrl: options.rpc, all: options.all })
      const data = { address: owner.address, ensName: owner.ensName, chain, ...held }
      return said(data, { text: tokensText(data), next: [everything(args.target ?? owner.address), { command: `token add <address>${onChain(chain)}`, description: "one that isn't listed" }] })
    }),
  })

  cli.command('nfts', {
    description: 'Show NFTs owned in the listed and added collections. Token ids need ERC-721 Enumerable',
    args: z.object({ target: targetArg }),
    options: z.object({ chain: chainOption, rpc: rpcOption }),
    alias: { chain: 'c' },
    mcp: readOnly,
    output: z.object({
      ...ownerSchema,
      collections: z.array(
        z.object({
          address: z.string(),
          name: z.string(),
          symbol: z.string(),
          count: z.string().nullable().describe('Null when the read failed: it may be held'),
          tokenIds: z.array(z.string()),
          enumerable: z.boolean(),
          verified: z.boolean(),
          custom: z.boolean(),
        }),
      ),
    }),
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const owner = await ownerAddress(args.target, chain, options.rpc)
      const data = { address: owner.address, ensName: owner.ensName, chain, collections: await getNftHoldings({ owner: owner.address, chain, rpcUrl: options.rpc }) }
      return said(data, { text: nftsText(data), next: [{ command: `nft add <address>${onChain(chain)}`, description: "a collection that isn't listed" }] })
    }),
  })

  const token = Cli.create('token', { description: 'Tokens you add to the bundled list (custom tokens)' })
  token.command('add', {
    description: 'Add a token by contract address. Its name, symbol and decimals are read from the chain',
    args: z.object({ address: z.string().describe('Token contract address') }),
    options: z.object({ chain: chainOption, rpc: rpcOption }),
    output: tokenSchema,
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const added = await addCustomToken(chain, args.address, options.rpc)
      return said(added, { text: `Added ${addedText(added)}, with ${count(added.decimals, 'decimal')}. It counts in your portfolio and your token balances from now on.`, next: [{ command: `tokens${onChain(chain)}`, description: "the account's balances" }] })
    }),
  })
  token.command('remove', {
    description: 'Remove an added token',
    args: z.object({ address: z.string().describe('Token contract address') }),
    options: z.object({ chain: chainOption }),
    output: tokenSchema,
    run: explained(({ args, options }) => {
      const removed = removeCustomToken(chainFrom(options.chain), args.address)
      return said(removed, `Removed ${addedText(removed)}. It no longer counts in your portfolio, unless it's on the bundled list.`)
    }),
  })
  token.command('list', {
    description: 'List added tokens',
    options: z.object({ chain: chainOption.describe('Only this chain (default: every chain)') }),
    mcp: readOnly,
    output: z.object({ tokens: z.array(tokenSchema) }),
    run: explained(({ options }) => {
      const tokens = customTokens().filter((t) => !options.chain || t.chainId === chains[options.chain].id)
      return said({ tokens }, tokens.length ? `You added ${count(tokens.length, 'token')}:\n\n${tokens.map((t) => `  ${addedText(t)}`).join('\n')}` : { text: "You haven't added any tokens. Balances and the portfolio look for the bundled ones.", next: [{ command: 'token add <address>', description: 'add one by its contract' }] })
    }),
  })

  const nft = Cli.create('nft', { description: 'NFT collections you add to the bundled list' })
  nft.command('add', {
    description: 'Add an ERC-721 collection by contract address',
    args: z.object({ address: z.string().describe('Collection contract address') }),
    options: z.object({ chain: chainOption, rpc: rpcOption }),
    output: nftSchema,
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const added = await addCustomNft(chain, args.address, options.rpc)
      return said(added, { text: `Added ${addedText(added)}. Its NFTs show among yours from now on.`, next: [{ command: `nfts${onChain(chain)}`, description: "the account's NFTs" }] })
    }),
  })
  nft.command('remove', {
    description: 'Remove an added collection',
    args: z.object({ address: z.string().describe('Collection contract address') }),
    options: z.object({ chain: chainOption }),
    output: nftSchema,
    run: explained(({ args, options }) => {
      const removed = removeCustomNft(chainFrom(options.chain), args.address)
      return said(removed, `Removed ${addedText(removed)}.`)
    }),
  })
  nft.command('list', {
    description: 'List added collections',
    options: z.object({ chain: chainOption.describe('Only this chain (default: every chain)') }),
    mcp: readOnly,
    output: z.object({ collections: z.array(nftSchema) }),
    run: explained(({ options }) => {
      const collections = customNfts().filter((c) => !options.chain || c.chainId === chains[options.chain].id)
      return said({ collections }, collections.length ? `You added ${count(collections.length, 'collection')}:\n\n${collections.map((c) => `  ${addedText(c)}`).join('\n')}` : { text: "You haven't added any collections. NFTs are looked for in the bundled ones.", next: [{ command: 'nft add <address>', description: 'add one by its contract' }] })
    }),
  })

  cli.command(token).command(nft)
}
