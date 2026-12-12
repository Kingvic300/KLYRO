#!/usr/bin/env node
/**
 * Malware and supply-chain checks on a change, for CI. No dependencies: it reads git only.
 *
 *   node scripts/ci/safety-scan.mjs <base-sha> [head-sha]   scan what changed between them
 *   node scripts/ci/safety-scan.mjs --all                   scan every tracked file (baseline)
 *
 * Exits 1 on any BLOCK finding; WARN findings are printed for the reviewer and do not fail.
 * It looks for what malicious commits usually carry: install hooks, remote scripts piped to a
 * shell, decoded-then-executed code, exfiltration endpoints, miners, hidden Unicode (Trojan
 * Source), obfuscated or minified blobs, dependencies from outside the npm registry, and binaries.
 * It is a tripwire, not a proof: a human still reviews every pull request (CODEOWNERS).
 */
import { execFileSync } from 'node:child_process'

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
const args = process.argv.slice(2)
const all = args[0] === '--all'
const base = all ? null : args[0]
const head = all ? 'HEAD' : (args[1] ?? 'HEAD')
if (!all && !base) {
  console.error('usage: safety-scan.mjs <base-sha> [head-sha] | --all')
  process.exit(2)
}

/** Files that are generated or vendored: scanned for some rules only. */
const LOCKFILE = /(^|\/)package-lock\.json$/
const SKIP = /(^|\/)(node_modules|dist|build|target|\.snfoundry_cache|\.anchor)\//
const CODE = /\.(m?[jt]sx?|cjs|cts|mts|json|ya?ml|sh|bash|py|rs|cairo|move|toml|html)$/
const BINARY_BLOCK = /\.(exe|dll|so|dylib|node|bin|com|scr|msi|jar|apk|dmg|deb|rpm|appimage)$/i
/** Compiled contract artifacts: long by design. A change to one is flagged for review, not blocked. */
const ARTIFACT = /\.artifact\.ts$|^contracts\/[^/]+\/[^/]+\.json$/
const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'prepublishOnly', 'preuninstall', 'postuninstall']
/** Where every npm package must come from. */
const REGISTRY = /^https:\/\/registry\.npmjs\.org\//

const findings = []
const block = (file, line, why, text = '') => findings.push({ level: 'BLOCK', file, line, why, text })
const warn = (file, line, why, text = '') => findings.push({ level: 'WARN', file, line, why, text })

/** Patterns on added lines. Each is [regex, why, level]. */
const LINE_RULES = [
  [/\b(curl|wget|iwr|Invoke-WebRequest)\b[^\n]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/i, 'downloads a script and pipes it to a shell', 'BLOCK'],
  [/\b(eval|Function)\s*\(\s*(atob|Buffer\.from|unescape|decodeURIComponent|String\.fromCharCode)\b/, 'decodes data and executes it', 'BLOCK'],
  [/\bString\.fromCharCode\s*\((\s*\d+\s*,){30,}/, 'builds a long string from character codes (obfuscation)', 'BLOCK'],
  [/(\\x[0-9a-fA-F]{2}){24,}/, 'long hex-escaped string (obfuscation)', 'BLOCK'],
  [/(\\u[0-9a-fA-F]{4}){24,}/, 'long unicode-escaped string (obfuscation)', 'BLOCK'],
  [/discord(app)?\.com\/api\/webhooks|api\.telegram\.org\/bot|hooks\.slack\.com\/services|webhook\.site|pipedream\.net|requestbin|burpcollaborator|oast\.(pro|live|site|online|fun|me)|interact\.sh|pastebin\.com\/raw|transfer\.sh|ngrok(-free)?\.(io|app|dev)/i, 'sends data to a known exfiltration or paste endpoint', 'BLOCK'],
  [/stratum\+tcp|xmrig|coinhive|cryptonight|minexmr|nicehash/i, 'cryptocurrency miner', 'BLOCK'],
  [/\b(nc|ncat|netcat)\b\s+(-e|-c)\s|\/dev\/tcp\/\d|bash\s+-i\s+>&|mkfifo\s+\/tmp\//, 'reverse shell', 'BLOCK'],
  [/\.ssh\/id_(rsa|ed25519|ecdsa)|\.aws\/credentials|\.npmrc|\.git-credentials|wallet\.dat|Local Storage\/leveldb|keychain-db|Login Data/, 'reads credential or wallet files', 'BLOCK'],
  [/\bnew Function\s*\(/, 'builds code from a string at runtime', 'WARN'],
  [/\beval\s*\(/, 'uses eval', 'WARN'],
  [/process\.env\b[^\n]*\b(fetch|axios|request|http\.request|https\.request)\s*\(|\b(fetch|axios)\s*\([^\n]*process\.env\b/, 'sends environment variables over the network', 'WARN'],
  [/require\(\s*['"]child_process['"]\s*\)|from\s+['"](node:)?child_process['"]/, 'runs other programs (child_process)', 'WARN'],
]
/** Trojan Source: bidirectional controls and invisible characters in code. */
const HIDDEN = new RegExp('[\\u202A-\\u202E\\u2066-\\u2069\\u200B-\\u200D\\u2060\\uFEFF\\u00AD]')

function changedFiles() {
  if (all) return git('ls-files').split('\n').filter(Boolean).map((f) => ({ status: 'A', file: f }))
  return git('diff', '--name-status', '--no-renames', `${base}...${head}`)
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [status, file] = l.split('\t')
      return { status: status[0], file }
    })
}

/** The added lines of a file, with their line numbers in the new version. */
function addedLines(file) {
  if (all) {
    let text
    try {
      text = git('show', `${head}:${file}`)
    } catch {
      return []
    }
    return text.split('\n').map((t, i) => ({ n: i + 1, t }))
  }
  const diff = git('diff', '--unified=0', '--no-color', `${base}...${head}`, '--', file)
  const out = []
  let n = 0
  for (const l of diff.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l)
    if (h) {
      n = Number(h[1])
      continue
    }
    if (l.startsWith('+++') || l.startsWith('---')) continue
    if (l.startsWith('+')) out.push({ n: n++, t: l.slice(1) })
  }
  return out
}

function show(ref, file) {
  try {
    return git('show', `${ref}:${file}`)
  } catch {
    return null
  }
}

function checkPackageJson(file) {
  const now = JSON.parse(show(head, file) ?? '{}')
  const before = base ? JSON.parse(show(base, file) ?? '{}') : {}
  for (const hook of LIFECYCLE) {
    const a = before.scripts?.[hook]
    const b = now.scripts?.[hook]
    if (b && b !== a) block(file, 0, `adds or changes the "${hook}" install script (runs on npm install)`, b)
  }
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, spec] of Object.entries(now[field] ?? {})) {
      if (before[field]?.[name] === spec) continue
      if (/^(git\+|git:|github:|https?:|file:|link:)|\/.*#/.test(String(spec)) && !String(spec).startsWith('file:../') && !/^\*|^\^|^~|^\d/.test(String(spec))) block(file, 0, `dependency ${name} comes from outside the npm registry`, String(spec))
      else if (!before[field]?.[name]) warn(file, 0, `new ${field.replace('ies', 'y')}: ${name}@${spec}, check it is the package you meant (typosquats)`)
    }
  }
}

function checkLockfile(file) {
  const lock = JSON.parse(show(head, file) ?? '{}')
  const prior = base ? JSON.parse(show(base, file) ?? '{}') : {}
  for (const [path, p] of Object.entries(lock.packages ?? {})) {
    if (!p.resolved || p.link) continue
    if (prior.packages?.[path]?.resolved === p.resolved) continue
    if (!REGISTRY.test(p.resolved)) block(file, 0, `${path} resolves outside the npm registry`, p.resolved)
    else if (!p.integrity) block(file, 0, `${path} has no integrity hash`, p.resolved)
    if (p.hasInstallScript && !prior.packages?.[path]) warn(file, 0, `new package with an install script: ${path.replace(/^.*node_modules\//, '')}@${p.version}`)
  }
}

const files = changedFiles().filter((f) => f.status !== 'D' && !SKIP.test(f.file))
for (const { status, file } of files) {
  if (BINARY_BLOCK.test(file)) {
    block(file, 0, 'adds an executable or native binary')
    continue
  }
  if (/(^|\/)package\.json$/.test(file)) checkPackageJson(file)
  if (LOCKFILE.test(file)) {
    checkLockfile(file)
    continue
  }
  if (/^\.github\/(workflows|actions)\//.test(file) && !all) warn(file, 0, 'changes CI workflows: the owner must review this by hand')
  // The scanner lists the very patterns it hunts for, so its own lines are not matched against
  // them. Any change to it is flagged instead, and CODEOWNERS sends it to the owner.
  if (file === 'scripts/ci/safety-scan.mjs') {
    if (!all) warn(file, 0, 'changes the safety scanner itself: the owner must review this by hand')
    continue
  }
  if (!CODE.test(file)) continue
  if (ARTIFACT.test(file)) {
    warn(file, 0, 'a compiled contract artifact changed: rebuild it from source and compare before merging')
    continue
  }
  const minified = /\.min\.(js|css)$/.test(file)
  for (const { n, t } of addedLines(file)) {
    if (HIDDEN.test(t)) block(file, n, 'hidden or bidirectional Unicode characters (Trojan Source)', JSON.stringify(t.slice(0, 120)))
    if (!minified && /\.(m?[jt]sx?|cjs)$/.test(file) && t.length > 3000) block(file, n, `a ${t.length}-character line of code (minified or obfuscated)`, t.slice(0, 120))
    if (/[A-Za-z0-9+/]{2000,}={0,2}/.test(t) && !/^data:image\//.test(t.trim())) block(file, n, 'a very long base64 blob', t.slice(0, 120))
    for (const [re, why, level] of LINE_RULES) if (re.test(t)) (level === 'BLOCK' ? block : warn)(file, n, why, t.trim().slice(0, 160))
  }
  if (status === 'A' && /\.(sh|bash)$/.test(file)) warn(file, 0, 'new shell script')
}

const blocks = findings.filter((f) => f.level === 'BLOCK')
for (const f of findings) {
  const where = f.line ? `${f.file}:${f.line}` : f.file
  const msg = `${f.level} ${where}: ${f.why}${f.text ? `\n      ${f.text}` : ''}`
  console.log(msg)
  // GitHub annotations, so findings show on the pull request's files.
  if (process.env.GITHUB_ACTIONS) console.log(`::${f.level === 'BLOCK' ? 'error' : 'warning'} file=${f.file}${f.line ? `,line=${f.line}` : ''}::${f.why}`)
}
console.log(`\nsafety scan: ${files.length} file(s), ${blocks.length} blocking, ${findings.length - blocks.length} warning(s)`)
process.exit(blocks.length ? 1 : 0)
