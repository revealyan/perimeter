// Снимок любой страницы или HTML-файла без сценария — проверять макеты глазами (дизайн-сессии v2, карты, стенд).
//
//   npx tsx packages/supervisor/scripts/html-shot.ts <url|файл.html> <out.png> [ширина] [высота] [режим]
//
// Режим: full — вся высота страницы одним файлом; pages — страница кусками по высоту окна, файлы <out>-01, -02, …
// (длинную галерею макетов иначе не рассмотреть); иначе — окно заданного размера. Ширина меньше 600 — режим
// телефона. SHOT_FORMAT=webp — снимок в WebP (quality 84). Только для разработки. Браузер закрывается с ожиданием
// выхода: иначе останется сиротой (см. ui-shot.ts).
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
import { Cdp, chromiumLauncher, findChromium } from '../src/panels/rbrowser.js';

const [target, out, w = '1440', h = '900', mode = ''] = process.argv.slice(2);
if (!target || !out) {
  console.error('html-shot <url|файл.html> <out.png> [ширина] [высота] [full|pages]');
  process.exit(2);
}
const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : pathToFileURL(target).href;
if (/:8790\b/.test(url)) {
  console.error('html-shot: прод-supervisor (8790) в снимках запрещён');
  process.exit(2);
}
const width = Number(w);
const height = Number(h);
const format = process.env['SHOT_FORMAT'] === 'webp' ? 'webp' : 'png';

const browser = await chromiumLauncher(findChromium(), { display: 'headless' })();
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);
  await new Promise((r) => setTimeout(r, 1200));
  const base: Record<string, unknown> = { format, ...(format === 'webp' ? { quality: 84 } : {}) };
  const clips: { x: number; y: number; width: number; height: number; scale: number }[] = [];
  let suffix = '';
  if (mode === 'full' || mode === 'pages') {
    const m = await cdp.send('Page.getLayoutMetrics', {}, sessionId) as { contentSize: { height: number } };
    const total = Math.min(Math.ceil(m.contentSize.height), 40_000);
    if (mode === 'full') clips.push({ x: 0, y: 0, width, height: total, scale: 1 });
    else for (let y = 0; y < total; y += height) clips.push({ x: 0, y, width, height: Math.min(height, total - y), scale: 1 });
  }
  if (clips.length === 0) clips.push({ x: 0, y: 0, width, height, scale: 1 });
  for (const [i, clip] of clips.entries()) {
    const shot = await cdp.send('Page.captureScreenshot', { ...base, captureBeyondViewport: true, clip }, sessionId) as { data: string };
    const file = mode === 'pages' ? out.replace(/\.(png|webp)$/i, `-${String(i + 1).padStart(2, '0')}.${format}`) : out;
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
    console.log(`снимок: ${file}`);
  }
  cdp.close();
} finally {
  browser.kill();
  await Promise.race([browser.exited, new Promise((r) => setTimeout(r, 5000))]);
}
process.exit(0);
