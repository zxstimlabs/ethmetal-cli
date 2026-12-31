import { type Cli, z } from 'incur'
import { buildRevoke, buildRevokeAll, getApprovals, KNOWN_SPENDER_NAMES } from '../lib/approvals'
import { chainNames } from '../lib/chains'
import { approvalsText, planText } from '../lib/text'
import { explained, said, shellWord } from './explain'
import { chainFrom, chainOption, onChain, PLAN_HINT, planOptions, planShape, readOnly, rpcOption } from './shared'

const spenderOption = z.array(z.string()).optional().describe('Also check this spender (a contract address)')
const searchOption = z.boolean().optional().describe("Look through the chain's events for every approval ever given. Needs a server that searches a whole chain, such as your own node (`ethmetal rpc set`)")

export function registerApprovalCommands(cli: Cli.Cli) {
  cli.command('approvals', {
    description: `Show live token approvals: each listed and added token's allowance, and each known collection's ApprovalForAll, for ${KNOWN_SPENDER_NAMES} and any --spender. Unlimited ones first`,
    args: z.object({ target: z.string().optional().describe('0x address, ENS name or contact (default: the account)') }),
    options: z.object({ spender: spenderOption, search: searchOption, chain: chainOption, rpc: rpcOption }),
    alias: { chain: 'c' },
    mcp: readOnly,
    output: z.object({
      owner: z.string(),
      chain: z.enum(chainNames),
      chainId: z.number(),
      approvals: z.array(
        z.object({
          kind: z.enum(['erc20', 'erc721-all']).describe('An ERC-20 allowance, or an ApprovalForAll'),
          token: z.string(),
          tokenName: z.string(),
          tokenSymbol: z.string(),
          spender: z.string(),
          spenderName: z.string().nullable(),
          allowance: z.string().nullable().describe('Decimal, or "unlimited"; null for ApprovalForAll, or when the token doesn\'t say its decimals'),
          allowanceRaw: z.string().nullable(),
          unlimited: z.boolean(),
        }),
      ),
      unread: z
        .array(z.object({ kind: z.enum(['erc20', 'erc721-all']), token: z.string(), tokenSymbol: z.string(), spender: z.string(), spenderName: z.string().nullable() }))
        .describe("Approvals that couldn't be checked: they may be live"),
      checked: z.object({ tokens: z.number(), collections: z.number(), spenders: z.array(z.string()), searched: z.boolean().describe("Whether the chain's events were searched for every other approval") }),
    }),
    examples: [{ options: { spender: ['0x1111111254EEB25477B68fb85Ed929f73A960582'] }, description: "The account's, also checking 1inch's v5 router" }],
    hint: 'Any other approval can be revoked by naming it: ethmetal revoke <token> <spender>.',
    run: explained(async ({ args, options }) => {
      const chain = chainFrom(options.chain)
      const result = await getApprovals({ target: args.target, chain, spenders: options.spender, search: options.search, rpcUrl: options.rpc })
      const [first] = result.approvals
      const where = `${args.target ? ` --from ${shellWord(args.target)}` : ''}${onChain(chain)}`
      const extra = `${(options.spender ?? []).map((s) => ` --spender ${s}`).join('')}${options.search ? ' --search' : ''}`
      return said(result, {
        text: approvalsText(result),
        next: first
          ? [
              { command: `revoke ${first.token} ${first.spender}${where}`, description: 'revoke the first, unsigned' },
              ...(result.approvals.length > 1 ? [{ command: `revoke-all${where}${extra}`, description: 'revoke them all, unsigned' }] : []),
            ]
          : [],
      })
    }),
  })

  cli.command('revoke', {
    description: "Build a revoke, unsigned: approve(spender, 0) for an ERC-20 allowance, or setApprovalForAll(spender, false). It's checked to be live first",
    args: z.object({ token: z.string().describe('The token or collection (contract address)'), spender: z.string().describe('The spender or operator (contract address)') }),
    options: z.object({ kind: z.enum(['erc20', 'erc721-all']).optional().describe('Which approval (default: whichever is live)'), ...planOptions }),
    alias: { chain: 'c' },
    output: z.object(planShape),
    hint: PLAN_HINT,
    run: explained(async ({ args, options }) => {
      const plan = await buildRevoke({ chain: chainFrom(options.chain), from: options.from, targets: [{ token: args.token, spender: args.spender, kind: options.kind }], rpcUrl: options.rpc, estimateGas: options.estimate })
      return said(plan, planText(plan))
    }),
  })

  cli.command('revoke-all', {
    description: 'Build revokes, unsigned, for every live approval `ethmetal approvals` finds: one transaction each',
    options: z.object({ unlimitedOnly: z.boolean().optional().describe('Only the unlimited ones'), spender: spenderOption, search: searchOption, ...planOptions }),
    alias: { chain: 'c' },
    output: z.object(planShape),
    hint: PLAN_HINT,
    run: explained(async ({ options }) => {
      const plan = await buildRevokeAll({ chain: chainFrom(options.chain), from: options.from, unlimitedOnly: options.unlimitedOnly, spenders: options.spender, search: options.search, rpcUrl: options.rpc, estimateGas: options.estimate })
      return said(plan, planText(plan))
    }),
  })
}
