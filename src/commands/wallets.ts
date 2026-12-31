import { Cli, z } from 'incur'
import { currentAccount } from '../lib/account'
import { columns, count } from '../lib/explain'
import { addWallet, findWallet, loadWallets, moveWallet, removeWallet, renameWallet, type Wallet } from '../lib/wallets'
import { explained, said, shellWord } from './explain'
import { readOnly } from './shared'

const walletSchema = z.object({
  label: z.string(),
  address: z.string(),
  ensName: z.string().nullable().describe('The ENS name it was added as. It was looked up once: the address is what is followed'),
  addedAt: z.string().describe('ISO 8601'),
})
const walletsSchema = z.object({ wallets: z.array(walletSchema).describe('In the order they are kept') })

const fields = ({ label, address, ensName, addedAt }: Wallet) => ({ label, address, ensName, addedAt })
const walletArg = z.string().describe('The wallet: its label, address or ENS name')

/** The wallets, one a line and numbered: the numbers are the places `wallets move` takes. */
const listed = (wallets: readonly Wallet[]) =>
  columns(wallets.map((w, i) => [`${i + 1}.`, w.label, w.address, w.ensName && w.ensName !== w.label ? `added as ${w.ensName}` : '']))

export const wallets = Cli.create('wallets', { description: 'The addresses you follow, each with a label. View-only: no keys' })

wallets.command('list', {
  description: 'List your wallets, in order',
  mcp: readOnly,
  output: walletsSchema,
  run: explained(() => {
    const all = loadWallets()
    const data = { wallets: all.map(fields) }
    if (all.length) return said(data, `${count(all.length, 'wallet')}:\n${listed(all)}`)
    const account = currentAccount()
    return said(data, {
      text: 'No wallets yet. Add any address or ENS name: ethmetal only looks, and never asks for a key.',
      next: [{ command: `wallets add ${account?.address ?? 'vitalik.eth'}`, description: account ? 'follow the account you act as' : 'follow an address' }],
    })
  }),
})

wallets.command('add', {
  description: 'Follow an address. View-only: ethmetal never asks for a key. An ENS name is looked up once, now, and its address is what is followed',
  args: z.object({ address: z.string().describe('0x address, ENS name or contact name') }),
  options: z.object({ label: z.string().optional().describe('What to call it (default: its name, or "Wallet" and a number)') }),
  alias: { label: 'l' },
  output: walletSchema,
  examples: [
    { args: { address: 'vitalik.eth' }, description: 'By ENS name' },
    { args: { address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }, options: { label: 'Savings' }, description: 'By address, with a label' },
  ],
  run: explained(async ({ args, options }) => {
    const wallet = await addWallet({ address: args.address, label: options.label })
    const total = loadWallets().length
    return said(fields(wallet), {
      text: `Added ${wallet.label}: ${wallet.address}. You follow ${count(total, 'wallet')} now.`,
      next: [{ command: total > 1 ? 'portfolio' : `portfolio ${shellWord(wallet.label)}`, description: total > 1 ? 'what they hold together' : 'what it holds' }],
    })
  }),
})

wallets.command('rename', {
  description: 'Give a wallet another label',
  args: z.object({ wallet: walletArg, label: z.string().describe('The new label') }),
  output: walletSchema,
  examples: [{ args: { wallet: 'vitalik.eth', label: 'Savings' } }],
  run: explained(({ args }) => {
    const before = findWallet(args.wallet)
    const wallet = renameWallet(before.id, args.label)
    return said(fields(wallet), `${before.label} is now called ${wallet.label}: ${wallet.address}.`)
  }),
})

wallets.command('move', {
  description: 'Move a wallet to another place in the list',
  args: z.object({ wallet: walletArg, place: z.coerce.number().int().describe('Its new place, counted from 1') }),
  output: walletsSchema,
  examples: [{ args: { wallet: 'Savings', place: 1 }, description: 'To the top' }],
  run: explained(({ args }) => {
    const { label } = findWallet(args.wallet)
    const all = moveWallet(args.wallet, args.place)
    return said({ wallets: all.map(fields) }, `${label} is number ${args.place} now:\n${listed(all)}`)
  }),
})

wallets.command('remove', {
  description: 'Stop following a wallet. Nothing happens to the address itself, or to the account',
  args: z.object({ wallet: walletArg }),
  output: walletSchema,
  run: explained(({ args }) => {
    const wallet = removeWallet(args.wallet)
    return said(fields(wallet), {
      text: `Removed ${wallet.label}: ${wallet.address}. Nothing happened to the address itself.`,
      next: [{ command: `wallets add ${wallet.address} --label ${shellWord(wallet.label)}`, description: 'follow it again' }],
    })
  }),
})
