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
 * On macOS the binary travels inside a minimal `dsh-plan-assistant-shell.app`
 * bundle (`Contents/MacOS/<exe>`, an Info.plist, the icon): a bare executable
 * there gets no Retina scaling, shows a Dock icon and has no bundle identity.
 * The plugin's resolver knows that layout (quick-host.js `shellExecutable`).
 * The wrapper is plain file layout, so it is written the same way on any host.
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

const EXE = 'dsh-plan-assistant-shell'
const APP = EXE + '.app'
const PLATFORMS = {
  'win32-x64': { os: ['win32'], cpu: ['x64'] },
  'darwin-arm64': { os: ['darwin'], cpu: ['arm64'], bundle: true },
  'darwin-x64': { os: ['darwin'], cpu: ['x64'], bundle: true },
  'linux-x64': { os: ['linux'], cpu: ['x64'], exec: true },
  'linux-arm64': { os: ['linux'], cpu: ['arm64'], exec: true },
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
const name = EXE + '-' + platform
const out = path.join(root, 'dist', name)
const windows = platform.startsWith('win32-')
const exe = windows ? EXE + '.exe' : EXE
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

// The path of the executable inside the package, and its parent directory.
// The manifest field is written POSIX-style whatever the host is.
let executable = exe
const reported = spec.bundle ? `${APP}/Contents/MacOS/${exe}` : exe
if (spec.bundle) {
  const contents = path.join(out, APP, 'Contents')
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true })
  fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true })
  executable = path.join(APP, 'Contents', 'MacOS', exe)
  fs.writeFileSync(path.join(contents, 'Info.plist'), infoPlist(config))
  fs.writeFileSync(path.join(contents, 'PkgInfo'), 'APPL????')
  fs.copyFileSync(path.join(root, 'shell', 'src-tauri', 'icons', 'icon.icns'), path.join(contents, 'Resources', 'icon.icns'))
}
fs.copyFileSync(path.resolve(root, binary), path.join(out, executable))
// npm keeps the file mode, and the Host spawns the binary directly: on
// Windows chmod only toggles the read-only flag, so it is skipped there.
if (!windows) fs.chmodSync(path.join(out, executable), 0o755)
fs.copyFileSync(path.join(root, 'shell', 'NOTICE'), path.join(out, 'NOTICE'))
const manifest = {
  name,
  version: config.version,
  description: 'Native quick-capture shell for the plan-assistant DSH plugin (' + platform + '): the Alt+Space window and reminder cards on the system WebView.',
  os: spec.os,
  cpu: spec.cpu,
  files: [spec.bundle ? APP : exe, 'NOTICE'],
  executable: reported,
  license: 'MIT',
  private: false,
  repository: { type: 'git', url: 'git+https://github.com/Teletes/dsh-plan-assistant.git', directory: 'shell' },
  publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/' },
}
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')

const size = fs.statSync(path.join(out, executable)).size
console.log(name + '@' + manifest.version + ' -> ' + path.relative(root, out) + (spec.bundle ? ' (' + APP + ', ' : ' (') + (size / 1024 / 1024).toFixed(2) + ' MB)')

if (args.includes('--publish')) {
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['publish', '--access', 'public'], { cwd: out, stdio: 'inherit' })
}

/** The bundle's Info.plist: identity, HiDPI, an accessory app (no Dock icon), loopback HTTP allowed. */
function infoPlist(config) {
  const version = String(config.version ?? '0.0.0')
  const entries = [
    ['CFBundleDevelopmentRegion', 'en'],
    ['CFBundleExecutable', EXE],
    ['CFBundleIconFile', 'icon.icns'],
    ['CFBundleIdentifier', config.identifier],
    ['CFBundleInfoDictionaryVersion', '6.0'],
    ['CFBundleName', EXE],
    ['CFBundleDisplayName', '计划助手 · 快速捕获'],
    ['CFBundlePackageType', 'APPL'],
    ['CFBundleShortVersionString', version],
    ['CFBundleVersion', version],
    // Tauri 2 and WKWebView's custom scheme handling need no more than this.
    ['LSMinimumSystemVersion', '10.15'],
    // The shell is a companion: no Dock icon, no Cmd-Tab entry. The binary
    // also sets the accessory activation policy itself, so a copy outside
    // the bundle behaves the same.
    ['LSUIElement', true],
    ['NSHighResolutionCapable', true],
  ]
  const body = entries.map(([key, value]) => (
    typeof value === 'boolean' ? `  <key>${key}</key>\n  <${value ? 'true' : 'false'}/>\n` : `  <key>${key}</key>\n  <string>${value}</string>\n`
  )).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
`
}
