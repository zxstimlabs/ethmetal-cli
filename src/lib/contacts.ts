import { z } from 'incur'
import { getAddress, isAddress } from 'viem'
import type { Contact } from '../types/contact'
import { AppError } from './errors'
import { resolveTarget } from './network'
import { readDoc, transact, writeDoc } from './store'

// The address book: the web app's "address-book" list, a document in the
// database. An ENS name is resolved when the contact is added, so a contact
// always holds an address, and duplicates are caught by address.

const ContactSchema: z.ZodType<Contact> = z.object({
  id: z.string(),
  address: z.string(),
  name: z.string(),
  chain: z.number().nullable(),
  metadata: z.object({ tags: z.array(z.string()), version: z.string(), note: z.string() }),
})
const ContactsSchema = z.array(ContactSchema)

export function loadContacts(): Contact[] {
  return readDoc('address-book', ContactsSchema, [])
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export type NewContact = {
  name: string
  /** A 0x address or an ENS name, resolved now. */
  address: string
  /** EVM chain id, or null for any chain. */
  chain?: number | null
  tags?: string[]
  note?: string | undefined
}

/**
 * Checks a new contact's name before anything else is asked or resolved: it
 * must be there, must not read as an address or an ENS name, and must not be
 * taken (in any case). Returns the name, trimmed.
 */
export function checkContactName(input: string): string {
  const name = input.trim()
  if (!name) throw new AppError('INVALID_INPUT', 'A contact needs a name')
  if (/^0x/i.test(name) || name.includes('.')) {
    throw new AppError('INVALID_INPUT', `"${name}" would read as an address or an ENS name`, { hint: 'Pick a name without dots that does not start with 0x.' })
  }
  const taken = loadContacts().find((c) => same(c.name, name))
  if (taken) throw new AppError('DUPLICATE', `${taken.name} (${taken.address}) is already in the address book`)
  return name
}

export async function addContact(input: NewContact): Promise<Contact> {
  const name = checkContactName(input.name)
  const { address, ensName } = await resolveTarget(input.address)
  const note = [input.note?.trim(), ensName && !input.note?.includes(ensName) ? `ENS: ${ensName}` : undefined].filter(Boolean).join(' · ')
  const contact: Contact = {
    id: crypto.randomUUID(),
    address,
    name,
    chain: input.chain ?? null,
    metadata: { tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean), version: '0.0.1', note },
  }
  transact(() => {
    const contacts = loadContacts()
    const existing = contacts.find((c) => same(c.address, address) || same(c.name, name))
    if (existing) throw new AppError('DUPLICATE', `${existing.name} (${existing.address}) is already in the address book`)
    writeDoc('address-book', [...contacts, contact])
  })
  return contact
}

/** A contact by id, address or name (any case). */
export function findContact(query: string): Contact {
  const q = query.trim()
  const matches = loadContacts().filter((c) => c.id === q || same(c.address, q) || same(c.name, q))
  if (matches.length === 1 && matches[0]) return matches[0]
  if (matches.length > 1) throw new AppError('AMBIGUOUS', `${matches.length} contacts match "${query}"`, { hint: 'Use the address instead.' })
  throw new AppError('NOT_FOUND', `No contact matches "${query}"`, { hint: 'Run `ethmetal contacts list`.' })
}

export function removeContact(query: string): Contact {
  return transact(() => {
    const contact = findContact(query)
    writeDoc('address-book', loadContacts().filter((c) => c.id !== contact.id))
    return contact
  })
}

/** The web app's search: name, address, tags or note, ignoring case. */
export function searchContacts(query = ''): Contact[] {
  const q = query.trim().toLowerCase()
  const contacts = loadContacts()
  if (!q) return contacts
  return contacts.filter(
    (c) =>
      c.name.toLowerCase().includes(q) ||
      c.address.toLowerCase().includes(q) ||
      c.metadata.tags.some((t) => t.toLowerCase().includes(q)) ||
      c.metadata.note.toLowerCase().includes(q),
  )
}

/** A contact's address by exact name, for using names where an address goes. */
export function contactAddress(name: string): { address: string; label: string } | undefined {
  const matches = loadContacts().filter((c) => same(c.name, name.trim()) && isAddress(c.address, { strict: false }))
  const [only] = matches
  return matches.length === 1 && only ? { address: getAddress(only.address), label: only.name } : undefined
}
