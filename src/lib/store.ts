import { Database } from 'bun:sqlite'
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { z } from 'incur'
import { getAddress, isAddress } from 'viem'
import { RELEASE_BUILD, VERSION } from '../version'
import { AppError } from './errors'

/**
 * Where ethmetal keeps its data: $ETHMETAL_HOME, or ~/.ethmetal. A dev build
 * (not from `bun run build:all`) uses ~/.ethmetal-dev instead, so it never
 * touches an installed ethmetal's data or upgrades its database. Everything is
 * in one SQLite database there, ethmetal.db:
 *
 *   documents   one JSON document per key, like the web app's localStorage
 *               keys: settings, address-book, custom-tokens, custom-nfts; the
 *               addresses acted as lately, recent-accounts; and
 *               wallets, the addresses the portfolio adds up
 *
 * ethmetal holds no keys: it is view-only, like the web app's impersonator.
 * Every read-then-write runs in one transaction (`transact`, `updateDoc`), so
 * the app, the menus and the CLI can write at once without losing a change.
 * The database has a version: a newer ethmetal upgrades it with the
 * MIGRATIONS it hasn't had, and an older one leaves a newer database alone.
 */
export function ethmetalHome(): string {
  return process.env.ETHMETAL_HOME || join(homedir(), RELEASE_BUILD ? '.ethmetal' : '.ethmetal-dev')
}

export type StoreDoc =
  | 'settings'
  | 'recent-accounts'
  | 'wallets'
  | 'address-book'
  | 'custom-tokens'
  | 'custom-nfts'

export const DATABASE_FILE = 'ethmetal.db'

function ensureHome(): string {
  const home = ethmetalHome()
  mkdirSync(home, { recursive: true, mode: 0o700 })
  // mkdir leaves an existing folder's mode alone.
  if (process.platform !== 'win32') chmodSync(home, 0o700)
  return home
}

// ── The database ─────────────────────────────────────────────────────────────

/**
 * One step in the database's history. The first creates the tables; each later
 * one changes them and runs once, in order, when a database older than this
 * ethmetal opens. Steps are only ever added: once one has shipped, never edit it.
 */
export type Migration = { version: number; about: string; up: (db: Database) => void }

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    about: 'Documents',
    up: (db) => db.exec('CREATE TABLE documents (key TEXT PRIMARY KEY, value TEXT NOT NULL);'),
  },
  {
    version: 2,
    about: 'Wallets: the address saved with `account set` becomes the first one, and stays the account',
    up: (db) => {
      const row = db.query<{ account: unknown }, []>("SELECT json_extract(value, '$.account') AS account FROM documents WHERE key = 'settings'").get()
      const account = row?.account
      if (typeof account !== 'string' || !isAddress(account, { strict: false })) return
      const wallet = { id: crypto.randomUUID(), label: 'Wallet 1', address: getAddress(account), ensName: null, addedAt: new Date().toISOString() }
      db.query("INSERT INTO documents (key, value) VALUES ('wallets', ?)").run(JSON.stringify([wallet]))
    },
  },
]

let migrations = MIGRATIONS

/** For tests: another history, to check upgrades with. null puts the real one back. */
export function setMigrations(list: readonly Migration[] | null): void {
  closeDatabase()
  migrations = list ?? MIGRATIONS
}

/** The database version this ethmetal writes: its last migration's. */
export function schemaVersion(): number {
  return migrations.at(-1)?.version ?? 0
}

let open: { path: string; db: Database } | undefined

/**
 * This home's database, opened (and created or upgraded) on first use. One
 * stays open per process; tests switch homes, which closes the previous one.
 */
export function database(): Database {
  const path = join(ethmetalHome(), DATABASE_FILE)
  if (open?.path === path) return open.db
  open?.db.close()
  open = undefined
  const db = openDatabase(path)
  open = { path, db }
  return db
}

/** Closes the database, if open. For tests and for moving the file. */
export function closeDatabase(): void {
  open?.db.close()
  open = undefined
}

function openDatabase(path: string): Database {
  ensureHome()
  let db: Database | undefined
  try {
    db = new Database(path, { create: true, strict: true })
    if (process.platform !== 'win32') chmodSync(path, 0o600)
    db.exec('PRAGMA busy_timeout = 10000')
    const found = storedVersion(db)
    // A database from a newer ethmetal is left exactly as it is.
    if (found > schemaVersion()) throw tooNew(path, found)
    // WAL lets the app read while the CLI writes. Switching needs the database
    // to itself, so processes opening a new database at once retry for a moment.
    const opened = db
    retryWhileBusy(() => opened.exec('PRAGMA journal_mode = WAL'))
    if (found < schemaVersion()) upgrade(db, path)
    return db
  } catch (error) {
    db?.close()
    if (error instanceof AppError) throw error
    throw new AppError('STORAGE_ERROR', `${path} can't be opened: ${error instanceof Error ? error.message : String(error)}`, {
      hint: "ethmetal never replaces a database it can't read. Move it aside, or check the disk.",
    })
  }
}

function errorCodeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

function retryWhileBusy(run: () => void): void {
  for (let attempt = 0; ; attempt++) {
    try {
      return run()
    } catch (error) {
      if (errorCodeOf(error) !== 'SQLITE_BUSY' || attempt >= 500) throw error
      Bun.sleepSync(10)
    }
  }
}

/** The version a database is at: 0 for a new one. */
function storedVersion(db: Database): number {
  if (!db.query<{ found: number }, []>("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()) return 0
  const row = db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'schema'").get()
  return row ? Number(row.value) : 0
}

function tooNew(path: string, found: number): AppError {
  return new AppError('DATABASE_TOO_NEW', `${path} is from a newer ethmetal (database version ${found}; ethmetal ${VERSION} knows up to ${schemaVersion()})`, {
    hint: 'Nothing was changed. Update ethmetal to use it.',
  })
}

/**
 * Runs the steps the database hasn't had, in one transaction, and records the
 * new version. Another ethmetal upgrading at the same moment waits, then finds
 * nothing left to do.
 */
function upgrade(db: Database, path: string): void {
  try {
    db.transaction(() => {
      const from = storedVersion(db)
      if (from > schemaVersion()) throw tooNew(path, from)
      if (from === schemaVersion()) return
      db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
      for (const step of migrations) if (step.version > from) step.up(db)
      db.query("INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(schemaVersion()))
    }).immediate()
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('STORAGE_ERROR', `Upgrading ${path} to database version ${schemaVersion()} failed: ${error instanceof Error ? error.message : String(error)}`, {
      hint: 'Nothing was changed. Install the previous ethmetal to keep using it, and report this.',
    })
  }
}

// ── Documents ────────────────────────────────────────────────────────────────

/**
 * Runs `fn` in one transaction that holds the database for writing, so what it
 * reads can't change before it writes. Inside another transaction, it's part of
 * that one. `fn` must be synchronous: do network calls first.
 */
export function transact<T>(fn: () => T): T {
  const db = database()
  const run = () => {
    const result = fn()
    if (result instanceof Promise) throw new Error('transact() needs a synchronous function')
    return result
  }
  return db.inTransaction ? run() : retryBusy(() => db.transaction(run).immediate())
}

/** A transaction that couldn't get the database in time: tell the caller to try again. */
function retryBusy<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (errorCodeOf(error) !== 'SQLITE_BUSY') throw error
    throw new AppError('STORAGE_ERROR', 'Another ethmetal is busy writing to the database', { retryable: true, hint: 'Try again in a moment.' })
  }
}

/**
 * A document, checked against its schema, or `fallback` when there's none.
 * A document that doesn't match (written by hand, or by a newer ethmetal) is
 * an error, never quietly replaced.
 */
export function readDoc<T>(doc: StoreDoc, schema: z.ZodType<T>, fallback: T): T {
  const row = database().query<{ value: string }, [string]>('SELECT value FROM documents WHERE key = ?').get(doc)
  if (!row) return fallback
  const parsed = schema.safeParse(JSON.parse(row.value))
  if (parsed.success) return parsed.data
  throw new AppError('STORAGE_ERROR', `The ${doc} document in ${DATABASE_FILE} isn't in the shape this ethmetal expects`, {
    hint: `Nothing was changed. Fix it, or remove it from the documents table in ${join(ethmetalHome(), DATABASE_FILE)}.`,
  })
}

export function writeDoc(doc: StoreDoc, value: unknown): void {
  retryBusy(() =>
    database().query('INSERT INTO documents (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(doc, JSON.stringify(value)),
  )
}

/** Reads a document, changes it with `update` (synchronous) and writes it back, in one transaction. */
export function updateDoc<T>(doc: StoreDoc, schema: z.ZodType<T>, fallback: T, update: (value: T) => T): T {
  return transact(() => {
    const next = update(readDoc(doc, schema, fallback))
    writeDoc(doc, next)
    return next
  })
}
