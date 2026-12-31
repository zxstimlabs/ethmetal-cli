import { Cli, z } from 'incur'
import { clearAccount, currentAccount, setAccount } from '../lib/account'
import { loadWallets } from '../lib/wallets'
import { explained, type Next, said } from './explain'
import { readOnly } from './shared'

const accountSchema = z.object({
  address: z.string().nullable().describe('The account, checksummed; null when none is set'),
  ensName: z.string().nullable().describe('The ENS name it was set from, if one was given'),
})

const SET: Next = { command: 'account set vitalik.eth', description: 'an address, ENS name, contact or wallet label' }

export const account = Cli.create('account', {
  description:
    'The address ethmetal acts as, view-only, like the web app\'s impersonator: no key needed. Reads default to it, and transactions are built from it, unsigned, for your wallet to sign',
})

account.command('show', {
  description: 'Show the account',
  mcp: readOnly,
  output: accountSchema,
  run: explained(() => {
    const address = currentAccount()?.address ?? null
    const data = { address, ensName: null }
    if (!address) return said(data, { text: 'No account is set. Sends, swaps and revokes are built from it, unsigned, for your wallet to sign.', next: [SET] })
    const label = loadWallets().find((w) => w.address === address)?.label
    return said(data, `The account is ${label ? `${label}, ` : ''}${address}. Sends, swaps and revokes are built from it.`)
  }),
})

account.command('set', {
  description: 'Set the account: a 0x address, an ENS name (resolved now), a contact or a wallet label',
  args: z.object({ target: z.string().describe('0x address, ENS name, contact name or wallet label') }),
  output: accountSchema,
  examples: [{ args: { target: 'vitalik.eth' }, description: 'Act as vitalik.eth' }],
  run: explained(async ({ args }) => {
    const { address, ensName } = await setAccount(args.target)
    const followed = loadWallets().some((w) => w.address === address)
    return said(
      { address, ensName },
      {
        text: `Acting as ${ensName ? `${ensName}, ` : ''}${address}. Sends, swaps and revokes are built from it, unsigned.`,
        next: followed ? [] : [{ command: `wallets add ${ensName ?? address}`, description: 'follow it in your portfolio too' }],
      },
    )
  }),
})

account.command('clear', {
  description: 'Forget the account',
  output: accountSchema,
  run: explained(() => {
    clearAccount()
    return said({ address: null, ensName: null }, { text: 'Forgot the account. Your wallets are still followed.', next: [SET] })
  }),
})
