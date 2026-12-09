// Снимок с наездом: shot.mts <url> <out.webp> <w> <h> [scale=1] [x y cw ch]  — clip в CSS-пикселях, scale — во сколько увеличить.
import { writeFileSync } from 'node:fs';
import { Cdp, chromiumLauncher, findChromium } from '/home/perimeter/projects/perimeter/packages/supervisor/src/panels/rbrowser.js';
const [url, out, w = '1440', h = '900', scale = '1', x = '0', y = '0', cw = '0', ch = '0'] = process.argv.slice(2);
if (/:8790\b/.test(url)) { console.error('прод 8790 запрещён'); process.exit(2); }
const width = Number(w), height = Number(h), sc = Number(scale);
const browser = await chromiumLauncher(findChromium(), { display: 'headless' })();
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);
  await new Promise((r) => setTimeout(r, 1200));
  const clipW = Number(cw) || width, clipH = Number(ch) || height;
  const shot = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: 88, captureBeyondViewport: true, clip: { x: Number(x), y: Number(y), width: clipW, height: clipH, scale: sc } }, sessionId) as { data: string };
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('снимок:', out, clipW * sc, 'x', clipH * sc);
  cdp.close();
} finally {
  browser.kill();
  await Promise.race([browser.exited, new Promise((r) => setTimeout(r, 5000))]);
}
process.exit(0);
