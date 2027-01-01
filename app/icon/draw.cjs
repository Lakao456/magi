// @ts-check
'use strict';
// Draws the app's icon and the menu bar icon, so neither is a file nobody can remake.
//   npm run icon        (macOS: it also packs the .icns the built app carries)
// The picture: a small team. One desk on top in the office's green, three under it, joined the way the team graph joins them.
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OUT = __dirname;

/** Runs in a blank page. Returns every picture as PNG data. */
const DRAW = `(() => {
  const png = (c) => c.toDataURL('image/png').split(',')[1];
  const sheet = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

  // The app icon, on the 1024 grid macOS uses: an 824 plate with room around it for its shadow.
  function icon(size) {
    const c = sheet(size, size), x = c.getContext('2d'), k = size / 1024;
    x.scale(k, k);
    x.save();
    x.shadowColor = 'rgba(0,0,0,0.32)'; x.shadowBlur = 26 * k; x.shadowOffsetY = 12 * k;
    const plate = x.createLinearGradient(0, 100, 0, 924);
    plate.addColorStop(0, '#2a2a26'); plate.addColorStop(1, '#0d0d0c');
    x.fillStyle = plate; x.beginPath(); x.roundRect(100, 100, 824, 824, 185); x.fill();
    x.restore();
    x.strokeStyle = 'rgba(255,255,255,0.10)'; x.lineWidth = 4;
    x.beginPath(); x.roundRect(102, 102, 820, 820, 183); x.stroke();

    const line = Math.max(16, 1.6 / k);            // still a line when the icon is 16 pixels
    x.strokeStyle = '#8d8a81'; x.lineWidth = line; x.lineCap = 'round'; x.lineJoin = 'round';
    x.beginPath();
    x.moveTo(512, 440); x.lineTo(512, 548);
    x.moveTo(267, 612); x.lineTo(267, 580); x.quadraticCurveTo(267, 548, 299, 548);
    x.lineTo(725, 548); x.quadraticCurveTo(757, 548, 757, 580); x.lineTo(757, 612);
    x.moveTo(512, 548); x.lineTo(512, 612);
    x.stroke();

    const top = x.createLinearGradient(0, 280, 0, 440);
    top.addColorStop(0, '#93dab6'); top.addColorStop(1, '#6cc39a');
    x.fillStyle = top; x.beginPath(); x.roundRect(352, 280, 320, 160, 44); x.fill();
    x.fillStyle = '#e4e1d8';
    for (const cx of [267, 512, 757]) { x.beginPath(); x.roundRect(cx - 98, 608, 196, 136, 36); x.fill(); }
    return png(c);
  }

  // The menu bar icon: black on nothing, so macOS tints it for a light or a dark bar.
  function bar(scale) {
    const c = sheet(18 * scale, 18 * scale), x = c.getContext('2d');
    x.scale(scale, scale);
    x.fillStyle = '#000'; x.strokeStyle = '#000'; x.lineWidth = 1; x.lineCap = 'butt';
    x.beginPath(); x.roundRect(5, 2, 8, 5, 1.5); x.fill();
    for (const left of [1, 7, 13]) { x.beginPath(); x.roundRect(left, 12, 4, 4, 1); x.fill(); }
    x.beginPath();
    x.moveTo(9, 7); x.lineTo(9, 12);
    x.moveTo(3, 12); x.lineTo(3, 9.5); x.lineTo(15, 9.5); x.lineTo(15, 12);
    x.stroke();
    return png(c);
  }

  const icons = {};
  for (const s of [16, 32, 64, 128, 256, 512, 1024]) icons[s] = icon(s);
  return { icons, bar1: bar(1), bar2: bar(2) };
})()`;

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await w.loadURL('about:blank');
  /** @type {{ icons: Record<string, string>, bar1: string, bar2: string }} */
  const made = await w.webContents.executeJavaScript(DRAW, true);
  const save = (/** @type {string} */ file, /** @type {string} */ data) => fs.writeFileSync(file, Buffer.from(data, 'base64'));

  save(path.join(OUT, 'icon.png'), made.icons[1024]);
  save(path.join(OUT, 'trayTemplate.png'), made.bar1);
  save(path.join(OUT, 'trayTemplate@2x.png'), made.bar2);

  if (process.platform === 'darwin') {
    const set = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-office-icon-')), 'icon.iconset');
    fs.mkdirSync(set);
    for (const [name, size] of /** @type {Array<[string, number]>} */ ([['16x16', 16], ['16x16@2x', 32], ['32x32', 32], ['32x32@2x', 64],
      ['128x128', 128], ['128x128@2x', 256], ['256x256', 256], ['256x256@2x', 512], ['512x512', 512], ['512x512@2x', 1024]])) {
      save(path.join(set, `icon_${name}.png`), made.icons[size]);
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', set, '-o', path.join(OUT, 'icon.icns')]);
    fs.rmSync(path.dirname(set), { recursive: true, force: true });
  }
  console.log(`Icons written to ${OUT}`);
  app.quit();
}).catch((err) => { console.error(err); app.exit(1); });
