import { styleText } from 'node:util'
import * as clack from '@clack/prompts'
import type { Address } from 'viem'
import { currentAccount, setAccount } from '../lib/account'
import type { ChainName } from '../lib/chains'
import { withProgress } from '../lib/progress'
import { defaultChain } from '../lib/settings'
import { errorText } from '../tui/util'
import { wrapWords } from '../lib/text'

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

/** The columns clack puts before every line: the guide bar and two spaces. */
const GUTTER = 3
/** The columns a note's box takes around its title. */
const BOX = 8
/** Room for the spinner's timer, such as " [1m 5s]", after its last line. */
const TIMER = 8

/** Text wrapped to the terminal's width, less the gutter and `reserve` more columns. */
function fit(text: string, reserve = 0): string {
  return wrapWords(text, Math.max(20, (process.stdout.columns || 80) - GUTTER - reserve))
}

/**
 * clack's log, with each message wrapped to the terminal. clack writes a long
 * line as it is, and the terminal breaks it mid-word, without the guide bar.
 */
const log = {
  message: (message: string) => clack.log.message(fit(message)),
  info: (message: string) => clack.log.info(fit(message)),
  success: (message: string) => clack.log.success(fit(message)),
  warn: (message: string) => clack.log.warn(fit(message)),
  error: (message: string) => clack.log.error(fit(message)),
}

/** What the menus print, through clack: its log wrapped to the terminal, notes, and the first and last lines. */
export const p = {
  log,
  /** A box. clack makes it as wide as its title, so one that's too long for the terminal goes inside, where it wraps. */
  note: (message: string, title = '') => (title.length > (process.stdout.columns || 80) - BOX ? clack.note(`${title}\n\n${message}`) : clack.note(message, title)),
  intro: (title: string) => clack.intro(title),
  outro: (message: string) => clack.outro(message),
}

/** A spinner's last message, wrapped, with the guide bar on every line after the first: clack writes it as it is. */
function spinnerText(text: string): string {
  return fit(text, TIMER).split('\n').join(`\n${styleText('gray', clack.S_BAR)}  `)
}

/** A prompt's answer, or Back when it was cancelled. */
function answer<T>(value: T | typeof clack.CANCEL_SYMBOL): T {
  if (clack.isCancel(value)) throw new Back()
  return value
}

export type Choice<T> = { value: T; label: string; hint?: string | undefined }

/** clack's options, by position: its option type depends on the value's type, so the prompt picks an index. */
function indexed<T>(options: Choice<T>[]): { value: number; label: string; hint?: string }[] {
  return options.map((o, i) => ({ value: i, label: o.label, ...(o.hint ? { hint: o.hint } : {}) }))
}

export async function choose<T>(message: string, options: Choice<T>[], initialValue?: T): Promise<T> {
  const initial = initialValue === undefined ? -1 : options.findIndex((o) => o.value === initialValue)
  const index = answer(await clack.select<number>({ message, options: indexed(options), ...(initial >= 0 ? { initialValue: initial } : {}), maxItems: 12 }))
  const picked = options[index]
  if (!picked) throw new Back()
  return picked.value
}

/** How well an option matches what was typed, lowercase: its label itself, then its start, then any part, then the hint. Undefined when it doesn't. */
function matchRank({ label, hint }: { label: string; hint?: string }, typed: string): number | undefined {
  const name = label.toLowerCase()
  if (name === typed) return 0
  if (name.startsWith(typed)) return 1
  if (name.includes(typed)) return 2
  return hint?.toLowerCase().includes(typed) ? 3 : undefined
}

/**
 * Like choose, for a list too long to scroll, such as the tokens held: typing
 * narrows it to the options whose label or hint has what was typed, the best
 * match first, so Enter takes it. `other` is the way to something not listed:
 * first until something is typed, then last.
 */
export async function search<T>(message: string, options: Choice<T>[], other: Choice<T>): Promise<T> {
  const all = [other, ...options]
  const [last, ...rest] = indexed(all)
  /** Each text typed so far, by when: clack keeps its place by an option's value, so new values send it back to the top. */
  const typings: string[] = ['']
  const listed = (text: string) => {
    const typed = text.trim().toLowerCase()
    if (!typings.includes(typed)) typings.push(typed)
    const from = typings.indexOf(typed) * all.length
    const found = rest.flatMap((o) => {
      const rank = matchRank(o, typed)
      return rank === undefined ? [] : [{ o, rank }]
    })
    const matches = typed ? found.toSorted((a, b) => a.rank - b.rank).map((f) => f.o) : rest
    return (typed ? [...matches, ...(last ? [last] : [])] : [...(last ? [last] : []), ...matches]).map((o) => ({ ...o, value: from + o.value }))
  }
  const index = answer(
    await clack.autocomplete<number>({
      message,
      options() {
        return listed(this.userInput)
      },
      maxItems: 12,
      filter: () => true,
    }),
  )
  const picked = all[index % all.length]
  if (!picked) throw new Back()
  return picked.value
}

/** A check from the lib, which throws when the value is wrong, as a prompt's validate: what's wrong, or undefined. */
export function validator(check: (value: string) => unknown): (value: string) => string | undefined {
  return (value) => {
    try {
      check(value)
      return undefined
    } catch (error) {
      return errorText(error)
    }
  }
}

export type AskOptions = {
  /** An example, shown dim while the answer is empty. */
  placeholder?: string
  /** The answer to start from, editable. */
  initial?: string | undefined
  /** Whether an empty answer is accepted. */
  optional?: boolean
  /** The answer when it's left empty, shown as the placeholder. */
  fallback?: string
  validate?: (value: string) => string | undefined
}

/** A typed answer, trimmed. */
export async function ask(message: string, { placeholder, initial, optional = false, fallback, validate }: AskOptions = {}): Promise<string> {
  const hint = placeholder ?? fallback
  const value = answer(
    await clack.text({
      message,
      ...(hint ? { placeholder: hint } : {}),
      // So the answer shown afterwards is the fallback, not a blank.
      ...(fallback ? { defaultValue: fallback } : {}),
      ...(initial ? { initialValue: initial } : {}),
      validate: (v) => (!(v ?? '').trim() ? (optional || fallback ? undefined : 'Required') : validate?.(v ?? '')),
    }),
  )
  return value.trim() || (fallback ?? '')
}

export async function askFile(message: string): Promise<string> {
  return answer(await clack.path({ message }))
}

export async function yes(message: string, initialValue = true): Promise<boolean> {
  return answer(await clack.confirm({ message, initialValue }))
}

/**
 * Runs `fn` behind a spinner that says what's happening: `first` right away,
 * then the lib's progress messages, with the time it has taken. Ends with
 * `done` (or the last message), or the error, which it throws as Shown.
 */
export async function run<T>(first: string, fn: () => Promise<T>, done?: (result: T) => string): Promise<T> {
  const spinner = clack.spinner({ indicator: 'timer' })
  let last = first
  spinner.start(first)
  try {
    const result = await withProgress((message) => {
      last = message
      spinner.message(message)
    }, fn)
    spinner.stop(spinnerText(done ? done(result) : last.replace(/…$/, '')))
    return result
  } catch (error) {
    spinner.error(spinnerText(errorText(error)))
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
