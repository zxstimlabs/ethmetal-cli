/**
 * Text from outside (a token's symbol, a server's error) made safe to show on
 * one line: control characters would move the cursor or recolor the terminal,
 * and bidirectional ones can make an address read backwards.
 */
export function plainText(text: string, max = 200): string {
  const cleaned = text
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\p{Bidi_Control}/gu, '')
    .replace(/ {2,}/g, ' ')
    .trim()
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned
}
