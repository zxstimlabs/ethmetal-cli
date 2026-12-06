import { Box, Text } from 'ink'
import { pages } from '../pages'
import { Panel } from './Panel'

const keys: [string, string][] = [
  [`1-${pages.length}`, 'switch page'],
  ['tab', 'next panel (shift+tab: previous)'],
  ['↑↓  j k', 'move in a list'],
  ['enter', 'select, or start typing in a field'],
  ['esc', 'stop typing, cancel a form, or close this list'],
  ['c', 'on unsigned transactions: copy them as JSON'],
  ['?', 'show or hide this list'],
  ['q', 'quit (ctrl+c works too)'],
]

export function Help() {
  return (
    <Panel title="Keys" active>
      <Box flexDirection="column">
        {keys.map(([key, action]) => (
          <Box key={key}>
            <Box width={10}>
              <Text bold>{key}</Text>
            </Box>
            <Text>{action}</Text>
          </Box>
        ))}
      </Box>
      <Text dimColor>While you type in a field, letters and digits go into it. Tab and esc still work.</Text>
      <Text dimColor>ethmetal holds no keys: sends, swaps and revokes come out as unsigned transactions, for your wallet to sign.</Text>
      <Text dimColor>In a shell, ethmetal help lists every command, and ethmetal help swap shows one with its options.</Text>
    </Panel>
  )
}
