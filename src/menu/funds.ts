import { type Address, isAddress } from 'viem'
import { getBalance, getNftHoldings, getTokenBalances } from '../lib/balances'
import { type BatchAsset, buildBatchSend, parseRecipients } from '../lib/batch'
import { chains } from '../lib/chains'
import { loadContacts } from '../lib/contacts'
import { readTextInput } from '../lib/input'
import { buildNftSend, buildSend, MESSAGE_MAX_BYTES } from '../lib/send'
import { addCustomNft, addCustomToken, checkAddress, customNfts, customTokens, removeCustomNft, removeCustomToken } from '../lib/tokens'
import { balanceLines, batchLines, parseErrorLines } from './format'
import { ask, askFile, choose, type MenuState, needAccount, p, run, search, validator, yes } from './kit'
import { showPlan } from './plan'

/** A decimal amount above zero, or why it isn't one. */
export function checkAmount(text: string): string | undefined {
  const t = text.trim()
  return /^\d*\.?\d+$/.test(t) && Number(t) > 0 ? undefined : 'A positive amount, like 0.5'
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
    async () => {
      const native = await getBalance({ target: who, chain: state.chain })
      const [tokens, nfts] = await Promise.all([
        getTokenBalances({ owner: native.address, chain: state.chain }).catch(() => []),
        getNftHoldings({ owner: native.address, chain: state.chain }).catch(() => []),
      ])
      return { native, tokens, nfts }
    },
    (d) => `${d.native.balance} ${d.native.symbol} on ${state.chain}`,
  )
  p.note(balanceLines(data.native, data.tokens, data.nfts).join('\n'), data.native.ensName ?? (data.native.address === state.account ? 'The account' : 'Balances'))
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

export async function sendMenu(state: MenuState): Promise<void> {
  const from = await needAccount(state)
  const symbol = chains[state.chain].nativeCurrency.symbol
  const kind = await choose('What do you want to send?', [
    { value: 'native', label: symbol, hint: 'with a message, if you like' },
    { value: 'token', label: 'A token' },
    { value: 'nft', label: 'An NFT' },
  ])
  if (kind === 'nft') return sendNft(state, from)
  let token: string | undefined
  // What the amount is in: known unless a token is typed in by address.
  let unit: string = symbol
  if (kind === 'token') {
    const held = (await run('Finding your tokens…', () => getTokenBalances({ owner: from, chain: state.chain }), (t) => `${t.length} token${t.length === 1 ? '' : 's'} held`)).filter(
      (t) => t.raw !== null && t.raw !== '0',
    )
    const pick = await search(
      held.length ? 'Which token? Type to narrow the list' : 'Which token?',
      held.map((t) => ({ value: t, label: t.symbol, hint: `${t.balance ?? '?'} available · ${t.name}` })),
      { value: null, label: 'Another token…', hint: 'symbol or contract address' },
    )
    token = pick?.address ?? (await ask('Token symbol or contract address'))
    unit = pick?.symbol ?? (isAddress(token, { strict: false }) ? '' : token.toUpperCase())
  }
  const to = await pickRecipient()
  const amount = await ask(unit ? `Amount of ${unit}` : 'Amount', { placeholder: '0.1', validate: checkAmount })
  const message =
    kind === 'native'
      ? await ask(`Message (optional): public on-chain, for good. Up to ${MESSAGE_MAX_BYTES} bytes`, {
          optional: true,
          validate: (v) => (new TextEncoder().encode(v).length > MESSAGE_MAX_BYTES ? `At most ${MESSAGE_MAX_BYTES} bytes` : undefined),
        })
      : ''
  const plan = await run('Building the send…', () => buildSend({ chain: state.chain, from, to, amount, token, message: message || undefined }), () => 'Ready to sign in your wallet')
  await showPlan(plan)
}

async function sendNft(state: MenuState, from: Address): Promise<void> {
  const owned = await run('Finding your NFTs…', () => getNftHoldings({ owner: from, chain: state.chain }), (n) => `${n.filter((c) => c.count !== '0').length} collections held`)
  const pick = await choose('Which NFT?', [
    ...owned.flatMap((c) => c.tokenIds.map((id) => ({ value: { collection: c.address, tokenId: id }, label: `${c.name} #${id}`, hint: c.address }))),
    { value: null, label: 'Another…', hint: 'collection and token id' },
  ])
  const collection = pick?.collection ?? (await ask('Collection: contract address, symbol or name', { placeholder: 'BAYC' }))
  const tokenId = pick?.tokenId ?? (await ask('Token id', { validate: (v) => (/^\d+$/.test(v.trim()) ? undefined : 'A whole number') }))
  const to = await pickRecipient()
  const plan = await run('Building the send…', () => buildNftSend({ chain: state.chain, from, to, collection, tokenId }), () => 'Ready to sign in your wallet')
  await showPlan(plan)
}

/**
 * Recipients typed one line at a time, until a blank line. Each line is
 * checked as it's typed, and again with the lines before it (an NFT sent
 * twice), so a mistake is fixed on the spot instead of retyping every line.
 */
async function typedLines(isNft: boolean): Promise<string> {
  const lines: string[] = []
  for (;;) {
    const line = await ask(`Line ${lines.length + 1}: ${isNft ? 'recipient,tokenId' : 'recipient,amount'} (blank to finish)`, {
      optional: true,
      placeholder: isNft ? 'alice.eth,1234' : 'alice.eth,0.1',
      validate: (text) => parseRecipients([...lines, text].join('\n'), isNft).errors.find((e) => e.line === lines.length + 1)?.reason,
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
  if (kind === 'erc20') asset = { kind: 'erc20', token: await ask('Token symbol or contract address', { placeholder: 'USDC' }) }
  if (kind === 'erc721') asset = { kind: 'erc721', collection: await ask('Collection: contract address, symbol or name', { placeholder: 'BAYC' }) }
  const isNft = kind === 'erc721'
  const source = await choose('Recipients from', [
    { value: 'file', label: 'A file', hint: `CSV or text: one "recipient,${isNft ? 'tokenId' : 'amount'}" per line` },
    { value: 'type', label: 'Type them here' },
  ])
  const text = source === 'file' ? await readTextInput(await askFile('File of recipients')) : await typedLines(isNft)
  const { valid, errors } = parseRecipients(text, isNft)
  if (errors.length) {
    p.note(parseErrorLines(errors).join('\n'), `${errors.length} line${errors.length === 1 ? '' : 's'} can't be read`)
    p.log.warn('Fix them and try again: nothing was built.')
    return
  }
  if (!valid.length) {
    p.log.warn(`No recipients: write one "recipient,${isNft ? 'tokenId' : 'amount'}" per line.`)
    return
  }
  const approveMax = kind === 'erc20' ? await yes('If an approval is needed, approve any amount (not just this batch)?', false) : false
  const plan = await run(
    `Building a batch to ${valid.length} recipient${valid.length === 1 ? '' : 's'}…`,
    () => buildBatchSend({ chain: state.chain, from, text, asset, approveMax }),
    (b) => `${b.total} ${b.asset.symbol} to ${b.recipients.length} recipient${b.recipients.length === 1 ? '' : 's'}, fee ${b.fee} ${symbol}`,
  )
  p.note(batchLines(plan, symbol).join('\n'), 'Recipients')
  await showPlan(plan)
}
