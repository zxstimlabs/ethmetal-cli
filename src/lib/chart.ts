// A line chart in text, drawn with braille: each character is two dots wide
// and four high, so a line reads well in a few rows. Drawing is the only
// place a price becomes a floating-point number.

export type ChartPoint = { x: number; y: number }

const DOTS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
] as const

/** The line through the points as `height` rows of `width` characters, the highest value at the top. */
export function chartRows(points: readonly ChartPoint[], width: number, height: number): string[] {
  const columns = width * 2
  const rows = height * 4
  const cells = Array.from({ length: height }, () => Array.from({ length: width }, () => 0))
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const [left, right, low, high] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  // One value all along is a line across the middle.
  const across = (x: number) => (right === left ? 0 : Math.round(((x - left) / (right - left)) * (columns - 1)))
  const down = (y: number) => (high === low ? Math.floor(rows / 2) : Math.round(((high - y) / (high - low)) * (rows - 1)))
  const dot = (x: number, y: number) => {
    const row = cells[Math.floor(y / 4)]
    const bit = DOTS[y % 4]?.[x % 2]
    const at = Math.floor(x / 2)
    if (row && bit !== undefined) row[at] = (row[at] ?? 0) | bit
  }
  const dots = points.map((p) => ({ x: across(p.x), y: down(p.y) })).toSorted((a, b) => a.x - b.x)
  dots.forEach((to, i) => {
    const from = dots[i - 1] ?? to
    const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y), 1)
    for (let s = 0; s <= steps; s++) dot(Math.round(from.x + ((to.x - from.x) * s) / steps), Math.round(from.y + ((to.y - from.y) * s) / steps))
  })
  return cells.map((row) => String.fromCodePoint(...row.map((bits) => 0x2800 + bits)))
}
