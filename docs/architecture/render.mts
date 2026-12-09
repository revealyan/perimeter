// Снимки карты программы: каждая секция map.html → webp в img/ (светлая тема) и в --dark <папка> (тёмная, для проверки).
// Тот же безголовый Chromium, что в панели «Браузер».   npx tsx docs/architecture/render.mts [--dark <папка>] [--only id,id]
// Перед этим: node docs/architecture/build.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Cdp, chromiumLauncher, findChromium } from '../../packages/supervisor/src/panels/rbrowser.ts';

const here = import.meta.dirname;
const args = process.argv.slice(2);
const arg = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const darkDir = arg('--dark');
const only = arg('--only')?.split(',');
const SHOTS = ['top', 'layers', 'flows', 'share', 'pkg-protocol', 'pkg-supervisor', 'pkg-scripts', 'pkg-desktop', 'states', 'protocol', 'disk', 'bugs', 'next'];
const WIDTH = 1280;

const browser = await chromiumLauncher(findChromium(), { display: 'headless' })();
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Log.enable', {}, sessionId);
  const problems: string[] = [];
  // исключения страницы и записи консоли с уровнем error — в отчёт: снимок «выглядит», а скрипт упал
  cdp.on((e) => {
    if (e.method === 'Runtime.exceptionThrown') problems.push(String((e.params as { exceptionDetails?: { exception?: { description?: string } } }).exceptionDetails?.exception?.description ?? 'исключение'));
    if (e.method === 'Log.entryAdded') {
      const en = (e.params as { entry?: { level?: string; text?: string } }).entry;
      if (en?.level === 'error') problems.push(en.text ?? 'ошибка в консоли');
    }
  });
  for (const theme of ['light', 'dark'] as const) {
    if (theme === 'dark' && !darkDir) continue;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, sessionId);
    await cdp.send('Page.navigate', { url: pathToFileURL(join(here, 'map.html')).href }, sessionId);
    for (let i = 0; i < 50; i++) {
      const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sessionId) as { result?: { value?: string } };
      if (r.result?.value === 'complete') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true }, sessionId);
    const height = await cdp.send('Runtime.evaluate', { expression: 'document.documentElement.scrollHeight', returnByValue: true }, sessionId) as { result: { value: number } };
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: height.result.value, deviceScaleFactor: 1, mobile: false }, sessionId);
    const rects = await cdp.send('Runtime.evaluate', {
      expression: `(${JSON.stringify(SHOTS.filter((s) => !only || only.includes(s)))}).map((id) => { const e = id === 'top' ? document.querySelector('.tiles') : id === 'share' ? document.querySelector('#code figure.chart') : document.getElementById(id); if (!e) return { id, missing: true }; const r = e.getBoundingClientRect(); return { id, x: r.left + scrollX, y: r.top + scrollY - (id === 'top' ? 300 : 52), width: r.width, height: r.height + (id === 'top' ? 300 : 52) }; })`,
      returnByValue: true,
    }, sessionId) as { result: { value: Array<{ id: string; missing?: boolean; x: number; y: number; width: number; height: number }> } };
    const dir = theme === 'dark' && darkDir ? darkDir : join(here, 'img');
    mkdirSync(dir, { recursive: true });
    for (const r of rects.result.value) {
      if (r.missing) { console.error(`нет секции ${r.id}`); continue; }
      const shot = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: 84, captureBeyondViewport: true, clip: { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 } }, sessionId) as { data: string };
      const buf = Buffer.from(shot.data, 'base64');
      writeFileSync(join(dir, `${r.id}${theme === 'dark' ? '-dark' : ''}.webp`), buf);
      console.log(`${theme} ${r.id}: ${Math.round(r.width)}×${Math.round(r.height)} → ${Math.round(buf.length / 1024)} КБ`);
    }
  }
  cdp.close();
  if (problems.length) { console.error('ошибки на странице:', problems); process.exitCode = 1; }
} finally { browser.kill(); }
if (process.exitCode) process.exit(process.exitCode);
process.exit(0);
