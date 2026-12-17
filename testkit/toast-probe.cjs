// Diagnostic: can this machine's Windows show a toast from the companion's
// Electron? Run it the way the README describes:
//
//   $env:ELECTRON_RUN_AS_NODE = $null; companion\node_modules\electron\dist\electron.exe testkit\toast-probe.cjs
//
// For each AUMID variant every event of one notification is recorded for a
// few seconds (a `show` can be followed by `failed`). Reading the result:
//
//   show                      the toast was displayed
//   show, failed …0x803E0114  WPN_E_NOTIFICATION_TYPE_DISABLED — Windows has
//                             notifications turned off, globally (Settings →
//                             System → Notifications) or for this app; the
//                             plugin then shows reminders in its panel only
//   show, failed …0x803E01xx  other toast-platform refusals (an unregistered
//                             AUMID among them); a Start Menu shortcut for
//                             electron.exe carrying the AUMID is Electron's
//                             documented remedy
//
// The probe writes and then removes nothing: pass --shortcut to also create
// a Start Menu shortcut that registers the custom AUMID (it stays behind).
const { app, Notification, shell } = require('electron')
const path = require('node:path')
const AUMID = 'ai.deepseek.dsh.plan-assistant'
const WANT_SHORTCUT = process.argv.includes('--shortcut')

function attempt(label) {
  return new Promise((resolve) => {
    const events = []
    const note = new Notification({ title: '计划助手 · 提醒测试（' + label + '）', body: '到期了：这是一条测试提醒', groupId: 'plan-assistant' })
    const record = (name, extra) => { events.push(name + (extra ? ' ' + extra : '')) }
    note.on('show', () => record('show'))
    note.on('failed', (_e, error) => record('failed', error))
    note.on('click', () => record('click'))
    note.on('close', (_e, reason) => record('close', reason))
    note.show()
    setTimeout(() => resolve(label + ': ' + events.join(', ')), 4000)
  })
}

app.whenReady().then(async () => {
  const results = []
  results.push(await attempt('default-aumid'))
  app.setAppUserModelId(AUMID)
  results.push(await attempt('custom-aumid'))
  if (WANT_SHORTCUT) {
    const dir = app.getPath('appData') + '\\Microsoft\\Windows\\Start Menu\\Programs'
    const link = path.join(dir, '计划助手提醒测试.lnk')
    const written = shell.writeShortcutLink(link, 'create', {
      target: process.execPath,
      cwd: path.dirname(process.execPath),
      description: '计划助手提醒（测试快捷方式，可删除）',
      appUserModelId: AUMID,
    })
    results.push('shortcut ' + (written ? 'written' : 'refused'))
    results.push(await attempt('custom-aumid+shortcut'))
  }
  app.setAppUserModelId(process.execPath)
  results.push(await attempt('execpath-aumid'))
  console.log(results.join('\n'))
  app.quit()
})
