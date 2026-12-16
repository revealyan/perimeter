// Иконки пульта (PWA: «На экран „Домой“» на iPhone и Android) — SVG-марка, растеризованная headless Chromium:
// public/icons/{favicon-32,icon-192,icon-512,icon-maskable-512,apple-touch-icon}.png. Запуск: npx tsx apps/web/scripts/icons.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cdp, chromiumArgs, explainLaunchError, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';

const here = import.meta.url;
const out = new URL('../public/icons/', here);
const profile = new URL('../node_modules/.cache/icons-profile/', here).pathname;

/** Марка: скруглённый квадрат с градиентом и белой «P» — как на экране «Новая сессия». */
const mark = (size: number, bleed = false): string => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b8cf5"/><stop offset="1" stop-color="#4b4dd6"/></linearGradient>
    <filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#4b4dd6" flood-opacity="0.45"/></filter>
  </defs>
  ${bleed ? '<rect x="0" y="0" width="512" height="512" fill="url(#g)"/>' : '<rect x="40" y="40" width="432" height="432" rx="108" fill="url(#g)" filter="url(#s)"/>'}
  <text x="256" y="256" text-anchor="middle" dominant-baseline="central" font-family="Inter, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif" font-weight="700" font-size="300" fill="#fff">P</text>
</svg>`;

async function launch(): Promise<{ wsUrl: string; kill: () => void }> {
  const exe = findChromium();
  if (!exe) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const child: ChildProcess = spawn(exe, [...chromiumArgs(profile)], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  const kill = (): void => { if (child.pid === undefined) return; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* уже вышел */ } };
  return new Promise((resolve, reject) => {
    let tail = '';
    const timer = setTimeout(() => { kill(); reject(new Error(`Chromium не ответил за 30 с: ${explainLaunchError(tail) ?? tail.slice(-300)}`)); }, 30_000);
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (d: string) => {
      tail = (tail + d).slice(-4000);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(tail);
      if (m) { clearTimeout(timer); resolve({ wsUrl: m[1]!, kill }); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Chromium вышел при запуске (${code})`)); });
  });
}

async function main(): Promise<void> {
  const { wsUrl, kill } = await launch();
  try {
    const cdp = await Cdp.connect(wsUrl);
    const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }, sessionId);
    mkdirSync(out, { recursive: true });
    // iOS сам скругляет и не любит прозрачность: apple-touch-icon и maskable — во всю площадь, без тени
    for (const [name, size, bleed] of [['favicon-32', 32, false], ['icon-192', 192, false], ['icon-512', 512, false], ['icon-maskable-512', 512, true], ['apple-touch-icon', 180, true]] as const) {
      const svg = mark(size, bleed);
      const html = `<!doctype html><html><head><style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style></head><body><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`;
      await cdp.send('Page.navigate', { url: `data:text/html;base64,${Buffer.from(html).toString('base64')}` }, sessionId);
      await new Promise((r) => setTimeout(r, 400));
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false }, sessionId);
      const shot = (await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: size, height: size, scale: 1 }, captureBeyondViewport: true }, sessionId)) as { data: string };
      writeFileSync(join(out.pathname, `${name}.png`), Buffer.from(shot.data, 'base64'));
      console.log(`${name}.png ${size}×${size}`);
    }
    cdp.close();
  } finally {
    kill();
    rmSync(profile, { recursive: true, force: true });
  }
}

await main();
