#!/usr/bin/env node
/**
 * Pack a built shell binary into a platform package
 * (`dsh-plan-assistant-shell-<os>-<arch>`), the way dsh-mobile-plugin ships
 * its shell: one executable, a NOTICE and a package.json carrying `os` and
 * `cpu`, so pnpm installs only the matching one as an optional dependency.
 *
 *   node scripts/pack-shell.mjs --platform win32-x64 --binary shell/src-tauri/target/release/dsh-plan-assistant-shell.exe
 *   node scripts/pack-shell.mjs --platform darwin-arm64 --binary ...        # on macOS
 *   node scripts/pack-shell.mjs --platform win32-x64 --binary ... --publish # npm publish (needs a login)
 *
 * Output: dist/dsh-plan-assistant-shell-<platform>/ (git-ignored).
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const args = process.argv.slice(2)
const option = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : null }

const PLATFORMS = {
  'win32-x64': { os: ['win32'], cpu: ['x64'], exe: 'dsh-plan-assistant-shell.exe' },
  'darwin-arm64': { os: ['darwin'], cpu: ['arm64'], exe: 'dsh-plan-assistant-shell' },
  'darwin-x64': { os: ['darwin'], cpu: ['x64'], exe: 'dsh-plan-assistant-shell' },
  'linux-x64': { os: ['linux'], cpu: ['x64'], exe: 'dsh-plan-assistant-shell' },
  'linux-arm64': { os: ['linux'], cpu: ['arm64'], exe: 'dsh-plan-assistant-shell' },
}

const platform = option('--platform')
const binary = option('--binary')
if (!platform || !PLATFORMS[platform]) {
  console.error('usage: pack-shell.mjs --platform <' + Object.keys(PLATFORMS).join('|') + '> --binary <path> [--publish]')
  process.exit(2)
}
if (!binary || !fs.existsSync(binary)) {
  console.error('the binary does not exist: ' + binary)
  process.exit(2)
}

const config = JSON.parse(fs.readFileSync(path.join(root, 'shell', 'src-tauri', 'tauri.conf.json'), 'utf8'))
const spec = PLATFORMS[platform]
const name = 'dsh-plan-assistant-shell-' + platform
const out = path.join(root, 'dist', name)
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.copyFileSync(path.resolve(root, binary), path.join(out, spec.exe))
fs.copyFileSync(path.join(root, 'shell', 'NOTICE'), path.join(out, 'NOTICE'))
const manifest = {
  name,
  version: config.version,
  description: 'Native quick-capture shell for the plan-assistant DSH plugin (' + platform + '): the Alt+Space window and reminder cards on the system WebView.',
  os: spec.os,
  cpu: spec.cpu,
  files: [spec.exe, 'NOTICE'],
  license: 'MIT',
  private: false,
  repository: { type: 'git', url: 'git+https://github.com/Teletes/dsh-plan-assistant.git', directory: 'shell' },
  publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/' },
}
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')

const size = fs.statSync(path.join(out, spec.exe)).size
console.log(name + '@' + manifest.version + ' -> ' + path.relative(root, out) + ' (' + (size / 1024 / 1024).toFixed(2) + ' MB)')

if (args.includes('--publish')) {
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['publish', '--access', 'public'], { cwd: out, stdio: 'inherit' })
}
