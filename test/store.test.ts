import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, test } from 'bun:test'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'incur'
import { AppError } from '../src/lib/errors'
import { closeDatabase, DATABASE_FILE, database, type Migration, MIGRATIONS, readDoc, schemaVersion, setMigrations, transact, writeDoc } from '../src/lib/store'
import { useTempHome } from './helpers'

// The database's history: a new database starts at the latest version, an
// older one is upgraded with only the steps it lacks, and a newer one, or an
// upgrade that fails, leaves the file exactly as it was.

const home = useTempHome()
afterEach(() => setMigrations(null))

const [FIRST] = MIGRATIONS
if (!FIRST) throw new Error('MIGRATIONS has no first step')

const Settings = z.object({ chain: z.string() })
const file = () => join(home.path(), DATABASE_FILE)

/** The database as it is on disk, read without ethmetal: its version and tables. */
function onDisk(): { version: string | null; tables: string[] } {
  const db = new Database(file(), { readonly: true })
  try {
    const version = db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'schema'").get()?.value ?? null
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((t) => t.name)
    return { version, tables }
  } finally {
    db.close()
  }
}

/** A step that adds a table, counting how often it runs. */
function addsTable(version: number, table: string, runs: { count: number }): Migration {
  return {
    version,
    about: `Adds ${table}`,
    up: (db) => {
      runs.count++
      db.exec(`CREATE TABLE ${table} (key TEXT PRIMARY KEY)`)
    },
  }
}

/** The AppError a call throws. */
function thrown(fn: () => unknown): AppError {
  try {
    fn()
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('expected an AppError')
}

describe('the database', () => {
  test('starts at the latest version, readable only by its owner', () => {
    database()
    expect(onDisk()).toEqual({ version: String(schemaVersion()), tables: ['documents', 'meta'] })
    if (process.platform !== 'win32') {
      expect(statSync(file()).mode & 0o777).toBe(0o600)
      expect(statSync(home.path()).mode & 0o777).toBe(0o700)
    }
  })

  test('is upgraded with only the steps it lacks, keeping every document', () => {
    setMigrations([FIRST])
    writeDoc('settings', { chain: 'base' })
    closeDatabase()

    const runs = { count: 0 }
    setMigrations([FIRST, addsTable(2, 'extra', runs)])
    expect(readDoc('settings', Settings, { chain: 'ethereum' })).toEqual({ chain: 'base' })
    expect(onDisk()).toEqual({ version: '2', tables: ['documents', 'extra', 'meta'] })
    // Opened again, there is nothing left to run: the first step would fail if it ran twice.
    closeDatabase()
    database()
    expect(runs.count).toBe(1)
  })

  test('from a newer ethmetal is left alone', () => {
    setMigrations([FIRST, addsTable(2, 'extra', { count: 0 })])
    writeDoc('settings', { chain: 'base' })
    setMigrations([FIRST])
    const error = thrown(() => database())
    expect(error.code).toBe('DATABASE_TOO_NEW')
    expect(error.message).toContain('database version 2')
    expect(onDisk()).toEqual({ version: '2', tables: ['documents', 'extra', 'meta'] })
  })

  test('is unchanged when an upgrade fails partway', () => {
    setMigrations([FIRST])
    writeDoc('settings', { chain: 'base' })
    closeDatabase()

    setMigrations([
      FIRST,
      {
        version: 2,
        about: 'Fails after its first change',
        up: (db) => {
          db.exec('CREATE TABLE half (key TEXT)')
          throw new Error('disk on fire')
        },
      },
    ])
    const error = thrown(() => database())
    expect(error.code).toBe('STORAGE_ERROR')
    expect(error.message).toContain('Upgrading')
    expect(error.message).toContain('disk on fire')
    expect(onDisk()).toEqual({ version: '1', tables: ['documents', 'meta'] })

    // The old history still opens it, documents and all.
    setMigrations([FIRST])
    expect(readDoc('settings', Settings, { chain: 'ethereum' })).toEqual({ chain: 'base' })
  })

  test('runs a read-then-write only as a synchronous function, and undoes it otherwise', () => {
    writeDoc('settings', { chain: 'base' })
    expect(() =>
      transact(() => {
        writeDoc('settings', { chain: 'arbitrum' })
        return Promise.resolve()
      }),
    ).toThrow('transact() needs a synchronous function')
    expect(readDoc('settings', Settings, { chain: 'ethereum' })).toEqual({ chain: 'base' })
  })
})
