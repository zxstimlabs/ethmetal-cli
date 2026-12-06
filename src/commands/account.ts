import { Cli, z } from 'incur'
import { clearAccount, currentAccount, setAccount } from '../lib/account'
import { readOnly } from './shared'

const accountSchema = z.object({
  address: z.string().nullable().describe('The account, checksummed; null when none is set'),
  ensName: z.string().nullable().describe('The ENS name it was set from, if one was given'),
})

export const account = Cli.create('account', {
  description:
    'The address ethmetal acts as, view-only, like the web app\'s impersonator: no key needed. Reads default to it, and transactions are built from it, unsigned, for your wallet to sign',
})

account.command('show', {
  description: 'Show the account',
  mcp: readOnly,
  output: accountSchema,
  run: () => ({ address: currentAccount()?.address ?? null, ensName: null }),
})

account.command('set', {
  description: 'Set the account: a 0x address, an ENS name (resolved now) or a contact',
  args: z.object({ target: z.string().describe('0x address, ENS name or contact name') }),
  output: accountSchema,
  examples: [{ args: { target: 'vitalik.eth' }, description: 'Act as vitalik.eth' }],
  run: async ({ args }) => {
    const resolved = await setAccount(args.target)
    return { address: resolved.address, ensName: resolved.ensName }
  },
})

account.command('clear', {
  description: 'Forget the account',
  output: accountSchema,
  run: () => {
    clearAccount()
    return { address: null, ensName: null }
  },
})
