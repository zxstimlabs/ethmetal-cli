import { Text } from 'ink'
import { useEffect, useEffectEvent, useState } from 'react'
import { currentAccount, resolveAddress } from '../../lib/account'
import { getAssetBalances, getNftHoldings } from '../../lib/balances'
import { AppError } from '../../lib/errors'
import { andList, someOf } from '../../lib/explain'
import { shortAmount } from '../../lib/money'
import { useAppState } from '../state'

/** How long typing has to pause before the chain is asked. */
const PAUSE_MS = 400

/**
 * A line that's read again when `key` changes, once typing pauses. A name half
 * typed isn't an error worth showing: preparing the form says what's wrong.
 */
function useLine(key: string, read: () => Promise<string>): string {
  const [line, setLine] = useState<{ key: string; text: string }>()
  const latest = useEffectEvent(read)
  useEffect(() => {
    let current = true
    const show = (text: string) => {
      if (current) setLine({ key, text })
    }
    const load = () => {
      latest()
        .then(show)
        .catch((error: unknown) => show(error instanceof AppError && error.code === 'AMBIGUOUS' ? error.message : ''))
    }
    const timer = setTimeout(load, PAUSE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [key])
  return line?.key === key ? line.text : ''
}

/** What the sender holds of the assets a form names, as "1.5 ETH and 20 USDC held". */
export function Held({ assets, from }: { assets: readonly (string | undefined)[]; from: string | undefined }) {
  const { chain, account } = useAppState()
  const named = [...new Set(assets.flatMap((a) => (a?.trim() ? [a.trim()] : [])))]
  const text = useLine(JSON.stringify([chain, account?.address, from, named]), async () => {
    if (!named.length || !(from || currentAccount())) return ''
    const balances = await getAssetBalances({ target: from, chain, assets: named })
    return `${andList(balances.map((b) => `${shortAmount(BigInt(b.raw), b.decimals)} ${b.symbol}`))} held`
  })
  return (
    <Text dimColor wrap="truncate-end">
      {text || ' '}
    </Text>
  )
}

/** The NFTs the sender owns in the known collections, with their ids: what a form can send. */
export function OwnedNfts({ from }: { from: string | undefined }) {
  const { chain, account } = useAppState()
  const text = useLine(JSON.stringify([chain, account?.address, from]), async () => {
    const owner = from ? await resolveAddress(from, chain) : currentAccount()
    if (!owner) return ''
    const held = (await getNftHoldings({ owner: owner.address, chain })).filter((c) => c.count !== '0')
    if (!held.length) return 'No NFTs in the known collections'
    return `Owns ${someOf(held.flatMap((c) => (c.tokenIds.length ? c.tokenIds.map((id) => `${c.symbol} ${id}`) : [`${c.count ?? 'maybe some'} ${c.symbol}`])))}`
  })
  return (
    <Text dimColor wrap="truncate-end">
      {text || ' '}
    </Text>
  )
}
