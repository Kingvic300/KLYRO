/**
 * Builds the backend for the Docker image: compiles the SDK, then bundles index.ts into one ESM
 * file with esbuild (same externals as the Vercel build). Output: backend/dist/server.mjs and backend/dist/migrate.mjs.
 */
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = join(dirname(fileURLToPath(import.meta.url)), '..')
execFileSync('npx', ['tsc', '-p', join(here, '../sdk/tsconfig.json')], { stdio: 'inherit' })

// Every migration this build ships, baked in so the server can tell when the database is behind it.
const migrations = readdirSync(join(here, 'migrations')).filter((f) => /^\d+_.*\.sql$/.test(f)).sort()

// The server, and the migration runner the deploy starts before it (dist/migrate.mjs).
for (const [entry, out] of [['index.ts', 'server.mjs'], ['scripts/migrate.ts', 'migrate.mjs']])
await build({
  entryPoints: [join(here, entry)],
  outfile: join(here, 'dist', out),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['pg-native', 'bufferutil', 'utf-8-validate', '@nestjs/microservices', '@nestjs/microservices/*', '@nestjs/websockets', '@nestjs/websockets/*', 'class-transformer', 'class-transformer/*', 'class-validator'],
  banner: { js: "import { createRequire as __klyroRequire } from 'node:module'; const require = __klyroRequire(import.meta.url);" },
  define: { __MIGRATIONS__: JSON.stringify(migrations) },
  logLevel: 'warning',
})
