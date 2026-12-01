#!/usr/bin/env node
// Screenshots for docs/traffic-simulation.md, taken from the running dev server (npm run dev, localhost:5173)
// in headless Chrome with software WebGL (SwiftShader). One JSON step file per shot in scripts/docs/shots/.
//
//   node scripts/docs/capture_screenshots.mjs                 every shot
//   node scripts/docs/capture_screenshots.mjs 06-campuses     only the named shots
//
// A step file: {"url": "...#place=...", "w": 1400, "h": 900, "do": [step, ...]} where a step is one of
//   {"wait": ms}                       pause (the map, tiles and the simulation need time in software GL)
//   {"eval": "js"}                     run in the page; helpers below are on window.__d
//   {"shot": "name.png"}               save docs/img/traffic/name.png
// Each shot starts from a fresh browser profile, so no saved draft scenario or layer choice carries over.
// Needs google-chrome on PATH and the dev build (window.__twinMap is exposed in dev only).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const shotsDir = path.join(root, 'scripts', 'docs', 'shots');
const outDir = path.join(root, 'docs', 'img', 'traffic');
fs.mkdirSync(outDir, { recursive: true });
const wanted = process.argv.slice(2);
const files = fs
  .readdirSync(shotsDir)
  .filter((f) => f.endsWith('.json'))
  .filter((f) => !wanted.length || wanted.includes(f.replace(/\.json$/, '')))
  .sort();

// Helpers available to every eval step as window.__d.
const HELPERS = `window.__d = {
  map: () => window.__twinMap,
  // a button / tab / radio by its aria-label, title or visible text (exact, then prefix), optionally inside a selector
  click(label, within) {
    const scope = within ? document.querySelector(within) : document;
    if (!scope) return 'no scope ' + within;
    const all = [...scope.querySelectorAll('button,[role=tab],[role=radio],[role=switch],a,label')];
    const name = (b) => (b.getAttribute('aria-label') || b.title || b.textContent || '').trim();
    const b = all.find((x) => name(x) === label) || all.find((x) => name(x).startsWith(label));
    if (!b) return 'not found: ' + label;
    b.click();
    return name(b).slice(0, 60);
  },
  jump(lng, lat, zoom, pitch = 0, bearing = 0) {
    window.__twinMap.jumpTo({ center: [lng, lat], zoom, pitch, bearing });
    return 1;
  },
  // a click on the map canvas at a lon/lat (what a user's click does)
  clickAt(lng, lat, shift = false) {
    const m = window.__twinMap;
    const p = m.project([lng, lat]);
    const cv = m.getCanvas();
    const r = cv.getBoundingClientRect();
    for (const t of ['mousedown', 'mouseup', 'click'])
      cv.dispatchEvent(new MouseEvent(t, { bubbles: true, clientX: r.left + p.x, clientY: r.top + p.y, button: 0, shiftKey: shift }));
    return [Math.round(p.x), Math.round(p.y)];
  },
  text(sel) {
    const n = document.querySelector(sel);
    return n ? n.innerText.slice(0, 600) : 'none: ' + sel;
  },
};
1`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port = 9400;

async function runShot(file) {
  const steps = JSON.parse(fs.readFileSync(path.join(shotsDir, file), 'utf-8'));
  const w = steps.w ?? 1400;
  const h = steps.h ?? 900;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'docshot-'));
  port += 1;
  const chrome = spawn(
    'google-chrome',
    [
      '--headless=new', '--no-first-run', `--user-data-dir=${profile}`, '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist', `--remote-debugging-port=${port}`, `--window-size=${w},${h}`, 'about:blank',
    ],
    { stdio: 'ignore' },
  );
  let ws;
  for (let i = 0; i < 60 && !ws; i += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch {
      // not up yet
    }
  }
  if (!ws) throw new Error('chrome did not start');
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d);
      pending.delete(d.id);
    }
    if (d.method === 'Runtime.exceptionThrown') errors.push(String(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text).slice(0, 300));
  });
  const send = (method, params = {}) =>
    new Promise((r) => {
      id += 1;
      pending.set(id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: steps.url });
  let helpersIn = false;
  for (const s of steps.do) {
    if (s.wait) await sleep(s.wait);
    if (s.eval) {
      if (!helpersIn) {
        await send('Runtime.evaluate', { expression: HELPERS });
        helpersIn = true;
      }
      const r = await send('Runtime.evaluate', { expression: s.eval, awaitPromise: true, returnByValue: true });
      const v = r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description;
      console.log(`  ${file}: ${JSON.stringify(v)?.slice(0, 300)}`);
    }
    if (s.shot) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(outDir, s.shot), Buffer.from(r.result.data, 'base64'));
      console.log(`  saved docs/img/traffic/${s.shot}`);
    }
  }
  if (errors.length) console.log(`  page errors: ${errors.slice(-3).join(' / ')}`);
  ws.close();
  chrome.kill();
  await sleep(500);
  fs.rmSync(profile, { recursive: true, force: true });
}

for (const f of files) {
  console.log(f);
  await runShot(f);
}
process.exit(0);
