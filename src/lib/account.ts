import { getAddress } from 'viem'
import { type ChainName } from './chains'
import { contactAddress } from './contacts'
import { AppError } from './errors'
import { resolveTarget, type Target } from './network'
import { loadSettings, saveAccount } from './settings'

// The account: the address ethmetal acts as, view-only. Like the web app's
// impersonator connector, it needs no key: reads show that address's state,
// and writes come out as unsigned transactions from it, for a wallet to sign.

/** An address from what someone typed: a 0x address, an ENS name or a contact's name. */
export function resolveAddress(target: string, chain?: ChainName, rpcUrl?: string): Promise<Target> {
  // ENS lives on mainnet: a custom RPC is reused only when it's a mainnet one.
  return resolveTarget(target, { mainnetRpcUrl: chain === 'ethereum' ? rpcUrl : undefined, findName: contactAddress })
}

/** The saved account, if any, as a Target. */
export function currentAccount(): Target | undefined {
  const { account } = loadSettings()
  return account ? { address: getAddress(account), ensName: null, label: null } : undefined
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
  saveAccount(resolved.address)
  return resolved
}

/** Forgets the account. */
export function clearAccount(): void {
  saveAccount(null)
}
