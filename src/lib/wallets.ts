import { z } from 'incur'
import { getAddress, isAddress } from 'viem'
import { contactAddress } from './contacts'
import { AppError } from './errors'
import { parseTarget, resolveTarget } from './network'
import { plainText } from './plain-text'
import { readDoc, transact, writeDoc } from './store'

// The wallets the portfolio adds up: addresses to look at, each with a label,
// in the order the user keeps them. What's followed is the address: an ENS
// name is looked up once, when the wallet is added, and kept as a note. The
// account (account.ts) is separate: the one address transactions are built from.

const WalletSchema = z.object({
  id: z.string(),
  label: z.string(),
  address: z
    .string()
    .refine((a) => isAddress(a, { strict: false }), 'Not an address')
    .transform((a) => getAddress(a)),
  /** The ENS name it was added as, if it was. */
  ensName: z.string().nullable(),
  /** ISO 8601. */
  addedAt: z.string(),
})
const WalletsSchema = z.array(WalletSchema)

export type Wallet = z.infer<typeof WalletSchema>

/** Longer labels would push the numbers beside them off the screen. */
export const LABEL_MAX = 40

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function loadWallets(): Wallet[] {
  return readDoc('wallets', WalletsSchema, [])
}

/**
 * Checks a label before anything else is asked or looked up: labels stand in
 * for addresses, so one must be there, must not read as an address or as
 * someone else's ENS name, and must not be taken (in any case). `own` is the
 * wallet being renamed, or what's known of the one being added.
 */
export function checkWalletLabel(input: string, own: { id?: string; ensName?: string | null } = {}): string {
  const label = plainText(input)
  if (!label) throw new AppError('INVALID_INPUT', 'A wallet needs a label')
  if (label.length > LABEL_MAX) throw new AppError('INVALID_INPUT', `That label is ${label.length} characters long: ${LABEL_MAX} at most`)
  const isOwnName = own.ensName ? same(label, own.ensName) : false
  if (/^0x/i.test(label) || (label.includes('.') && !isOwnName)) {
    throw new AppError('INVALID_INPUT', `"${label}" would read as an address or an ENS name`, { hint: 'Pick a label without dots that does not start with 0x.' })
  }
  const taken = loadWallets().find((w) => w.id !== own.id && same(w.label, label))
  if (taken) throw new AppError('DUPLICATE', `${taken.label} is already the label of ${taken.address}`, { hint: 'Pick another label.' })
  return label
}

/** The label a wallet gets when none is given: the name it was added by, or the next free number. */
export function suggestedLabel(name: string | null, wallets: readonly Wallet[]): string {
  const free = (label: string) => !wallets.some((w) => same(w.label, label))
  if (name && name.length <= LABEL_MAX && free(name)) return name
  let n = wallets.length + 1
  while (!free(`Wallet ${n}`)) n++
  return `Wallet ${n}`
}

/** Refuses an address that's followed already. */
function refuseFollowed(address: string, wallets: readonly Wallet[]): void {
  const existing = wallets.find((w) => same(w.address, address))
  if (existing) throw new AppError('DUPLICATE', `${address} is already a wallet: ${existing.label}`)
}

/** Checks what was typed as a new wallet's address, as far as that goes without looking up a name: a typo, or one that's followed already. */
export function checkWalletAddress(input: string): void {
  const { address } = parseTarget(input, contactAddress)
  if (address) refuseFollowed(address, loadWallets())
}

/** Follows an address: a 0x address, an ENS name (looked up now) or a contact's name. */
export async function addWallet(input: { address: string; label?: string | undefined }): Promise<Wallet> {
  const typed = input.label?.trim()
  // A label that can't be used is refused before the network is asked, unless it may be the ENS name itself.
  if (typed && !same(typed, input.address.trim())) checkWalletLabel(typed)
  const { address, ensName, label: contact } = await resolveTarget(input.address, { findName: contactAddress })
  return transact(() => {
    const wallets = loadWallets()
    refuseFollowed(address, wallets)
    const label = typed ? checkWalletLabel(typed, { ensName }) : suggestedLabel(ensName ?? contact, wallets)
    const wallet: Wallet = { id: crypto.randomUUID(), label, address, ensName, addedAt: new Date().toISOString() }
    writeDoc('wallets', [...wallets, wallet])
    return wallet
  })
}

/** A wallet by label, address, ENS name or id (any case). */
export function findWallet(query: string): Wallet {
  const q = query.trim()
  const wallets = loadWallets()
  // A label wins over another wallet's ENS name.
  const found = wallets.find((w) => same(w.label, q)) ?? wallets.find((w) => w.id === q || same(w.address, q) || (w.ensName !== null && same(w.ensName, q)))
  if (found) return found
  throw new AppError('NOT_FOUND', `No wallet matches "${q}"`, { hint: 'Run `ethmetal wallets list`.' })
}

export function renameWallet(query: string, input: string): Wallet {
  return transact(() => {
    const wallet = findWallet(query)
    const renamed: Wallet = { ...wallet, label: checkWalletLabel(input, wallet) }
    writeDoc('wallets', loadWallets().map((w) => (w.id === wallet.id ? renamed : w)))
    return renamed
  })
}

/** Moves a wallet to a place in the list, counted from 1. Returns the list as it is then. */
export function moveWallet(query: string, position: number): Wallet[] {
  return transact(() => {
    const wallet = findWallet(query)
    const rest = loadWallets().filter((w) => w.id !== wallet.id)
    if (!Number.isInteger(position) || position < 1 || position > rest.length + 1) {
      throw new AppError('INVALID_INPUT', `There is no place ${position}: the list has ${rest.length + 1}`, { hint: 'Places are counted from 1.' })
    }
    const next = rest.toSpliced(position - 1, 0, wallet)
    writeDoc('wallets', next)
    return next
  })
}

/** Stops following a wallet. The address itself, and the account, are untouched. */
export function removeWallet(query: string): Wallet {
  return transact(() => {
    const wallet = findWallet(query)
    writeDoc('wallets', loadWallets().filter((w) => w.id !== wallet.id))
    return wallet
  })
}

/** A wallet's address by its label, for using labels where an address goes. */
export function walletAddress(label: string): { address: string; label: string } | undefined {
  const found = loadWallets().find((w) => same(w.label, label.trim()))
  return found ? { address: found.address, label: found.label } : undefined
}
