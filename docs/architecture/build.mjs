// Карта программы: сканирует код и собирает самодостаточный map.html (открывается двойным кликом, без сети).
//
//   node docs/architecture/build.mjs          → map.html
//   node docs/architecture/render.mts         → снимки секций в img/ (для просмотра без браузера… он же и есть браузер)
//
// Из кода берётся всё, что можно посчитать: файлы и строки, первый комментарий файла, импорты, кадры протокола,
// таблица переходов состояний и то, какие состояния код реально ставит. Рукописное — в content.mjs; сборка
// падает, если названный там файл исчез. Палитра и правила — навык dataviz (проверена валидатором в обеих темах).
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { execFileSync } from 'node:child_process';
import * as C from './content.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const OUT = join(import.meta.dirname, 'map.html');
const ROOTS = ['packages/protocol/src', 'packages/supervisor/src', 'packages/supervisor/scripts', 'apps/desktop/main', 'apps/desktop/renderer/src'];

const fail = (msg) => { console.error(`map: ${msg}`); process.exit(1); };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => n >= 10000 ? `${(n / 1000).toFixed(1).replace('.', ',')}K` : String(n);
const pct = (n) => `${Math.round(n * 100)}%`;

// ─── сканирование ───────────────────────────────────────────────────────────

function walk(dir, out = []) {
  for (const name of readdirSync(ROOT + '/' + dir)) {
    const rel = `${dir}/${name}`;
    if (name === 'node_modules' || name === 'dist' || name === 'dist-renderer') continue;
    const abs = join(ROOT, rel);
    if (isDir(abs)) walk(rel, out);
    else if (/\.(ts|tsx|mjs|css)$/.test(name)) out.push(rel);
  }
  return out;
}
function isDir(abs) {
  try { return statSync(abs).isDirectory(); } catch { return false; }
}

const isSpec = (f) => /\.spec\.(ts|tsx|mjs)$/.test(f);

function lineCount(text) {
  const n = text.split('\n').length;
  return text.endsWith('\n') ? n - 1 : n;
}

/** Первый комментарий файла → первое предложение (до 110 символов). */
function headComment(text) {
  const m = text.match(/^(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)/);
  if (!m) return '';
  const body = m[0].replace(/^\/\*+|\*+\/$|^\s*\/\/|^\s*\*|^\s*\/\//gm, ' ').replace(/\s+/g, ' ').trim();
  const first = body.split(/(?<=[.!?])\s+/)[0] ?? body;
  return first.length > 110 ? `${first.slice(0, 109).trimEnd()}…` : first;
}

const files = ROOTS.flatMap((r) => walk(r)).sort();
const fileSet = new Set(files);
const info = new Map();
for (const f of files) {
  const text = readFileSync(join(ROOT, f), 'utf8');
  const spec = isSpec(f);
  info.set(f, {
    path: f, lines: lineCount(text), spec,
    tests: spec ? (text.match(/\b(?:it|test)(?:\.(?:each|skip|only|concurrent|fails|todo|concurrentEach|skipIf|runIf))?\s*\(/g) ?? []).length : 0,
    head: spec ? '' : headComment(text),
    specLines: 0,
  });
}
for (const f of files) {
  if (isSpec(f)) continue;
  const twin = f.replace(/(\.tsx?|\.mjs)$/, '.spec$1');
  if (fileSet.has(twin)) info.get(f).specLines = info.get(twin).lines;
}

// импорты (только код без тестов): относительные и @perimeter/protocol
const edges = new Map(); // файл → Set(файлов)
const fanIn = new Map();
function resolveImport(from, spec) {
  if (!spec.startsWith('.')) return spec === '@perimeter/protocol' ? 'packages/protocol/src/index.ts' : null;
  let base = normalize(join(dirname(from), spec)).replace(/\\/g, '/');
  const cands = [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}/index.ts`, `${base}/index.tsx`];
  if (/\.js$/.test(base)) cands.push(base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'));
  return cands.find((c) => fileSet.has(c)) ?? null;
}
for (const f of files) {
  if (isSpec(f) || f.endsWith('.css')) continue;
  const text = readFileSync(join(ROOT, f), 'utf8');
  const specs = [...text.matchAll(/(?:from\s+|import\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  const targets = new Set();
  for (const s of specs) {
    const t = resolveImport(f, s);
    if (t && t !== f) targets.add(t);
  }
  edges.set(f, targets);
  for (const t of targets) fanIn.set(t, (fanIn.get(t) ?? 0) + 1);
}
const pkgOf = (f) => f.startsWith('packages/protocol/') ? 'protocol' : f.startsWith('packages/supervisor/scripts/') ? 'scripts'
  : f.startsWith('packages/supervisor/') ? 'supervisor' : f.startsWith('apps/desktop/main/') ? 'main' : 'renderer';
const pkgEdges = new Map(); // «кто → кого» → число импортов
for (const [f, ts] of edges) for (const t of ts) {
  const a = pkgOf(f); const b = pkgOf(t);
  if (a === b) continue;
  const k = `${a} → ${b}`;
  pkgEdges.set(k, (pkgEdges.get(k) ?? 0) + 1);
}

// области кода
const assigned = new Map();
for (const a of C.areas) {
  for (const f of a.files ?? []) if (!fileSet.has(f)) fail(`в content.mjs назван файл, которого нет: ${f}`);
  const own = files.filter((f) => !isSpec(f) && ((a.dirs ?? []).some((d) => f.startsWith(`${d}/`)) || (a.files ?? []).includes(f)));
  for (const f of own) {
    if (assigned.has(f)) fail(`файл в двух областях: ${f}`);
    assigned.set(f, a.id);
  }
}
const loose = files.filter((f) => !isSpec(f) && !assigned.has(f));
const otherByPkg = new Map();
for (const f of loose) otherByPkg.set(pkgOf(f), [...(otherByPkg.get(pkgOf(f)) ?? []), f]);
const otherAreas = [...otherByPkg].map(([pkg, fs]) => ({ id: `other-${pkg}`, pkg, title: 'Прочее (не распределено в content.mjs)', dirs: [], note: '', files: fs, auto: true }));
const allAreas = [...C.areas, ...otherAreas].map((a) => {
  const own = a.auto ? a.files : files.filter((f) => !isSpec(f) && assigned.get(f) === a.id);
  const items = own.map((f) => info.get(f)).sort((x, y) => y.lines - x.lines);
  return { ...a, items, lines: items.reduce((n, i) => n + i.lines, 0), specLines: items.reduce((n, i) => n + i.specLines, 0) };
});
const pkgTitle = { protocol: 'protocol', supervisor: 'supervisor', scripts: 'supervisor/scripts', desktop: 'apps/desktop', main: 'apps/desktop/main', renderer: 'apps/desktop/renderer' };
const prodFiles = files.filter((f) => !isSpec(f));
const specFiles = files.filter(isSpec);
const prodLines = prodFiles.reduce((n, f) => n + info.get(f).lines, 0);
const specLinesN = specFiles.reduce((n, f) => n + info.get(f).lines, 0);
const testDecl = specFiles.reduce((n, f) => n + info.get(f).tests, 0);
const share = [
  { id: 'protocol', title: 'protocol', lines: sumWhere((f) => pkgOf(f) === 'protocol') },
  { id: 'supervisor', title: 'supervisor', lines: sumWhere((f) => pkgOf(f) === 'supervisor') },
  { id: 'desktop', title: 'apps/desktop', lines: sumWhere((f) => pkgOf(f) === 'main' || pkgOf(f) === 'renderer') },
  { id: 'scripts', title: 'supervisor/scripts', lines: sumWhere((f) => pkgOf(f) === 'scripts') },
];
function sumWhere(p) { return prodFiles.filter(p).reduce((n, f) => n + info.get(f).lines, 0); }

// кадры протокола
const framesTs = readFileSync(join(ROOT, 'packages/protocol/src/frames.ts'), 'utf8');
const cmds = [...new Set([...framesTs.matchAll(/type: z\.literal\('(cmd:[a-z.]+)'\)/g)].map((m) => m[1]))].sort();
const events = [...new Set([...framesTs.matchAll(/type: z\.literal\('(event:[a-z.]+)'\)/g)].map((m) => m[1]))].sort();
const groupOf = (name) => {
  const key = name.split(/[:.]/)[1];
  return C.frameGroups.find((g) => (g.keys ?? [g.key]).includes(key))?.key ?? 'misc';
};
const frameRows = C.frameGroups.map((g) => ({
  ...g,
  cmds: cmds.filter((c) => groupOf(c) === g.key),
  events: events.filter((e) => groupOf(e) === g.key),
})).filter((g) => g.cmds.length + g.events.length > 0)
  .sort((a, b) => (b.cmds.length + b.events.length) - (a.cmds.length + a.events.length));

// машина состояний
const stateTs = readFileSync(join(ROOT, 'packages/supervisor/src/session/state.ts'), 'utf8');
const states = [...stateTs.matchAll(/^  (\w+): \[/gm)].map((m) => m[1]);
const transitions = [];
for (const m of stateTs.replace(/\/\/[^\n]*/g, '').matchAll(/^  (\w+): \[([\s\S]*?)\],?[ \t]*$/gm)) {
  const to = [...m[2].replace(/\/\/[^\n]*/g, '').matchAll(/'(\w+)'/g)].map((x) => x[1]);
  for (const t of to) transitions.push([m[1], t]);
}
const setterText = prodFiles.filter((f) => f.startsWith('packages/supervisor/src/') && !f.endsWith('.css'))
  .map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n');
const setState = new Set([...setterText.matchAll(/setState\([^)]*?'(\w+)'/g)].map((m) => m[1]));
for (const m of setterText.matchAll(/state: '(creating|initializing|idle|working|waiting_permission|waiting_input|interrupted|error|dead)'/g)) setState.add(m[1]);
const unset = states.filter((s) => !setState.has(s));
const covered = new Set();
for (const t of C.triggers) for (const from of [].concat(t.from)) for (const to of [].concat(t.to)) covered.add(`${from}→${to}`);
for (const t of C.triggers) for (const s of [].concat(t.from, t.to)) if (!states.includes(s)) fail(`в triggers названо состояние, которого нет в state.ts: ${s}`);
const uncovered = transitions.filter(([a, b]) => !covered.has(`${a}→${b}`));
if (uncovered.length) fail(`переходы без причины в content.mjs: ${uncovered.map((t) => t.join('→')).join(', ')}`);

const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
const built = new Date().toISOString().slice(0, 10);
const incidentTotal = Object.values(C.incidents).reduce((n, a) => n + a.items.length, 0);

// ─── куски разметки ─────────────────────────────────────────────────────────

const tip = (lines) => esc(lines.filter(Boolean).join('\n'));

const big = prodFiles.map((f) => info.get(f)).sort((a, b) => b.lines - a.lines)[0];
/** Короткое «что делает» для плитки: до первой запятой или 48 символов. */
function shortPath(p) {
  return p.replace(/^apps\/desktop\/renderer\/src\//, 'renderer/').replace(/^apps\/desktop\/main\//, 'main/')
    .replace(/^packages\/supervisor\/src\//, 'supervisor/').replace(/^packages\/supervisor\/scripts\//, 'scripts/').replace(/^packages\/protocol\/src\//, 'protocol/');
}
function shortNote(it) {
  const s = (C.fileNotes[it.path] ?? it.head).split(/[.,:]/)[0].trim();
  return s.length > 60 ? `${s.slice(0, 59)}…` : s;
}
function tiles() {
  const t = [
    ['Пакета', '3', 'protocol · supervisor · apps/desktop'],
    ['Строк кода', fmt(prodLines), `${prodFiles.length} файлов без тестов, с комментариями`],
    ['Строк тестов', fmt(specLinesN), `${specFiles.length} spec-файлов · ${testDecl} объявлений it/test`],
    ['Кадров протокола', String(cmds.length + events.length), `${cmds.length} команд · ${events.length} событий`],
    ['Состояний сессии', String(states.length), unset.length ? `код ставит ${states.length - unset.length}; ${unset.join(', ')} — только в таблице` : 'все ставятся кодом'],
    ['Самый большой файл', fmt(big.lines), `${shortPath(big.path)} — ${shortNote(big)}`],
  ];
  return `<div class="tiles">${t.map(([l, v, s]) => `<div class="tile"><div class="l">${esc(l)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`).join('')}</div>`;
}

function layers() {
  const arrow = `<svg class="arrows" width="26" height="40" viewBox="0 0 26 40" aria-hidden="true"><path d="M8 2v34M18 38V4" stroke="var(--ink2)" stroke-width="1.5" fill="none"/><path d="M4 31l4 6 4-6zM14 9l4-6 4 6z" fill="var(--ink2)"/></svg>`;
  return `<div class="layers">${C.layers.map((l, i) => `
    <div class="layer">
      <div class="lh"><span class="lt">${esc(l.title)}</span><span class="ls mono">${esc(l.sub)}</span>${l.area ? `<a class="la" href="#code" data-area="${l.area}">в карте кода ↓</a>` : ''}</div>
      <div class="lb">${l.boxes.map((b) => `<div class="lbox"><div class="bt">${esc(b.title)}${b.lines.length ? `<ul>${b.lines.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div></div>`).join('')}
    </div>
    ${l.linkInside ? `<div class="li">${esc(l.linkInside)}</div>` : ''}
    </div>
    ${C.layerLinks[i] ? `<div class="link">${arrow}<span>${esc(C.layerLinks[i].label)}</span></div>` : ''}`).join('')}</div>`;
}

function flows() {
  return `<div class="flows">${C.flows.map((f) => `
    <div class="flow"><h3>${esc(f.title)}<small>${esc(f.note)}</small></h3>
    <ol>${f.steps.map(([t, d], i) => `<li><span class="n">${i + 1}</span><div><b>${esc(t)}</b><p>${esc(d)}</p></div></li>`).join('')}</ol></div>`).join('')}</div>`;
}

const SLOTS = { light: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100'], dark: ['#3987e5', '#d95926', '#199e70', '#c98500'] };

function shareBar() {
  const max = share.reduce((n, s) => n + s.lines, 0);
  const parts = share.map((s, i) => {
    const w = s.lines / max;
    return `<i style="width:${(w * 100).toFixed(3)}%;--c1:${SLOTS.light[i]};--c2:${SLOTS.dark[i]};--t:${i === 3 ? '#0b0b0b' : '#ffffff'}" tabindex="0"
      data-tip="${tip([s.title, `${s.lines} строк · ${pct(w)} кода`])}" aria-label="${esc(`${s.title}: ${s.lines} строк, ${pct(w)}`)}">${Math.round(w * 100) >= 9 ? `<span>${pct(w)}</span>` : ''}</i>`;
  }).join('');
  const legend = share.map((s, i) => `<li><span class="sw" style="--c1:${SLOTS.light[i]};--c2:${SLOTS.dark[i]}"></span><span>${esc(s.title)}</span><b>${s.lines}</b><span class="m">${pct(s.lines / max)}</span></li>`).join('');
  return `<figure class="chart"><figcaption>Доля строк кода по частям монорепо</figcaption>
    <div class="seg">${parts}</div>
    <div class="figs"><ul class="legend">${legend}</ul></div>
    <details><summary>Таблица</summary><table><tr><th>Часть</th><th class="r">Строк</th><th class="r">Доля</th></tr>${share.map((s) => `<tr><td class="mono">${esc(s.title)}</td><td class="r">${s.lines}</td><td class="r">${pct(s.lines / max)}</td></tr>`).join('')}</table></details>
  </figure>`;
}

function areaCard(a) {
  const max = a.items[0]?.lines ?? 1;
  const top = a.auto ? a.items : a.items.slice(0, 7);
  const row = (it) => `<div class="row" tabindex="0" data-tip="${tip([it.path, `${it.lines} строк${it.specLines ? ` · тесты ${it.specLines}` : ''}`, `зовёт: ${edges.get(it.path)?.size ?? 0} · зовётся: ${fanIn.get(it.path) ?? 0}`, (C.fileNotes[it.path] ?? it.head)])}">
      <span class="name"><span class="mono">${esc(it.path.replace(/^.*\//, ''))}</span>${!a.auto && (C.fileNotes[it.path] ?? it.head) ? `<span class="d">${esc(C.fileNotes[it.path] ?? it.head)}</span>` : ''}</span>
      <span class="track"><span class="bar" style="width:${Math.max(2, (it.lines / max) * 100).toFixed(2)}%"></span></span>
      <span class="val">${it.lines}</span></div>`;
  return `<article class="area" id="area-${a.id}" data-pkg="${a.pkg}">
    <header><h3>${esc(a.title)}</h3><span class="meta mono">${esc(pkgTitle[a.pkg] ?? a.pkg)} · ${a.items.length} файлов · ${fmt(a.lines)} строк${a.specLines ? ` · тесты ${fmt(a.specLines)}` : ''}</span>
    ${a.note ? `<p>${esc(a.note)}</p>` : ''}</header>
    ${top.map(row).join('')}
    ${a.items.length > top.length || a.auto ? `<details><summary>Таблица${a.items.length > top.length ? ` — все ${a.items.length}` : ''}</summary><table><tr><th>Файл</th><th class="r">Строк</th><th class="r">Тесты</th><th>Что делает</th></tr>${a.items.map((it) => `<tr><td class="mono">${esc(it.path)}</td><td class="r">${it.lines}</td><td class="r">${it.specLines || '—'}</td><td>${esc(C.fileNotes[it.path] ?? it.head)}</td></tr>`).join('')}</table></details>` : ''}
  </article>`;
}

function codeMap() {
  return `<div class="pkgs">${['protocol', 'supervisor', 'scripts', 'desktop'].map((p) => `<section class="pkg" id="pkg-${p}"><h3 class="mono">${esc(pkgTitle[p])}</h3><div class="grid">${allAreas.filter((a) => a.pkg === p).map(areaCard).join('')}</div></section>`).join('')}</div>`;
}

function pkgTable() {
  const pk = ['protocol', 'supervisor', 'scripts', 'main', 'renderer'];
  const names = { protocol: 'protocol', supervisor: 'supervisor', scripts: 'scripts', main: 'main', renderer: 'renderer' };
  const cell = (a, b) => (a === b ? '' : `<td class="c">${pkgEdges.get(`${a} → ${b}`) ?? '<span class="zero">0</span>'}</td>`);
  return `<figure class="chart"><figcaption>Кто кого импортирует (число импортов между частями, без тестов)</figcaption>
    <div class="scroll"><table class="mx2"><tr><th>зовёт ↓ / зовётся →</th>${pk.map((b) => `<th class="c">${names[b]}</th>`).join('')}</tr>
    ${pk.map((a) => `<tr><th>${names[a]}</th>${pk.map((b) => cell(a, b)).join('')}</tr>`).join('')}</table</div>
    <p class="cap">protocol никого не зовёт; окно не импортирует supervisor — они говорят только кадрами.</p>
    ${loose.length ? `<p class="cap warn">Не распределено по областям (добавьте в content.mjs): ${loose.map((f) => `<span class="mono">${esc(f)}</span>`).join(', ')}</p>` : ''}</figure>`;
}

function stateDiagram() {
  const W = 180; const H = 54;
  const pos = { creating: [20, 24], initializing: [250, 24], idle: [480, 24], working: [710, 24], waiting_input: [940, 24], waiting_permission: [710, 190], interrupted: [480, 190], dead: [250, 190], error: [20, 190] };
  const cy = (s) => pos[s][1] + H / 2;
  const node = (s) => {
    const ghost = unset.includes(s);
    return `<g class="node${ghost ? ' ghost' : ''}${['idle', 'working'].includes(s) ? ' hot' : ''}"><rect x="${pos[s][0]}" y="${pos[s][1]}" width="${W}" height="${H}" rx="8"/>
      <text x="${pos[s][0] + W / 2}" y="${pos[s][1] + (ghost ? 24 : 33)}" text-anchor="middle">${s}</text>
      ${ghost ? `<text class="s" x="${pos[s][0] + W / 2}" y="${pos[s][1] + 42}" text-anchor="middle">в таблице есть, код не ставит</text>` : ''}</g>`;
  };
  const e = (d, label = '', lx = 0, ly = 0, cls = '', anchor = 'middle') => `${label ? `<text class="el" x="${lx}" y="${ly}" text-anchor="${anchor}">${esc(label)}</text>` : ''}<path class="${cls}" d="${d}"/>`;
  const edgesSvg = [
    // верхний ряд
    e(`M${190} ${cy('creating')}H244`, 'create()', 217, 16),
    e(`M${430} ${cy('initializing')}H474`, 'готов', 452, 16),
    e(`M${660} ${cy('idle')}H704`, 'send', 682, 16),
    e(`M${890} ${cy('working')}H934`, '—', 912, 16, 'thin'),
    // карточка
    e(`M${760} ${78}V184`, 'карточка', 800, 140),
    e(`M${860} ${190}V84`, 'ответ', 900, 140),
    // Esc и итог
    e(`M${716} ${78}L${616} ${190}`, 'Esc', 696, 152),
    e(`M${540} ${190}V84`, 'итог хода', 548, 140),
    e(`M${706} ${204}Q${600} ${160} ${640} ${82}`, 'ход кончился на карточке', 575, 118, 'thin'),
    // dead
    e(`M${356} ${190}L${336} ${84}`, 'respawn: сообщение, wake', 240, 150, '', 'end'),
    e(`M${470} ${80}L${400} ${186}`, '', 0, 0, 'thin'),
    e(`M${200} ${217}H244`, '', 0, 0, 'thin'),
  ].join('');
  return `<figure class="chart"><figcaption>Главный контур: что вызывает переход (manager.ts)</figcaption>
    <div class="scroll"><svg class="st" viewBox="0 0 1140 300" role="img" aria-label="Схема переходов состояний сессии">
      <defs><marker id="ah" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z"/></marker></defs>
      ${edgesSvg}${states.map(node).join('')}
      <text class="note" x="570" y="286" text-anchor="middle">в dead сессию уводят из любого состояния: процесс ушёл (ENGINE_EXIT, ENGINE_CRASH) или stop() — простой, смена аккаунта, лимит живых</text>
    </svg></div>
    <p class="cap">Тонкие линии — редкие пути. Пунктирные узлы объявлены в таблице переходов, но код в них не переходит.</p></figure>`;
}

function stateMatrix() {
  const on = (a, b) => transitions.some(([x, y]) => x === a && y === b);
  const th = states.map((st) => `<th class="c" scope="col"><span class="vh">${st}</span></th>`).join('');
  const rows = states.map((a) => `<tr><th scope="row">${a}</th>${states.map((b) => `<td class="${on(a, b) ? 'on' : 'off'}" title="${a} → ${b}: ${on(a, b) ? 'разрешено' : 'запрещено'}"><span class="sr">${on(a, b) ? 'разрешено' : 'запрещено'}</span></td>`).join('')}</tr>`).join('');
  const trRows = C.triggers.map((t) => `<tr><td class="mono">${[].concat(t.from).map(esc).join(', ')}</td><td class="mono">${[].concat(t.to).map(esc).join(', ')}</td><td>${esc(t.what)}</td></tr>`).join('');
  return `<figure class="chart"><figcaption>Полная таблица переходов из session/state.ts — ${transitions.length} разрешённых пар</figcaption>
    <div class="scroll"><table class="mx" aria-label="Матрица переходов состояний"><tr><th>от ↓ / к →</th>${th}</tr>${rows}</table></div>
    <p class="cap"><span class="sw on"></span>разрешено · <span class="sw off"></span>запрещено — переход вне таблицы роняет кадр ошибкой STATE_TRANSITION</p></figure>
    <figure class="chart"><figcaption>Причины переходов</figcaption><table><tr><th style="width:30%">от</th><th style="width:17%">к</th><th>Чем вызван</th></tr>${trRows}</table></figure>`;
}

function protocolChart() {
  const max = Math.max(...frameRows.map((g) => g.cmds.length + g.events.length));
  const rows = frameRows.map((g) => {
    const n = g.cmds.length + g.events.length;
    return `<div class="prow" tabindex="0" data-tip="${tip([g.title, `команды: ${g.cmds.length}`, `события: ${g.events.length}`])}">
      <span class="pname">${esc(g.title)}</span>
      <span class="ptrack"><span class="pseg c" style="width:${(g.cmds.length / max) * 100}%"></span><span class="pseg e" style="width:${(g.events.length / max) * 100}%"></span></span>
      <span class="pval"><b>${g.cmds.length}</b><b>${g.events.length}</b></span></div>`;
  }).join('');
  const all = frameRows.map((g) => `<p><b>${esc(g.title)}</b> — <span class="mono">${g.cmds.join('</span>, <span class="mono">')}</span>${g.events.length ? ` · события: <span class="mono">${g.events.join('</span>, <span class="mono">')}</span>` : ''}</p>`).join('');
  return `<figure class="chart"><figcaption>Кадры протокола по областям</figcaption>
    <div class="prow th"><span class="pname"></span><span class="ptrack"><span class="lg"><i class="sw c"></i>команды (окно → сервер)</span><span class="lg"><i class="sw e"></i>события (сервер → окно)</span></span><span class="pval"><b>к</b><b>с</b></span></div>
    ${rows}
    <p class="cap">Всего ${cmds.length} команд и ${events.length} событий. Панельные потоки (терминал, браузер) идут мимо seq сессии.</p>
    <details><summary>Все кадры по именам</summary>${all}</details>
    <details><summary>Таблица</summary><table><tr><th>Область</th><th class="r">Команды</th><th class="r">События</th></tr>${frameRows.map((g) => `<tr><td>${esc(g.title)}</td><td class="r">${g.cmds.length}</td><td class="r">${g.events.length}</td></tr>`).join('')}</table></details>
  </figure>`;
}

function diskTable() {
  return `<table class="ds"><tr><th>Где</th><th>Путь</th><th>Что там</th><th>Кто пишет</th></tr>${C.disk.map((d) => `<tr><td>${esc(d.where)}</td><td class="mono">${esc(d.path)}</td><td>${esc(d.what)}</td><td class="mono">${esc(d.who)}</td></tr>`).join('')}</table>`;
}

function bugs() {
  const rows = Object.entries(C.incidents).map(([id, a]) => ({ id, ...a, n: a.items.length })).sort((a, b) => b.n - a.n);
  const max = rows[0].n;
  const bars = rows.map((a) => `<a class="row" href="#inc-${a.id}" tabindex="0" data-tip="${tip([a.title, `${a.n} записей`])}">
      <span class="name">${esc(a.title)}</span><span class="track"><span class="bar" style="width:${(a.n / max) * 100}%"></span></span><span class="val">${a.n}</span></a>`).join('');
  const tables = rows.map((a) => `<details class="inc" id="inc-${a.id}"><summary>${esc(a.title)}<span class="cnt">${a.n}</span></summary>
    <table><tr><th>Дата</th><th>Что видели</th><th>Почему</th><th>Чем закрыто</th></tr>${a.items.map((it) => `<tr>${it.map((x, i) => `<td${i === 0 ? ' class="mono nw"' : ''}>${esc(x)}</td>`).join('')}</tr>`).join('')}</table></details>`).join('');
  return `<div class="two bugs">
    <figure class="chart"><figcaption>Записи журнала решений о починках по областям — ${incidentTotal}</figcaption>${bars}
      <p class="cap">Собрано руками из docs/decisions.md за 10.11–06.12. Это карта того, где уже ломалось, а не мера качества кода.</p>
      <details><summary>Таблица</summary><table><tr><th>Область</th><th class="r">Записей</th></tr>${rows.map((a) => `<tr><td>${esc(a.title)}</td><td class="r">${a.n}</td></tr>`).join('')}</table></details></figure>
    <div>${tables}</div></div>
  <h3>Что общего у большинства починок</h3><ol class="pats">${C.patterns.map(([t, d]) => `<li><b>${esc(t)}</b><p>${esc(d)}</p></li>`).join('')}</ol>
  <h3>Куда смотреть по симптому</h3><table class="ds tri"><tr><th>Симптом</th><th>Смотреть</th><th>Чем проверять</th></tr>${C.triage.map((r) => `<tr><td>${esc(r[0])}</td><td class="mono small">${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</table>`;
}

function harness() {
  const col = (t, xs) => `<div class="hcol"><h4>${esc(t)}</h4><ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
  return `<div class="two hz">${col('Сейчас', C.harness.now)}${col('В проекте', C.harness.plan)}</div>
    <p>Подробности и развилки — <a href="${esc(C.harness.link)}">docs/design/harness.md</a>, сверенные факты — <a href="../../research/README.md">research/</a>.</p>`;
}

const nav = [['layers', 'Слои'], ['flows', 'Дорога сообщения'], ['code', 'Карта кода'], ['states', 'Состояния сессии'], ['protocol', 'Кадры'], ['disk', 'На диске'], ['bugs', 'Где ломалось'], ['next', 'Что дальше']];

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Как устроен Perimeter — карта программы</title>
<style>
:root { color-scheme: light;
  --plane:#f9f9f7; --surface:#fcfcfb; --ink:#0b0b0b; --ink2:#52514e; --muted:#898781; --hair:#e1e0d9; --axis:#c3c2b7;
  --border:rgba(11,11,11,.10); --hover:rgba(11,11,11,.045); --s1:#2a78d6; --s2:#eb6834;
}
@media (prefers-color-scheme: dark) { :root:where(:not([data-theme="light"])) { color-scheme: dark;
  --plane:#0d0d0d; --surface:#1a1a19; --ink:#f0efec; --ink2:#c3c2b7; --muted:#898781; --hair:#2c2c2a; --axis:#383835;
  --border:rgba(255,255,255,.10); --hover:rgba(255,255,255,.06); --s1:#3987e5; --s2:#d95926; } }
:root[data-theme="dark"] { color-scheme: dark;
  --plane:#0d0d0d; --surface:#1a1a19; --ink:#f0efec; --ink2:#c3c2b7; --muted:#898781; --hair:#2c2c2a; --axis:#383835;
  --border:rgba(255,255,255,.10); --hover:rgba(255,255,255,.06); --s1:#3987e5; --s2:#d95926; }
* { box-sizing:border-box; }
html { scroll-behavior:smooth; }
body { margin:0; background:var(--plane); color:var(--ink); font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif; }
a { color:inherit; }
.mono, code { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:.92em; }
.wrap { max-width:1180px; margin:0 auto; padding:0 28px 72px; }
nav.top { position:sticky; top:0; z-index:5; background:var(--plane); border-bottom:1px solid var(--hair); }
nav.top .in { max-width:1180px; margin:0 auto; padding:10px 28px; display:flex; gap:4px; align-items:center; flex-wrap:wrap; }
nav.top a { text-decoration:none; color:var(--ink2); font-size:13.5px; padding:5px 9px; border-radius:6px; }
nav.top a:hover { background:var(--hover); color:var(--ink); }
nav.top .sp { flex:1; }
button.theme { font:inherit; font-size:13px; color:var(--ink2); background:none; border:1px solid var(--hair); border-radius:6px; padding:4px 10px; cursor:pointer; }
header.hero { padding:44px 0 18px; }
header.hero h1 { font-size:30px; line-height:1.2; margin:0 0 8px; font-weight:650; }
header.hero p { margin:0; color:var(--ink2); max-width:76ch; }
header.hero .meta { margin-top:14px; color:var(--muted); font-size:12.5px; }
section.sec { padding-top:40px; scroll-margin-top:56px; }
section.sec > h2 { font-size:21px; margin:0 0 6px; font-weight:650; }
section.sec > .lead { margin:0 0 18px; color:var(--ink2); max-width:80ch; }
.tiles { display:grid; grid-template-columns:repeat(auto-fit,minmax(176px,1fr)); gap:12px; }
.tile { background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:14px 16px; }
.tile .l { color:var(--muted); font-size:13px; }
.tile .v { font-size:28px; font-weight:600; line-height:1.25; }
.tile .s { color:var(--ink2); font-size:12.5px; overflow-wrap:anywhere; }
.layers { display:flex; flex-direction:column; }
.layer { background:var(--surface); border:1px solid var(--border); border-radius:12px; padding:14px 18px 12px; }
.lh { display:flex; gap:12px; align-items:baseline; flex-wrap:wrap; margin-bottom:10px; }
.lt { font-weight:600; }
.ls { color:var(--muted); font-size:12.5px; }
.la { margin-left:auto; font-size:12.5px; color:var(--ink2); }
.lb { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr)); gap:10px 22px; }
.lbox .bt { font-weight:600; font-size:14px; }
.lbox ul { margin:2px 0 0; padding-left:16px; color:var(--ink2); font-size:13px; font-weight:400; }
.li { margin-top:8px; color:var(--muted); font-size:12.5px; text-align:center; }
.link { display:flex; align-items:center; gap:14px; color:var(--ink2); font-size:13px; padding:4px 6px 4px 14px; }
.flows { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr)); gap:14px; }
.flow { background:var(--surface); border:1px solid var(--border); border-radius:12px; padding:16px 18px; }
.flow h3 { margin:0 0 10px; font-size:16px; display:flex; flex-direction:column; }
.flow h3 small { font-weight:400; color:var(--muted); font-size:12.5px; margin-top:2px; }
.flow ol { list-style:none; margin:0; padding:0; }
.flow li { display:grid; grid-template-columns:24px 1fr; gap:10px; padding:7px 0; border-top:1px solid var(--hair); }
.flow li:first-child { border-top:0; }
.flow .n { width:22px; height:22px; border-radius:50%; background:var(--s1); color:#fff; font-size:12px; font-weight:600; display:grid; place-items:center; margin-top:2px; }
.flow b { font-weight:600; font-size:14px; }
.flow p { margin:1px 0 0; color:var(--ink2); font-size:13.5px; }
figure.chart { margin:0 0 18px; background:var(--surface); border:1px solid var(--border); border-radius:12px; padding:16px 18px; }
figure.chart figcaption { font-weight:600; margin-bottom:12px; }
.seg { display:flex; gap:2px; height:28px; }
.seg i { display:block; height:28px; border-radius:4px; background:var(--c1); position:relative; min-width:3px; cursor:default; }
.seg i:hover, .seg i:focus { filter:brightness(1.08); outline:none; }
.seg i span { position:absolute; left:8px; top:4px; color:var(--t); font-size:12.5px; font-weight:600; white-space:nowrap; }
.figs { display:grid; grid-template-columns:1fr; margin-top:12px; }
ul.legend { list-style:none; margin:0; padding:0; display:grid; grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr)); gap:6px 18px; }
ul.legend li { display:grid; grid-template-columns:12px 1fr auto auto; gap:8px; align-items:center; font-size:13.5px; }
ul.legend .m { color:var(--muted); font-size:12.5px; min-width:38px; }
.sw { display:inline-block; width:10px; height:10px; border-radius:3px; background:var(--c1); }
:root[data-theme="dark"] .seg i, :root[data-theme="dark"] .sw[style] { background:var(--c2); }
@media (prefers-color-scheme: dark) { :root:where(:not([data-theme="light"])) .seg i, :root:where(:not([data-theme="light"])) .sw[style] { background:var(--c2); } }
.sw.on { background:var(--s1); }
.sw.off { background:var(--hair); box-shadow:inset 0 0 0 1px var(--border); }
details { margin-top:10px; font-size:13.5px; }
summary { cursor:pointer; color:var(--ink2); }
summary:hover { color:var(--ink); }
table { border-collapse:collapse; width:100%; font-size:13.5px; margin-top:8px; }
th { text-align:left; font-weight:600; color:var(--ink2); }
th, td { padding:6px 8px; border-bottom:1px solid var(--hair); vertical-align:top; overflow-wrap:anywhere; }
.scroll { overflow-x:auto; }
.r { text-align:right; font-variant-numeric:tabular-nums; }
.c { text-align:center; }
.nw { white-space:nowrap; }
.small { font-size:12.5px; }
.cap { color:var(--ink2); font-size:13px; margin:12px 0 0; }
.cap.warn { color:var(--ink); }
.zero { color:var(--muted); }
.pkgs { display:flex; flex-direction:column; gap:22px; }
.pkg > h3 { margin:0 0 10px; font-size:15px; color:var(--ink2); font-weight:600; }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(460px,100%),1fr)); gap:14px; }
.area { background:var(--surface); border:1px solid var(--border); border-radius:12px; padding:14px 16px 10px; }
.area header { margin-bottom:8px; }
.area h3 { margin:0; font-size:15.5px; }
.area .meta { color:var(--muted); font-size:12.5px; display:block; margin-top:2px; }
.area p { margin:6px 0 0; color:var(--ink2); font-size:13px; }
.row { display:grid; grid-template-columns:minmax(0,46%) minmax(0,1fr) 52px; align-items:center; gap:12px; padding:3px 6px; border-radius:6px; text-decoration:none; color:inherit; }
.row:hover, .row:focus { background:var(--hover); outline:none; }
.name { min-width:0; }
.name .mono { display:block; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.name .d { display:block; color:var(--ink2); font-size:12px; line-height:1.35; }
.track { display:block; }
.bar { display:block; height:14px; background:var(--s1); border-radius:0 4px 4px 0; min-width:2px; }
.val { text-align:right; font-variant-numeric:tabular-nums; color:var(--ink2); font-size:13px; }
.two { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(340px,100%),1fr)); gap:14px; align-items:start; }
svg.st { width:100%; height:auto; display:block; min-width:720px; }
svg.st .node rect { fill:var(--surface); stroke:var(--axis); stroke-width:1.5; }
svg.st .node.hot rect { stroke:var(--s1); stroke-width:2; }
svg.st .node.ghost rect { stroke-dasharray:5 4; fill:none; }
svg.st .node text { font:600 14px system-ui,-apple-system,"Segoe UI",sans-serif; fill:var(--ink); }
svg.st .node .s { font:400 10.5px system-ui,-apple-system,"Segoe UI",sans-serif; fill:var(--muted); }
svg.st path { fill:none; stroke:var(--ink2); stroke-width:1.5; marker-end:url(#ah); }
svg.st path.thin { stroke:var(--axis); stroke-width:1.25; stroke-dasharray:4 3; }
svg.st marker path { fill:var(--ink2); }
svg.st .el { font:400 11.5px system-ui,-apple-system,"Segoe UI",sans-serif; fill:var(--ink2); paint-order:stroke; stroke:var(--surface); stroke-width:4px; stroke-linejoin:round; }
svg.st .note { font:400 12px system-ui,-apple-system,"Segoe UI",sans-serif; fill:var(--muted); }
table.mx { width:max-content; border-collapse:separate; border-spacing:2px; margin-top:16px; }
table.mx th { font-weight:400; font-size:11.5px; font-family:ui-monospace,Menlo,Consolas,monospace; color:var(--ink2); border:0; padding:0; text-align:left; white-space:nowrap; }
table.mx th.c { position:relative; width:26px; height:118px; vertical-align:bottom; }
.vh { position:absolute; left:13px; bottom:8px; transform-origin:0 100%; transform:rotate(-60deg); white-space:nowrap; }
table.mx td { border:0; padding:0; width:26px; height:26px; border-radius:3px; }
table.mx td.on { background:var(--s1); }
table.mx td.off { background:var(--hair); }
table.mx tr > th:first-child { padding-right:10px; vertical-align:middle; }
.sr { display:inline-block; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); vertical-align:middle; }
.prow { display:grid; grid-template-columns:minmax(0,220px) minmax(0,1fr) 56px; align-items:center; gap:12px; padding:3px 6px; border-radius:6px; }
.prow:hover, .prow:focus { background:var(--hover); outline:none; }
.ptrack { display:flex; gap:2px; height:10px; }
.pseg { display:block; height:10px; border-radius:3px; min-width:0; }
.pseg.c { background:var(--s1); }
.pseg.e { background:var(--s2); }
.pval { display:grid; grid-template-columns:1fr 1fr; text-align:right; font-variant-numeric:tabular-nums; color:var(--ink2); font-size:13px; }
.prow.th { padding-bottom:2px; }
.prow.th .ptrack { height:auto; display:flex; gap:18px; }
.lg { display:flex; align-items:center; gap:6px; color:var(--ink2); font-size:12.5px; }
.sw.c { background:var(--s1); } .sw.e { background:var(--s2); }
table.ds td { vertical-align:top; }
.bugs .row .name { font-size:14px; }
details.inc { background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:10px 14px; margin:8px 0; }
details.inc summary { font-weight:600; font-size:14.5px; color:var(--ink); display:flex; }
details.inc .cnt { margin-left:auto; color:var(--muted); font-weight:400; font-variant-numeric:tabular-nums; }
ol.pats { margin:0 0 28px; padding-left:22px; display:grid; gap:10px; }
ol.pats b { font-weight:600; }
ol.pats p { margin:2px 0 0; color:var(--ink2); font-size:14px; }
.hz { margin-bottom:14px; }
.hcol { background:var(--surface); border:1px solid var(--border); border-radius:12px; padding:14px 18px; }
.hcol h4 { margin:0 0 8px; }
.hcol ul { margin:0; padding-left:18px; color:var(--ink2); font-size:14px; }
#tip { position:fixed; z-index:9; display:none; max-width:360px; background:var(--ink); color:var(--plane); padding:8px 10px; border-radius:8px; font-size:12.5px; line-height:1.45; white-space:pre-line; pointer-events:none; }
footer { margin-top:48px; padding-top:16px; border-top:1px solid var(--hair); color:var(--muted); font-size:12.5px; }
@media (max-width:760px) { .row { grid-template-columns:minmax(0,44%) minmax(0,1fr) 44px; } .prow { grid-template-columns:minmax(0,40%) minmax(0,1fr) 52px; } .name .d { display:none; } }
@media (forced-colors: active) { .seg i, .bar, .pseg, td.on, .sw { forced-color-adjust:none; } }
@media print { nav.top, button.theme { display:none; } :root { color-scheme:light; } }
</style>
</head>
<body>
<nav class="top"><div class="in"><a href="#top"><b>Карта программы</b></a>${nav.map(([id, t]) => `<a href="#${id}">${esc(t)}</a>`).join('')}<span class="sp"></span><button class="theme" id="theme" type="button">Тема</button></div></nav>
<div class="wrap" id="top">
<header class="hero">
  <h1>Как устроен Perimeter</h1>
  <p>Десктоп-пульт к Claude Code: сессии живут на серверах, переживают обрывы и ждут владельца. Здесь — из каких частей
  собрана программа, как проходит сообщение, где что лежит на диске и где уже ломалось. Числа и списки собраны из кода,
  а не написаны руками.</p>
  <div class="meta">Собрано ${built} · коммит <span class="mono">${commit}</span> · пересобрать: <span class="mono">node docs/architecture/build.mjs</span></div>
</header>
${tiles()}

<section class="sec" id="layers"><h2>Слои</h2>
  <p class="lead">Четыре процесса и два хранилища. Окно никогда не говорит с движком напрямую — только кадрами через supervisor.</p>
  ${layers()}
  <figure class="chart" style="margin-top:18px">${pkgTable()}</figure>
</section>

<section class="sec" id="flows"><h2>Дорога сообщения</h2>
  <p class="lead">Три пути, на которых случается большинство багов «окно показывает не то»: реплика туда, события обратно, восстановление после обрыва.</p>
  ${flows()}
</section>

<section class="sec" id="code"><h2>Карта кода</h2>
  <p class="lead">Каждая полоса — один файл, длина — число строк с комментариями. Под именем — что файл делает (первый комментарий файла). Наведите — путь, тесты, кто кого зовёт.</p>
  ${shareBar()}
  ${codeMap()}
</section>

<section class="sec" id="states"><h2>Состояния сессии</h2>
  <p class="lead">Состояние выводит менеджер из кадров, а не хранит движок. Переход вне таблицы запрещён — это ловит рассинхрон.</p>
  ${stateDiagram()}
  ${stateMatrix()}
</section>

<section class="sec" id="protocol"><h2>Кадры протокола</h2>
  <p class="lead">Всё, что окно и сервер говорят друг другу, описано в одном файле — frames.ts.</p>
  ${protocolChart()}
</section>

<section class="sec" id="disk"><h2>Что на диске</h2>
  <p class="lead">Сервер хранит всё в домашней папке пользователя службы; окно — в своём профиле и в IndexedDB.</p>
  ${diskTable()}
</section>

<section class="sec" id="bugs"><h2>Где ломалось</h2>
  <p class="lead">Карта починок из журнала решений: с какой стороны подходить к похожему симптому и что уже про это известно.</p>
  ${bugs()}
</section>

<section class="sec" id="next"><h2>${esc(C.harness.title)}</h2>
  <p class="lead">Проект: Codex, Gemini и любой ACP-агент как равноправные движки. Что в устройстве для этого меняется.</p>
  ${harness()}
</section>

<footer>Сгенерировано <span class="mono">docs/architecture/build.mjs</span> из кода на коммите <span class="mono">${commit}</span>.
Рукописные описания — <span class="mono">content.mjs</span>. Палитра проверена валидатором (обе темы): четыре части шкалы и по одной серии в каждой диаграмме.</footer>
</div>
<div id="tip" role="status" aria-live="polite"></div>
<script>
(() => {
  const root = document.documentElement;
  const btn = document.getElementById('theme');
  let pinned = null;
  const set = (t) => { if (t) root.setAttribute('data-theme', t); else root.removeAttribute('data-theme'); btn.textContent = t === 'dark' ? 'Тёмная' : t === 'light' ? 'Светлая' : 'Тема: как в системе'; };
  btn.addEventListener('click', () => {
    const os = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    const cur = pinned ?? os;
    pinned = cur === 'dark' ? 'light' : 'dark';
    set(pinned);
  });
  const tip = document.getElementById('tip');
  const show = (el, x, y) => {
    const text = el.getAttribute('data-tip');
    if (!text) return;
    tip.textContent = text;
    tip.style.display = 'block';
    const w = tip.offsetWidth; const h = tip.offsetHeight;
    tip.style.left = Math.min(Math.max(8, x + 14), window.innerWidth - w - 8) + 'px';
    tip.style.top = (y + 18 + h > window.innerHeight ? Math.max(8, y - h - 12) : y + 18) + 'px';
  };
  const hide = () => { tip.style.display = 'none'; };
  for (const el of document.querySelectorAll('[data-tip]')) {
    el.addEventListener('pointermove', (ev) => show(el, ev.clientX, ev.clientY));
    el.addEventListener('pointerleave', hide);
    el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); show(el, r.left + r.width / 2, r.top); });
    el.addEventListener('blur', hide);
  }
  for (const a of document.querySelectorAll('a[href^="#inc-"]')) a.addEventListener('click', () => {
    const el = document.getElementById(a.getAttribute('href').slice(1));
    if (el) el.setAttribute('open', '');
  });
  for (const a of document.querySelectorAll('a[data-area]')) a.addEventListener('click', () => {
    document.getElementById('area-' + a.getAttribute('data-area'))?.setAttribute('open', '');
  });
})();
</script>
</body>
</html>
`;

writeFileSync(OUT, html);
console.log(`map.html: файлов ${files.length} (код ${prodFiles.length}, тесты ${specFiles.length}), строк ${prodLines} + ${specLinesN}, кадров ${cmds.length}+${events.length}, состояний ${states.length} (не ставятся: ${unset.join(', ') || '—'}), переходов ${transitions.length}, починок ${incidentTotal}${loose.length ? `\n  не распределено: ${loose.join(', ')}` : ''}`);
