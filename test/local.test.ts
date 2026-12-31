import { describe, expect, test } from 'bun:test'
import { clearAccount, currentAccount, forgetRecent, ownerAddress, recentAccounts, setAccount } from '../src/lib/account'
import { parseAmount, parseTokenId } from '../src/lib/amounts'
import { parseRecipients } from '../src/lib/batch'
import { setRpcServer } from '../src/lib/chains'
import { addContact, contactAddress, findContact, removeContact, searchContacts } from '../src/lib/contacts'
import { usdValue } from '../src/lib/prices'
import { apiUrl, defaultChain, loadSettings, rpcUrlFor, saveAccount, setApiUrl, setDefaultChain, validateUrl } from '../src/lib/settings'
import { readDoc, writeDoc } from '../src/lib/store'
import { defaultSlippage, slippageToBps } from '../src/lib/swap'
import { findAsset, findNft, findToken, isNativeQuery, knownTokens } from '../src/lib/tokens'
import { z } from 'incur'
import { getAddress } from 'viem'
import { ALICE, BOB, errorCode, expectValue, USDC, useTempHome, VITALIK } from './helpers'

useTempHome()

describe('settings', () => {
  test('start empty, with ethereum as the default chain', () => {
    expect(loadSettings()).toEqual({})
    expect(defaultChain()).toBe('ethereum')
  })

  test('keep the default chain', () => {
    setDefaultChain('base')
    expect(defaultChain()).toBe('base')
  })

  test('use rpc.zxstim.com unless a chain has its own RPC, and an override over both', () => {
    setRpcServer(null)
    expect(rpcUrlFor('arbitrum')).toBe('https://rpc.zxstim.com/rpc/arbitrum')
    expect(rpcUrlFor('arbitrum', 'http://localhost:8545')).toBe('http://localhost:8545')
  })

  test('keep the ETHmetal API, with the environment over it', () => {
    expect(apiUrl()).toBeUndefined()
    setApiUrl('http://localhost:8000/')
    expect(apiUrl()).toBe('http://localhost:8000')
    process.env.ETHMETAL_API_URL = 'http://api.example'
    try {
      expect(apiUrl()).toBe('http://api.example')
    } finally {
      delete process.env.ETHMETAL_API_URL
    }
    setApiUrl(null)
    expect(apiUrl()).toBeUndefined()
  })

  test('refuse URLs that are not http or https', () => {
    expect(validateUrl('ftp://example.com')).not.toBeNull()
    expect(validateUrl('not a url')).not.toBeNull()
    expect(validateUrl('https://example.com')).toBeNull()
  })

  test('refuse a settings document in the wrong shape, without replacing it', () => {
    writeDoc('settings', { chain: 'solana' })
    expect(() => loadSettings()).toThrow(expect.objectContaining({ code: 'STORAGE_ERROR' }))
    expect(readDoc('settings', z.unknown(), null)).toEqual({ chain: 'solana' })
  })
})

describe('recent accounts', () => {
  test('are the addresses acted as, latest first, one entry each, and can be forgotten', async () => {
    await setAccount(VITALIK)
    await setAccount(BOB)
    await setAccount(ALICE)
    await setAccount(VITALIK)
    expect(recentAccounts().map((r) => r.address)).toEqual([VITALIK, ALICE, BOB].map((a) => getAddress(a)))
    expect(forgetRecent(BOB.toLowerCase()).address).toBe(getAddress(BOB))
    expect(await errorCode(Promise.try(() => forgetRecent(BOB)))).toBe('NOT_FOUND')
    // Forgetting the one in use leaves it the account.
    forgetRecent(VITALIK)
    expectValue(currentAccount()?.address).toBe(VITALIK)
  })

  test('include an account set before the list was kept', async () => {
    saveAccount(ALICE)
    expect(recentAccounts()).toEqual([])
    await setAccount(BOB)
    expect(recentAccounts().map((r) => r.address)).toEqual([BOB, ALICE].map((a) => getAddress(a)))
  })

  test('keep only the latest twenty', async () => {
    for (let i = 1; i <= 22; i++) await setAccount(`0x${i.toString(16).padStart(40, '0')}`)
    expect(recentAccounts()).toHaveLength(20)
    expectValue(recentAccounts()[0]?.address).toBe('0x0000000000000000000000000000000000000016')
  })
})

describe('the account', () => {
  test('is unset at first, and reads then need an address', async () => {
    expect(currentAccount()).toBeUndefined()
    expect(await errorCode(ownerAddress(undefined, 'ethereum'))).toBe('NO_ACCOUNT')
  })

  test('is kept checksummed, and an explicit address wins over it', async () => {
    await setAccount(VITALIK.toLowerCase())
    expectValue(currentAccount()?.address).toBe(VITALIK)
    expectValue((await ownerAddress(undefined, 'ethereum')).address).toBe(VITALIK)
    expectValue((await ownerAddress(ALICE, 'ethereum')).address).toBe(ALICE)
    clearAccount()
    expect(currentAccount()).toBeUndefined()
  })

  test('can be a contact', async () => {
    await addContact({ name: 'bob', address: BOB })
    expectValue((await setAccount('bob')).address).toBe(BOB)
  })
})

describe('contacts', () => {
  test('stand in for addresses', async () => {
    const alice = await addContact({ name: 'alice', address: ALICE, tags: ['friends'], note: 'from the meetup' })
    expectValue(alice.address).toBe(ALICE)
    expect(contactAddress('alice')).toEqual({ address: ALICE, label: 'alice' })
    expect(findContact(ALICE.toLowerCase()).name).toBe('alice')
    expect(searchContacts('meetup').map((c) => c.name)).toEqual(['alice'])
    expect(searchContacts('friends').map((c) => c.name)).toEqual(['alice'])
  })

  test('refuse duplicate names and addresses, and names that look like addresses', async () => {
    await addContact({ name: 'alice', address: ALICE })
    expect(await errorCode(addContact({ name: 'Alice', address: BOB }))).toBe('DUPLICATE')
    expect(await errorCode(addContact({ name: 'other', address: ALICE }))).toBe('DUPLICATE')
    expect(await errorCode(addContact({ name: '0xabc', address: BOB }))).toBe('INVALID_INPUT')
  })

  test('can be removed by name', async () => {
    await addContact({ name: 'alice', address: ALICE })
    expect(removeContact('alice').name).toBe('alice')
    expect(searchContacts()).toEqual([])
    expect(() => removeContact('alice')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }))
  })
})

describe('tokens', () => {
  test('come from the bundled list, by symbol or address', async () => {
    expect(knownTokens(1).length).toBeGreaterThan(300)
    const usdc = await findToken('ethereum', 'usdc')
    expect(usdc).toMatchObject({ address: USDC, symbol: 'USDC', decimals: 6 })
    expect((await findToken('ethereum', USDC.toLowerCase())).symbol).toBe('USDC')
  })

  test('include ETH as the native currency where a swap or batch takes one', async () => {
    expect(isNativeQuery('ethereum', 'eth')).toBe(true)
    expect(isNativeQuery('ethereum', '0x0000000000000000000000000000000000000000')).toBe(true)
    expect((await findAsset('ethereum', 'ETH')).decimals).toBe(18)
  })

  test('and collections, by symbol', async () => {
    expect((await findNft('ethereum', 'bayc')).name).toBe('Bored Ape Yacht Club')
  })

  test('say when a symbol is unknown', async () => {
    expect(await errorCode(findToken('ethereum', 'NOPE-NOT-A-TOKEN'))).toBe('NOT_FOUND')
  })
})

describe('amounts', () => {
  test('parse decimals in the token unit', () => {
    expect(parseAmount('1.5', 6, 'USDC')).toBe(1_500_000n)
    expect(parseAmount('.25', 18, 'ETH')).toBe(250_000_000_000_000_000n)
  })

  test('refuse zero, negatives, junk and too many decimals', () => {
    for (const bad of ['0', '-1', 'abc', '1.0000001', '']) expect(() => parseAmount(bad, 6, 'USDC')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
  })

  test('parse token ids', () => {
    expect(parseTokenId('0')).toBe(0n)
    expect(() => parseTokenId('1.5')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
  })

  test('are valued to the cent', () => {
    expect(usdValue(1_500_000n, 6, '1.00')).toBe('1.50')
    expect(usdValue(10n ** 18n, 18, '3456.789')).toBe('3456.78')
    expect(usdValue(1n, 18, '3000')).toBe('0.00')
    expect(usdValue(1n, 18, 'n/a')).toBeNull()
  })
})

describe('slippage', () => {
  test('defaults like the web app: stables 0.1, with a major 0.5, else 1.0', () => {
    expect(defaultSlippage('USDC', 'DAI')).toBe('0.1')
    expect(defaultSlippage('ETH', 'USDC')).toBe('0.5')
    expect(defaultSlippage('PEPE', 'SHIB')).toBe('1.0')
  })

  test('is in percent, up to 20', () => {
    expect(slippageToBps('0.5')).toBe(50)
    expect(() => slippageToBps('25')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
  })
})

describe('batch lines', () => {
  test('take addresses, names, commas or tabs, and skip comments and a header', () => {
    const text = ['address,amount', `${ALICE},1.5`, '# a comment', '', 'bob.eth\t2', 'carol , 0.1'].join('\n')
    expect(parseRecipients(text)).toEqual({
      valid: [
        { line: 2, recipient: ALICE, amount: '1.5' },
        { line: 5, recipient: 'bob.eth', amount: '2' },
        { line: 6, recipient: 'carol', amount: '0.1' },
      ],
      errors: [],
    })
  })

  test('say why a line is wrong', () => {
    const { errors } = parseRecipients(['0x1234,1', `${ALICE},abc`, ALICE, `${BOB},0`].join('\n'))
    expect(errors.map((e) => e.reason)).toEqual(['Invalid address', 'Invalid amount', 'Expected recipient,amount', 'Invalid amount'])
  })

  test('catch an NFT sent twice', () => {
    const { errors } = parseRecipients([`${ALICE},1`, `${BOB},1`].join('\n'), true)
    expect(errors).toEqual([{ line: 2, text: `${BOB},1`, reason: 'Token ID 1 is already sent on line 1' }])
  })
})
