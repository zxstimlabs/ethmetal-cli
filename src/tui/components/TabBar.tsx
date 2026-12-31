import { Box, Text, useWindowSize } from 'ink'

type Props = {
  items: string[]
  active: number
  /** Prefix each item with the number key that selects it. */
  numbered?: boolean
}

/** A row of tabs. The active one is drawn inverse, like the web app's navbar. */
export function TabBar({ items, active, numbered = false }: Props) {
  const { columns } = useWindowSize()
  const labels = items.map((label, i) => `${numbered ? `${i + 1} ` : ''}${label}`)
  // Padded when there's room for it: a label, two spaces around it and one between, and the app's own padding.
  const roomy = labels.reduce((sum, l) => sum + l.length + 3, 0) <= columns - 1
  return (
    <Box columnGap={1} flexWrap="wrap">
      {items.map((label, i) => {
        const text = roomy || i === active ? ` ${labels[i] ?? ''} ` : (labels[i] ?? '')
        return i === active ? (
          <Text key={label} inverse bold>
            {text}
          </Text>
        ) : (
          <Text key={label} dimColor>
            {text}
          </Text>
        )
      })}
    </Box>
  )
}
