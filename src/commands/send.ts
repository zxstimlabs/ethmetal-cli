import { type Cli, z } from 'incur'
import { type BatchAsset, buildBatchSend, checkEach, parseRecipients } from '../lib/batch'
import { chains } from '../lib/chains'
import { AppError } from '../lib/errors'
import { readTextInput } from '../lib/input'
import { buildNftSend, buildSend, MESSAGE_MAX_BYTES } from '../lib/send'
import { batchLines, checkedLinesText, planText } from '../lib/text'
import { explained, said } from './explain'
import { chainFrom, PLAN_HINT, planOptions, planShape, readOnly } from './shared'

const recipientsSchema = z.array(z.object({ address: z.string(), name: z.string().nullable().describe('The ENS name or contact it was given as'), amount: z.string(), raw: z.string() }))

/** The batch's lines: --recipients, or the file (or stdin, for "-"). */
async function recipientsText(file: string | undefined, inline: string[] | undefined): Promise<string> {
  if (inline?.length) return inline.join('\n')
  if (!file) throw new AppError('INVALID_INPUT', 'No recipients: pass a file of "recipient,amount" lines (- for stdin), or --recipients')
  return readTextInput(file)
}

function batchAsset(token: string | undefined, nft: string | undefined): BatchAsset {
  if (token && nft) throw new AppError('INVALID_INPUT', 'Pass --token or --nft, not both')
  if (token) return { kind: 'erc20', token }
  if (nft) return { kind: 'erc721', collection: nft }
  return { kind: 'native' }
}

export function registerSendCommands(cli: Cli.Cli) {
  cli.command('send', {
    description: 'Build a send of ETH (the native currency) or a token, unsigned, from the account. The recipient can be an address, an ENS name or a contact',
    args: z.object({
      amount: z.string().describe('Decimal amount, e.g. 0.05, a share of what is held ("50%"), or "max"'),
      to: z.string().describe('Recipient: 0x address, ENS name or contact name'),
    }),
    options: z.object({
      token: z.string().optional().describe('Token symbol or contract address (default: the native currency)'),
      message: z.string().optional().describe(`Text to send with ETH as the transaction's data: public on-chain, for good. Up to ${MESSAGE_MAX_BYTES} bytes, not with a token`),
      ...planOptions,
    }),
    alias: { chain: 'c', message: 'm' },
    output: z.object(planShape),
    examples: [
      { args: { amount: '0.01', to: 'vitalik.eth' }, description: 'ETH, from the account, on your default chain' },
      { args: { amount: 'max', to: 'alice' }, description: 'All the ETH held, less what the network fee needs' },
      { args: { amount: '25', to: 'alice' }, options: { token: 'USDC', from: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }, description: 'USDC to a contact, from another address' },
    ],
    hint: PLAN_HINT,
    run: explained(async ({ args, options }) => {
      const plan = await buildSend({ chain: chainFrom(options.chain), from: options.from, to: args.to, amount: args.amount, token: options.token, message: options.message, rpcUrl: options.rpc, estimateGas: options.estimate })
      return said(plan, planText(plan))
    }),
  })

  cli.command('send-nft', {
    description: 'Build a send of an NFT (ERC-721 safeTransferFrom), unsigned, after checking the account owns it',
    args: z.object({
      collection: z.string().describe('Collection: contract address, symbol or name'),
      tokenId: z.string().describe('The token id'),
      to: z.string().describe('Recipient: 0x address, ENS name or contact name'),
    }),
    options: z.object(planOptions),
    alias: { chain: 'c' },
    output: z.object(planShape),
    examples: [{ args: { collection: 'BAYC', tokenId: '1234', to: 'alice' } }],
    hint: PLAN_HINT,
    run: explained(async ({ args, options }) => {
      const plan = await buildNftSend({ chain: chainFrom(options.chain), from: options.from, to: args.to, collection: args.collection, tokenId: args.tokenId, rpcUrl: options.rpc, estimateGas: options.estimate })
      return said(plan, planText(plan))
    }),
  })

  const eachOption = z.string().optional().describe('Give everyone this amount: the lines are then recipients alone')
  const lineHelp = 'One "recipient,amount" per line (for NFTs, "recipient,tokenId"); a recipient is a 0x address, an ENS name or a contact. Blank lines, # comments and an "address,…" header are skipped.'

  cli.command('batch', {
    description: `Build a batch send, unsigned: ETH, a token or NFTs to many recipients in one transaction, through the BatchDistributor (fee: its fee(), in ETH). Tokens get an approval step first when needed. ${lineHelp}`,
    args: z.object({ file: z.string().optional().describe('A file of recipients (CSV or text), or - for stdin') }),
    options: z.object({
      recipients: z.array(z.string()).optional().describe('A "recipient,amount" line, instead of a file'),
      token: z.string().optional().describe('Send this token (symbol or contract address) instead of ETH'),
      nft: z.string().optional().describe('Send NFTs from this collection (address, symbol or name); the lines carry token ids'),
      each: eachOption,
      approveMax: z.boolean().optional().describe('Approve the distributor for any amount of the token, not just this batch'),
      ...planOptions,
    }),
    alias: { chain: 'c', recipients: 'r' },
    output: z.object({
      ...planShape,
      asset: z.object({ kind: z.enum(['native', 'erc20', 'erc721']), address: z.string().nullable(), symbol: z.string(), decimals: z.number().nullable() }),
      recipients: recipientsSchema,
      total: z.string().describe('The sum sent (for NFTs, how many)'),
      totalRaw: z.string(),
      fee: z.string().describe("The distributor's fee, in ETH"),
      feeWei: z.string(),
    }),
    examples: [
      { args: { file: 'payroll.csv' }, options: { token: 'USDC' }, description: 'USDC to everyone in a CSV' },
      { options: { recipients: ['alice,0.1', 'bob.eth,0.2'] }, description: 'ETH to two recipients' },
      { args: { file: 'team.txt' }, options: { each: '50', token: 'USDC' }, description: '50 USDC each to a list of recipients' },
      { args: { file: 'drop.txt' }, options: { nft: 'BAYC' }, description: 'NFTs: lines of recipient,tokenId' },
    ],
    hint: PLAN_HINT,
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const plan = await buildBatchSend({
        chain,
        from: options.from,
        text: await recipientsText(args.file, options.recipients),
        asset: batchAsset(options.token, options.nft),
        each: options.each,
        approveMax: options.approveMax,
        rpcUrl: options.rpc,
        estimateGas: options.estimate,
      })
      return said(plan, planText(plan, batchLines(plan, chains[chain].nativeCurrency.symbol)))
    }),
  })

  cli.command('batch-check', {
    description: `Check a batch's lines without the network: which can be read, and why the rest can't. ${lineHelp}`,
    args: z.object({ file: z.string().optional().describe('A file of recipients (CSV or text), or - for stdin') }),
    options: z.object({
      recipients: z.array(z.string()).optional().describe('A "recipient,amount" line, instead of a file'),
      nft: z.boolean().optional().describe('The lines carry NFT token ids, not amounts'),
      each: eachOption,
    }),
    alias: { recipients: 'r' },
    mcp: readOnly,
    output: z.object({
      valid: z.array(z.object({ line: z.number(), recipient: z.string(), amount: z.string() })),
      errors: z.array(z.object({ line: z.number(), text: z.string(), reason: z.string() })),
    }),
    run: explained(async ({ args, options }) => {
      checkEach(options.each, options.nft ?? false)
      const result = parseRecipients(await recipientsText(args.file, options.recipients), options.nft ?? false, options.each)
      return said(result, checkedLinesText(result))
    }),
  })
}
