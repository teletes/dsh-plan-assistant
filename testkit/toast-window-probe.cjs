// Diagnostic: render the companion's reminder toast windows with the real
// Electron and save screenshots, so the card can be reviewed without a live
// reminder. Run from the package root with ELECTRON_RUN_AS_NODE unset:
//
//   companion\node_modules\electron\dist\electron.exe testkit\toast-window-probe.cjs
//
// Writes testkit/toast-window-N.png (each card) and testkit/toast-desktop.png
// (the whole primary display, bottom-right crop), then quits. The cards use
// the same page, preload and host module as the companion.
const { app, BrowserWindow, screen, ipcMain, nativeTheme, desktopCapturer } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { createToastHost } = require('../companion/toast.js')

app.whenReady().then(async () => {
  const log = (label, value) => console.log(label + ' ' + JSON.stringify(value))
  const host = createToastHost({
    BrowserWindow, screen, ipcMain,
    onAction: (id, index) => log('ACTION', { id, index }),
    onClick: (id) => log('CLICK', { id }),
    onClosed: (id) => log('CLOSED', { id }),
    out: (message) => log('OUT', message),
  })
  host.show({ id: 'probe-1', app: '计划助手', title: '到期了：周报整理', body: '12:00 到期 · 计划：Q4 复盘', actions: ['完成', '稍后 10 分钟', '推迟到明天'], theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' })
  host.show({ id: 'probe-2', app: '计划助手', title: '2 项待办到期', body: '步骤一、步骤二', actions: ['完成', '稍后 10 分钟', '推迟到明天'], theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' })
  await new Promise((resolve) => setTimeout(resolve, 1800))
  log('COUNT', host.count())
  const windows = BrowserWindow.getAllWindows()
  for (const [index, win] of windows.entries()) {
    log('BOUNDS', win.getBounds())
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(__dirname, 'toast-window-' + index + '.png'), image.toPNG())
    // What the page actually rendered, for a review without eyes on a PNG.
    const metrics = await win.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('card')
      const rect = card.getBoundingClientRect()
      const style = getComputedStyle(card)
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        app: document.getElementById('app').textContent,
        title: document.getElementById('title').textContent,
        body: document.getElementById('body').textContent,
        buttons: [...document.querySelectorAll('.btn')].map((b) => b.textContent),
        primary: document.querySelector('.btn.primary') ? document.querySelector('.btn.primary').textContent : null,
        card: { width: Math.round(rect.width), height: Math.round(rect.height), background: style.backgroundColor, radius: style.borderRadius },
        scroll: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      }
    })()`)
    log('RENDERED', metrics)
  }
  const primary = screen.getPrimaryDisplay()
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: primary.size.width, height: primary.size.height } })
  const shot = sources.find((source) => source.display_id === String(primary.id)) || sources[0]
  if (shot !== undefined) {
    const size = shot.thumbnail.getSize()
    const crop = shot.thumbnail.crop({ x: Math.max(0, size.width - 560), y: Math.max(0, size.height - 360), width: 560, height: 360 })
    fs.writeFileSync(path.join(__dirname, 'toast-desktop.png'), crop.toPNG())
    log('DESKTOP', size)
  }
  host.closeAll()
  setTimeout(() => app.quit(), 400)
})
