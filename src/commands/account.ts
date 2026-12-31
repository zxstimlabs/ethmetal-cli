import { Cli, z } from 'incur'
import { clearAccount, currentAccount, forgetRecent, recentAccounts, setAccount } from '../lib/account'
import { count, when } from '../lib/explain'
import { loadWallets } from '../lib/wallets'
import { explained, type Next, said } from './explain'
import { readOnly } from './shared'

const accountSchema = z.object({
  address: z.string().nullable().describe('The account, checksummed; null when none is set'),
  ensName: z.string().nullable().describe('The ENS name it was set from, if one was given'),
})

const recentSchema = z.object({ address: z.string(), ensName: z.string().nullable().describe('The ENS name it was last set from'), usedAt: z.string().describe('When it was last set as the account, ISO 8601') })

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
    const current = currentAccount()
    const address = current?.address ?? null
    const ensName = current?.ensName ?? null
    const data = { address, ensName }
    if (!address) return said(data, { text: 'No account is set. Sends, swaps and revokes are built from it, unsigned, for your wallet to sign.', next: [SET] })
    const label = loadWallets().find((w) => w.address === address)?.label
    return said(data, `The account is ${[label, ensName, address].filter(Boolean).join(', ')}. Sends, swaps and revokes are built from it.`)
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

account.command('recent', {
  description: 'List the addresses ethmetal acted as lately, the latest first',
  mcp: readOnly,
  output: z.object({ accounts: z.array(recentSchema) }),
  run: explained(() => {
    const accounts = recentAccounts()
    const [, previous] = accounts
    if (!accounts.length) return said({ accounts }, { text: 'No recent accounts yet. Each address set as the account is listed here.', next: [SET] })
    const lines = accounts.map((r) => `  ${r.address}${r.ensName ? `  ${r.ensName}` : ''}  ${when(Date.parse(r.usedAt) / 1000)}`)
    return said(
      { accounts },
      { text: `${count(accounts.length, 'recent account')}, the latest first:\n\n${lines.join('\n')}`, next: previous ? [{ command: `account set ${previous.ensName ?? previous.address}`, description: 'go back to the one before' }] : [] },
    )
  }),
})

account.command('forget', {
  description: "Take an address off the recent list. It stays the account, if it's the one set: `account clear` changes that",
  args: z.object({ target: z.string().describe('Its address, or the ENS name it was set from') }),
  output: recentSchema,
  run: explained(({ args }) => {
    const gone = forgetRecent(args.target)
    return said(gone, `Took ${gone.ensName ? `${gone.ensName}, ` : ''}${gone.address} off the recent accounts.`)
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
