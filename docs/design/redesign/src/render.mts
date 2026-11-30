// Рендер мокапов: каждый .screen из собранного HTML → свой webp (1440×900) в img/. Безголовый Chromium —
// тот же, что в панели «Браузер».   npx tsx docs/design/redesign/src/render.mts [имя…]
// Перед этим: python3 docs/design/redesign/src/build.py
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Cdp, chromiumLauncher, findChromium } from '../../../../packages/supervisor/src/panels/rbrowser.ts';

const here = import.meta.dirname;
const dir = join(here, '..');
const names = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ['codex', 'claude', 'harness', 'mix'];
const browser = await chromiumLauncher(findChromium(), { display: 'headless' })();
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  for (const name of names) {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await cdp.send('Page.navigate', { url: pathToFileURL(join(dir, `${name}.html`)).href }, sessionId);
    for (let i = 0; i < 80; i++) {
      const r = await cdp.send('Runtime.evaluate', { expression: 'document.fonts ? document.fonts.status : "loaded"', returnByValue: true }, sessionId) as { result?: { value?: string } };
      if (r.result?.value === 'loaded') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true }, sessionId);
    const height = await cdp.send('Runtime.evaluate', { expression: 'document.documentElement.scrollHeight', returnByValue: true }, sessionId) as { result: { value: number } };
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: height.result.value, deviceScaleFactor: 1, mobile: false }, sessionId);
    const rects = await cdp.send('Runtime.evaluate', {
      expression: '[...document.querySelectorAll(".screen")].map((e) => { const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })',
      returnByValue: true,
    }, sessionId) as { result: { value: Array<{ x: number; y: number; width: number; height: number }> } };
    let n = 0;
    for (const r of rects.result.value) {
      n++;
      const shot = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: 90, captureBeyondViewport: true, clip: { ...r, scale: 1 } }, sessionId) as { data: string };
      const buf = Buffer.from(shot.data, 'base64');
      writeFileSync(join(dir, 'img', `${name}-${String(n).padStart(2, '0')}.webp`), buf);
      console.log(`img/${name}-${String(n).padStart(2, '0')}.webp ${Math.round(buf.length / 1024)} КБ`);
    }
    await cdp.send('Target.closeTarget', { targetId });
  }
  cdp.close();
} finally { browser.kill(); }
process.exit(0);
