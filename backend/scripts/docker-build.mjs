/**
 * Builds the backend for the Docker image: compiles the SDK, then bundles index.ts into one ESM
 * file with esbuild (same externals as the Vercel build). Output: backend/dist/server.mjs.
 */
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = join(dirname(fileURLToPath(import.meta.url)), '..')
execFileSync('npx', ['tsc', '-p', join(here, '../sdk/tsconfig.json')], { stdio: 'inherit' })

await build({
  entryPoints: [join(here, 'index.ts')],
  outfile: join(here, 'dist/server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['pg-native', 'bufferutil', 'utf-8-validate', '@nestjs/microservices', '@nestjs/microservices/*', '@nestjs/websockets', '@nestjs/websockets/*', 'class-transformer', 'class-transformer/*', 'class-validator'],
  banner: { js: "import { createRequire as __klyroRequire } from 'node:module'; const require = __klyroRequire(import.meta.url);" },
  logLevel: 'warning',
})
