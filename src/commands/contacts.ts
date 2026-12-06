import { Cli, z } from 'incur'
import { addContact, removeContact, searchContacts } from '../lib/contacts'
import { readOnly } from './shared'

const contactSchema = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string(),
  chain: z.number().nullable().describe('Chain id, or null for any chain'),
  metadata: z.object({ tags: z.array(z.string()), version: z.string(), note: z.string() }),
})

export const contacts = Cli.create('contacts', {
  description: 'Names for addresses: send to "alice" instead of 0x…, anywhere an address goes',
})

contacts.command('add', {
  description: 'Add a contact. An ENS name is resolved now, so a contact always holds an address',
  args: z.object({ name: z.string().describe('The name to use instead of the address'), address: z.string().describe('0x address or ENS name') }),
  options: z.object({
    chain: z.number().optional().describe('Chain id the address is for (default: any chain)'),
    tags: z.array(z.string()).optional().describe('A tag for searching'),
    note: z.string().optional().describe('A note about the contact'),
  }),
  output: contactSchema,
  examples: [{ args: { name: 'alice', address: 'alice.eth' }, options: { tags: ['friends'] } }],
  run: ({ args, options }) => addContact({ name: args.name, address: args.address, chain: options.chain ?? null, tags: options.tags, note: options.note }),
})

contacts.command('list', {
  description: 'List contacts, or search names, addresses, tags and notes',
  args: z.object({ query: z.string().optional().describe('Text to search for') }),
  mcp: readOnly,
  output: z.object({ contacts: z.array(contactSchema) }),
  run: ({ args }) => ({ contacts: searchContacts(args.query) }),
})

contacts.command('remove', {
  description: 'Remove a contact',
  args: z.object({ contact: z.string().describe('Name, address or id') }),
  output: contactSchema,
  run: ({ args }) => removeContact(args.contact),
})
