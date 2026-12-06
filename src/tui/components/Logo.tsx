import { Text } from 'ink'
import { MARK, NAME } from '../logo'

/** ETHmetal's logo in one line, for the app's header. */
export function Logo() {
  return (
    <Text>
      <Text inverse>{MARK}</Text> <Text bold>{NAME}</Text>
    </Text>
  )
}
