import { type Address, getAddress, isHex, pad, toEventSelector } from 'viem'
import type { ApprovalKind } from './approvals'
import { AppError } from './errors'
import { type Network, rpc } from './network'
import { report } from './progress'
import { TOO_MANY_RESULTS } from './rpc-transport'

// Every approval an address ever gave, from the chain's own events: the web
// app's search, which asked an indexer that's gone. Most public servers look
// at a few thousand blocks at a time, far too few for a whole chain, so this
// needs a server that takes the whole range: your own node, or a provider's.

const APPROVAL = toEventSelector('Approval(address,address,uint256)')
const APPROVAL_FOR_ALL = toEventSelector('ApprovalForAll(address,address,bool)')

export type ApprovalPair = { kind: ApprovalKind; token: Address; spender: Address }

/** How many times the blocks are halved in all, before giving up. */
const MOST_SPLITS = 64

type Range = { from: bigint; to: bigint }

/** The approvals an owner's events name, each pair once. They may be used up or revoked since. */
export async function searchApprovals(network: Network, owner: Address): Promise<ApprovalPair[]> {
  const { client } = network
  report(`Searching every approval ${owner} has given…`)
  let splits = 0
  const events = async ({ from, to }: Range): Promise<ApprovalPair[]> => {
    try {
      const logs = await rpc(() =>
        client.request({ method: 'eth_getLogs', params: [{ fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics: [[APPROVAL, APPROVAL_FOR_ALL], pad(owner)] }] }),
      )
      return logs.flatMap(({ address, topics }): ApprovalPair[] => {
        const spender = topics[2]
        // An ERC-721 approval of one token has a fourth topic, its id. It ends when the token moves.
        if (!spender || !isHex(spender) || topics.length !== 3) return []
        return [{ kind: topics[0] === APPROVAL ? 'erc20' : 'erc721-all', token: getAddress(address), spender: getAddress(`0x${spender.slice(26)}`) }]
      })
    } catch (error) {
      if (!(error instanceof AppError) || error.retryable) throw error
      // More than fits one answer: half the blocks may.
      if (TOO_MANY_RESULTS.test(error.message) && to > from && splits < MOST_SPLITS) {
        splits += 1
        const middle = (from + to) / 2n
        return [...(await events({ from, to: middle })), ...(await events({ from: middle + 1n, to }))]
      }
      throw new AppError('RPC_ERROR', `This server doesn't search a whole chain for approvals. ${error.message}`, {
        hint: `It takes your own node, or a provider that allows it: \`ethmetal rpc set ${network.chain} <url>\`. Without it, approvals to known spenders are still checked.`,
      })
    }
  }
  const pairs = await events({ from: 0n, to: await rpc(() => client.getBlockNumber()) })
  return [...new Map(pairs.map((p) => [`${p.kind} ${p.token} ${p.spender}`, p])).values()]
}
