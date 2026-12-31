import { type Address, decodeFunctionResult, encodeFunctionData, erc20Abi, type Hex, multicall3Abi } from 'viem'
import { type Asset, ether } from './assets'
import type { ChainName } from './chains'
import { AppError } from './errors'
import { openNetwork, rpc } from './network'

// What addresses hold on one chain: ether and every known token, all read at
// one block with one eth_call an address, and one HTTP request for them all.

export type Holding = { asset: Asset; amount: bigint }

/** What one address holds on one chain. */
export type ChainBalances = {
  /** Ether, even at zero, then every token above zero. */
  holdings: Holding[]
  /** Tokens whose contract didn't answer. They may be held, so they're named, never taken for zero. */
  unreadable: Asset[]
  /** The block's time, in Unix seconds. */
  asOf: number
}

const MULTICALL3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11'
/** Reads in one eth_call. Servers limit a call's gas; this stays far under. */
const BUNDLE = 450

type Read = { target: Address; allowFailure: true; callData: Hex }

const readTime: Read = { target: MULTICALL3, allowFailure: true, callData: encodeFunctionData({ abi: multicall3Abi, functionName: 'getCurrentBlockTimestamp' }) }
const readEther = (owner: Address): Read => ({ target: MULTICALL3, allowFailure: true, callData: encodeFunctionData({ abi: multicall3Abi, functionName: 'getEthBalance', args: [owner] }) })
const readToken = (token: Address, owner: Address): Read => ({ target: token, allowFailure: true, callData: encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [owner] }) })

/** The number a read answered, or undefined when it failed or answered with something else. */
function numberFrom(answer: { success: boolean; returnData: Hex } | undefined): bigint | undefined {
  if (!answer?.success) return undefined
  try {
    return decodeFunctionResult({ abi: erc20Abi, functionName: 'balanceOf', data: answer.returnData })
  } catch {
    return undefined
  }
}

/** One result per address, by its checksummed form. One failing doesn't affect the others. */
export async function readChain(chain: ChainName, addresses: readonly Address[], tokens: readonly Asset[]): Promise<Map<Address, ChainBalances | AppError>> {
  const { client } = openNetwork(chain)
  const contracts = tokens.flatMap((asset) => (asset.address ? [{ asset, address: asset.address }] : []))
  const bundles = Array.from({ length: Math.max(1, Math.ceil(contracts.length / BUNDLE)) }, (_, i) => contracts.slice(i * BUNDLE, (i + 1) * BUNDLE))

  const readOne = async (owner: Address): Promise<ChainBalances> => {
    const answers = await Promise.all(
      bundles.map((bundle, i) =>
        rpc(() =>
          client.readContract({
            address: MULTICALL3,
            abi: multicall3Abi,
            functionName: 'aggregate3',
            args: [[...(i === 0 ? [readTime, readEther(owner)] : []), ...bundle.map((t) => readToken(t.address, owner))]],
          }),
        ),
      ),
    )
    const [first = []] = answers
    const asOf = numberFrom(first[0])
    const wei = numberFrom(first[1])
    if (asOf === undefined || wei === undefined) throw new AppError('RPC_ERROR', 'The server sent an answer without the ether balance', { retryable: true })
    const holdings: Holding[] = [{ asset: ether(chain), amount: wei }]
    const unreadable: Asset[] = []
    for (const [i, bundle] of bundles.entries()) {
      for (const [j, { asset }] of bundle.entries()) {
        const amount = numberFrom(answers[i]?.[i === 0 ? j + 2 : j])
        if (amount === undefined) unreadable.push(asset)
        else if (amount > 0n) holdings.push({ asset, amount })
      }
    }
    return { holdings, unreadable, asOf: Number(asOf) }
  }

  return new Map(
    await Promise.all(
      [...new Set(addresses)].map(async (owner): Promise<[Address, ChainBalances | AppError]> => {
        try {
          return [owner, await readOne(owner)]
        } catch (error) {
          if (error instanceof AppError) return [owner, error]
          throw error
        }
      }),
    ),
  )
}
