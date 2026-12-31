import { z } from 'incur'
import { type ChainName, chainNames } from '../lib/chains'
import { defaultChain } from '../lib/settings'

/** MCP serves read-only commands without asking; the rest are write tools, which clients ask about. */
export const readOnly = { annotations: { readOnlyHint: true } } as const

export const chainOption = z.enum(chainNames).optional().describe('Chain to use (default: the one from `ethmetal settings chain`, or ethereum)')
export const rpcOption = z.url().optional().describe("RPC URL to use (default: the chain's custom RPC, else rpc.zxstim.com)")
export const fromOption = z.string().optional().describe('Address, ENS name, contact or wallet label to act as (default: the account from `ethmetal account set`)')
export const estimateOption = z
  .boolean()
  .default(true)
  .describe("Simulate each transaction and fill in its nonce, gas and fees; --no-estimate leaves them to the signing wallet")

/** The options every command that builds transactions takes. */
export const planOptions = { chain: chainOption, from: fromOption, rpc: rpcOption, estimate: estimateOption }

/** `--chain base`, for a suggested command, when it isn't the default chain. */
export const onChain = (chain: ChainName): string => (chain === defaultChain() ? '' : ` --chain ${chain}`)

/** The --chain option, or the default chain from settings. */
export function chainFrom(option: ChainName | undefined): ChainName {
  return option ?? defaultChain()
}

export const transactionSchema = z.object({
  step: z.number().describe('Sign and send them in this order: 1 first'),
  description: z.string(),
  chainId: z.number(),
  from: z.string(),
  to: z.string(),
  value: z.string().describe('In wei'),
  data: z.string(),
  nonce: z.number().nullable(),
  gas: z.string().nullable(),
  maxFeePerGas: z.string().nullable().describe('In wei'),
  maxPriorityFeePerGas: z.string().nullable().describe('In wei'),
  serialized: z.string().nullable().describe('The unsigned EIP-1559 transaction, serialized, when every field is known'),
  note: z.string().nullable(),
})

/** What every command that builds transactions returns: unsigned transactions, to sign elsewhere. */
export const planShape = {
  chain: z.string(),
  chainId: z.number(),
  from: z.string().describe('The account the transactions are from'),
  summary: z.string(),
  transactions: z.array(transactionSchema).describe('Unsigned: ethmetal holds no keys. Sign and send them in order with your wallet'),
}

export const planSchema = z.object(planShape)

/** Said after every command that builds transactions. */
export const PLAN_HINT =
  'ethmetal is view-only: it holds no keys and sends nothing. It prints unsigned transactions: sign and send them in order with your wallet (each has to, value and data; `serialized` is the whole unsigned transaction, for signers that take raw ones).'

export const tokenSchema = z.object({ chainId: z.number(), address: z.string(), name: z.string(), symbol: z.string(), decimals: z.number() })
