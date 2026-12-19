// Rasterize an SVG with the companion's Chromium (Electron) into a PNG of an exact size.
// Usage, from the package root (clear ELECTRON_RUN_AS_NODE first — the DSH Host sets it):
//   pwsh -c "Remove-Item Env:ELECTRON_RUN_AS_NODE -EA 0; & .\companion\node_modules\electron\dist\electron.exe testkit\icon-raster.cjs icon.svg assets\icon-256.png 256"
// assets/icon-256.png is the raster storefront icon the awesome-dsh-plugin entry points at;
// regenerate it whenever icon.svg changes.
// Transparent background is preserved; the result is resized to <size> x <size> so a
// HiDPI display scale never leaks into the output.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [src, out, sizeArg] = process.argv.slice(2);
const size = Number(sizeArg || 256);

app.whenReady().then(async () => {
  const svg = fs.readFileSync(src, 'utf8');
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>'
    + 'html,body{margin:0;padding:0;background:transparent;width:' + size + 'px;height:' + size + 'px;overflow:hidden}'
    + 'img{display:block;width:' + size + 'px;height:' + size + 'px}'
    + '</style></head><body><img id="i" alt="" src="data:image/svg+xml;charset=utf-8,'
    + encodeURIComponent(svg) + '"></body></html>';
  const win = new BrowserWindow({
    width: size, height: size, show: false, frame: false, transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => { const i = document.getElementById("i");'
    + ' const ready = i.complete ? Promise.resolve() : new Promise((r) => { i.onload = r; });'
    + ' ready.then(() => requestAnimationFrame(() => requestAnimationFrame(resolve))); })');
  const captured = await win.webContents.capturePage();
  const image = captured.resize({ width: size, height: size });
  const bitmap = image.toBitmap(); // BGRA, size * size * 4
  const corner = (x, y) => { const o = (y * size + x) * 4; return bitmap[o + 3]; };
  let opaque = 0;
  for (let p = 3; p < bitmap.length; p += 4) if (bitmap[p] > 0) opaque += 1;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, image.toPNG());
  console.log(JSON.stringify({
    out, size: image.getSize(), bytes: fs.statSync(out).size,
    cornerAlpha: [corner(0, 0), corner(size - 1, 0), corner(0, size - 1), corner(size - 1, size - 1)],
    opaqueRatio: Number((opaque / (size * size)).toFixed(3)),
  }));
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
