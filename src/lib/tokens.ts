import { z } from 'incur'
import { type Address, erc20Abi, erc721Abi, getAddress, isAddress, zeroAddress } from 'viem'
import nftList from '../data/nft-list.json'
import tokenList from '../data/token-list.json'
import { type ChainName, chains } from './chains'
import { CHECKED_TOKENS } from './checked-tokens'
import { AppError } from './errors'
import { answered, connect, rpc } from './network'
import { plainText } from './plain-text'
import { report } from './progress'
import { readDoc, transact, writeDoc } from './store'

// Tokens and NFT collections: the web app's bundled lists (Uniswap's default
// list and well-known collections; mainnet only), the checked tokens on every
// chain (checked-tokens.ts), plus ones the user adds, in
// the custom-tokens and custom-nfts documents (the web's "customTokens" and
// "customNfts"). The list's ETH entry (the zero address) is the native
// currency: swaps take it, balances read it with eth_getBalance.

export type TokenListToken = { chainId: number; address: Address; name: string; symbol: string; decimals: number }
export type NftCollection = { chainId: number; address: Address; name: string; symbol: string; standard: 'ERC721' }

/** The native currency, as the token list and the swap contracts write it. */
export const NATIVE_ADDRESS: Address = zeroAddress
/** The native-currency placeholder some token lists include instead. */
const NATIVE_SENTINEL = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

const isNative = (address: string) => address === NATIVE_ADDRESS || address.toLowerCase() === NATIVE_SENTINEL

/**
 * Entries whose address isn't valid are skipped: viem refuses a whole
 * multicall over one bad address, which would hide every balance.
 */
const BUNDLED: TokenListToken[] = tokenList.tokens
  .filter((t) => isAddress(t.address) && !isNative(t.address))
  .map((t) => ({ chainId: t.chainId, address: getAddress(t.address), name: t.name, symbol: t.symbol, decimals: t.decimals }))
const bundled = new Set(BUNDLED.map((t) => `${t.chainId} ${t.address}`))
/** The bundled list, then the checked tokens it doesn't have: all of those on Arbitrum and Base. */
const LIST_TOKENS: TokenListToken[] = [...BUNDLED, ...CHECKED_TOKENS.filter((t) => !bundled.has(`${t.chainId} ${t.address}`)).map(({ group: _group, ...t }) => t)]
const LIST_NFTS: NftCollection[] = nftList.collections
  .filter((c) => isAddress(c.address))
  .map((c) => ({ chainId: c.chainId, address: getAddress(c.address), name: c.name, symbol: c.symbol, standard: 'ERC721' }))

const address = z.string().refine((a) => isAddress(a), 'Not an address').transform((a) => getAddress(a))
const TokensSchema = z.array(z.object({ chainId: z.number(), address, name: z.string(), symbol: z.string(), decimals: z.number() }))
const NftsSchema = z.array(z.object({ chainId: z.number(), address, name: z.string(), symbol: z.string(), standard: z.literal('ERC721') }))

/** A name or symbol from a contract, which may say anything: no control or invisible characters, and not too long. */
const named = (text: string, max: number, otherwise: string) => plainText(text, max) || otherwise

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function customTokens(): TokenListToken[] {
  return readDoc('custom-tokens', TokensSchema, [])
}

export function customNfts(): NftCollection[] {
  return readDoc('custom-nfts', NftsSchema, [])
}

/** A contract address from what someone typed. */
export function checkAddress(input: string): Address {
  const value = input.trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(value) || !isAddress(value, { strict: false })) {
    throw new AppError('INVALID_INPUT', `${value || 'That'} isn't a valid 0x address (42 characters)`)
  }
  return getAddress(value)
}

export type KnownToken = TokenListToken & { verified: boolean; custom: boolean }
export type KnownNft = NftCollection & { verified: boolean; custom: boolean }

/** Every token for a chain: the list's, then custom ones the list doesn't have. */
export function knownTokens(chainId: number): KnownToken[] {
  const listed = LIST_TOKENS.filter((t) => t.chainId === chainId)
  const mine = customTokens().filter((t) => t.chainId === chainId)
  return [
    ...listed.map((t) => ({ ...t, verified: true, custom: mine.some((c) => same(c.address, t.address)) })),
    ...mine.filter((t) => !listed.some((l) => same(l.address, t.address))).map((t) => ({ ...t, verified: false, custom: true })),
  ]
}

export function knownNfts(chainId: number): KnownNft[] {
  const listed = LIST_NFTS.filter((c) => c.chainId === chainId)
  const mine = customNfts().filter((c) => c.chainId === chainId)
  return [
    ...listed.map((c) => ({ ...c, verified: true, custom: mine.some((m) => same(m.address, c.address)) })),
    ...mine.filter((c) => !listed.some((l) => same(l.address, c.address))).map((c) => ({ ...c, verified: false, custom: true })),
  ]
}

/** The native currency as a token: ETH at the zero address. */
export function nativeToken(chain: ChainName): TokenListToken {
  const { nativeCurrency, id } = chains[chain]
  return { chainId: id, address: NATIVE_ADDRESS, name: nativeCurrency.name, symbol: nativeCurrency.symbol, decimals: nativeCurrency.decimals }
}

/** Whether a query names the native currency: its symbol, or the zero address. */
export function isNativeQuery(chain: ChainName, query: string): boolean {
  const q = query.trim()
  return same(q, chains[chain].nativeCurrency.symbol) || isNative(q)
}

/** Finds a known ERC-20 token for a chain by address or symbol (any case); an unknown address is read from the chain. */
export async function findToken(chain: ChainName, query: string, rpcUrl?: string): Promise<TokenListToken> {
  const tokens = knownTokens(chains[chain].id)
  const q = query.trim()
  const byAddress = isAddress(q, { strict: false })
  const matches = byAddress ? tokens.filter((t) => same(t.address, q)) : tokens.filter((t) => same(t.symbol, q))
  const [only] = matches
  if (matches.length === 1 && only) return only
  if (matches.length > 1) {
    throw new AppError('AMBIGUOUS', `${matches.length} tokens are called ${q} on ${chain}`, {
      hint: `Use the contract address: ${matches.map((t) => t.address).join(', ')}`,
    })
  }
  if (byAddress) return lookupToken(chain, q, rpcUrl)
  throw new AppError('NOT_FOUND', `No known token is called ${q} on ${chain}`, {
    hint: 'Pass the contract address, or add it with `ethmetal token add`.',
  })
}

/** A token or the native currency, by symbol or address. */
export async function findAsset(chain: ChainName, query: string, rpcUrl?: string): Promise<TokenListToken> {
  return isNativeQuery(chain, query) ? nativeToken(chain) : findToken(chain, query, rpcUrl)
}

/** A token's name, symbol and decimals, read from its contract. */
export async function lookupToken(chain: ChainName, input: string, rpcUrl?: string): Promise<TokenListToken> {
  const contract = checkAddress(input)
  const { client, chainId } = await connect(chain, rpcUrl)
  report("Reading the token's name, symbol and decimals…")
  const [name, symbol, decimals] = await rpc(async () =>
    answered(
      await client.multicall({
        contracts: [
          { address: contract, abi: erc20Abi, functionName: 'name' },
          { address: contract, abi: erc20Abi, functionName: 'symbol' },
          { address: contract, abi: erc20Abi, functionName: 'decimals' },
        ],
        allowFailure: true,
      }),
    ),
  )
  if (symbol.status !== 'success' || decimals.status !== 'success') {
    throw new AppError('NOT_FOUND', `${contract} doesn't answer as a token (ERC-20) on ${chain}`, { hint: 'Check the address and the chain.' })
  }
  const known = named(symbol.result, 20, contract)
  return { chainId, address: contract, name: name.status === 'success' ? named(name.result, 60, known) : known, symbol: known, decimals: decimals.result }
}

/** Finds a known collection by address, symbol or name (any case); an unknown address is read from the chain. */
export async function findNft(chain: ChainName, query: string, rpcUrl?: string): Promise<NftCollection> {
  const q = query.trim()
  const byAddress = isAddress(q, { strict: false })
  const collections = knownNfts(chains[chain].id)
  const matches = byAddress ? collections.filter((c) => same(c.address, q)) : collections.filter((c) => same(c.symbol, q) || same(c.name, q))
  const [only] = matches
  if (matches.length === 1 && only) return only
  if (matches.length > 1) {
    throw new AppError('AMBIGUOUS', `${matches.length} collections are called ${q} on ${chain}`, { hint: `Use the contract address: ${matches.map((c) => c.address).join(', ')}` })
  }
  if (byAddress) return lookupNft(chain, q, rpcUrl)
  throw new AppError('NOT_FOUND', `No known NFT collection is called ${q} on ${chain}`, { hint: 'Pass the contract address, or add it with `ethmetal nft add`.' })
}

/** A collection's name and symbol, read from its contract. */
export async function lookupNft(chain: ChainName, input: string, rpcUrl?: string): Promise<NftCollection> {
  const contract = checkAddress(input)
  const { client, chainId } = await connect(chain, rpcUrl)
  report("Reading the collection's name and symbol…")
  const [name, symbol] = await rpc(async () =>
    answered(
      await client.multicall({
        contracts: [
          { address: contract, abi: erc721Abi, functionName: 'name' },
          { address: contract, abi: erc721Abi, functionName: 'symbol' },
        ],
        allowFailure: true,
      }),
    ),
  )
  if (name.status !== 'success' || symbol.status !== 'success') {
    throw new AppError('NOT_FOUND', `${contract} doesn't answer as an NFT collection (ERC-721) on ${chain}`, { hint: 'Check the address and the chain.' })
  }
  return { chainId, address: contract, name: named(name.result, 60, contract), symbol: named(symbol.result, 20, contract), standard: 'ERC721' }
}

export async function addCustomToken(chain: ChainName, input: string, rpcUrl?: string): Promise<TokenListToken> {
  const token = await lookupToken(chain, input, rpcUrl)
  transact(() => {
    const tokens = customTokens()
    if (tokens.some((t) => t.chainId === token.chainId && same(t.address, token.address))) {
      throw new AppError('DUPLICATE', `${token.symbol} is already added on ${chain}`)
    }
    writeDoc('custom-tokens', [...tokens, token])
  })
  return token
}

export function removeCustomToken(chain: ChainName, input: string): TokenListToken {
  const chainId = chains[chain].id
  return transact(() => {
    const tokens = customTokens()
    const found = tokens.find((t) => t.chainId === chainId && same(t.address, input.trim()))
    if (!found) throw new AppError('NOT_FOUND', `No added token has the address ${input} on ${chain}`)
    writeDoc('custom-tokens', tokens.filter((t) => t !== found))
    return found
  })
}

export async function addCustomNft(chain: ChainName, input: string, rpcUrl?: string): Promise<NftCollection> {
  const collection = await lookupNft(chain, input, rpcUrl)
  transact(() => {
    const nfts = customNfts()
    if (nfts.some((c) => c.chainId === collection.chainId && same(c.address, collection.address))) {
      throw new AppError('DUPLICATE', `${collection.name} is already added on ${chain}`)
    }
    writeDoc('custom-nfts', [...nfts, collection])
  })
  return collection
}

export function removeCustomNft(chain: ChainName, input: string): NftCollection {
  const chainId = chains[chain].id
  return transact(() => {
    const nfts = customNfts()
    const found = nfts.find((c) => c.chainId === chainId && same(c.address, input.trim()))
    if (!found) throw new AppError('NOT_FOUND', `No added collection has the address ${input} on ${chain}`)
    writeDoc('custom-nfts', nfts.filter((c) => c !== found))
    return found
  })
}
