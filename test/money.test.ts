import { describe, expect, test } from 'bun:test'
import { dollars, exact, parsePrice, percent, type Price, priceText, shareText, shortAmount, valueOf } from '../src/lib/money'

const ONE = 10n ** 18n
const price = (text: string): Price => {
  const parsed = parsePrice(text)
  if (!parsed) throw new Error(`${text} isn't a price`)
  return parsed
}

describe('prices and values', () => {
  test('are read digit for digit, exponents too', () => {
    expect(price('1976.4994')).toEqual({ digits: 19_764_994n, scale: 4 })
    expect(price('3.7618e-6')).toEqual({ digits: 37_618n, scale: 10 })
    expect(price('1.5e+3')).toEqual({ digits: 1500n, scale: 0 })
    for (const bad of ['', '-1', '.5', '1.', 'NaN', '1,000', 'Infinity', '1e9999']) expect(parsePrice(bad)).toBeUndefined()
  })

  test('are exact where a double would round', () => {
    // 0.1 + 0.2, and more digits than a double holds.
    expect(valueOf(1n, 1, price('1')) + valueOf(2n, 1, price('1'))).toBe((3n * ONE) / 10n)
    expect(exact(valueOf(123_456_789_012_345_678_901n, 18, price('1.0000000000000001')), 18)).toBe('123.456789012345691246')
  })

  test('round down, never up', () => {
    expect(valueOf(1n, 18, price('0.9'))).toBe(0n)
    expect(valueOf(199n, 2, price('1'))).toBe((199n * ONE) / 100n)
  })
})

describe('as text', () => {
  test('exact amounts drop trailing zeros and nothing else', () => {
    expect([exact(1_500_000n, 6), exact(0n, 18), exact(1n, 18), exact(42n, 0)]).toEqual(['1.5', '0', '0.000000000000000001', '42'])
  })

  test('short amounts round down, group, and never read as nothing', () => {
    expect(shortAmount(8_250_499_999n, 6)).toBe('8,250.4999')
    expect(shortAmount(3_000_574_189_999n, 6)).toBe('3,000,574.18')
    expect(shortAmount(1n, 18)).toBe('<0.000001')
    expect(shortAmount(0n, 18)).toBe('0')
  })

  test('dollars go to the nearest cent, and a trace says so', () => {
    expect([dollars(1_234_565n * (ONE / 1000n)), dollars(0n), dollars(ONE / 1000n)]).toEqual(['$1,234.57', '$0.00', '<$0.01'])
  })

  test('small prices keep four figures', () => {
    expect([priceText(price('0.0000037618123')), priceText(price('0.5')), priceText(price('0.99985')), priceText(price('1585.379')), priceText(price('0'))]).toEqual([
      '$0.000003762',
      '$0.50',
      '$0.9999',
      '$1,585.38',
      '$0',
    ])
  })

  test('shares: one decimal in a list, and a small one is never 0%', () => {
    expect(percent(1n, 3n)).toBe('33.3333')
    expect(percent(1n, 0n)).toBeNull()
    expect([shareText(1n, 3n), shareText(1n, 10_000n), shareText(0n, 5n), shareText(5n, 5n)]).toEqual(['33.3%', '<0.1%', '0%', '100%'])
  })
})
