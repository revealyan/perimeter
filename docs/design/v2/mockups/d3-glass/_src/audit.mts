// Аудит макетов G «Стекло»: контраст текста (WCAG) по вычисленным стилям в каждом кадре × тема, обрезанный текст,
// вылет за окно. Запуск из корня основного дерева: npx tsx docs/design/v2/mockups/d3-glass/_src/audit.mts [id ...] [--min 4.5]
import { Cdp, chromiumLauncher, findChromium } from '/home/perimeter/projects/perimeter/packages/supervisor/src/panels/rbrowser.js';

const args = process.argv.slice(2);
const minIdx = args.indexOf('--min');
const MIN = minIdx >= 0 ? Number(args[minIdx + 1]) : 4.5;
const ids = args.filter((a, i) => !a.startsWith('--') && !(minIdx >= 0 && i === minIdx + 1));
const BASE = 'http://127.0.0.1:8892/d3-glass/index.html';
const ALL = ['g1', 'g1l', 'g2', 'g3', 'g4', 'g4b', 'g5', 'g6', 'g7', 'g7b', 'g8', 'g9', 'g10', 'g11', 'g12', 'g13', 'gm1', 'gm2', 'gm3', 't-beta', 't-mint', 't-violet', 't-sunset', 't-rose', 't-lime', 't-graphite', 't-betal', 't-mintl', 't-sunsetl'];
const list = ids.length ? ids : ALL;

const FN = `(() => {
  const MIN = ${MIN};
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const bgOf = (el) => {
    const layers = []; let e = el; let op = 1; let base = null;
    while (e && e !== document) {
      const cs = getComputedStyle(e); op *= Number(cs.opacity);
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) { if (c.a >= 1) { base = c; break; } layers.push(c); }
      if (cs.backgroundImage && cs.backgroundImage !== 'none') layers.push({ grad: cs.backgroundImage.slice(0, 40) });
      e = e.parentElement;
    }
    if (!base) base = { r: 255, g: 255, b: 255, a: 1 };
    let bg = { ...base };
    for (const l of layers.reverse()) { if (l.grad) { bg.grad = l.grad; continue; } bg = over(l, bg); }
    return { bg, op };
  };
  const fig = [...document.querySelectorAll('figure.board')].find((f) => f.style.display !== 'none');
  if (!fig) return { error: 'нет видимого кадра' };
  const root = fig.querySelector('.win, .phone');
  const wr = root.getBoundingClientRect();
  const seen = new Set(); const low = []; const clip = []; const out = [];
  const desc = (el) => { const p = []; let e = el; while (e && e !== root && p.length < 4) { p.unshift(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')); e = e.parentElement; } return p.join(' > '); };
  const textOf = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\\s+/g, ' ').trim();
  for (const el of fig.querySelectorAll('*')) {
    if (el.closest('[data-low]')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
    const isSvgText = el.tagName.toLowerCase() === 'text';
    const txt = isSvgText ? el.textContent.trim() : textOf(el);
    if (txt) {
      const fg = parse(isSvgText ? cs.fill : cs.color);
      if (fg && fg.a > 0) {
        const { bg, op } = bgOf(el);
        const eff = fg.a < 1 ? over(fg, bg) : fg;
        const cr = ratio(eff, bg) * (op < 1 ? 1 : 1);
        // opacity снижает эффективный контраст: приближение — смешать с фоном
        const eff2 = op < 1 ? over({ ...eff, a: op }, bg) : eff;
        const cr2 = ratio(eff2, bg);
        const key = txt.slice(0, 40) + '|' + cs.color + '|' + cs.fontSize;
        if (op < 0.1) continue;
        if (cr2 < MIN && !seen.has(key)) { seen.add(key); low.push({ bg: Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b), t: txt.slice(0, 44), r: Math.round(cr2 * 100) / 100, fs: cs.fontSize, fw: cs.fontWeight, where: desc(el), op }); }
      }
      // обрезанный текст (без многоточия): scrollWidth > clientWidth при overflow hidden
      if (el.scrollWidth > el.clientWidth + 2 && cs.textOverflow !== 'ellipsis' && !el.querySelector('*')) {
        const p = el.parentElement; const pcs = p ? getComputedStyle(p) : cs;
        if ((cs.overflow !== 'visible' || pcs.overflow !== 'visible') && el.clientWidth > 0) clip.push({ t: txt.slice(0, 44), sw: el.scrollWidth, cw: el.clientWidth, where: desc(el) });
      }
    }
    // вылет за окно (правый/нижний край), кроме намеренно обрезаемых лент и списков
    if (!el.closest('.feed,.pfeed,.s-list,.plist,.pal-res,.cols,.cl,.srch,.sres,.tree,.ftree,.viewb,.shot,.pic,.mdpage,.page-in,.md,.rp-b,.log,.pre,.term-b,.diff pre,.hunk pre,.chips,.feed,.plist,.term-b,.diff pre,.page,.c-b,.cbar,.pfeed,.pbody,.kbart,.kbtree,.board,.sres')) {
      if (r.right > wr.right + 0.5 || r.bottom > wr.bottom + 0.5) out.push({ t: (txt || el.className).toString().slice(0, 40), right: Math.round(r.right - wr.right), bottom: Math.round(r.bottom - wr.bottom), where: desc(el) });
    }
  }
  return { low, clip: clip.slice(0, 25), out: out.slice(0, 25) };
})()`;

const browser = await chromiumLauncher(findChromium(), { display: 'headless' })();
let totalLow = 0; const summary: string[] = [];
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  for (const id of list) {
    const themes = id === "g1" || /^t-(?!.*l$)/.test(id) ? ["dark"] : id === "g1l" || /^t-.*l$/.test(id) ? ["light"] : ["dark", "light"];
    for (const theme of themes) {
      const phone = id.startsWith('gm');
      const narrow = id === 'e4';
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: phone ? 390 : narrow ? 1280 : 1440, height: phone ? 844 : narrow ? 800 : 900, deviceScaleFactor: 1, mobile: phone }, sessionId);
      await cdp.send('Page.navigate', { url: `${BASE}?only=${id}&theme=${theme}&zoom=1` }, sessionId);
      await new Promise((r) => setTimeout(r, 900));
      const res = await cdp.send('Runtime.evaluate', { expression: FN, returnByValue: true }, sessionId) as { result: { value: { low: { bg: string; t: string; r: number; fs: string; where: string; op: number }[]; clip: { t: string; sw: number; cw: number; where: string }[]; out: { t: string; right: number; bottom: number; where: string }[]; error?: string } } };
      const v = res.result.value;
      if (!v || v.error) { summary.push(`${id}/${theme}: ${v?.error ?? 'нет данных'}`); continue; }
      totalLow += v.low.length;
      summary.push(`${id}/${theme}: контраст < ${MIN}: ${v.low.length}; обрезано: ${v.clip.length}; за краем: ${v.out.length}`);
      for (const l of v.low) console.log(`  LOW  ${l.r}\tbg ${l.bg}\t${l.fs}\t${l.fw}\top=${l.op}\t${l.t}\t  @ ${l.where}`);
      for (const c of v.clip) console.log(`  CLIP ${c.sw}>${c.cw}\t${c.t}\t  @ ${c.where}`);
      for (const o of v.out) console.log(`  OUT  right+${o.right} bottom+${o.bottom}\t${o.t}\t  @ ${o.where}`);
    }
  }
  cdp.close();
} finally {
  browser.kill();
  await Promise.race([browser.exited, new Promise((r) => setTimeout(r, 5000))]);
}
console.log('\n' + summary.join('\n'));
console.log(`\nИТОГО ниже ${MIN}:1 — ${totalLow}`);
process.exit(0);
