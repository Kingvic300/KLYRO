/**
 * Builds the backend for Vercel with the Build Output API: compiles the SDK, bundles the server
 * into one ESM file with esbuild, and writes .vercel/output (function, routes, cron).
 * Run by Vercel (backend/vercel.json) or locally: node scripts/vercel-build.mjs
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(here, '.vercel/output')
const fn = join(out, 'functions/api.func')

execFileSync('npx', ['tsc', '-p', join(here, '../sdk/tsconfig.json')], { stdio: 'inherit' })
rmSync(out, { recursive: true, force: true })
mkdirSync(fn, { recursive: true })

await build({
  entryPoints: [join(here, 'vercel/handler.ts')],
  outfile: join(fn, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Optional native add-ons that their packages load inside try/catch.
  // Nest loads these optional packages only when an app uses them (microservices, websockets, validation).
  external: ['pg-native', 'bufferutil', 'utf-8-validate', '@nestjs/microservices', '@nestjs/microservices/*', '@nestjs/websockets', '@nestjs/websockets/*', 'class-transformer', 'class-transformer/*', 'class-validator'],
  banner: { js: "import { createRequire as __klyroRequire } from 'node:module'; const require = __klyroRequire(import.meta.url);" },
  logLevel: 'warning',
})

writeFileSync(join(fn, '.vc-config.json'), JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 60 }, null, 2))
writeFileSync(
  join(out, 'config.json'),
  JSON.stringify(
    {
      version: 3,
      routes: [{ src: '/(.*)', dest: '/api?__klyro_path=$1' }],
      // Daily works on every Vercel plan. On Pro, use "* * * * *" so recoveries and emails run within a minute.
      crons: [{ path: '/v1/cron/tick', schedule: '0 0 * * *' }],
    },
    null,
    2,
  ),
)
console.log('Vercel output written to backend/.vercel/output')
