// Направление G «Стекло»: общие части. Визуальный язык — по скринам владельца (glasscode); структура — из D2: колонка
// карточек, среда как свойство сессии, невидимый синк. В макете JS — только тема и ?only=.
import { ic, frame } from '../../d-mix/_src/lib.mjs';
import { PROJECTS } from '../../d2-float/_src/lib.mjs';

export { ic, frame };

const TM = { 'сейчас': 'сейчас', '12 мин': '12 мин', '1 ч': '1 ч', '2 ч': '2 ч', 'вчера': 'вчера', '20 мин': '20 мин', '4 ч': '4 ч', '2 дня': '2 дн', '3 дня': '3 дн' };
export const MOVED = [{ nm: 'perimeter', remote: true, rows: [
  ['редизайн клиента', 'here', '', 'сейчас', { on: true, st: 'run' }],
  ['редизайн клиента', 'vps', '', 'сейчас', {}],
  ...PROJECTS[0].rows.slice(1),
] }, ...PROJECTS.slice(1)];

const st = (k) => (k === 'run' ? `<span class="st"><i class="dot"></i></span>` : k === 'wait' ? `<span class="st w"><i class="dot"></i>разрешить</span>` : '');
const row = (r, on, off) => {
  const [nm, env, , tm, o = {}] = r;
  return `<div class="srow${nm === on ? ' on' : ''}${off && env === 'here' ? ' dim' : ''}"><span class="nm">${nm}</span>${off && env === 'here' ? '' : st(o.st)}<span class="evm">${env === 'vps' ? 'VPS' : 'здесь'}</span><span class="tm">${TM[tm] ?? tm}</span></div>`;
};

/** Сайдбар. filter: all | here | vps · off: ноутбук не в сети · exc: карточка «нет доступа» · moved: после переезда. */
const SECTIONS = [['set', 'Общие'], ['sun', 'Внешний вид'], ['bot', 'Аккаунты и модели'], ['env', 'Среды и синхронизация'], ['act', 'Статус'], ['box', 'Архив и хранение'], ['shield', 'Доступ'], ['git', 'Слой проекта']];
const sectNav = (on) => `<nav class="snav" style="padding-top:2px">${SECTIONS.map(([i, t]) => `<a class="sni${t === on ? ' on' : ''}">${ic(i)}${t}</a>`).join('')}</nav>`;

/** Сайдбар. filter: all | here | vps · off: ноутбук не в сети · exc: карточка «нет доступа» · moved: после переезда · settings: имя раздела настроек. */
export function side({ filter = 'all', off = false, exc = false, on = 'редизайн клиента', moved = false, settings = '', nav = '' } = {}) {
  const keep = (e) => filter === 'all' || filter === e;
  const src = moved ? MOVED : PROJECTS;
  const nHere = src.reduce((a, p) => a + p.rows.filter((r) => r[1] === 'here').length, 0);
  const nVps = src.reduce((a, p) => a + p.rows.filter((r) => r[1] === 'vps').length, 0) + 1;
  const chip = (k, t) => `<span class="chip${filter === k ? ' on' : ''}${k === 'here' && off ? ' off' : ''}">${k === 'here' || k === 'vps' ? '<i class="dot"></i>' : ''}${t}</span>`;
  const sessions = `
  <div class="scap">Сессии<span class="sp"></span><span class="chips">${chip('all', `Все ${nHere + nVps}`)}${chip('here', 'Здесь')}${chip('vps', 'VPS')}</span></div>
  <div class="plist">
    ${keep('vps') ? `<div class="srow need"><span class="nm">Деплой на VPS</span>${off ? '' : '<span class="st w"><i class="dot"></i>ждёт</span>'}<span class="tm">2 мин</span></div>` : ''}
    ${src.map((p) => {
      const rows = p.rows.filter((r) => keep(r[1]));
      if (!rows.length) return '';
      return `<div class="proj">${ic('folder')}${p.nm}<span class="n">${rows.length}</span></div>
      ${p.nm === 'Делой' && exc ? `<div class="exc">${ic('warn', 's')} <b>На VPS нет доступа к репозиторию</b> — снапшоты не уезжают<div class="ea"><span class="btn sm">Дать ключ VPS</span></div></div>` : ''}
      ${rows.map((r) => row(r, on, off)).join('')}`;
    }).join('')}
    <div class="more">Показать ещё</div>
  </div>`;
  return `<aside class="side">
  <span class="stg">${ic('panel')}</span>
  <nav class="snav">
    <a class="sni${nav === 'new' ? ' on' : ''}">${ic('edit')}Новая сессия</a>
    <a class="sni${nav === 'tasks' ? ' on' : ''}">${ic('tasks')}Задачи<span class="sp"></span><span class="pill n">3</span></a>
    <a class="sni${nav === 'kb' ? ' on' : ''}">${ic('kb')}База знаний</a>
    <a class="sni${nav === 'search' ? ' on' : ''}">${ic('search')}Поиск</a>
  </nav>
  <div class="sdiv"></div>${settings ? sectNav(settings) : sessions}
  <a class="spill${settings ? ' on' : ''}">${ic('set')}Настройки${ic('r', 's ic-r')}</a>
</aside>`;
}
export const head = ({ title = 'редизайн клиента', running = true, cards = true, plain = false } = {}) => `<header class="mhead">
  ${plain ? '' : `<span class="ttl">${title}</span><span class="pick">perimeter ${ic('d', 's')}</span>${running ? `<span class="st"><i class="dot"></i>работает</span>` : ''}`}
  <span class="sp"></span>
  <span class="gbtn lite">Normal ${ic('d')}</span>
  <span class="gbtn ic${cards ? ' on' : ''}" title="Колонка карточек">${ic('panel')}</span>
  <span class="gbtn ic" title="Развернуть">${ic('max')}</span>
</header>`;

const KW = (t) => `<span class="kw">${t}</span>`;
const dline = (la, lb, sg, code, cls = '') => `<span class="dl${cls ? ' ' + cls : ''}"><i class="ln">${la}</i><i class="ln">${lb}</i><i class="sg">${sg}</i><span class="cd">${code}</span></span>`;
export const DIFF = [
  dline(6, 6, ' ', `  ${KW('if')} (!d) ${KW('return')} ${KW('null')};`),
  dline(7, '', '−', `  ${KW('const')} raw = d[<span class="str">'usedPercentage'</span>];`, 'del'),
  dline('', 7, '+', `  ${KW('const')} pct = d[<span class="str">'percentage'</span>];`, 'add'),
  dline(8, '', '−', `  ${KW('if')} (${KW('typeof')} raw === <span class="str">'number'</span>)`, 'del'),
  dline('', 8, '+', `  ${KW('if')} (${KW('typeof')} pct === <span class="str">'number'</span>)`, 'add'),
].join('');

export const you = (t) => `<div class="you"><p>${t}</p></div>`;
export const think = () => `<div class="think">${ic('spark')}Размышление · 8 с</div>`;
export const stepsCard = () => `<div class="gcard steps">
  <div class="sh">${ic('d')}<b>12 шагов</b><span class="dim">· 3 мин · 2 файла</span><span class="r"><b class="add">+12</b> <b class="del">−4</b></span></div>
  <div class="step"><span>Поиск</span><span class="o">apps/desktop/renderer/src/**/*.tsx</span><span class="res">61 файл</span></div>
  <div class="step"><span>Правка</span><span class="o">…/src/components/RightRail.tsx</span><span class="res"><b class="add">+6</b> <b class="del">−2</b></span></div>
  <div class="diff"><pre>${DIFF}</pre></div>
  <div class="step"><span>Команда</span><span class="o">npm test -- RightRail</span><span class="res">14 passed · 6 с</span></div>
</div>`;
export const agent = (typing = true) => `<div class="agent"><p>Нашёл причину: клиент читает <code class="inl">usedPercentage</code>, а SDK отдаёт <code class="inl">percentage</code>. Разбор поправил в <code class="inl">RightRail.tsx</code>, тест зелёный — 14 из 14.</p>${typing ? '<p>Пересоберу клиент с нуля — для этого удалю старую сборку<span class="caret"></span></p>' : ''}</div>`;
export const perm = () => `<div class="perm">
  <div class="ph">${ic('warn')}Разрешить команду?<span class="tag">Bash</span><span class="when">ждёт 12 с</span></div>
  <pre class="cmd"><b>$ </b>rm -rf apps/desktop/dist-renderer &amp;&amp; npm run build -w @perimeter/desktop</pre>
  <p class="why">Удалить старую сборку и собрать клиент заново</p>
  <div class="pa"><span class="btn primary">Разрешить</span><span class="btn">Отклонить</span><span class="btn ghost">Дальше не спрашивать</span></div>
</div>`;
export const handoffLine = () => `<div class="hl">${ic('laptop')}<span>Переехала из VPS · velohost — файлы снапшотом за 14:03, ветка <code class="inl">perimeter/s/8f2a</code>; разговор — пересказом, полный остался на VPS</span></div>`;

const ring = `<svg class="ring" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="rgba(127,127,127,.38)" stroke-width="2.6"/><circle cx="12" cy="12" r="9" fill="none" stroke="url(#rg)" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="56.5" stroke-dashoffset="35" transform="rotate(-90 12 12)"/></svg>`;
const ctxPop = () => `<div class="ctxp"><b>Контекст: 38%</b>77 492 / 200 000 токенов<span class="bar"><i></i></span>Сожмётся само на 80% · по данным CLI</div>`;
const envMenu = () => `<div class="pop menu">
  <div class="mhead">Идёт на VPS · velohost · ветка <code>perimeter/s/8f2a</code></div>
  <div class="mi hot">${ic('laptop')}<b>Продолжить здесь</b><span class="r">снапшот 14:03</span></div>
  <div class="mi">${ic('server')}<b>Продолжить на другом сервере…</b></div>
  <div class="msep"></div>
  <div class="mi">${ic('folder')}<b>Открыть папку на VPS</b></div>
  <div class="mi">${ic('link')}<b>Поделиться ссылкой…</b></div>
</div>`;

/** Композер-«стекло»: слева плюс и три_PICKERа (модель, усилие, доступ), справа — среда (как ветка в референсе), кольцо контекста, круглая отправка. */
export const comp = ({ env = 'vps', menu = false, ctx = false, ph = 'Написать агенту…' } = {}) => `<div class="comp">
  ${ctx ? ctxPop() : ''}
  <div class="cbox">
    <div class="ctext">${ph}</div>
    <div class="cbar">
      <span class="plus">${ic('plus')}</span>
      <span class="pick">${ic('spark')}Sonnet ${ic('d')}</span>
      <span class="pick">${ic('gauge')}Среднее ${ic('d')}</span>
      <span class="pick">${ic('shield')}Авто ${ic('d')}</span>
      <span class="sp"></span>
      <span class="pick${menu ? ' accent' : ''}">${ic(env === 'vps' ? 'server' : 'laptop')}${env === 'vps' ? 'VPS' : 'здесь'} ${ic('d')}</span>
      ${ring}<span class="send">${ic('up')}</span>
    </div>
  </div>${menu ? envMenu() : ''}
</div>`;

/* ───── колонка карточек ───── */
const ch = (icon, title, meta) => `<div class="c-h">${ic(icon)}<b>${title}</b>${meta ? `<span class="n">${meta}</span>` : ''}<span class="sp"></span><span class="xb">${ic('x')}</span></div>`;
const fr = (name, dir, stats) => `<div class="fr">${ic('file')}<span class="dim">Изменён</span><span class="lnk">${name}</span><span class="dir">${dir}</span><span class="r">${stats}</span></div>`;
export const cardDiff = () => `<section class="card">${ch('diff', 'Изменения', 'за ход · 3 файла')}
  <div class="c-b">${fr('RightRail.tsx', 'renderer/src/components', '<b class="add">+6</b><b class="del">−2</b>')}
    <div class="diff"><pre>${DIFF}</pre></div>
    ${fr('notes.md', 'docs', '<b class="add">+5</b>')}${fr('ctxNumbers.spec.ts', 'renderer/src/lib', '<b class="add">+14</b>')}
  </div></section>`;
const TERM = `~/perimeter $ npm run build
<span class="d">&gt; electron-vite build</span>
renderer  <span class="g">built in 2.41 s</span>  214 modules
preload   <span class="g">built in 0.18 s</span>
main      <span class="g">built in 1.03 s</span>
<span class="d">$</span> vite v7.1.2 <span class="g">ready in 412 ms</span>  <span class="p">➜</span> localhost:5173/`;
export const cardTerm = () => `<section class="card">${ch('term', 'Терминал', 'npm run build')}<pre class="term-b">${TERM}</pre></section>`;
export const cardApp = () => `<section class="card">${ch('app', 'Приложение', '3 запущено')}
  <div class="c-b">
    <div class="arow">${ic('app')}<b>vite</b><code>:5173</code><span class="st"><i class="dot ok"></i>работает</span></div>
    <div class="arow">${ic('api')}<b>api</b><code>:3000</code><span class="st w"><i class="dot warn"></i>поднимается</span></div>
    <div class="arow">${ic('db')}<b>postgres</b><code>:5432</code><span class="st">база</span></div>
    <div class="cf"><span class="btn sm primary">Открыть</span><span class="btn sm">Журнал</span><span class="sp"></span><span class="lnk2">${ic('link', 's')}поделиться</span></div>
  </div></section>`;
export const cardCtx = () => `<section class="card">${ch('spark', 'Контекст')}
  <div class="c-b bars">
    <div class="b">Сессия<span class="num">38%</span><span class="bar"><i style="width:38%"></i></span></div>
    <div class="b">Неделя<span class="num">81%</span><span class="bar w"><i style="width:81%"></i></span></div>
  </div></section>`;
export const cardCollapsed = (icon, title, meta) => `<section class="card collapsed">${ch(icon, title, meta)}</section>`;

const PAL = [['file', 'Файлы', 'дерево и предпросмотр'], ['diff', 'Изменения', null], ['term', 'Терминал', null], ['globe', 'Браузер', 'картинка серверного'], ['app', 'Приложение', null], ['tasks', 'Задачи', 'план сессии'], ['spark', 'Контекст', null], ['info', 'Журнал', 'лог приложения']];
export const palette = () => `<div class="pop pal"><div class="ph">Добавить карточку</div>${PAL.map(([i, t, d], k) => `<div class="pi${d ? '' : ' has'}${k === 3 ? ' hot' : ''}">${ic(i)}<b>${t}</b>${d ? `<span>${d}</span>` : `<span>${ic('check', 's')}</span>`}</div>`).join('')}</div>`;
export const column = (cards, { edit = false, pal = false } = {}) => `<aside class="colc${edit ? ' ccol-edit' : ''}">${cards.join('')}<div class="cadd">${ic('plus', 's')}Карточка</div>${pal ? palette() : ''}</aside>`;

/* ───── новая сессия (пустое состояние) и тост ───── */
export const newSession = ({ env = 'vps' } = {}) => `<div class="empty">
  <div class="ecard"><div class="t">Среды</div>Обновлено только что · обе на связи
    <div class="row">${ic('laptop')}Здесь · ноутбук<span class="r">4 сессии</span></div><div class="bar"><i style="width:18%"></i></div>
    <div class="row">${ic('server')}VPS · velohost<span class="r">9 сессий</span></div><div class="bar"><i style="width:42%"></i></div>
    <div style="margin-top:10px;font-size:13px">Синк проектов в порядке · последний снапшот 14:03</div></div>
  <div class="logo" data-low>P</div>
  <h1>Новая сессия</h1>
  <span class="pick">perimeter ${ic('d')}</span>
  <div class="pop ppop">
    <div class="mi hot">${ic('folder')}<b>perimeter</b><span class="r">github · 9 сессий</span></div>
    <div class="mi">${ic('folder')}<b>Делой</b><span class="r">github · 2</span></div>
    <div class="mi">${ic('folder')}<b>конвейер</b><span class="r">без git</span></div>
    <div class="msep"></div>
    <div class="mi">${ic('plus')}<b>Другой проект…</b></div>
  </div>
</div>`;
export const toast = () => `<div class="toast">${ic('check')}Сессия продолжается здесь — старая осталась на VPS<span class="undo">Отменить</span>${ic('x', 's')}</div>`;

export const frameP = (id, theme, pal, caption, html, num, size = '1440 × 900') => `<figure class="board" data-id="${id}">
  <figcaption class="cap"><b>${num}</b>${caption}<span>${size}</span></figcaption>
  <div class="zw"><div data-theme="${theme}" data-palette="${pal}">${html}</div></div>
</figure>`;

export const win = (inner) => `<div class="win"><div class="tl"><i></i><i></i><i></i></div><svg width="0" height="0" style="position:absolute"><defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="rg1"/><stop offset="1" class="rg2"/></linearGradient></defs></svg>${inner}</div>`;

/* ───── телефон ───── */
const SIG = '<svg viewBox="0 0 18 12" width="18" height="12" fill="currentColor"><rect x="0" y="7" width="3" height="5" rx="1"/><rect x="5" y="5" width="3" height="7" rx="1"/><rect x="10" y="2.5" width="3" height="9.5" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>';
const WIFI = '<svg viewBox="0 0 16 12" width="16" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M1.5 4.4a9.5 9.5 0 0 1 13 0M4.5 7.6a5.5 5.5 0 0 1 7 0"/><circle cx="8" cy="10.6" r="1.2" fill="currentColor" stroke="none"/></svg>';
const BAT = '<svg viewBox="0 0 25 12" width="25" height="12"><rect x=".5" y=".5" width="21" height="11" rx="3.5" fill="none" stroke="currentColor" opacity=".45"/><rect x="2" y="2" width="15" height="8" rx="2" fill="currentColor"/><rect x="22.5" y="4" width="2" height="4" rx="1" fill="currentColor" opacity=".45"/></svg>';
export const ptabs = (on) => `<div class="ptabs">
  <a class="ptab${on === 's' ? ' on' : ''}">${ic('sessions')}Сессии</a>
  <a class="ptab${on === 'f' ? ' on' : ''}">${ic('act')}Лента</a>
  <a class="ptab${on === 't' ? ' on' : ''}">${ic('tasks')}Задачи<span class="b">3</span></a>
  <a class="ptab${on === 'm' ? ' on' : ''}">${ic('more')}Ещё</a>
</div>`;
export const phone = (inner) => `<div class="phone"><div class="island"></div><div class="pstat"><span>9:41</span><div class="r">${SIG}${WIFI}${BAT}</div></div>${inner}</div>`;
export const pheader = (title, sub, right = '') => `<div class="phead"><div><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div><span class="sp"></span>${right}</div>`;
export const prow = (nm, env, tm, o = {}) => `<div class="prow${o.on ? ' on' : ''}${o.dim ? ' dim' : ''}"><span class="nm">${nm}</span>${o.dim ? '' : o.w ? '<span class="st w"><i class="dot"></i>ждёт</span>' : o.run ? '<span class="st"><i class="dot"></i></span>' : ''}<span class="evm">${env}</span><span class="tm">${tm}</span></div>`;
