import { setAccount } from '../lib/account'
import { count } from '../lib/explain'
import { exact, shortAmount } from '../lib/money'
import { loadPortfolio, type Owner, type Portfolio, portfolioOwners } from '../lib/portfolio'
import { headline, portfolioText, valueText } from '../lib/portfolio-text'
import { addWallet, checkWalletAddress, checkWalletLabel, loadWallets, moveWallet, removeWallet, renameWallet, type Wallet } from '../lib/wallets'
import { ask, choose, type MenuState, p, run, validator, yes } from './kit'

/** Asks for a wallet to follow, and adds it. */
async function askWallet(): Promise<Wallet> {
  const address = await ask('Address or ENS name (resolved now)', { placeholder: 'vitalik.eth', validate: validator(checkWalletAddress) })
  const label = await ask('Label (blank: the ENS name, or a number)', { optional: true, validate: validator((v) => checkWalletLabel(v, { ensName: address })) })
  return run(`Adding ${label || address}…`, () => addWallet({ address, label: label || undefined }), (w) => `Added ${w.label}: ${w.address}`)
}

/** What the wallets hold, together or one of them, then one asset at a time. */
export async function portfolioMenu(): Promise<void> {
  if (!loadWallets().length) {
    p.log.info('You follow no wallets yet. Add any address or ENS name: ethmetal only looks, and never asks for a key.')
    await askWallet()
  }
  const wallets = loadWallets()
  const query = await choose<string | null>('Whose?', [
    ...(wallets.length > 1 ? [{ value: '', label: `All ${count(wallets.length, 'wallet')} together` }] : []),
    ...wallets.map((w) => ({ value: w.address, label: w.label, hint: w.address })),
    { value: null, label: 'Another address or ENS name…', hint: 'just to look' },
  ])
  const owners = await portfolioOwners(query ?? (await ask('Address, ENS name or contact', { placeholder: 'vitalik.eth' })))
  const portfolio = await run('Reading the portfolio…', () => loadPortfolio({ owners }), (r) => headline(r))
  p.note(portfolioText(portfolio, { narrow: true }), 'Portfolio')
  await assetsMenu(portfolio, owners)
}

/** One asset after another: where each is held. */
async function assetsMenu(portfolio: Portfolio, owners: readonly Owner[]): Promise<void> {
  if (!portfolio.assets.length) return
  for (;;) {
    const asset = await choose('Where is an asset held?', [
      { value: null, label: 'Back to the menu' },
      ...portfolio.assets.map((a) => ({ value: a, label: a.symbol, hint: `${shortAmount(a.amount, a.decimals)}, ${valueText(a.value)}` })),
    ])
    if (!asset) return
    const lines = asset.positions.flatMap((h) => [
      `${owners.length > 1 ? `${h.owner.label} on ` : ''}${h.asset.chain}: ${exact(h.amount, h.asset.decimals)} ${h.asset.symbol}, ${valueText(h.value)}`,
      ...(h.asset.address ? [`  ${h.asset.address}`] : []),
    ])
    p.note(lines.join('\n'), `${asset.symbol}: ${asset.name}`)
  }
}

/** The wallets followed: add, rename, reorder and remove them, or act as one. */
export async function walletsMenu(state: MenuState): Promise<void> {
  const wallets = loadWallets()
  if (wallets.length) p.note(wallets.map((w, i) => `${i + 1}. ${w.label}${w.address === state.account ? '  (the account)' : ''}\n   ${w.address}`).join('\n'), 'Wallets')
  else p.log.info('No wallets yet. Add any address or ENS name: ethmetal only looks, and never asks for a key.')
  const action = await choose('Wallets', [
    { value: 'add', label: 'Add a wallet…', hint: 'address or ENS name' },
    ...(wallets.length
      ? [
          { value: 'rename', label: 'Rename one…' },
          ...(wallets.length > 1 ? [{ value: 'move', label: 'Move one…', hint: 'to another place in the list' }] : []),
          { value: 'act', label: 'Act as one…', hint: 'sends, swaps and revokes are built from it' },
          { value: 'remove', label: 'Remove one…' },
        ]
      : []),
    { value: 'back', label: 'Back' },
  ])
  if (action === 'back') return
  if (action === 'add') {
    await askWallet()
    return
  }
  const wallet = await choose('Which wallet?', wallets.map((w) => ({ value: w, label: w.label, hint: w.address })))
  if (action === 'rename') {
    const label = await ask('New label', { initial: wallet.label, validate: validator((v) => checkWalletLabel(v, wallet)) })
    return p.log.success(`${wallet.label} is now called ${renameWallet(wallet.id, label).label}`)
  }
  if (action === 'move') {
    const place = await choose('To which place?', wallets.map((w, i) => ({ value: i + 1, label: `${i + 1}`, hint: w.id === wallet.id ? 'where it is' : `now ${w.label}` })), wallets.indexOf(wallet) + 1)
    moveWallet(wallet.id, place)
    return p.log.success(`${wallet.label} is number ${place} now`)
  }
  if (action === 'act') {
    await setAccount(wallet.address)
    return p.log.success(`Acting as ${wallet.label}: ${wallet.address}`)
  }
  if (!(await yes(`Stop following ${wallet.label} (${wallet.address})?`, false))) return
  removeWallet(wallet.id)
  p.log.success(`Removed ${wallet.label}. Nothing happened to the address itself.`)
}
