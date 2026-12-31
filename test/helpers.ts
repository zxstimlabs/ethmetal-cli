import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'incur'
import { setRpcServer } from '../src/lib/chains'
import { AppError } from '../src/lib/errors'
import { forgetServers } from '../src/lib/rpc-transport'
import { setPublicServers } from '../src/lib/servers'
import { closeDatabase } from '../src/lib/store'
import { setPriceServer } from '../src/lib/token-prices'

/**
 * Parses JSON text, checked against a zod schema, so the result is typed
 * (JSON.parse gives `any`). Without a schema, the result is `unknown`.
 * Schemas made with z.looseObject keep the keys they don't name.
 */
export function parseJson(text: string): unknown
export function parseJson<T>(text: string, schema: z.ZodType<T>): T
export function parseJson(text: string, schema: z.ZodType = z.unknown()): unknown {
  return schema.parse(JSON.parse(text))
}

/**
 * Runs ethmetal's CLI in-process with --json, as an agent would, and parses
 * what it prints with parseJson: typed with a schema, `unknown` without.
 */
export async function runCli(argv: string[]): Promise<{ exit: number; data: unknown }>
export async function runCli<T>(argv: string[], schema: z.ZodType<T>): Promise<{ exit: number; data: T }>
export async function runCli(argv: string[], schema: z.ZodType = z.unknown()): Promise<{ exit: number; data: unknown }> {
  const { default: cli } = await import('../src/cli')
  let stdout = ''
  let exit = 0
  await cli.serve([...argv, '--json'], { stdout: (s) => (stdout += s), exit: (c) => (exit = c) })
  return { exit, data: parseJson(stdout, schema) }
}

/** Runs ethmetal's CLI in-process as a person at a terminal: what they read. */
export async function readCli(...argv: string[]): Promise<string> {
  const { default: cli } = await import('../src/cli')
  const tty = process.stdout.isTTY
  process.stdout.isTTY = true
  let stdout = ''
  try {
    await cli.serve(argv, { stdout: (s) => (stdout += s), exit: () => {} })
  } finally {
    process.stdout.isTTY = tty
  }
  return stdout
}

/**
 * The code a promise rejects with, to compare: the error's `code` when it has
 * one (an AppError's, say), the error as text when it doesn't, and 'no error'
 * when the promise resolves.
 */
export async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    return typeof code === 'string' ? code : String(error)
  }
  return 'no error'
}

/** The AppError a promise rejects with. Throws when it resolves, or rejects with anything else. */
export async function appError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('expected an AppError, but the promise resolved')
}

export const VITALIK = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
export const ALICE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
export const BOB = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'

/** USDC and WETH on mainnet: both on the bundled token list. */
export const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
export const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'

/**
 * Points ethmetal at a fresh, empty home folder for each test, so tests never
 * read or write the real ~/.ethmetal, with no terminal attached. Call at the
 * top of a test file.
 */
export function useTempHome() {
  let home = ''
  // No terminal on either end, as for an agent: nothing may prompt, even when `bun test` runs in one.
  const tty = { stdin: process.stdin.isTTY, stdout: process.stdout.isTTY }
  beforeAll(() => {
    process.stdin.isTTY = false
    process.stdout.isTTY = false
  })
  afterAll(() => {
    process.stdin.isTTY = tty.stdin
    process.stdout.isTTY = tty.stdout
  })
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'ethmetal-test-'))
    process.env.ETHMETAL_HOME = join(home, 'home')
    // Tests never reach a real server: a chain without a stand-in has none that answers.
    setRpcServer('http://127.0.0.1:1')
    setPublicServers({})
    setPriceServer('http://127.0.0.1:1')
    forgetServers()
    // Nor a real ETHmetal API.
    delete process.env.ETHMETAL_API_URL
  })
  afterEach(() => {
    closeDatabase()
    rmSync(home, { recursive: true, force: true })
    delete process.env.ETHMETAL_HOME
  })
  return { path: () => process.env.ETHMETAL_HOME ?? '' }
}

/**
 * expect() for a value bun:test would type too narrowly to compare, such as an
 * address typed `0x${string}` against a plain string.
 */
export const expectValue = (value: unknown) => expect(value)

/**
 * How long a slow test may run: one with a mock chain, several processes or a
 * UI flow. Pass it as test()'s third argument, or to setDefaultTimeout() in a
 * file where every test is slow.
 */
export const SLOW_TEST_MS = 60_000

/** How long a UI test waits for text to appear before it fails, showing the last frame. */
export const SCREEN_WAIT_MS = 20_000
