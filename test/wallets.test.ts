import { afterEach, describe, expect, test } from 'bun:test'
import { z } from 'incur'
import { currentAccount, ownerAddress, setAccount } from '../src/lib/account'
import { addContact } from '../src/lib/contacts'
import { closeDatabase, MIGRATIONS, setMigrations, writeDoc } from '../src/lib/store'
import { addWallet, checkWalletLabel, findWallet, loadWallets, moveWallet, removeWallet, renameWallet, suggestedLabel } from '../src/lib/wallets'
import { ALICE, appError, BOB, errorCode, expectValue, readCli, runCli, useTempHome, VITALIK } from './helpers'

useTempHome()

/** A database as version 1 of ethmetal left it, with these settings. */
function fromVersion1(settings: unknown) {
  setMigrations(MIGRATIONS.slice(0, 1))
  writeDoc('settings', settings)
  closeDatabase()
  setMigrations(null)
}

const labels = () => loadWallets().map((w) => w.label)

describe('wallets', () => {
  test('are kept in order, checksummed, with a number for a label when none is given', async () => {
    await addWallet({ address: VITALIK.toLowerCase() })
    await addWallet({ address: ALICE, label: '  Savings ' })
    expect(loadWallets().map((w) => [w.label, w.address, w.ensName])).toEqual([
      ['Wallet 1', VITALIK, null],
      ['Savings', ALICE, null],
    ])
  })

  test('refuse an address already followed, naming the wallet that has it', async () => {
    await addWallet({ address: ALICE, label: 'Savings' })
    const error = await appError(addWallet({ address: ALICE.toLowerCase(), label: 'Other' }))
    expect(error.code).toBe('DUPLICATE')
    expect(error.message).toBe(`${ALICE} is already a wallet: Savings`)
    expect(labels()).toEqual(['Savings'])
  })

  test('refuse a label that is taken, blank, too long, or reads as an address or a name', async () => {
    await addWallet({ address: ALICE, label: 'Savings' })
    expect(await errorCode(addWallet({ address: BOB, label: 'savings' }))).toBe('DUPLICATE')
    for (const bad of ['0xabc', 'someone.eth', 'x'.repeat(41)]) expect(await errorCode(addWallet({ address: BOB, label: bad }))).toBe('INVALID_INPUT')
    expect(() => checkWalletLabel(' \u0007 ')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
    expect(labels()).toEqual(['Savings'])
    // Its own ENS name is a fine label.
    expect(checkWalletLabel('vitalik.eth', { ensName: 'vitalik.eth' })).toBe('vitalik.eth')
  })

  test('are called by the name they were added as, or the next free number', async () => {
    await addContact({ name: 'alice', address: ALICE })
    expect((await addWallet({ address: 'alice' })).label).toBe('alice')
    await addWallet({ address: BOB, label: 'Wallet 3' })
    const all = loadWallets()
    expect(suggestedLabel('vitalik.eth', all)).toBe('vitalik.eth')
    expect(suggestedLabel('ALICE', all)).toBe('Wallet 4')
    expect(suggestedLabel(null, all)).toBe('Wallet 4')
  })

  test('are found by label or address in any case, renamed, moved and removed', async () => {
    for (const [address, label] of [[VITALIK, 'One'], [ALICE, 'Two'], [BOB, 'Three']] as const) await addWallet({ address, label })
    expect(findWallet('two').address).toBe(findWallet(ALICE.toLowerCase()).address)

    expect(renameWallet('two', 'TWO').label).toBe('TWO')
    expect(() => renameWallet('TWO', 'one')).toThrow(expect.objectContaining({ code: 'DUPLICATE' }))

    expect(moveWallet('three', 1).map((w) => w.label)).toEqual(['Three', 'One', 'TWO'])
    expect(moveWallet('three', 3).map((w) => w.label)).toEqual(['One', 'TWO', 'Three'])
    for (const place of [0, 4, 1.5]) expect(() => moveWallet('three', place)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))

    expect(removeWallet(ALICE).label).toBe('TWO')
    expect(labels()).toEqual(['One', 'Three'])
    expect(() => findWallet('TWO')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }))
  })
})

describe('the account and wallets', () => {
  afterEach(() => setMigrations(null))

  test('an address saved before wallets existed becomes the first one, once, and stays the account', async () => {
    fromVersion1({ account: VITALIK, chain: 'base' })
    expect(loadWallets().map((w) => [w.label, w.address])).toEqual([['Wallet 1', VITALIK]])
    expectValue(currentAccount()?.address).toBe(VITALIK)

    removeWallet('Wallet 1')
    closeDatabase()
    expect(loadWallets()).toEqual([])
    expectValue(currentAccount()?.address).toBe(VITALIK)
  })

  test('without one saved, or with something else in its place, there are no wallets', () => {
    fromVersion1({ account: 'not an address' })
    expect(loadWallets()).toEqual([])
  })

  test('setting the account leaves the wallets alone, and removing a wallet leaves the account', async () => {
    await addWallet({ address: ALICE, label: 'Savings' })
    await setAccount('savings')
    expectValue(currentAccount()?.address).toBe(ALICE)
    removeWallet('Savings')
    expectValue(currentAccount()?.address).toBe(ALICE)
    await setAccount(BOB)
    expect(loadWallets()).toEqual([])
  })

  test('a label works where an address goes, unless a contact of that name is someone else', async () => {
    await addWallet({ address: ALICE, label: 'Savings' })
    expectValue((await ownerAddress('savings', 'ethereum')).address).toBe(ALICE)

    await addContact({ name: 'savings', address: BOB })
    const error = await appError(ownerAddress('savings', 'ethereum'))
    expect(error.code).toBe('AMBIGUOUS')
    expect(error.message).toContain(ALICE)
    expect(error.message).toContain(BOB)
  })
})

describe('ethmetal wallets', () => {
  const Wallets = z.object({ wallets: z.array(z.object({ label: z.string(), address: z.string() })) })

  test('gives agents the fields', async () => {
    expect(await runCli(['wallets', 'add', VITALIK, '--label', 'Main'], z.looseObject({}))).toMatchObject({ exit: 0, data: { label: 'Main', address: VITALIK, ensName: null } })
    await runCli(['wallets', 'add', ALICE])
    expect((await runCli(['wallets', 'move', 'Wallet 2', '1'], Wallets)).data.wallets.map((w) => w.label)).toEqual(['Wallet 2', 'Main'])
    expect(await runCli(['wallets', 'rename', 'Main', 'Cold'], z.looseObject({}))).toMatchObject({ data: { label: 'Cold', address: VITALIK } })
    await runCli(['wallets', 'remove', 'Cold'])
    expect((await runCli(['wallets', 'list'], Wallets)).data.wallets.map((w) => w.address)).toEqual([ALICE])
  })

  test('answers a person in sentences, with whole addresses and what to try next', async () => {
    const empty = await readCli('wallets', 'list')
    expect(empty).toContain('No wallets yet.')
    expect(empty).toContain('ethmetal wallets add vitalik.eth')

    expect(await readCli('wallets', 'add', VITALIK, '--label', 'Cold storage')).toContain(`Added Cold storage: ${VITALIK}. You follow 1 wallet now.`)
    await readCli('wallets', 'add', ALICE)
    expect(await readCli('wallets', 'list')).toBe(`2 wallets:\n  1.  Cold storage  ${VITALIK}\n  2.  Wallet 2      ${ALICE}\n`)
    // Quoted, so the suggested command works as it is.
    expect(await readCli('wallets', 'remove', 'cold storage')).toContain(`ethmetal wallets add ${VITALIK} --label 'Cold storage'`)
  })

  test('suggests following the account, when there is one', async () => {
    await setAccount(BOB)
    expect(await readCli('wallets', 'list')).toContain(`ethmetal wallets add ${BOB}`)
  })
})
