// Сравнение двух снимков попиксельно — считает Chromium, без внешних библиотек. Показывает, где расходятся кадры
// (области — рамками), и по запросу складывает увеличенные фрагменты одного места друг над другом — для глаз.
// Для сверки стенда с кадрами макета и Figma: одинаковая вёрстка на одной машине даёт ноль расхождений.
//
//   npx tsx apps/web/scripts/imgdiff.mts <a.png> <b.png>                      → % расхождения и области (x, y, w, h, пикселей)
//   npx tsx apps/web/scripts/imgdiff.mts <a.png> <b.png> <x> <y> <w> <h> <out.png> [масштаб=3]
//                                                                            → фрагменты друг над другом, а — сверху, б — снизу
//   npx tsx apps/web/scripts/imgdiff.mts <a.png> <b.png> --px x,y [x,y …]            → цвет пикселя в обоих снимках
import { readFileSync, writeFileSync } from 'node:fs';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';

const args = process.argv.slice(2);
const pxMode = args[2] === '--px';
// --shift dx,dy — кадр A стоит со сдвигом относительно B (у макета рамка телефона не в нуле)
const shiftAt = args.indexOf('--shift');
const [dx, dy] = shiftAt > 0 && args[shiftAt + 1] ? (args[shiftAt + 1]!.split(',').map(Number) as [number, number]) : [0, 0];
const extra = (pxMode ? args.length - 3 : 0) + (shiftAt > 0 ? 2 : 0);
if (args.length - extra !== 2 && !pxMode && args.length - extra !== 7 && args.length - extra !== 8) {
  console.error('imgdiff <a.png> <b.png> [<x> <y> <w> <h> <out.png> [масштаб=3] | --px x,y …]');
  process.exit(2);
}
const [a, b] = [readFileSync(args[0]!), readFileSync(args[1]!)].map((buf) => `data:image/png;base64,${buf.toString('base64')}`);
const crop = args.length - extra >= 7 && !pxMode ? { x: Number(args[2]), y: Number(args[3]), w: Number(args[4]), h: Number(args[5]) } : null;
const scale = args.length - extra >= 8 && !pxMode ? Number(args[7]) : 3;

const browser = await chromiumLauncher(findChromium(), { display: 'headless' })();
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);

  const load = `(async () => {
    const im = (u) => new Promise((r, j) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => j(new Error('не картинка')); i.src = u; });
    const [A, B] = await Promise.all([im(${JSON.stringify(a)}), im(${JSON.stringify(b)})]);
    const px = (img) => { const c = new OffscreenCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width, h: img.height }; };
    window.__A = A; window.__B = B; window.__pa = px(A); window.__pb = px(B);
    return [A.width, A.height, B.width, B.height];
  })()`;
  const size = await cdp.send('Runtime.evaluate', { expression: load, awaitPromise: true, returnByValue: true }, sessionId) as { result?: { value?: number[] }; exceptionDetails?: { text?: string } };
  if (size.exceptionDetails) { console.error('не открыл картинки:', size.exceptionDetails.text); process.exit(1); }
  const [aw, ah, bw, bh] = size.result!.value!;
  if (aw !== bw || ah !== bh) console.error(`разные размеры: ${aw}×${ah} и ${bw}×${bh} — сравнивается общая часть`);

  if (pxMode) {
    const points = args.slice(3).map((p) => p.split(',').map(Number) as [number, number]);
    const expr = `(async () => {
      const out = [];
      for (const img of [window.__A, window.__B]) {
        const c = new OffscreenCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0);
        out.push(${JSON.stringify(points)}.map(([px, py]) => Array.from(x.getImageData(px, py, 1, 1).data.slice(0, 3)).join(',')));
      }
      return out;
    })()`;
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId) as { result?: { value?: string[][] } };
    const [ca, cb] = r.result!.value!;
    points.forEach(([x, y], i) => console.log(`  (${x},${y})  a: rgb(${ca![i]})   b: rgb(${cb![i]})`));
  } else if (!crop) {
    const diff = `(() => {
      const { d: da } = window.__pa, { d: db } = window.__pb, w = Math.min(${aw} - ${dx}, ${bw} + ${dx}, ${bw}), h = Math.min(${ah} - ${dy}, ${bh} + ${dy}, ${bh});
      const THR = 24, CS = 6, gw = Math.ceil(w / CS), gh = Math.ceil(h / CS), cell = new Uint32Array(gw * gh);
      let n = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = ((y + ${dy}) * ${aw} + (x + ${dx})) * 4, j = (y * ${bw} + x) * 4;
        const dd = Math.max(Math.abs(da[i] - db[j]), Math.abs(da[i + 1] - db[j + 1]), Math.abs(da[i + 2] - db[j + 2]));
        if (dd > THR) { n++; cell[((y / CS) | 0) * gw + ((x / CS) | 0)]++; }
      }
      const seen = new Uint8Array(gw * gh), boxes = [];
      for (let c0 = 0; c0 < gw * gh; c0++) {
        if (!cell[c0] || seen[c0]) continue;
        const stack = [c0]; seen[c0] = 1;
        let x0 = gw, y0 = gh, x1 = 0, y1 = 0, cnt = 0;
        while (stack.length) {
          const c = stack.pop(), cx = c % gw, cy = (c / gw) | 0;
          cnt += cell[c]; x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy);
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            const nc = ny * gw + nx;
            if (cell[nc] && !seen[nc]) { seen[nc] = 1; stack.push(nc); }
          }
        }
        boxes.push({ x: x0 * CS, y: y0 * CS, w: (x1 - x0 + 1) * CS, h: (y1 - y0 + 1) * CS, px: cnt });
      }
      return { total: w * h, n, pct: +(100 * n / (w * h)).toFixed(3), boxes: boxes.sort((p, q) => q.px - p.px) };
    })()`;
    const r = await cdp.send('Runtime.evaluate', { expression: diff, returnByValue: true }, sessionId) as { result?: { value?: { total: number; n: number; pct: number; boxes: Array<{ x: number; y: number; w: number; h: number; px: number }> } } };
    const v = r.result!.value!;
    console.log(`различаются ${v.n} из ${v.total} пикселей (${v.pct} %); областей: ${v.boxes.length}`);
    for (const bx of v.boxes.slice(0, 60)) console.log(`  x=${bx.x} y=${bx.y} w=${bx.w} h=${bx.h}  пикселей ${bx.px}`);
    if (v.boxes.length > 60) console.log(`  … ещё ${v.boxes.length - 60}`);
  } else {
    // фрагменты рисуются на canvas (×scale, без сглаживания) друг над другом: а — сверху, б — снизу
    const build = `(async () => {
      const im = (u) => new Promise((r, j) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => j(new Error('не картинка')); i.src = u; });
      const [A, B] = await Promise.all([im(${JSON.stringify(a)}), im(${JSON.stringify(b)})]);
      document.body.style.cssText = 'margin:0;background:#26262a;font:12px monospace;color:#ddd';
      const put = (label, img) => {
        const h = document.createElement('div'); h.style.cssText = 'padding:4px 6px'; h.textContent = label; document.body.append(h);
        const c = document.createElement('canvas'); c.width = ${crop.w * scale}; c.height = ${crop.h * scale}; c.style.cssText = 'display:block';
        const x = c.getContext('2d'); x.imageSmoothingEnabled = false;
        x.drawImage(img, ${crop.x}, ${crop.y}, ${crop.w}, ${crop.h}, 0, 0, ${crop.w * scale}, ${crop.h * scale}); document.body.append(c);
      };
      put('A (верх) · x=${crop.x} y=${crop.y} w=${crop.w} h=${crop.h} · ×${scale}', A);
      put('B (низ)', B);
      return [Math.ceil(Math.max(...[...document.body.children].map((e) => e.getBoundingClientRect().right))), Math.ceil(document.body.scrollHeight)];
    })()`;
    const built = await cdp.send('Runtime.evaluate', { expression: build, awaitPromise: true, returnByValue: true }, sessionId) as { result?: { value?: number[] }; exceptionDetails?: { text?: string } };
    if (built.exceptionDetails) { console.error('страница не собралась:', built.exceptionDetails.text); process.exit(1); }
    const [pw, ph] = built.result!.value!;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: pw, height: ph, deviceScaleFactor: 1, mobile: false }, sessionId);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: pw, height: ph, scale: 1 } }, sessionId) as { data: string };
    writeFileSync(args[6]!, Buffer.from(shot.data, 'base64'));
    console.log(`фрагменты: ${args[6]}`);
  }
  cdp.close();
} finally {
  browser.kill();
  await Promise.race([browser.exited, new Promise((r) => setTimeout(r, 5000))]);
}
process.exit(0);
