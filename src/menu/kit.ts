import * as p from '@clack/prompts'
import type { Address } from 'viem'
import { currentAccount, setAccount } from '../lib/account'
import type { ChainName } from '../lib/chains'
import { withProgress } from '../lib/progress'
import { defaultChain } from '../lib/settings'
import { errorText } from '../tui/util'

// The building blocks of menu mode: prompts that go back on esc, a spinner
// that shows the lib's progress messages, and the state every menu sees.

/** Thrown when someone presses esc or ctrl+c at a prompt: back to the menu above. */
export class Back extends Error {
  constructor() {
    super('back')
  }
}

/** An error the spinner already showed. */
export class Shown extends Error {
  constructor(readonly original: unknown) {
    super(errorText(original))
  }
}

/** A prompt's answer, or Back when it was cancelled. */
function answer<T>(value: T | typeof p.CANCEL_SYMBOL): T {
  if (p.isCancel(value)) throw new Back()
  return value
}

export type Choice<T> = { value: T; label: string; hint?: string | undefined }

/** clack's options, by position: its option type depends on the value's type, so the prompt picks an index. */
function indexed<T>(options: Choice<T>[]): { value: number; label: string; hint?: string }[] {
  return options.map((o, i) => ({ value: i, label: o.label, ...(o.hint ? { hint: o.hint } : {}) }))
}

export async function choose<T>(message: string, options: Choice<T>[], initialValue?: T): Promise<T> {
  const initial = initialValue === undefined ? -1 : options.findIndex((o) => o.value === initialValue)
  const index = answer(await p.select<number>({ message, options: indexed(options), ...(initial >= 0 ? { initialValue: initial } : {}), maxItems: 12 }))
  const picked = options[index]
  if (!picked) throw new Back()
  return picked.value
}

export async function ask(
  message: string,
  { placeholder, initial, optional = false, validate }: { placeholder?: string; initial?: string | undefined; optional?: boolean; validate?: (v: string) => string | undefined } = {},
): Promise<string> {
  const value = answer(
    await p.text({
      message,
      ...(placeholder ? { placeholder } : {}),
      ...(initial ? { initialValue: initial } : {}),
      validate: (v) => (!optional && !(v ?? '').trim() ? 'Required' : validate?.(v ?? '')),
    }),
  )
  return value.trim()
}

export async function askFile(message: string): Promise<string> {
  return answer(await p.path({ message }))
}

export async function yes(message: string, initialValue = true): Promise<boolean> {
  return answer(await p.confirm({ message, initialValue }))
}

/**
 * Runs `fn` behind a spinner that says what's happening: `first` right away,
 * then the lib's progress messages, with the time it has taken. Ends with
 * `done` (or the last message), or the error, which it throws as Shown.
 */
export async function run<T>(first: string, fn: () => Promise<T>, done?: (result: T) => string): Promise<T> {
  const spinner = p.spinner({ indicator: 'timer' })
  let last = first
  spinner.start(first)
  try {
    const result = await withProgress((message) => {
      last = message
      spinner.message(message)
    }, fn)
    spinner.stop(done ? done(result) : last.replace(/…$/, ''))
    return result
  } catch (error) {
    spinner.error(errorText(error))
    throw new Shown(error)
  }
}

/** What every menu sees: the chain and the account, read fresh each time round the top menu. */
export type MenuState = {
  chain: ChainName
  /** The address ethmetal acts as, view-only; undefined when none is set. */
  account: Address | undefined
}

export function loadMenuState(): MenuState {
  return { chain: defaultChain(), account: currentAccount()?.address }
}

/**
 * The account, for an action that needs one. When none is set, offers to set
 * it right here (address, ENS name or contact) instead of failing.
 */
export async function needAccount(state: MenuState): Promise<Address> {
  if (state.account) return state.account
  p.log.info('No account is set. ethmetal acts as an address, view-only: it needs no key, and builds unsigned transactions from it for your wallet to sign.')
  const target = await ask('Account: address, ENS name or contact', { placeholder: 'vitalik.eth' })
  const resolved = await run(`Setting the account to ${target}…`, () => setAccount(target), (t) => `Acting as ${t.address}`)
  state.account = resolved.address
  return resolved.address
}

export { p }
