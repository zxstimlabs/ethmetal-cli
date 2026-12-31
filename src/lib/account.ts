import { z } from 'incur'
import { getAddress, isAddress } from 'viem'
import { type ChainName } from './chains'
import { contactAddress } from './contacts'
import { AppError } from './errors'
import { resolveTarget, type Target } from './network'
import { loadSettings, saveAccount } from './settings'
import { readDoc, transact, writeDoc } from './store'
import { walletAddress } from './wallets'

// The account: the address ethmetal acts as, view-only. Like the web app's
// impersonator connector, it needs no key: reads show that address's state,
// and writes come out as unsigned transactions from it, for a wallet to sign.

/**
 * The address a contact's name or a wallet's label stands for. When the two
 * differ on a name, neither is used: guessing could send to the wrong one.
 */
function savedAddress(name: string): { address: string; label: string } | undefined {
  const contact = contactAddress(name)
  const wallet = walletAddress(name)
  if (contact && wallet && contact.address.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new AppError('AMBIGUOUS', `"${name}" is both a contact (${contact.address}) and a wallet (${wallet.address})`, { hint: 'Use the address instead, or rename one of them.' })
  }
  return contact ?? wallet
}

/** An address from what someone typed: a 0x address, an ENS name, a contact's name or a wallet's label. */
export function resolveAddress(target: string, chain?: ChainName, rpcUrl?: string): Promise<Target> {
  // ENS lives on mainnet: a custom RPC is reused only when it's a mainnet one.
  return resolveTarget(target, { mainnetRpcUrl: chain === 'ethereum' ? rpcUrl : undefined, findName: savedAddress })
}

/** The saved account, if any, as a Target. */
export function currentAccount(): Target | undefined {
  const { account } = loadSettings()
  if (!account) return undefined
  const address = getAddress(account)
  return { address, ensName: recentAccounts().find((r) => r.address === address)?.ensName ?? null, label: null }
}

/**
 * The address a command is about: the one given, or else the saved account.
 * Fails with NO_ACCOUNT, and how to set one, when there's neither.
 */
export async function ownerAddress(target: string | undefined, chain: ChainName, rpcUrl?: string): Promise<Target> {
  if (target?.trim()) return resolveAddress(target, chain, rpcUrl)
  const account = currentAccount()
  if (account) return account
  throw new AppError('NO_ACCOUNT', 'No address given, and no account is set', {
    hint: 'Pass an address or ENS name, or set the account ethmetal acts as: `ethmetal account set <address>`.',
  })
}

/** Sets the account from an address, ENS name or contact. */
export async function setAccount(target: string): Promise<Target> {
  const resolved = await resolveAddress(target)
  transact(() => {
    remember(resolved)
    saveAccount(resolved.address)
  })
  return resolved
}

// ── The addresses acted as lately, as the web app's connect dialog lists them ─

const address = z.string().refine((a) => isAddress(a), 'Not an address').transform((a) => getAddress(a))
const RecentSchema = z.array(z.object({ address, ensName: z.string().nullable(), usedAt: z.string() }))
export type RecentAccount = z.infer<typeof RecentSchema>[number]

/** How many are kept. */
const MOST_RECENT = 20

/** The addresses ethmetal acted as, the latest first, each with the ENS name it was last set from. */
export function recentAccounts(): RecentAccount[] {
  return readDoc('recent-accounts', RecentSchema, [])
}

function remember({ address: used, ensName }: Target): void {
  const usedAt = new Date().toISOString()
  const known = recentAccounts()
  // An account set before this list was kept belongs on it too.
  const { account } = loadSettings()
  if (account && !known.some((r) => r.address === getAddress(account))) known.unshift({ address: getAddress(account), ensName: null, usedAt })
  const before = known.find((r) => r.address === used)
  const entry = { address: used, ensName: ensName ?? before?.ensName ?? null, usedAt }
  writeDoc('recent-accounts', [entry, ...known.filter((r) => r.address !== used)].slice(0, MOST_RECENT))
}

/** Takes an address off the list, by address or the ENS name it was set from. The account itself stays set. */
export function forgetRecent(target: string): RecentAccount {
  const wanted = target.trim().toLowerCase()
  return transact(() => {
    const known = recentAccounts()
    const found = known.find((r) => r.address.toLowerCase() === wanted || r.ensName?.toLowerCase() === wanted)
    if (!found) throw new AppError('NOT_FOUND', `${target.trim()} isn't among the recent accounts`)
    writeDoc('recent-accounts', known.filter((r) => r !== found))
    return found
  })
}

/** Forgets the account. */
export function clearAccount(): void {
  saveAccount(null)
}
