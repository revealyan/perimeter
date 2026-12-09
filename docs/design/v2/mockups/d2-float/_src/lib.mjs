// D2 «Парящая колонка»: общие части. Токены, лента, композер, настройки и телефон — из смеси D (../../d-mix/_src) без
// изменений; здесь — колонка карточек справа, список с одной группой на проект, среды и переезд. В макете JS только тема и ?only=.
import { ic, kbd, act, feed, plan, comp, frame, pgmini, settingsSide, page } from '../../d-mix/_src/lib.mjs';

export { ic, kbd, act, feed, plan, comp, frame, pgmini, settingsSide, page };

/* ───── среды ───── */
export const ENV = { vps: ['server', 'VPS'], here: ['laptop', 'здесь'] };
export const evm = (e) => `<span class="evm">${ic(ENV[e][0])}${ENV[e][1]}</span>`;
export const envName = (e) => (e === 'vps' ? 'VPS · velohost' : 'Здесь · ноутбук');

/* ───── список: одна группа на проект, среда — у сессии ───── */
export const PROJECTS = [
  { nm: 'perimeter', remote: true, rows: [
    ['редизайн клиента', 'vps', 'Claude · подписка · sonnet', 'сейчас', { on: true, st: 'run' }],
    ['карточки приложений', 'vps', 'Codex · рабочий', '12 мин'],
    ['порты и проброс', 'vps', 'Claude · подписка · haiku', '1 ч'],
    ['стенд ленты', 'vps', 'Claude · подписка · opus', '2 ч', { st: 'run' }],
    ['протокол v2', 'vps', 'Claude · подписка · opus', 'вчера'],
    ['codex: типы протокола', 'vps', 'Codex · рабочий', 'вчера'],
    ['документация v2', 'here', 'Claude · API', '20 мин'],
    ['макеты D', 'here', 'Claude · подписка · sonnet', '1 ч'],
    ['codex: чистка', 'here', 'Codex · рабочий', '4 ч', { st: 'load' }],
  ] },
  { nm: 'Делой', remote: true, rows: [
    ['перенос на xxl', 'vps', 'Claude · подписка', '2 дня'],
    ['деплой-скрипт', 'vps', 'Codex · рабочий', '3 дня'],
  ] },
  { nm: 'конвейер', remote: false, rows: [['черновик идеи', 'here', 'Claude · подписка', '3 дня']] },
];
export const NEED = ['Деплой на VPS', 'vps', 'Делой · Claude · подписка', '2 мин'];

const sth = (k) => (k === 'run' ? `<span class="st run">${ic('act', 's')}работает</span>` : k === 'load' ? `<span class="st idle">${ic('refresh', 's')}подгружается</span>` : '');

const row = (r, off) => {
  const [nm, env, sub, tm, o = {}] = r;
  const dim = off && env === 'here';
  return `<div class="srow${o.on ? ' on' : ''}${dim ? ' dim' : ''}">
    <div class="r1"><span class="nm">${nm}</span>${!dim && o.st ? sth(o.st) : ''}${evm(env)}</div>
    <div class="r2"><span>${sub}</span><span class="tm">${tm}</span></div>
    ${o.warn ? `<div class="warnl">${ic('warn', 's')}2 снапшота ждут связи с origin</div>` : ''}
  </div>`;
};

const excRepo = () => `<div class="exc">${ic('warn', 's')} <b>На VPS нет доступа к репозиторию</b> — сессии идут, снапшоты не уезжают.
  <div class="ea"><span class="btn">${ic('key', 's')}Дать ключ VPS</span><span class="dim">один раз на среду</span></div></div>`;

/** Список сессий. filter: all | here | vps · off: ноутбук не в сети · exc: карточка «нет доступа» · warn: строка «не ушли» · npop: поповер новой сессии. */
export const MOVED = PROJECTS.map((p) => p.nm !== 'perimeter' ? p : { ...p, rows: [
  ['редизайн клиента', 'here', 'Claude · подписка · sonnet', 'сейчас', { on: true, st: 'run' }],
  ['редизайн клиента', 'vps', 'продолжена здесь · осталась на VPS', 'сейчас'],
  ...p.rows.slice(1),
] });
export function side({ filter = 'all', off = false, exc = false, warn = false, npop = false, npopEnv = 'vps', moved = false } = {}) {
  const keep = (e) => filter === 'all' || filter === e;
  const src = moved ? MOVED : PROJECTS;
  const nHere = src.reduce((a, p) => a + p.rows.filter((r) => r[1] === 'here').length, 0);
  const nVps = src.reduce((a, p) => a + p.rows.filter((r) => r[1] === 'vps').length, 0) + 1;
  const nAll = nHere + nVps;
  const groups = src.map((p) => {
    const rows = p.rows.filter((r) => keep(r[1]));
    if (!rows.length) return '';
    return `<div class="grp-h">${ic('d', 's')}${p.nm}<span class="pe">${p.remote ? ic('git') : 'без git'}</span><span class="n">${rows.length}</span></div>
    ${p.nm === 'Делой' && exc ? excRepo() : ''}
    ${rows.map((r) => row(r[0] === 'карточки приложений' && warn ? [...r.slice(0, 4), { ...(r[4] ?? {}), warn: true }] : r, off)).join('')}`;
  }).join('');
  const [ni, nt] = ENV[npopEnv];
  return `<aside class="side">
  <div class="s-top">
    <div class="search">${ic('search')}<span>Поиск по всему</span>${kbd('Ctrl K')}</div>
    <div class="newbtn"><span class="btn primary main">${ic('plus', 's')}Новая сессия${kbd('Ctrl N')}</span><span class="btn primary env" title="Где стартует новая сессия">${ic(ni)}${npopEnv === 'vps' ? 'VPS' : 'здесь'}${ic('d', 's')}</span></div>
    <div class="seg envs"><span class="${filter === 'all' ? 'on' : ''}">Везде ${nAll}</span><span class="${filter === 'here' ? 'on' : ''}">Здесь ${nHere}</span><span class="${filter === 'vps' ? 'on' : ''}">VPS ${nVps}</span></div>
    <div class="envs-row"><span class="ev${off ? ' off' : ''}"><i class="dot${off ? '' : ' ok'}"></i>${off ? 'ноутбук не в сети' : 'Здесь · ноутбук'}</span><span class="ev"><i class="dot ok"></i>VPS · velohost</span></div>
  </div>
  <div class="s-list">
    ${keep('vps') ? `<div class="grp-h need">${ic('clock')}Ждут тебя<span class="n">1</span></div>
    <div class="srow need">
      <div class="r1"><span class="nm">${NEED[0]}</span>${off ? '' : `<span class="st warn">${ic('lock', 's')}разрешение</span>`}${evm('vps')}</div>
      <div class="r2"><span>${NEED[2]}</span><span class="tm">${NEED[3]}</span></div>
      <div class="q"><b>Разрешить команду?</b><span class="c">rm -rf apps/desktop/dist-renderer &amp;&amp; npm run build</span></div>
    </div>` : ''}${groups}
  </div>
  <div class="s-foot"><span class="lives${off ? ' warn' : ''}"><i class="dot ${off ? 'warn' : 'ok'}"></i>${off ? '1 среда на связи' : '2 среды на связи'}</span>${ic('box')}Архив<span class="n">48</span>${ic('r', 's')}</div>
  ${npop ? npopHtml(npopEnv, off) : ''}
</aside>`;
}

export const npopHtml = (env = 'vps', off = false) => `<div class="npop">
  <div class="nh">Новая сессия${kbd('Esc')}</div>
  <div class="frow"><span>Проект</span><span class="inp sel">perimeter${ic('git', 's dim')}</span></div>
  <div class="frow"><span>Где</span><div class="where">
    <div class="wopt${env === 'vps' ? ' on' : ''}"><b>${ic('server')}VPS · velohost</b><small>на связи · 9 сессий</small></div>
    <div class="wopt${env === 'here' ? ' on' : ''}${off ? ' off' : ''}"><b>${ic('laptop')}Здесь · ноутбук</b><small>${off ? 'не в сети' : 'на связи · 4 сессии'}</small></div>
  </div></div>
  <div class="frow"><span>Аккаунт</span><span class="inp sel">Claude · подписка · sonnet</span></div>
  <p class="hint">По умолчанию — там, где проект запускали в прошлый раз. Файлы: свежий снапшот ветки <code>main</code> за 14:02; сама сессия пойдёт в своей ветке <code>perimeter/s/…</code>.</p>
  <div class="nf"><span class="btn ghost">${ic('branch')}Другая ветка…</span><span class="sp"></span><span class="btn">Отмена</span><span class="btn primary">Создать${kbd('⏎')}</span></div>
</div>`;

/* ───── шапка сессии со средой и меню переезда ───── */
export function head2({ env = 'vps', menu = false, crumb = true, warn = false, title = 'редизайн клиента', run = true } = {}) {
  return `<header class="head">
  <div class="h-l">${crumb ? `<span class="crumb">perimeter${ic('r')}</span>` : ''}<span class="ttl">${title}</span>${run ? `<span class="st run">${ic('act', 's')}работает</span>` : ''}</div>
  <div class="h-r"><span class="btn ghost" title="Детализация ленты · Ctrl O — переключает Normal / Thinking / Verbose">Normal${kbd('Ctrl O')}</span>
    <span class="envchip${menu ? ' on' : ''}${warn ? ' warn' : ''}" title="Среда сессии — клик: продолжить в другой">${ic(ENV[env][0])}${envName(env)}${warn ? '<i class="dot"></i>' : ''}${ic('d', 's ic-d')}</span>
    <span class="ib on" title="Колонка карточек · Alt 6">${ic('panel')}</span>
    <span class="ib" title="Ещё">${ic('more')}</span></div>
  ${menu ? `<div class="menu">
    <div class="mh">Идёт на VPS · velohost · ветка <code>perimeter/s/8f2a</code></div>
    <div class="mi hot">${ic('laptop')}<b>Продолжить здесь</b><span class="r">снапшот 14:03${kbd('Ctrl ⇧ H')}</span></div>
    <div class="mi">${ic('server')}<b>Продолжить на другом сервере…</b></div>
    <div class="msep"></div>
    <div class="mi">${ic('d')}<b>Открыть папку на VPS</b></div>
    <div class="mi">${ic('link')}<b>Поделиться ссылкой…</b></div>
  </div>` : ''}
</header>`;
}

export function status2(cur = 'vps', off = false) {
  return `<footer class="status">
  <span class="si${cur === 'vps' ? ' cur' : ''}"><i class="dot ok"></i>VPS · velohost</span>
  <span class="si${cur === 'here' ? ' cur' : ''}${off ? ' warn' : ''}"><i class="dot${off ? ' warn' : ' ok'}"></i>${off ? 'ноутбук не в сети' : 'ноутбук · на связи'}</span>
  <span class="si">Контекст <span class="meter"><i style="width:38%"></i></span><b>38%</b><span class="dim num">77k / 200k</span></span>
  <span class="si">Лимиты <span class="meter"><i style="width:42%"></i></span><span class="num">42%</span><span class="dim">нед.</span><span class="meter warn"><i style="width:81%"></i></span><span class="num">81%</span></span>
  <span class="si"><span class="num">0,42 $</span><span class="dim">· ход 3 мин</span></span>
  <span class="sp"></span>
  <span class="si">${ic('bell', 's')}<b>2</b></span>
</footer>`;
}

/* ───── колонка карточек ───── */
const ch = (icon, title, meta, { x = false, more = false, right = '' } = {}) => `<div class="c-h"><i class="grip"></i>${ic(icon)}<b>${title}</b>${meta ? `<span class="n">${meta}</span>` : ''}<span class="sp"></span>${right}${more ? `<span class="ib" title="Ещё">${ic('more', 's')}</span>` : ''}${x ? `<span class="ib x" title="Убрать из колонки">${ic('x', 's')}</span>` : ''}</div>`;

const dline = (la, lb, sg, code, cls = '') => `<span class="dl${cls ? ' ' + cls : ''}"><i class="ln">${la}</i><i class="ln">${lb}</i><i class="sg">${sg}</i><span class="cd">${code}</span></span>`;
const KW = (t) => `<span class="kw">${t}</span>`;
const DIFF = [
  dline(6, 6, ' ', `  ${KW('if')} (!d) ${KW('return')} ${KW('null')};`),
  dline(7, '', '−', `  ${KW('const')} raw = d[<span class="str">'usedPercentage'</span>];`, 'del'),
  dline('', 7, '+', `  ${KW('const')} pct = d[<span class="str">'percentage'</span>];`, 'add'),
  dline(8, '', '−', `  ${KW('if')} (${KW('typeof')} raw === <span class="str">'number'</span>)`, 'del'),
  dline('', 8, '+', `  ${KW('if')} (${KW('typeof')} pct === <span class="str">'number'</span>)`, 'add'),
].join('');

export const cardDiff = ({ x = true, more = true } = {}) => `<section class="card" data-k="diff">
  ${ch('diff', 'Изменения', 'за ход · 3 файла', { x, more })}
  <div class="c-b"><div class="chg">
    <div class="chg-f">${ic('file', 's')}<code>RightRail.tsx</code><span class="dim">renderer/src/components</span><span class="r"><b class="add">+6</b><b class="del">−2</b><span class="btn">${ic('check', 's')}Принять</span></span></div>
    <div class="hunk">
      <div class="hh"><span class="dim">Хунк 1 · строки 6–9</span><span class="r"><span class="btn primary" title="Принять · ⏎">${ic('check', 's')}</span><span class="btn" title="Отклонить · ⌫">${ic('x', 's')}</span></span></div>
      <pre>${DIFF}</pre>
    </div>
    <div class="chg-f">${ic('file', 's')}<code>notes.md</code><span class="dim">docs</span><span class="r"><b class="add">+5</b></span></div>
    <div class="chg-f">${ic('file', 's')}<code>ctxNumbers.spec.ts</code><span class="dim">renderer/src/lib</span><span class="r"><b class="add">+14</b></span></div>
  </div></div>
</section>`;

const TERM = `<pre class="term-b">~/perimeter $ npm run build
<span class="d">&gt; electron-vite build</span>
renderer  <span class="g">built in 2.41 s</span>  214 modules
preload   <span class="g">built in 0.18 s</span>
main      <span class="g">built in 1.03 s</span>
<span class="d">$</span> vite v7.1.2 <span class="g">ready in 412 ms</span>
  <span class="p">➜</span> Local: http://localhost:5173/<span class="cur"></span></pre>`;

export const cardTerm = ({ x = true } = {}) => `<section class="card" data-k="term">
  ${ch('term', 'Терминал', '<span class="mono">npm run build</span>', { x })}
  ${TERM}
</section>`;

export const cardApp = ({ x = true, share = false } = {}) => `<section class="card" data-k="app">
  ${ch('app', 'Приложение', '3 запущено', { x })}
  <div class="c-b">
    <div class="apr on">${ic('app')}<b>vite</b><code>:5173</code><span class="st ok">${ic('dot', 's')}работает</span></div>
    <div class="apr">${ic('api')}<b>api</b><code>:3000</code><span class="st warn">${ic('half', 's')}поднимается</span></div>
    <div class="apr">${ic('db')}<b>postgres</b><code>:5432</code><span class="dim xs">база · docker</span></div>
    <div class="apa">шлюз<code>perimeter.pp.yan.dev/a/5173</code><span class="lnk">${ic('copy', 's')}копировать</span></div>
    <div class="apf"><span class="btn primary">${ic('ext', 's')}Открыть</span><span class="btn">${ic('globe', 's')}На сервере</span><span class="sp"></span><span class="btn ghost${share ? ' on' : ''}">${ic('link', 's')}Поделиться</span></div>
  </div>
</section>`;

export const cardCtx = ({ x = true } = {}) => `<section class="card collapsed" data-k="ctx">
  ${ch('spark', 'Контекст', '', { x, right: `<span class="st idle"><span class="meter"><i style="width:38%"></i></span><b class="num">38%</b></span>` })}
</section>`;

const PAL = [['file', 'Файлы', 'дерево и предпросмотр', 0], ['diff', 'Изменения', '', 1], ['term', 'Терминал', '', 1], ['globe', 'Браузер', 'картинка серверного', 0],
  ['app', 'Приложение', 'порты, адреса, журнал', 1], ['tasks', 'Задачи', 'план сессии и проекта', 0], ['spark', 'Контекст', '', 1], ['info', 'Журнал', 'лог приложения', 0]];
export const palette = () => `<div class="pal">
  <div class="ph">Добавить карточку${kbd('Esc')}</div>
  ${PAL.map(([i, t, d, has], k) => `<div class="pi${has ? ' has' : ''}${k === 3 ? ' hot' : ''}">${ic(i)}<b>${t}</b><span class="sp"></span>${has ? `<span class="r">${ic('check', 's')}добавлено</span>` : `<span>${d}</span>`}</div>`).join('')}
  <div class="msep"></div>
  <div class="po">Открыть<span class="sp"></span><span class="rad on">в колонке</span><span class="rad">в окне</span></div>
</div>`;

/** Колонка карточек: docked — сетка окна (4-я колонка). cards — массив карточек; edit — режим настройки; pal — открытая палитра. */
export function column({ edit = false, pal = false, cards = null, count = null, pop = '' } = {}) {
  const body = cards ?? [cardDiff(), cardTerm(), cardApp(), cardCtx()];
  return `<aside class="colc${edit ? ' cc-edit' : ''}">
  <div class="cc-top"><span class="ttl">Карточки</span><span class="n">${count ?? body.filter((c) => !c.includes('class="slot"')).length}</span><span class="sp"></span>
    <span class="ib" title="Добавить карточку · Ctrl ⇧ A">${ic('plus', 's')}</span>
    <span class="ib${edit ? ' on' : ''}" title="Настроить: перетащить, убрать">${ic('edit', 's')}</span>
    <span class="ib" title="Скрыть колонку · Alt 6">${ic('r', 's')}</span></div>
  <div class="cc-scroll">${body.join('')}</div>
  <div class="cc-add"><span class="btn">${ic('plus', 's')}Карточка${kbd('Ctrl ⇧ A')}</span></div>
  ${pal ? palette() : ''}${pop}
</aside>`;
}

export const slot = `<div class="slot">${ic('plus', 's')}Перетащите карточку сюда</div>`;

/** Карточка, вынесенная в плавающее окно поверх ленты. */
export const floatCard = (style = 'left:150px;top:210px;width:560px;height:430px') => `<section class="ccard fcard" style="${style}">
  <div class="c-h"><i class="grip"></i>${ic('globe')}<span class="ttl">Браузер</span><span class="n">localhost:5173 · на сервере</span><span class="sp"></span>
    <span class="ib" title="Вернуть в колонку">${ic('panel', 's')}</span><span class="ib x" title="Закрыть">${ic('x', 's')}</span></div>
  <div class="c-b"><div class="br">
    <div class="br-bar">${ic('back', 'dim')}${ic('r', 'dim')}${ic('restart', 'dim')}<div class="br-url">${ic('lock', 's')}localhost:5173/status<span class="r">${ic('more', 's dim')}</span></div></div>
    <div class="shot">${pgmini()}<span class="tagcap">1280×800 · 14:03</span></div>
    <div class="shot-cap"><span class="live"><i class="dot ok"></i>живой кадр</span><span>2 кадра/с · на сервере</span><span class="r"><span class="btn">${ic('img', 's')}Поделиться картинкой</span><span class="btn primary">${ic('ext', 's')}Открыть у меня</span></span></div>
  </div></div>
</section>`;

export const handoffLine = () => `<div class="hl">${ic('laptop')}<span>Переехала из VPS · velohost — файлы: снапшот 14:03, ветка <code>perimeter/s/8f2a</code>; разговор сжат в summary, полный — <span class="lnk">на VPS</span></span><span class="sp"></span>${kbd('Esc')}</div>`;

export const toast = () => `<div class="toast">${ic('check')}<span>Сессия продолжается здесь. Старая осталась на VPS.</span><span class="undo">Отменить</span>${ic('x')}</div>`;
