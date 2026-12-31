// Words for people, shared by the CLI, the app and the menus, so each says
// what happened the same way.

/** "3 wallets", "1 wallet". */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** "a, b and c". */
export function andList(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

/** "A, B and C", or "A, B, C and 4 more": for lists that may be long. */
export function someOf(items: readonly string[]): string {
  return items.length <= 4 ? andList(items) : `${items.slice(0, 3).join(', ')} and ${items.length - 3} more`
}

// Written here rather than by Intl, whose month names differ between systems: "Sep" on macOS, "Sept" on Linux.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n: number) => String(n).padStart(2, '0')

/** A time in Unix seconds on this computer's clock: "27 Dec 2026, 14:05". */
export function when(seconds: number): string {
  const date = new Date(seconds * 1000)
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${two(date.getHours())}:${two(date.getMinutes())}`
}

/** A time in Unix seconds in UTC, to the second: "15 Sep 2022, 06:42:59 UTC". For a moment on the chain, the same for everyone. */
export function utc(seconds: number): string {
  const date = new Date(seconds * 1000)
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${date.toISOString().slice(11, 19)} UTC`
}

/** Lines of columns, padded to line up: for lists a person reads. `right` lists the columns that line up on the right: numbers. */
export function columns(rows: readonly (readonly string[])[], { indent = '  ', right = [] }: { indent?: string; right?: readonly number[] } = {}): string {
  const widths = rows.reduce<number[]>((w, row) => row.map((cell, i) => Math.max(w[i] ?? 0, cell.length)), [])
  const pad = (cell: string, i: number) => (right.includes(i) ? cell.padStart(widths[i] ?? 0) : cell.padEnd(widths[i] ?? 0))
  return rows.map((row) => `${indent}${row.map(pad).join('  ')}`.trimEnd()).join('\n')
}
