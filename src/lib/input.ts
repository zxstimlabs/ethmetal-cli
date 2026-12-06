import { AppError } from './errors'

// Over MCP, stdin carries the protocol itself, so commands must not read it.

let stdinIsProtocol = false

/** Whether this process is serving MCP over stdio. */
export function isServingMcp(): boolean {
  return stdinIsProtocol
}

/** Called before serving MCP over stdio: stdin then belongs to the protocol. */
export function reserveStdinForProtocol(): void {
  stdinIsProtocol = true
}

/**
 * Text from a file, or from stdin for "-". Only on request: an agent's stdin
 * may be a pipe that's open but never written to, and reading it unasked
 * would hang.
 */
export async function readTextInput(path: string): Promise<string> {
  if (path === '-') {
    if (stdinIsProtocol) throw new AppError('INVALID_INPUT', "Over MCP, stdin carries the protocol: pass the recipients' file, or --recipients")
    const text = await Bun.stdin.text()
    if (!text.trim()) throw new AppError('INVALID_INPUT', 'Nothing was read from stdin')
    return text
  }
  const file = Bun.file(path)
  if (!(await file.exists())) throw new AppError('NOT_FOUND', `There is no file at ${path}`)
  return file.text()
}
