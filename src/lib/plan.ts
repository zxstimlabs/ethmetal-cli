import { type Address, formatEther, type Hex, serializeTransaction } from 'viem'
import { estimate, type Network, rpc } from './network'
import { report } from './progress'

// ethmetal is view-only: it holds no keys and signs nothing. A write (a send,
// a batch send, a swap, a revoke) comes out as a plan: the unsigned
// transactions to sign elsewhere, in order, as the web app's impersonator
// mode shows its transaction objects. Each is ready for a wallet that takes
// {to, value, data}; when ethmetal could estimate it, it also carries the
// nonce, gas and fees, and the serialized unsigned EIP-1559 transaction, for
// a signer that takes raw transactions (`cast wallet sign`, a hardware wallet).

/** One contract call or transfer, before it's prepared. */
export type Call = {
  to: Address
  value: bigint
  data: Hex
  /** What it does, in a sentence. */
  description: string
  /**
   * The index of an earlier call this one needs mined first (an approval).
   * Its gas can't be estimated until then: the simulation would revert.
   */
  needs?: number
}

export type UnsignedTransaction = {
  /** 1 for the first to sign and send. */
  step: number
  description: string
  chainId: number
  from: Address
  to: Address
  /** In wei. */
  value: string
  data: Hex
  /** Prepared fields: null when a step before it must be mined first, or estimation was skipped. */
  nonce: number | null
  gas: string | null
  maxFeePerGas: string | null
  maxPriorityFeePerGas: string | null
  /** The unsigned EIP-1559 transaction, serialized, when every field is known. */
  serialized: Hex | null
  /** Why the prepared fields are missing, if they are. */
  note: string | null
}

export type Plan = {
  chain: string
  chainId: number
  from: Address
  /** What the transactions do together, in a sentence. */
  summary: string
  transactions: UnsignedTransaction[]
}

/**
 * Prepares calls from `from`: the nonce each will have (the next one, then
 * one more for each step after), the fees, and each one's gas, which
 * simulates it, so a send that would fail says why now. Calls that need an
 * earlier one mined first keep their nonce but have no gas.
 */
export async function preparePlan(
  network: Network,
  from: Address,
  summary: string,
  calls: Call[],
  { estimateGas = true }: { estimateGas?: boolean } = {},
): Promise<Plan> {
  const { client, chainId } = network
  let nonce: number | null = null
  let fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | null = null
  if (estimateGas) {
    report('Reading the nonce and the network fee…')
    const [next, estimated] = await Promise.all([
      rpc(() => client.getTransactionCount({ address: from, blockTag: 'pending' })),
      rpc(() => client.estimateFeesPerGas({ type: 'eip1559' })),
    ])
    nonce = next
    fees = { maxFeePerGas: estimated.maxFeePerGas, maxPriorityFeePerGas: estimated.maxPriorityFeePerGas }
  }
  const transactions: UnsignedTransaction[] = []
  for (const [i, call] of calls.entries()) {
    const base = { step: i + 1, description: call.description, chainId, from, to: call.to, value: call.value.toString(), data: call.data }
    const stepNonce = nonce === null ? null : nonce + i
    if (!estimateGas || !fees || stepNonce === null) {
      transactions.push({ ...base, nonce: null, gas: null, maxFeePerGas: null, maxPriorityFeePerGas: null, serialized: null, note: 'Not estimated: the signing wallet fills in the nonce, gas and fees' })
      continue
    }
    const feeFields = { maxFeePerGas: fees.maxFeePerGas.toString(), maxPriorityFeePerGas: fees.maxPriorityFeePerGas.toString() }
    if (call.needs !== undefined) {
      transactions.push({
        ...base,
        nonce: stepNonce,
        gas: null,
        ...feeFields,
        serialized: null,
        note: `Gas can't be estimated until step ${call.needs + 1} is mined: let the signing wallet estimate it then`,
      })
      continue
    }
    if (calls.length > 1) report(`Simulating step ${i + 1} of ${calls.length}…`)
    else report('Simulating the transaction…')
    const gas = await estimate(() => client.estimateGas({ account: from, to: call.to, value: call.value, data: call.data }))
    const serialized = serializeTransaction({
      type: 'eip1559',
      chainId,
      nonce: stepNonce,
      to: call.to,
      value: call.value,
      data: call.data,
      gas,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    })
    transactions.push({ ...base, nonce: stepNonce, gas: gas.toString(), ...feeFields, serialized, note: null })
  }
  return { chain: network.chain, chainId, from, summary, transactions }
}

/**
 * A plan's transactions as JSON, to paste into a wallet or a script: each
 * step's chainId, from, to, value, data and, when estimated, nonce, gas and
 * fees (decimal strings, as wallets' JSON-RPC takes them after hex conversion).
 */
export function planJson(plan: Plan): string {
  return JSON.stringify(
    plan.transactions.map((t) => ({
      step: t.step,
      description: t.description,
      chainId: t.chainId,
      from: t.from,
      to: t.to,
      value: t.value,
      data: t.data,
      ...(t.nonce === null ? {} : { nonce: t.nonce }),
      ...(t.gas === null ? {} : { gas: t.gas }),
      ...(t.maxFeePerGas === null ? {} : { maxFeePerGas: t.maxFeePerGas, maxPriorityFeePerGas: t.maxPriorityFeePerGas }),
      ...(t.serialized === null ? {} : { serialized: t.serialized }),
    })),
    null,
    2,
  )
}

/** The most a step can cost in network fees, in ETH (gas times the fee cap), when it was estimated. */
export function maxNetworkFee(tx: UnsignedTransaction): string | null {
  if (tx.gas === null || tx.maxFeePerGas === null) return null
  return formatEther(BigInt(tx.gas) * BigInt(tx.maxFeePerGas))
}
