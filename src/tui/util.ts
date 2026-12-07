import { withProgress } from '../lib/progress'

/**
 * Shows `first` right away, then the lib's progress messages as they come,
 * while `fn` runs. `setBusy` is the panel's loader message.
 */
export function track<T>(setBusy: (message: string) => void, first: string, fn: () => Promise<T>): Promise<T> {
  setBusy(first)
  return withProgress(setBusy, fn)
}

/** An error as one line for a status message, with its hint when it has one. */
export function errorText(error: unknown): string {
  if (error instanceof Error) {
    const hint = 'hint' in error && typeof error.hint === 'string' ? error.hint : undefined
    // Some messages (viem's) end in a full stop already.
    return hint ? `${error.message}${/[.!?]$/.test(error.message) ? '' : '.'} ${hint}` : error.message
  }
  return String(error)
}

export type Status = { tone: 'ok' | 'error' | 'info'; text: string } | undefined

export const toneColor = { ok: 'green', error: 'red', info: 'yellow' } as const
