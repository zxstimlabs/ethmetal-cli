import { describe, expect, test } from 'bun:test'
import { z } from 'incur'
import { createPublicClient, custom, isHex, keccak256, toHex } from 'viem'

import { expectValue } from '../helpers'
import fixtures from './__fixtures__/proofs.json'
import {
  UNISWAP_V1_USDC_ETH,
  UNISWAP_V2_USDC_WETH,
  UNISWAP_V3_USDC_WETH_005,
} from '../../src/lib/eth-price/constants'
import {
  ProofError,
  proveReading,
  verifyAccountProof,
  verifyMerkleProof,
} from '../../src/lib/eth-price/proof'

/**
 * Real eth_getProof responses captured from mainnet (see __fixtures__).
 * JSON stores bigints as strings; these rehydrate them.
 */
const hex = z.string().refine((value) => isHex(value))
const big = z.string().transform((value) => BigInt(value))
const Proof = z.object({
  address: hex,
  balance: big,
  codeHash: hex,
  nonce: z.number(),
  storageHash: hex,
  accountProof: z.array(hex),
  storageProof: z.array(z.object({ key: hex, proof: z.array(hex), value: big })),
})
const Reading = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('v3'), sqrtPriceX96: big, tick: z.number(), liquidity: big }),
  z.object({ kind: z.literal('v2'), reserveUsdc: big, reserveWeth: big }),
  z.object({ kind: z.literal('v1'), reserveUsdc: big, reserveEth: big }),
])
const Fixture = z.object({
  block: z.object({ number: big, timestamp: big, hash: hex, stateRoot: hex }),
  reading: Reading,
  proofs: z.tuple([Proof], Proof),
})
type Fixture = z.infer<typeof Fixture>

const text = (value: bigint) => `0x${value.toString(16)}`

/** A client whose eth_getProof replays the fixture, answered through the JSON-RPC a server would send. */
function replayClient(f: Fixture) {
  return createPublicClient({
    transport: custom({
      request: async ({ method, params }: { method: string; params: unknown }) => {
        if (method !== 'eth_getProof') throw new Error(`${method} isn't in the fixture`)
        const [address] = z.tuple([z.string()], z.unknown()).parse(params)
        const p = f.proofs.find((x) => x.address.toLowerCase() === address.toLowerCase())
        if (!p) throw new Error(`no fixture for ${address}`)
        return { ...p, balance: text(p.balance), nonce: text(BigInt(p.nonce)), storageProof: p.storageProof.map((s) => ({ ...s, value: text(s.value) })) }
      },
    }),
  })
}

const all = z.object({ v1: Fixture, v2: Fixture, v3: Fixture }).parse(fixtures)
const POOLS = {
  v3: UNISWAP_V3_USDC_WETH_005,
  v2: UNISWAP_V2_USDC_WETH,
  v1: UNISWAP_V1_USDC_ETH,
}

describe('proveReading against real mainnet proofs', () => {
  for (const kind of ['v3', 'v2', 'v1'] as const) {
    test(`${kind}: eth_call values equal the values proven against stateRoot`, async () => {
      const f = all[kind]
      const proof = await proveReading(
        replayClient(f),
        f.block,
        POOLS[kind],
        f.reading,
        { kind: 'state' }
      )
      expect(proof.ok).toBe(true)
      expect(proof.checks.length).toBeGreaterThan(0)
      for (const c of proof.checks) expect(c.proven).toBe(c.reported)
    })
  }

  test('a wrong reported value is flagged, not hidden', async () => {
    const f = all.v2
    const r = f.reading
    if (r.kind !== 'v2') throw new Error('not a v2 fixture')
    const proof = await proveReading(
      replayClient(f),
      f.block,
      POOLS.v2,
      { ...r, reserveUsdc: r.reserveUsdc + 1n },
      { kind: 'state' }
    )
    expect(proof.ok).toBe(false)
    expect(proof.checks.find((c) => !c.ok)?.label).toContain('reserve0')
  })
})

describe('verifyMerkleProof tamper resistance', () => {
  const f = all.v2
  const [p] = f.proofs
  const claimed = p

  test('valid account proof verifies', () => {
    const acct = verifyAccountProof(
      f.block.stateRoot,
      p.address,
      p.accountProof,
      claimed
    )
    expectValue(acct.storageRoot).toBe(p.storageHash.toLowerCase())
  })

  test('wrong state root is rejected', () => {
    const wrongRoot = all.v1.block.stateRoot
    expect(() =>
      verifyAccountProof(wrongRoot, p.address, p.accountProof, claimed)
    ).toThrow(ProofError)
  })

  test('a flipped byte inside any proof node is rejected', () => {
    for (const [i, node] of p.accountProof.entries()) {
      const pos = 10 + 2 * Math.floor(node.length / 4)
      const flipped = node[pos] === '0' ? '1' : '0'
      const tampered = [...p.accountProof]
      tampered[i] = `0x${node.slice(2, pos)}${flipped}${node.slice(pos + 1)}`
      expect(() =>
        verifyAccountProof(f.block.stateRoot, p.address, tampered, claimed)
      ).toThrow()
    }
  })

  test('a lying RPC balance is rejected', () => {
    expect(() =>
      verifyAccountProof(f.block.stateRoot, p.address, p.accountProof, {
        ...claimed,
        balance: claimed.balance + 1n,
      })
    ).toThrow(ProofError)
  })

  test('truncated proof is rejected', () => {
    expect(() =>
      verifyMerkleProof(
        f.block.stateRoot,
        keccak256(toHex('another account')),
        p.accountProof.slice(0, 1)
      )
    ).toThrow()
  })
})
