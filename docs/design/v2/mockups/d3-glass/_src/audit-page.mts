// Контраст хрома страницы-галереи (всё вне .zw) в обеих темах. Запуск из корня основного дерева.
import { Cdp, chromiumLauncher, findChromium } from '/home/perimeter/projects/perimeter/packages/supervisor/src/panels/rbrowser.js';
const BASE = 'http://127.0.0.1:8892/d3-glass/index.html';
const FN = `(() => {
  const MIN = 4.5;
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const bgOf = (el) => { const layers = []; let e = el; let op = 1; let base = null; while (e && e !== document) { const cs = getComputedStyle(e); op *= Number(cs.opacity); const c = parse(cs.backgroundColor); if (c && c.a > 0) { if (c.a >= 1) { base = c; break; } layers.push(c); } e = e.parentElement; } if (!base) base = { r: 255, g: 255, b: 255, a: 1 }; let bg = { ...base }; for (const l of layers.reverse()) bg = over(l, bg); return { bg, op }; };
  const low = []; const seen = new Set(); let n = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const txt = node.textContent.replace(/\\s+/g, ' ').trim(); if (!txt) continue;
    const el = node.parentElement; if (!el || el.closest('.zw') || el.closest('script')) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
    n++;
    const fg = parse(cs.color); const { bg, op } = bgOf(el);
    const eff = fg.a < 1 ? over(fg, bg) : fg; const eff2 = op < 1 ? over({ ...eff, a: op }, bg) : eff;
    const cr = ratio(eff2, bg);
    if (cr < MIN) { const key = cs.color + '|' + bg.r + ',' + bg.g + ',' + bg.b + '|' + op; if (!seen.has(key)) { seen.add(key); low.push({ r: Math.round(cr * 100) / 100, t: txt.slice(0, 40), op, sel: el.tagName.toLowerCase() + '.' + (typeof el.className === 'string' ? el.className : '') }); } }
  }
  return { n, low };
})()`;
const browser = await chromiumLauncher(findChromium(), { display: 'headless' })();
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  for (const theme of ['light', 'dark']) {
    await cdp.send('Page.navigate', { url: `${BASE}?theme=${theme}` }, sessionId);
    await new Promise((r) => setTimeout(r, 1200));
    const res = await cdp.send('Runtime.evaluate', { expression: FN, returnByValue: true }, sessionId) as { result: { value: { n: number; low: { r: number; t: string; op: number; sel: string }[] } } };
    const v = res.result.value;
    console.log(`${theme}: текстовых узлов вне кадров ${v.n}; ниже 4,5:1 — ${v.low.length}`);
    for (const l of v.low) console.log(`  ${l.r}\top=${l.op}\t${l.sel}\t${l.t}`);
  }
  cdp.close();
} finally {
  browser.kill();
  await Promise.race([browser.exited, new Promise((r) => setTimeout(r, 5000))]);
}
process.exit(0);
