/**
 * Real infrastructure for the test suite: a local Solana validator with the Klyro program
 * (built with the `localnet` chain feature), Postgres database klyro_test, Redis DB 15.
 * Idempotent: reuses a running validator and an already deployed program.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'
import { createMint } from '@solana/spl-token'
import type { TestProject } from 'vitest/node'
import pg from 'pg'
import { migrate, resetTestDb, seedDefaultSponsor } from '../src/data/migrate'

const ROOT = join(import.meta.dirname, '..')
const KEYS = join(ROOT, '.keys')
const CONTRACTS = join(ROOT, '../contracts')
export const RPC = process.env.TEST_RPC_URL ?? 'http://127.0.0.1:8929'
export const PROGRAM_ID = 'FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function keypair(name: string) {
  const p = join(KEYS, name)
  if (!existsSync(p)) {
    mkdirSync(KEYS, { recursive: true })
    writeFileSync(p, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 })
  }
  return { path: p, kp: Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, 'utf8')))) }
}

async function up(conn: Connection) {
  try {
    await conn.getSlot()
    return true
  } catch {
    return false
  }
}

async function fund(conn: Connection, to: PublicKey, sol: number) {
  if ((await conn.getBalance(to)) >= sol * LAMPORTS_PER_SOL) return
  await conn.confirmTransaction(await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL), 'confirmed')
}

const SO = join(CONTRACTS, 'target/deploy/klyro.so')
const PROGRAM_KEYPAIR = join(CONTRACTS, 'target/deploy/klyro-keypair.json')
const BUILD_ARGS = ['build-sbf', '--manifest-path', join(CONTRACTS, 'programs/klyro/Cargo.toml'), '--features', 'localnet']

/** The Solana platform-tools rust bin dir matching this cargo-build-sbf, if it is installed. */
function platformToolsBin() {
  const v = /platform-tools (v[\d.]+)/.exec(execFileSync('cargo-build-sbf', ['--version'], { encoding: 'utf8' }))?.[1]
  const bin = v && join(homedir(), '.cache/solana', v, 'platform-tools/rust/bin')
  return bin && existsSync(join(bin, 'rustc')) ? bin : null
}

/**
 * Some rustup versions print `toolchain list -v` with tab-separated paths, which cargo-build-sbf
 * cannot parse ("invalid toolchain name"). On failure, retry with the Solana rustc passed directly.
 */
function buildProgram() {
  try {
    execFileSync('cargo', BUILD_ARGS, { stdio: 'inherit' })
  } catch (e) {
    const bin = platformToolsBin()
    if (!bin) throw e
    console.warn('cargo build-sbf failed; retrying with --no-rustup-override and the platform-tools rustc')
    execFileSync('cargo', [...BUILD_ARGS, '--no-rustup-override'], { stdio: 'inherit', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUSTC: join(bin, 'rustc') } })
  }
}

export default async function setup(project: TestProject) {
  const conn = new Connection(RPC, 'confirmed')
  const deployer = keypair('localnet-deployer.json')
  if (!(await up(conn))) {
    // A fresh validator gets the program from genesis at PROGRAM_ID, so no program keypair is needed
    // (CI and fresh clones don't have it). The deployer is its upgrade authority for later redeploys.
    // Always rebuild: target/deploy/klyro.so may be a devnet build (another chain id).
    buildProgram()
    // Klyro-only ports and ledger, isolated from other projects on this machine.
    const ledger = join(ROOT, '.localnet/ledger')
    mkdirSync(ledger, { recursive: true })
    spawn('solana-test-validator', ['--reset', '--quiet', '--ledger', ledger, '--rpc-port', '8929', '--faucet-port', '9929', '--gossip-port', '8935', '--dynamic-port-range', '8940-8970', '--upgradeable-program', PROGRAM_ID, SO, deployer.kp.publicKey.toBase58()], { detached: true, stdio: 'ignore' }).unref()
    for (let i = 0; i < 60 && !(await up(conn)); i++) await sleep(1000)
    if (!(await up(conn))) throw new Error('Local validator did not start')
  }
  const paymaster = keypair('paymaster-devnet.json')
  const mintAuth = keypair('test-mint-authority.json')
  await fund(conn, deployer.kp.publicKey, 50)
  await fund(conn, paymaster.kp.publicKey, 20)
  // Funds every test vault and recipient; the whole suite spends about 11 SOL.
  await fund(conn, mintAuth.kp.publicKey, 50)

  const prog = await conn.getAccountInfo(new PublicKey(PROGRAM_ID))
  if (!prog?.executable || process.env.REDEPLOY === '1') {
    // A validator that is already running but lacks the program: deploying needs the program keypair.
    if (!existsSync(PROGRAM_KEYPAIR)) throw new Error(`The Klyro program is not on the running validator and ${PROGRAM_KEYPAIR} is missing. Stop the validator so the tests start one with the program preloaded.`)
    buildProgram()
    execFileSync('solana', ['program', 'deploy', '-u', RPC, '-k', deployer.path, '--program-id', PROGRAM_KEYPAIR, SO], { stdio: 'ignore' })
    for (let i = 0; i < 20 && !(await conn.getAccountInfo(new PublicKey(PROGRAM_ID)))?.executable; i++) await sleep(500)
  }

  const mintFile = join(KEYS, 'test-mint.json')
  let mint = existsSync(mintFile) ? JSON.parse(readFileSync(mintFile, 'utf8')).mint : null
  if (!mint || !(await conn.getAccountInfo(new PublicKey(mint)))) {
    mint = (await createMint(conn, mintAuth.kp, mintAuth.kp.publicKey, null, 6)).toBase58()
    writeFileSync(mintFile, JSON.stringify({ mint }))
  }

  const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test' })
  await resetTestDb(db)
  await migrate(db)
  await seedDefaultSponsor(db, { maxFee: 50_000, perUser: 25, perApp: 1000, lamportsPerApp: 500_000_000n })
  await db.end()

  project.provide('rpc', RPC)
  project.provide('programId', PROGRAM_ID)
  project.provide('mint', mint)
  project.provide('paymasterPath', paymaster.path)
  project.provide('mintAuthorityPath', mintAuth.path)
}

declare module 'vitest' {
  export interface ProvidedContext {
    rpc: string
    programId: string
    mint: string
    paymasterPath: string
    mintAuthorityPath: string
  }
}
