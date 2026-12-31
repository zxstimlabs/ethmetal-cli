import { type Address, isAddress } from 'viem'
import { getAssetBalances, getNftHoldings, getTokenBalances } from '../lib/balances'
import { type BatchAsset, buildBatchSend, checkEach, parseRecipients } from '../lib/batch'
import { chains } from '../lib/chains'
import { loadContacts } from '../lib/contacts'
import { count } from '../lib/explain'
import { getHoldings } from '../lib/holdings'
import { readTextInput } from '../lib/input'
import { buildNftSend, buildSend, MESSAGE_MAX_BYTES } from '../lib/send'
import { amountProblem } from '../lib/spend'
import { addCustomNft, addCustomToken, checkAddress, customNfts, customTokens, removeCustomNft, removeCustomToken } from '../lib/tokens'
import { balanceLines, batchLines, parseErrorLines } from '../lib/text'
import { ask, askFile, choose, type MenuState, needAccount, p, run, search, validator, yes } from './kit'
import { showPlan } from './plan'

/** How much to send or sell: a number, a share of what's held, or max. */
export function askAmount(unit: string, available: string | undefined, what = ''): Promise<string> {
  const question = ['Amount', unit && `of ${unit}`, what].filter(Boolean).join(' ')
  return ask(available === undefined ? question : `${question} (${available} held: a number, a share like 50%, or max)`, { placeholder: '0.1', validate: amountProblem })
}

/** ETH and the tokens an address holds on the menu's chain. One that didn't answer is listed too, with a null balance: it may be held. */
export async function heldAssets(state: MenuState, owner: Address): Promise<{ address: Address; symbol: string; name: string; balance: string | null }[]> {
  const native = chains[state.chain].nativeCurrency.symbol
  return run(
    'Finding what you hold…',
    async () => {
      const [ether, held] = await Promise.all([getAssetBalances({ target: owner, chain: state.chain, assets: [native] }), getTokenBalances({ owner, chain: state.chain })])
      return [...ether, ...held.tokens.filter((t) => t.raw !== '0')]
    },
    (assets) => `${native} and ${count(assets.length - 1, 'token')}`,
  )
}

/**
 * A recipient: a contact, or a typed address, ENS name or contact name. A
 * contact is passed by name (names never read as an address or an ENS name),
 * so the plan says who it's for.
 */
async function pickRecipient(question = 'Send to'): Promise<string> {
  const contacts = loadContacts()
  const picked = contacts.length
    ? await choose(question, [{ value: '', label: 'Type an address, ENS name or contact…' }, ...contacts.map((c) => ({ value: c.name, label: c.name, hint: c.address }))])
    : ''
  return picked || ask('Address, ENS name or contact')
}

export async function balancesMenu(state: MenuState): Promise<void> {
  const target = state.account
    ? await choose('Balances of', [
        { value: state.account, label: 'The account', hint: state.account },
        { value: '', label: 'Another address, ENS name or contact…' },
      ])
    : ''
  const who = target || (await ask('Address, ENS name or contact', { placeholder: 'vitalik.eth' }))
  const data = await run(
    `Getting balances on ${state.chain}…`,
    () => getHoldings({ target: who, chain: state.chain }),
    (d) => `${d.native.balance} ${d.native.symbol} on ${state.chain}`,
  )
  p.note(balanceLines(data).join('\n'), data.native.ensName ?? (data.native.address === state.account ? 'The account' : 'Balances'))
  await addedAssetsMenu(state)
}

/** After balances: add a token or collection that isn't listed, or remove an added one. */
async function addedAssetsMenu(state: MenuState): Promise<void> {
  const chainId = chains[state.chain].id
  const added = [...customTokens().filter((t) => t.chainId === chainId), ...customNfts().filter((c) => c.chainId === chainId)]
  const next = await choose('Anything else?', [
    { value: 'done', label: 'Back to the menu' },
    { value: 'token', label: 'Add a token…', hint: 'by contract address' },
    { value: 'nft', label: 'Add an NFT collection…', hint: 'ERC-721, by contract address' },
    ...(added.length ? [{ value: 'remove', label: 'Remove an added token or collection…' }] : []),
  ])
  if (next === 'done') return
  if (next === 'remove') {
    const pick = await choose(
      'Remove which?',
      added.map((a) => ({ value: a, label: `${a.symbol} (${a.name})`, hint: a.address })),
    )
    const removed = 'standard' in pick ? removeCustomNft(state.chain, pick.address) : removeCustomToken(state.chain, pick.address)
    p.log.success(`Removed ${removed.name} (${removed.symbol})`)
    return
  }
  const address = await ask('Contract address', { validate: validator(checkAddress) })
  const result = await run('Reading the contract…', async () => {
    const asset = next === 'token' ? await addCustomToken(state.chain, address) : await addCustomNft(state.chain, address)
    return { name: asset.name, symbol: asset.symbol }
  })
  p.log.success(`Added ${result.name} (${result.symbol}). It shows in Balances from now on.`)
}

export type PickedToken = {
  /** Its address when it was picked, and what was typed when it wasn't. */
  query: string
  /** Its symbol, as far as it's known: empty for an address that was typed. */
  symbol: string
  balance?: string | undefined
}

/** One of the tokens held (and ETH, where it can be), or any other by symbol or address. */
export async function pickHeld(state: MenuState, from: Address, question: string, { ether }: { ether: boolean }): Promise<PickedToken> {
  const [native, ...tokens] = await heldAssets(state, from)
  const held = ether && native ? [native, ...tokens] : tokens
  const picked = await search(
    held.length ? `${question} Type to narrow the list` : question,
    held.map((t) => ({ value: t, label: t.symbol, hint: `${t.balance ?? "balance couldn't be read"} · ${t.name}` })),
    { value: null, label: 'Another token…', hint: 'symbol or contract address' },
  )
  if (picked) return { query: picked.address, symbol: picked.symbol, balance: picked.balance ?? undefined }
  const query = await ask('Token symbol or contract address', { placeholder: 'USDC' })
  return { query, symbol: isAddress(query, { strict: false }) ? '' : query.toUpperCase() }
}

export async function sendMenu(state: MenuState): Promise<void> {
  const from = await needAccount(state)
  const symbol = chains[state.chain].nativeCurrency.symbol
  const kind = await choose('What do you want to send?', [
    { value: 'native', label: symbol, hint: 'with a message, if you like' },
    { value: 'token', label: 'A token' },
    { value: 'nft', label: 'An NFT' },
  ])
  if (kind === 'nft') return sendNft(state, from)
  const token = kind === 'token' ? await pickHeld(state, from, 'Which token?', { ether: false }) : undefined
  const to = await pickRecipient()
  let available = token?.balance
  if (kind === 'native') {
    const [ether] = await run(`Reading the ${symbol} balance…`, () => getAssetBalances({ target: from, chain: state.chain, assets: [symbol] }), ([e]) => `${e?.balance ?? '?'} ${symbol} held`)
    available = ether?.balance
  }
  const amount = await askAmount(token ? token.symbol : symbol, available)
  const message =
    kind === 'native'
      ? await ask(`Message (optional): public on-chain, for good. Up to ${MESSAGE_MAX_BYTES} bytes`, {
          optional: true,
          validate: (v) => (new TextEncoder().encode(v).length > MESSAGE_MAX_BYTES ? `At most ${MESSAGE_MAX_BYTES} bytes` : undefined),
        })
      : ''
  const plan = await run('Building the send…', () => buildSend({ chain: state.chain, from, to, amount, token: token?.query, message: message || undefined }), () => 'Ready to sign in your wallet')
  await showPlan(plan)
}

const findOwned = (state: MenuState, from: Address) => run('Finding your NFTs…', () => getNftHoldings({ owner: from, chain: state.chain }), (n) => `${count(n.filter((c) => c.count !== '0').length, 'collection')} held`)

const askCollection = () => ask('Collection: contract address, symbol or name', { placeholder: 'BAYC' })

/** A collection to send many NFTs from: one with NFTs held, whose ids are shown for the lines to come, or any other. */
async function pickCollection(state: MenuState, from: Address): Promise<string> {
  const held = (await findOwned(state, from)).filter((c) => c.count !== '0')
  if (!held.length) return askCollection()
  const picked = await choose('Which collection?', [...held.map((c) => ({ value: c, label: c.name, hint: `${c.count ?? 'maybe some'} held` })), { value: null, label: 'Another…' }])
  if (!picked) return askCollection()
  if (picked.tokenIds.length) p.note(picked.tokenIds.map((id) => `#${id}`).join(' '), `Your ${picked.name}`)
  return picked.address
}

async function sendNft(state: MenuState, from: Address): Promise<void> {
  const owned = await findOwned(state, from)
  const pick = await choose('Which NFT?', [
    ...owned.flatMap((c) => c.tokenIds.map((id) => ({ value: { collection: c.address, tokenId: id }, label: `${c.name} #${id}`, hint: c.address }))),
    { value: null, label: 'Another…', hint: 'collection and token id' },
  ])
  const collection = pick?.collection ?? (await askCollection())
  const tokenId = pick?.tokenId ?? (await ask('Token id', { validate: (v) => (/^\d+$/.test(v.trim()) ? undefined : 'A whole number') }))
  const to = await pickRecipient()
  const plan = await run('Building the send…', () => buildNftSend({ chain: state.chain, from, to, collection, tokenId }), () => 'Ready to sign in your wallet')
  await showPlan(plan)
}

/** What each line of a batch holds. */
const lineFormat = (isNft: boolean, each: string | undefined) => (isNft ? 'recipient,tokenId' : each === undefined ? 'recipient,amount' : 'recipient')

/** A batch file to start from, as the web app offers one to download. The addresses are examples. */
const exampleLines = (isNft: boolean, each: string | undefined) =>
  [
    ['# One line each. Blank lines and # comments are skipped.', ''],
    ['0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', isNft ? ',42' : ',0.01'],
    ['alice.eth', isNft ? ',137' : ',0.05'],
  ].map(([who = '', what = '']) => `${who}${each === undefined ? what : ''}`)

/**
 * Recipients typed one line at a time, until a blank line. Each line is
 * checked as it's typed, and again with the lines before it (an NFT sent
 * twice), so a mistake is fixed on the spot instead of retyping every line.
 */
async function typedLines(isNft: boolean, each: string | undefined): Promise<string> {
  const lines: string[] = []
  for (;;) {
    const line = await ask(`Line ${lines.length + 1}: ${lineFormat(isNft, each)} (blank to finish)`, {
      optional: true,
      placeholder: isNft ? 'alice.eth,1234' : each === undefined ? 'alice.eth,0.1' : 'alice.eth',
      validate: (text) => parseRecipients([...lines, text].join('\n'), isNft, each).errors.find((e) => e.line === lines.length + 1)?.reason,
    })
    if (!line) return lines.join('\n')
    lines.push(line)
  }
}

export async function batchMenu(state: MenuState): Promise<void> {
  const from = await needAccount(state)
  const symbol = chains[state.chain].nativeCurrency.symbol
  const kind = await choose('Send what to many recipients, in one transaction?', [
    { value: 'native', label: symbol },
    { value: 'erc20', label: 'A token', hint: 'approves the BatchDistributor first, when needed' },
    { value: 'erc721', label: 'NFTs from one collection' },
  ])
  let asset: BatchAsset = { kind: 'native' }
  if (kind === 'erc20') asset = { kind: 'erc20', token: (await pickHeld(state, from, 'Which token?', { ether: false })).query }
  if (kind === 'erc721') asset = { kind: 'erc721', collection: await pickCollection(state, from) }
  const isNft = kind === 'erc721'
  const same = isNft ? '' : await ask('The same amount for everyone? Blank when each line has its own', { optional: true, validate: validator((v) => checkEach(v, false)) })
  const each = same || undefined
  const sources = [
    { value: 'file', label: 'A file', hint: `CSV or text: one "${lineFormat(isNft, each)}" per line` },
    { value: 'type', label: 'Type them here' },
    { value: 'example', label: 'Show me an example of a file' },
  ]
  let source = await choose('Recipients from', sources)
  while (source === 'example') {
    p.note(exampleLines(isNft, each).join('\n'), 'recipients.csv')
    source = await choose('Recipients from', sources)
  }
  const text = source === 'file' ? await readTextInput(await askFile('File of recipients')) : await typedLines(isNft, each)
  const { valid, errors } = parseRecipients(text, isNft, each)
  if (errors.length) {
    p.note(parseErrorLines(errors).join('\n'), `${errors.length} line${errors.length === 1 ? '' : 's'} can't be read`)
    p.log.warn('Fix them and try again: nothing was built.')
    return
  }
  if (!valid.length) {
    p.log.warn(`No recipients: write one "${lineFormat(isNft, each)}" per line.`)
    return
  }
  const approveMax = kind === 'erc20' ? await yes('If an approval is needed, approve any amount (not just this batch)?', false) : false
  const plan = await run(
    `Building a batch to ${valid.length} recipient${valid.length === 1 ? '' : 's'}…`,
    () => buildBatchSend({ chain: state.chain, from, text, asset, each, approveMax }),
    (b) => `${b.total} ${b.asset.symbol} to ${b.recipients.length} recipient${b.recipients.length === 1 ? '' : 's'}, fee ${b.fee} ${symbol}`,
  )
  p.note(batchLines(plan, symbol).join('\n'), 'Recipients')
  await showPlan(plan)
}
