import { type Cli, z } from 'incur'
import { buildRevoke, buildRevokeAll, getApprovals, KNOWN_SPENDERS } from '../lib/approvals'
import { chainNames } from '../lib/chains'
import { chainFrom, chainOption, PLAN_HINT, planOptions, planShape, readOnly, rpcOption } from './shared'

const spenderOption = z.array(z.string()).optional().describe('Also check this spender (a contract address)')
const known = KNOWN_SPENDERS.map((s) => s.name.replace(/ \(.*\)$/, '')).join(', ')

export function registerApprovalCommands(cli: Cli.Cli) {
  cli.command('approvals', {
    description: `Show live token approvals: each listed and added token's allowance, and each known collection's ApprovalForAll, for ${known} and any --spender. Unlimited ones first`,
    args: z.object({ target: z.string().optional().describe('0x address, ENS name or contact (default: the account)') }),
    options: z.object({ spender: spenderOption, chain: chainOption, rpc: rpcOption }),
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
          allowance: z.string().nullable().describe('Decimal, or "unlimited"; null for ApprovalForAll'),
          allowanceRaw: z.string().nullable(),
          unlimited: z.boolean(),
        }),
      ),
      unread: z
        .array(z.object({ kind: z.enum(['erc20', 'erc721-all']), token: z.string(), tokenSymbol: z.string(), spender: z.string(), spenderName: z.string().nullable() }))
        .describe("Approvals that couldn't be checked: they may be live"),
      checked: z.object({ tokens: z.number(), collections: z.number(), spenders: z.array(z.string()) }),
    }),
    examples: [{ options: { spender: ['0x1111111254EEB25477B68fb85Ed929f73A960582'] }, description: "The account's, also checking 1inch's v5 router" }],
    hint: 'Any other approval can be revoked by naming it: ethmetal revoke <token> <spender>.',
    run: ({ args, options }) => getApprovals({ target: args.target, chain: chainFrom(options.chain), spenders: options.spender, rpcUrl: options.rpc }),
  })

  cli.command('revoke', {
    description: "Build a revoke, unsigned: approve(spender, 0) for an ERC-20 allowance, or setApprovalForAll(spender, false). It's checked to be live first",
    args: z.object({ token: z.string().describe('The token or collection (contract address)'), spender: z.string().describe('The spender or operator (contract address)') }),
    options: z.object({ kind: z.enum(['erc20', 'erc721-all']).optional().describe('Which approval (default: whichever is live)'), ...planOptions }),
    alias: { chain: 'c' },
    output: z.object(planShape),
    hint: PLAN_HINT,
    run: ({ args, options }) =>
      buildRevoke({ chain: chainFrom(options.chain), from: options.from, targets: [{ token: args.token, spender: args.spender, kind: options.kind }], rpcUrl: options.rpc, estimateGas: options.estimate }),
  })

  cli.command('revoke-all', {
    description: 'Build revokes, unsigned, for every live approval `ethmetal approvals` finds: one transaction each',
    options: z.object({ unlimitedOnly: z.boolean().optional().describe('Only the unlimited ones'), spender: spenderOption, ...planOptions }),
    alias: { chain: 'c' },
    output: z.object(planShape),
    hint: PLAN_HINT,
    run: ({ options }) =>
      buildRevokeAll({ chain: chainFrom(options.chain), from: options.from, unlimitedOnly: options.unlimitedOnly, spenders: options.spender, rpcUrl: options.rpc, estimateGas: options.estimate }),
  })
}
