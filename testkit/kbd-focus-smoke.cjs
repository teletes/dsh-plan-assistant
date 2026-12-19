/**
 * Real-browser check of the focus mechanics the panel's shortcuts rely on
 * (the bundled client tests stub React, so focus never happens there).
 *
 * Part 1 — click focus:
 *   1. a click on the panel's blank area focuses the panel root (tabindex=-1);
 *   2. a mouse-down on a row fires the row's handler and focuses the row;
 *   3. Space then reaches the panel handler with the row as target, so the
 *      row keys act on the row that was clicked (there is no key that moves
 *      a cursor from row to row).
 *
 * Part 2 — focus that leaves with a removed element ("press N, Esc, and then
 * 1–5 are dead"): the dialog's autofocus input takes the focus with it when it
 * unmounts, the browser focuses nothing, and no key reaches the panel. The
 * page installs the same tracking the panel uses and checks that a removal
 * brings the focus back while a deliberate move away keeps it gone.
 *
 * It drives the companion's Electron through the Chrome DevTools Protocol, so
 * the mouse and key events are the real ones. Run from the package root:
 *
 *   companion\node_modules\electron\dist\electron.exe testkit\kbd-focus-smoke.cjs
 */
const { app, BrowserWindow } = require('electron')

const results = []
const check = (name, ok, detail) => results.push({ ok, name, detail })

/** A hidden page driven through CDP with real mouse and key events. */
async function open(page) {
  const win = new BrowserWindow({ show: false, width: 480, height: 480 })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
  const dbg = win.webContents.debugger
  dbg.attach('1.3')
  const send = (method, params) => dbg.sendCommand(method, params)
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const js = (code) => win.webContents.executeJavaScript(code)
  const click = async (id) => {
    const { x, y } = await js(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const press = (key, code, vk, text) => send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, ...(text === undefined ? {} : { text }) })
    .then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }))
  const active = () => js('document.activeElement === null ? "none" : document.activeElement.id || document.activeElement.tagName')
  return { win, js, click, press, active }
}

// ── Part 1 ──

const clickPage = `<!doctype html><html><body style="margin:0">
<section id="root" tabindex="-1" style="padding:20px;width:300px">
  <button id="tab">Tab</button>
  <div id="scroll" style="height:90px;overflow:auto">
  <ul style="padding:0;list-style:none">
    <li id="r1" tabindex="-1" data-kbd-id="r1" style="padding:8px"><button id="lead">o</button> <span id="t1">row one</span></li>
    <li id="r2" tabindex="-1" data-kbd-id="r2" style="padding:8px"><span id="t2">row two</span></li>
    <li style="padding:8px;height:120px">tall row</li>
  </ul>
  </div>
  <div id="blank" style="height:60px">blank</div>
</section>
<script>
  window.log = []
  window.clicks = { tab: 0, lead: 0 }
  document.getElementById('tab').addEventListener('click', () => { window.clicks.tab += 1 })
  document.getElementById('lead').addEventListener('click', () => { window.clicks.lead += 1 })
  for (const li of document.querySelectorAll('li')) li.addEventListener('mousedown', () => { window.log.push(['mousedown', li.id]) })
  // The panel's own rule: a focused button keeps Space/Enter for its native click.
  document.getElementById('root').addEventListener('keydown', (event) => {
    window.log.push(['keydown', event.target.id, event.key])
    if (event.target.tagName === 'BUTTON' && (event.key === ' ' || event.key === 'Enter')) return
    event.preventDefault()
  })
</script></body></html>`

async function clickAndCursor() {
  const { js, click, press, active } = await open(clickPage)
  const log = () => js('window.log.slice()')
  const clear = () => js('window.log.length = 0')

  // 1. Clicking the panel's blank area focuses the root; a key then reaches the root handler.
  await click('blank')
  check('click on blank panel area focuses the panel root', (await active()) === 'root', 'activeElement=' + await active())
  await clear()
  await press('n', 'KeyN', 78, 'n')
  let entries = await log()
  check('N reaches the panel handler with the root as target', entries.some((one) => one[0] === 'keydown' && one[1] === 'root' && one[2] === 'n'), JSON.stringify(entries))

  // 2–3. A mouse-down on a row: the row handler fires, the row takes focus, and Space targets it.
  await click('t2')
  entries = await log()
  check('mouse-down on a row fires its handler and focuses the row', entries.some((one) => one[0] === 'mousedown' && one[1] === 'r2') && (await active()) === 'r2', JSON.stringify(entries) + ' activeElement=' + await active())
  await clear()
  await press(' ', 'Space', 32, ' ')
  entries = await log()
  check('Space reaches the handler with the row as target', entries.some((one) => one[0] === 'keydown' && one[1] === 'r2' && one[2] === ' '), JSON.stringify(entries))

  // 4. Click the tab button: the button holds focus, and Space re-clicks it (the native rule).
  await click('tab')
  const clicksBefore = await js('window.clicks.tab')
  await press(' ', 'Space', 32, ' ')
  const clicksNative = await js('window.clicks.tab')
  check('control: a focused button keeps Space for its native click', clicksNative === clicksBefore + 1, 'tab clicks ' + clicksBefore + ' -> ' + clicksNative)

  // Informational: with no cursor keys of its own, what the arrow keys do now.
  // Focus on the panel root, then on a row inside the scroll container.
  await js('document.getElementById("root").focus({ preventScroll: true }); document.getElementById("scroll").scrollTop = 0')
  await press('ArrowDown', 'ArrowDown', 40)
  const fromRoot = await js('document.getElementById("scroll").scrollTop')
  await js('document.querySelector(\'[data-kbd-id="r1"]\').focus({ preventScroll: true }); document.getElementById("scroll").scrollTop = 0')
  await press('ArrowDown', 'ArrowDown', 40)
  const fromRow = await js('document.getElementById("scroll").scrollTop')
  console.log('  (arrow keys scroll ' + fromRoot + 'px with the panel root focused, ' + fromRow + 'px with a row inside the list focused)')
}

// ── Part 2 ──

const restorePage = `<!doctype html><html><body style="margin:0">
<section id="root" tabindex="-1" style="padding:20px;width:300px">
  <button id="tab">Tab</button>
  <div id="dlg"><input id="smart"></div>
  <button id="gone">self-removing</button>
</section>
<div id="outside" style="height:80px;background:#ddd">outside, not focusable</div>
<input id="chat" placeholder="chat composer">
<script>
  const root = document.getElementById('root')
  window.log = []
  let focusInside = false
  root.addEventListener('keydown', (event) => { window.log.push(['keydown', event.target.id || event.target.tagName, event.key]) })
  // The panel's tracking: a removal keeps the flag, a deliberate move away clears it.
  root.addEventListener('focusin', () => { focusInside = true })
  root.addEventListener('focusout', (event) => {
    const next = event.relatedTarget
    if (next !== null) { if (!root.contains(next)) focusInside = false; return }
    const leaving = event.target
    queueMicrotask(() => { if (leaving.isConnected) focusInside = false })
  })
  // What the panel does after every commit.
  window.afterCommit = () => {
    if (!focusInside || document.activeElement !== document.body) return 'skip'
    root.focus({ preventScroll: true })
    return 'restored'
  }
</script></body></html>`

async function focusRestore() {
  const { js, click, press, active } = await open(restorePage)
  const keydowns = () => js('window.log.filter((one) => one[0] === "keydown")')

  // N then Esc: the dialog's input had focus and is removed; the browser focuses nothing.
  await js('document.getElementById("smart").focus(); document.getElementById("dlg").remove()')
  const dropped = await active()
  await js('window.log.length = 0')
  await press('1', 'Digit1', 49, '1')
  check('reproduction: once the focused dialog is removed, a key never reaches the panel',
    dropped === 'BODY' && (await keydowns()).length === 0, 'activeElement=' + dropped + ' keydowns=' + JSON.stringify(await keydowns()))
  // The panel's commit brings the focus back, and 1 reaches it.
  const restored = await js('window.afterCommit()')
  await js('window.log.length = 0')
  await press('1', 'Digit1', 49, '1')
  const ones = await keydowns()
  check('fix: the commit after the removal returns focus to the panel and the 1 key reaches it',
    restored === 'restored' && ones.length === 1 && ones[0][1] === 'root', restored + ' ' + JSON.stringify(ones))

  // A clicked button whose row leaves the list (complete, postpone): same loss, same restore.
  await click('gone')
  await js('document.getElementById("gone").remove()')
  const afterButton = await js('window.afterCommit()')
  check('a clicked button that unmounts drops the focus the same way, and gets it back', afterButton === 'restored' && (await active()) === 'root', afterButton + ' activeElement=' + await active())

  // A move within the panel keeps the flag, so a later removal still restores.
  await js('document.getElementById("tab").focus(); document.getElementById("dlg") === null || document.getElementById("dlg").remove()')
  await js('const b = document.createElement("button"); b.id = "gone2"; document.getElementById("root").appendChild(b); b.focus()')
  await js('document.getElementById("gone2").remove()')
  check('focus moving within the panel keeps the tracking, a later removal still restores', (await js('window.afterCommit()')) === 'restored', '')

  // A real click on a non-focusable spot outside the panel is deliberate: focus must stay gone.
  await click('tab')
  await click('outside')
  const outsideActive = await active()
  const outsideDecision = await js('window.afterCommit()')
  check('a click on a non-focusable spot outside the panel is not undone', outsideActive === 'BODY' && outsideDecision === 'skip', outsideActive + ' ' + outsideDecision)

  // A programmatic move into the chat composer is deliberate too.
  await js('document.getElementById("root").focus(); document.getElementById("chat").focus()')
  const chatDecision = await js('window.afterCommit()')
  check('focus moved into an element outside the panel (the chat) is not pulled back', chatDecision === 'skip' && (await active()) === 'chat', chatDecision + ' ' + await active())
}

app.whenReady().then(async () => {
  await clickAndCursor()
  await focusRestore()
  for (const one of results) console.log((one.ok ? 'PASS ' : 'FAIL ') + one.name + (one.ok || one.detail === '' ? '' : '  — ' + one.detail))
  app.exit(results.every((one) => one.ok) ? 0 : 1)
}).catch((error) => { console.error(error); app.exit(2) })
