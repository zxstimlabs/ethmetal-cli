import { useState } from 'react'
import type { Plan } from '../lib/plan'
import type { FormValues } from './components/Form'
import { errorText, track } from './util'

/** The optional field every form that builds transactions has: who they're from. */
export const FROM_FIELD = { key: 'from', label: 'From (blank: the account)', kind: 'text', optional: true } as const

/** A form value, trimmed, or undefined when blank. */
export const given = (values: FormValues, key: string): string | undefined => values[key]?.trim() || undefined

/**
 * A panel that builds transactions: a form, then the lib working (with its
 * progress), then the unsigned transactions to review. The form's last
 * values survive going back to it.
 */
export function usePlanFlow<P extends Plan>() {
  const [plan, setPlan] = useState<P>()
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const [values, setValues] = useState<FormValues>({})
  const run = async (submitted: FormValues, first: string, build: () => Promise<P>) => {
    setValues(submitted)
    setError(undefined)
    try {
      setPlan(await track(setBusy, first, build))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(undefined)
    }
  }
  return { plan, busy, error, values, run, back: () => setPlan(undefined) }
}
