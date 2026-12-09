// Общие части окна для макетов D «Смесь»: activity bar, список сессий (полный и рейка), шапка, лента, композер,
// статус, правые панели. Генератор собирает из них статичный index.html — в самом макете JS только тема и ?only=.
export const ic = (n, cls = '') => `<i class="ic ic-${n}${cls ? ' ' + cls : ''}"></i>`;
export const kbd = (t) => `<kbd>${t}</kbd>`;

export function act(on, badge = 3) {
  const item = (k, title, extra = '') => `<a class="ai${k === on ? ' on' : ''}" title="${title}">${ic(k, 'l')}${extra}</a>`;
  return `<nav class="act">${item('sessions', 'Сессии')}${item('tasks', 'Задачи', `<b class="badge">${badge}</b>`)}${item('kb', 'База знаний')}${item('search', 'Поиск · Ctrl K')}<span class="sp"></span>${item('set', 'Настройки')}</nav>`;
}

export const SESSIONS = {
  need: { nm: 'Деплой на VPS', sub: 'Делой · Claude · подписка', tm: '2 мин' },
  groups: [
    { name: 'perimeter', env: 'VPS', n: 6, rows: [
      { nm: 'редизайн клиента', sub: 'Claude · подписка · sonnet', tm: 'сейчас', on: true, st: ['run', 'act', 'работает'] },
      { nm: 'карточки приложений', sub: 'Codex · рабочий', tm: '12 мин' },
      { nm: 'порты и проброс', sub: 'Claude · подписка · haiku', tm: '1 ч' },
      { nm: 'стенд ленты', sub: 'Claude · подписка · opus', tm: '2 ч', st: ['run', 'act', 'работает'] },
      { nm: 'протокол v2', sub: 'Claude · подписка · opus', tm: 'вчера' },
      { nm: 'codex: типы протокола', sub: 'Codex · рабочий', tm: 'вчера' },
    ] },
    { name: 'perimeter', env: 'ПК', n: 3, rows: [
      { nm: 'документация v2', sub: 'Claude · API', tm: '20 мин' },
      { nm: 'макеты D', sub: 'Claude · подписка · sonnet', tm: '1 ч' },
      { nm: 'codex: чистка ленты', sub: 'Codex · рабочий', tm: '4 ч', st: ['idle', 'refresh', 'подгружается'] },
    ] },
    { name: 'Делой', env: 'VPS', n: 3, rows: [
      { nm: 'перенос на xxl', sub: 'Claude · подписка', tm: '2 дня' },
      { nm: 'деплой-скрипт', sub: 'Codex · рабочий', tm: '3 дня' },
    ] },
    { name: 'конвейер', env: 'ПК', n: 1, rows: [
      { nm: 'черновик идеи', sub: 'Claude · подписка', tm: '3 дня' },
    ] },
  ],
};

const st = ([tone, icon, text]) => `<span class="st ${tone}">${ic(icon)}${text}</span>`;

export function sideFull() {
  const S = SESSIONS;
  const groups = S.groups.map((g) => `
    <div class="grp-h">${ic('d', 's')}${g.name}<span class="pe">· ${g.env}</span><span class="n">${g.n}</span></div>
    ${g.rows.map((r) => `
    <div class="srow${r.on ? ' on' : ''}">
      <div class="r1"><span class="nm">${r.nm}</span>${r.st ? st(r.st) : ''}</div>
      <div class="r2"><span>${r.sub}</span><span class="tm">${r.tm}</span></div>
    </div>`).join('')}`).join('');
  return `<aside class="side">
  <div class="s-top">
    <div class="search">${ic('search')}<span>Поиск по всему</span>${kbd('Ctrl K')}</div>
    <div class="btn primary w">${ic('plus')}Новая сессия${kbd('Ctrl N')}</div>
    <div class="seg envs"><span class="on">Все 13</span><span>VPS 9</span><span>ПК 4</span></div>
  </div>
  <div class="s-list">
    <div class="grp-h need">${ic('clock')}Ждут тебя<span class="n">1</span></div>
    <div class="srow need">
      <div class="r1"><span class="nm">${S.need.nm}</span>${st(['warn', 'lock', 'разрешение'])}</div>
      <div class="r2"><span>${S.need.sub}</span><span class="tm">${S.need.tm}</span></div>
      <div class="q"><b>Разрешить команду?</b><span class="c">rm -rf apps/desktop/dist-renderer &amp;&amp; npm run build</span></div>
    </div>${groups}
  </div>
  <div class="keymap"><span>новая ${kbd('Ctrl N')}</span><span>поиск ${kbd('Ctrl K')}</span><span>панели ${kbd('Ctrl \\')}</span><span>разрешить ${kbd('Y')} / ${kbd('N')}</span></div>
  <div class="s-foot">${ic('box')}Архив<span class="n">48</span>${ic('r', 's')}</div>
</aside>`;
}

export function rail() {
  return `<aside class="rail">
  <a class="ri" title="Новая сессия · Ctrl N" style="background:var(--accent-soft);color:var(--accent)">${ic('plus')}</a>
  <a class="ri" title="Поиск по всему · Ctrl K">${ic('search')}</a>
  <div class="sep"></div>
  <a class="ri on" title="perimeter · VPS и ПК · 9 сессий"><span class="rt">pe</span><b class="cnt">9</b></a>
  <a class="ri" title="Делой · VPS · 3 сессии · одна ждёт разрешения"><span class="rt">де</span><b class="cnt warn">1</b></a>
  <a class="ri" title="конвейер · ПК · 1 сессия"><span class="rt">ко</span></a>
  <span class="sp"></span>
  <a class="ri" title="Архив · 48 сессий"><span class="rt">${ic('box')}</span><b class="cnt">48</b></a>
</aside>`;
}


/** Рейка: список сессий проекта поверх ленты — по клику на значок проекта. */
export function flyout(name = 'perimeter') {
  const gs = SESSIONS.groups.filter((g) => g.name === name);
  const n = gs.reduce((a, g) => a + g.n, 0);
  return `<div class="flyout">
  <div class="fh">${ic('git')}<b>${name}</b><span class="n">${n} сессий · ${gs.map((g) => g.env).join(' и ')}</span>${kbd('Esc')}</div>
  <div class="fb">${gs.map((g) => `
    <div class="grp-h">${ic('d', 's')}${g.name}<span class="pe">· ${g.env}</span><span class="n">${g.n}</span></div>
    ${g.rows.map((r) => `
    <div class="srow${r.on ? ' on' : ''}"><div class="r1"><span class="nm">${r.nm}</span>${r.st ? st(r.st) : ''}</div><div class="r2"><span>${r.sub}</span><span class="tm">${r.tm}</span></div></div>`).join('')}`).join('')}
  </div>
  <div class="ff"><span class="btn sm">${ic('plus', 's')}Новая${kbd('Ctrl N')}</span><span class="btn sm ghost">Все проекты${ic('r', 's')}</span></div>
</div>`;
}

/** Шапка сессии. full — полный переключатель детализации (широкий центр); в узком центре — кнопка «Normal · Ctrl O». */
export function head({ crumb = true, full = true, app = false, tools = false, stRun = true } = {}) {
  const det = full
    ? `<span class="seg" title="Детализация ленты · Ctrl O"><span class="on">Normal</span><span>Thinking</span><span>Verbose</span></span>${kbd('Ctrl O')}`
    : `<span class="btn ghost" title="Детализация ленты · Ctrl O — переключает Normal / Thinking / Verbose">Normal${kbd('Ctrl O')}</span>`;
  return `<header class="head">
  <div class="h-l">${crumb ? `<span class="crumb">perimeter${ic('r')}</span>` : ''}<span class="ttl">редизайн клиента</span>${stRun ? `<span class="st run">${ic('act', 's')}работает</span>` : ''}</div>
  <div class="h-r">${det}
    <span class="btn ghost" title="Изменения за ход · 3">${ic('diff')}Изменения<b class="cnt">3</b></span>
    <span class="ib${app ? ' on' : ''}" title="Панель «Приложение» · Alt 6">${ic('app')}</span>
    <span class="ib${tools ? ' on' : ''}" title="Панель «Инструменты» · Alt 7">${ic('panel')}</span>
    <span class="ib" title="Ещё">${ic('more')}</span>
  </div>
</header>`;
}

const step = (icon, v, o, res, open = false, extra = '') => `<div class="step${open ? ' open' : ''}"><div class="l">${ic(icon, 's')}<span class="v">${v}</span><code class="o">${o}</code><span class="res">${res}</span></div>${extra}</div>`;
export const DIFF_LINES = `<pre><span class="dl"><i class="ln">6</i><i class="ln">6</i><i class="sg"> </i><span class="cd">  <span class="kw">if</span> (!d) <span class="kw">return</span> <span class="kw">null</span>;</span></span><span class="dl del"><i class="ln">7</i><i class="ln"></i><i class="sg">−</i><span class="cd">  <span class="kw">const</span> <i class="w">raw</i> = d[<span class="str">'usedPercentage'</span>] ?? d[<span class="str">'used_percentage'</span>];</span></span><span class="dl add"><i class="ln"></i><i class="ln">7</i><i class="sg">+</i><span class="cd">  <span class="kw">const</span> <i class="w">pct</i> = d[<span class="str">'percentage'</span>];</span></span><span class="dl del"><i class="ln">8</i><i class="ln"></i><i class="sg">−</i><span class="cd">  <span class="kw">if</span> (<span class="kw">typeof</span> <i class="w">raw</i> === <span class="str">'number'</span>) <span class="kw">return</span> { pct: <span class="fn">Math.round</span>(<i class="w">raw</i>) };</span></span><span class="dl add"><i class="ln"></i><i class="ln">8</i><i class="sg">+</i><span class="cd">  <span class="kw">if</span> (<span class="kw">typeof</span> <i class="w">pct</i> === <span class="str">'number'</span>) <span class="kw">return</span> { pct: <span class="fn">Math.round</span>(<i class="w">pct</i>) };</span></span></pre>`;
const openDiff = `<div class="diff"><pre>${DIFF_LINES.replace(/^<pre>|<\/pre>$/g, '')}</pre></div>`;
const CODE_BLOCK = `<div class="code"><div class="ch"><span>ts</span><span class="r"><span class="btn ghost sm">${ic('copy', 's')}Копировать</span></span></div><pre><span class="kw">const</span> pct = d[<span class="str">'percentage'</span>];\n<span class="kw">if</span> (<span class="kw">typeof</span> pct === <span class="str">'number'</span>) <span class="kw">return</span> { pct: <span class="fn">Math.round</span>(pct) };</pre></div>`;

export const perm = (hint = true) => `<div class="perm">
  <div class="ph">${ic('lock', 'warn')}<b>Разрешить команду?</b><span class="tool">Bash</span><span class="when">ждёт 12 с</span></div>
  <pre class="cmd"><b>$ </b>rm -rf apps/desktop/dist-renderer <b>&amp;&amp;</b> npm run build -w @perimeter/desktop</pre>
  <p class="why">Удалить старую сборку и собрать клиент заново</p>
  <div class="pa"><span class="btn primary">${kbd('Y')}Разрешить</span><span class="btn">${kbd('N')}Отклонить</span><span class="btn ghost">${kbd('A')}Дальше не спрашивать<span class="dim">(Bash)</span></span>${hint ? '<span class="hint">← → выбор · <kbd>⏎</kbd> подтвердить</span>' : ''}</div>
</div>`;

/** Лента «сессия в работе» (A). short — для узкого центра: три шага, без блока кода. */
export function feed({ short = false, tools = false } = {}) {
  if (tools) return `<div class="feed"><div class="col">
    <div class="agent prev"><p>Собрал клиент: 214 модулей, 1,8 МБ, предупреждений нет. Расхождения с макетом — только в отступах правой панели, снимки стенда покажу в конце.</p></div>
    <div class="scrollmore">···</div>
    <div class="grp">
      <div class="grp-h">${ic('d', 's')}<b>12 шагов</b><span class="dim">· 3 мин 12 с · изменено 2 файла</span><span class="r"><b>+12</b> <i>−4</i></span></div>
      <div class="steps">
        ${step('r', 'Правка', '…/src/components/RightRail.tsx', '<b class="add">+6</b> <b class="del">−2</b>')}
        ${step('r', 'Команда', 'npm test -- RightRail', '14 passed · 6 с')}
        ${step('r', 'Запуск', 'vite · :5173', '<b class="add">up</b> · 340 мс')}
      </div>
    </div>
    <div class="agent">
      <p>Нашёл причину: клиент читает <code>usedPercentage</code>, а SDK отдаёт <code>percentage</code>. Разбор поправил в <code>RightRail.tsx</code>, тест зелёный — 14 из 14.</p>
      ${CODE_BLOCK}
    </div>
    <div class="agent typing"><p>Пересоберу клиент с нуля. Для этого удалю старую сборку в <code>apps/desktop/dist-renderer</code><span class="caret"></span></p></div>
    ${perm(false)}
  </div>
</div>`;
  return `<div class="feed"><div class="col">
    <div class="you"><div class="who">${ic('user', 's')}ты<span class="tm">14:02</span></div><p>Посмотри, как устроен клиент. Пересобери — для этого нужно удалить старую сборку.</p></div>
    <div class="think">${ic('r', 's')}${ic('spark', 's')}<b>Размышление</b><span class="dim">· 8 с</span></div>
    <div class="grp">
      <div class="grp-h">${ic('d', 's')}<b>12 шагов</b><span class="dim">· 3 мин 12 с · изменено 2 файла</span><span class="r"><b>+12</b> <i>−4</i></span></div>
      <div class="steps">
        ${step('r', 'Поиск файлов', 'apps/desktop/renderer/src/**/*.tsx', '61 файл')}
        ${short ? '' : step('r', 'Чтение', '…/src/components/RightRail.tsx', 'строки 1–120')}
        ${step('d', 'Правка', '…/src/components/RightRail.tsx', '<b class="add">+6</b> <b class="del">−2</b> · строки 7–8', true, openDiff)}
        ${step('r', 'Команда', 'npm test -- RightRail', '14 passed · 6 с')}
        <div class="more">${ic('d', 's')}ещё ${short ? 9 : 8} шагов<span class="dim">· показать все</span></div>
      </div>
    </div>
    <div class="agent">
      <p>Нашёл причину: клиент читает <code>usedPercentage</code>, а SDK отдаёт <code>percentage</code>, <code>totalTokens</code> и <code>maxTokens</code>. Разбор поправил в <code>RightRail.tsx</code>, тест зелёный — 14 из 14.</p>
      ${short ? '' : CODE_BLOCK}
    </div>
    <div class="agent typing"><p>Пересоберу клиент с нуля. Для этого удалю старую сборку в <code>apps/desktop/dist-renderer</code><span class="caret"></span></p></div>
    ${perm(!short)}
  </div>
</div>`;
}

export const plan = (short = false) => short
  ? `<div class="plan"><span class="pt">${ic('tasks', 's')}План <b>2/4</b></span><span class="pi done">${ic('check', 's')}Причина</span><span class="pi done">${ic('check', 's')}RightRail.tsx</span><span class="pi cur wait">${ic('clock', 's')}Пересобрать<span class="dim">— ждёт разрешения</span></span><span class="pi">${ic('ring', 's')}Стенд</span><span class="sp"></span></div>`
  : `<div class="plan"><span class="pt">${ic('tasks', 's')}План <b>2/4</b></span><span class="pi done">${ic('check', 's')}Найти причину</span><span class="pi done">${ic('check', 's')}Поправить RightRail.tsx</span><span class="pi cur wait">${ic('clock', 's')}Пересобрать клиент<span class="dim">— ждёт разрешения</span></span><span class="pi">${ic('ring', 's')}Проверить сборку на стенде</span><span class="sp"></span></div>`;

export const queue = `<div class="queue">${ic('clock', 's')}<b>В очереди 1</b><span class="dim">— отправится после ответа</span><span class="qt">После сборки прогони снимки стенда</span><span class="sp"></span><span class="btn ghost sm">Отправить сейчас${kbd('Ctrl ⏎')}</span>${ic('x', 's')}</div>`;

export const comp = ({ sm = false, q = true, short = false } = {}) => `<div class="comp${sm ? ' sm' : ''}">
  ${q ? queue : ''}
  <div class="box">
    <div class="tx"><span class="ph">${short ? 'Написать агенту — агент прочитает по ходу' : 'Написать агенту — дописать по ходу, агент прочитает'}</span><span class="caret"></span></div>
    <div class="bar">
      <span class="inp sm sel">Claude · подписка · sonnet</span><span class="inp sm sel">усилие: среднее</span>${short ? '' : '<span class="inp sm sel">режим: по умолчанию</span>'}
      <span class="sp"></span>
      <span class="hint">${kbd('⏎')} отправить · ${kbd('⇧⏎')} строка</span>
      <span class="btn danger">${ic('stop')}Стоп${kbd('Esc')}</span>
      <span class="btn primary icon">${ic('up')}</span>
    </div>
  </div>
</div>`;

export const status = () => `<footer class="status">
  <span class="si"><i class="dot ok"></i>VPS · подключено</span>
  <span class="si">Контекст <span class="meter"><i style="width:38%"></i></span><b>38%</b><span class="dim num">77k / 200k</span></span>
  <span class="si">Лимиты <span class="meter"><i style="width:42%"></i></span><span class="num">42%</span><span class="dim">нед.</span><span class="meter warn"><i style="width:81%"></i></span><span class="num">81%</span></span>
  <span class="si"><span class="num">0,42 $</span><span class="dim">· ход 3 мин</span></span>
  <span class="sp"></span>
  <span class="si">${ic('bell', 's')}<b>2</b></span>
</footer>`;

/* ───── правые панели ───── */
const appCard = (kind, icon, name, port, tag, stHtml, meta, addr, log, logCls = '', acts = '', extra = '') => `<div class="app"${kind ? ` data-k="${kind}"` : ''}>
  <div class="ah">${ic(icon)}<b>${name}</b>${tag ? `<span class="tag acc">${tag}</span>` : ''}<code>${port}</code>${stHtml}</div>
  <div class="am">${meta}</div>${addr}${log ? `<pre class="log ${logCls}">${log}</pre>` : ''}${acts}${extra}</div>`;

const stOk = `<span class="st ok">${ic('dot', 's')}работает</span>`;
const stWarn = `<span class="st warn">${ic('half', 's')}поднимается</span>`;

/** «Приложение»: compact — рядом с «Инструментами» (256), wide — одна (400), strip — свёрнута в полоску. */
export function appPanel(mode, { pop = false } = {}) {
  if (mode === 'strip') return `<aside class="rp rapp strip" title="Приложение · 3 запущено · Alt 6 — раскрыть"><a class="sbi exp on">${ic('app')}<b class="bd">3</b></a><div class="sb-sep"></div>
  <a class="sbi" title="vite :5173 · работает">${ic('app')}<i class="sd ok"></i></a>
  <a class="sbi" title="api :3000 · поднимается">${ic('api')}<i class="sd warn"></i></a>
  <a class="sbi" title="postgres :5432 · база">${ic('db')}</a>
  <a class="sbi" title="Системные · 4">${ic('server')}</a>
  <a class="sbi" title="Поделиться ссылкой со сроком">${ic('link')}</a></aside>`;
  const compact = mode === 'compact';
  // поповер ссылки: не влезает в панель 400 — уходит влево от неё, поверх ленты, стрелкой к кнопке «Поделиться»
  const popEl = pop ? `<div class="pop flip" style="--pop-top:232px"><div class="pt">${ic('link')}Ссылка на 24 часа</div><div class="pu"><code>perimeter.pp.yan.dev/s/k3f9q2</code><span class="tag ok">${ic('clock', 's')}до 14:06</span></div><p>Только <code>:5173</code>, без входа в пульт. Открывается с телефона и у команды.</p><div class="pr"><span class="btn sm">${ic('copy', 's')}Копировать</span><span class="btn sm">${ic('qr', 's')}Показать QR</span><span class="sp"></span><span class="btn sm danger">Выключить</span></div></div>` : '';
  const vite = appCard('', 'app', 'vite', ':5173', compact ? '' : 'UI', stOk,
    compact
      ? `${ic('clock')}2 ч 14 мин<span class="sep">·</span><span class="num">84 МБ</span>`
      : `${ic('clock')}2 ч 14 мин<span class="sep">·</span>${ic('sessions')}«редизайн клиента»<span class="sep">·</span><span class="num">84 МБ · 1,2 % CPU</span>`,
    compact
      ? `<div class="aa"><code>perimeter.pp.yan.dev/a/5173</code><span class="lnks">${ic('copy', 's dim')}</span></div>`
      : `<div class="ar"><span class="l">${ic('globe', 's')}шлюз</span><code>perimeter.pp.yan.dev/a/5173</code><span class="o">по токену</span></div>
         <div class="ar"><span class="l">${ic('server', 's')}на сервере</span><code>127.0.0.1:5173</code><span class="o">→ мой ПК · ssh -L</span></div>`,
    `VITE v7.1.2  <i>ready in 412 ms</i>\n<i>➜</i>  Local:   <b>http://localhost:5173/</b>\n14:03:21 [vite] <span class="ok">hmr update</span> /src/components/RightRail.tsx`,
    '',
    compact
      ? `<div class="af"><span class="btn sm primary">${ic('ext', 's')}Открыть</span><span class="sp"></span><span class="btn sm">${ic('restart', 's')}</span><span class="btn sm danger">${ic('stop', 's')}</span></div>`
      : `<div class="af"><span class="btn sm primary">${ic('ext', 's')}Открыть здесь</span><span class="btn sm">${ic('panel', 's')}В панели</span><span class="btn sm">${ic('globe', 's')}На сервере</span></div>
         <div class="af"><span class="btn sm danger">${ic('stop', 's')}Стоп</span><span class="btn sm">${ic('restart', 's')}Рестарт</span><span class="btn sm">${ic('term', 's')}Журнал</span><span class="sp"></span><span class="btn sm ghost">${ic('link', 's')}Поделиться</span></div>`,
    '');
  const api = appCard('', 'api', 'api', ':3000', compact ? '' : 'API', stWarn,
    compact ? `${ic('clock')}1 мин 12 с<span class="sep">·</span><span class="num">38 МБ</span>` : `${ic('clock')}1 мин 12 с<span class="sep">·</span>${ic('sessions')}сессия «редизайн клиента»<span class="sep">·</span><span class="num">38 МБ</span>`,
    compact
      ? `<div class="aa"><code>127.0.0.1:3000</code><span class="lnks"><span class="dim xs">проба молчит 8 с</span></span></div>`
      : `<div class="ar"><span class="l">${ic('globe', 's')}шлюз</span><code>perimeter.pp.yan.dev/a/3000</code><span class="o">после старта</span></div>
         <div class="ar"><span class="l">${ic('server', 's')}на сервере</span><code>127.0.0.1:3000</code><span class="o">проба молчит 8 с</span></div>`,
    `<i>&gt;</i> @perimeter/api dev\n14:01:44 <span class="wr">warn</span> slow import: prisma client 2,1 с`,
    compact ? 't2' : '',
    compact
      ? `<div class="af"><span class="btn sm off">${ic('ext', 's')}Открыть</span><span class="sp"></span><span class="btn sm">${ic('restart', 's')}</span><span class="btn sm danger">${ic('stop', 's')}</span></div>`
      : `<div class="af"><span class="btn sm off">${ic('ext', 's')}Открыть здесь</span><span class="btn sm">${ic('globe', 's')}На сервере</span><span class="sp"></span><span class="btn sm danger">${ic('stop', 's')}Стоп</span></div>`);
  const pg = appCard('db', 'db', 'postgres', ':5432', compact ? '' : 'База', stOk,
    compact ? `${ic('box')}docker · 3 сут<span class="sep">·</span><span class="num">41 МБ</span>` : `${ic('box')}docker · база perimeter<span class="sep">·</span><span class="num">3 сут · 41 МБ · 14 подключений</span>`,
    compact
      ? `<div class="aa"><code>127.0.0.1:5432</code><span class="lnks"><span class="dim xs">только TCP</span></span></div>`
      : `<div class="ar"><span class="l">${ic('server', 's')}на сервере</span><code>127.0.0.1:5432</code><span class="o">наружу не отдаётся</span></div>`,
    '', '',
    compact
      ? `<div class="af"><span class="btn sm">${ic('restart', 's')}</span><span class="btn sm danger">${ic('stop', 's')}</span><span class="sp"></span><span class="dim xs">вне сессии</span></div>`
      : `<div class="af"><span class="btn sm">${ic('term', 's')}Журнал</span><span class="btn sm">${ic('restart', 's')}Рестарт</span><span class="btn sm danger">${ic('stop', 's')}Стоп</span><span class="sp"></span><span class="dim xs">вне сессии</span></div>`);
  return `<aside class="rp rapp">
  <div class="rp-h">${ic('app')}<b>Приложение</b><span class="n">${compact ? '3' : 'VPS · 3 запущено'}</span><span class="sp"></span>${kbd('Alt 6')}<span class="ib" title="Свернуть">${ic('r')}</span></div>
  ${compact ? '' : `<div class="tabs"><span class="on">Среда · 7</span><span>Этой сессии · 2</span><span>Системные · 4</span><span class="sp"></span><span class="lnk">${ic('refresh', 's')}сейчас</span></div>`}
  <div class="rp-b">${vite}${api}${pg}
    <div class="sysp">${ic('server', 's')}Системные<span class="n">4</span>${compact ? '' : '<span class="dim">ssh :22 · dns :53 · caddy :80, :443 · supervisor :8790</span>'}<span class="r lnk">показать</span></div>
  </div>${popEl}
</aside>`;
}

const TABS = [['file', 'Файлы'], ['diff', 'Изменения', 3], ['term', 'Терминал'], ['globe', 'Браузер']];
const tabs = (on, extra = '') => `<div class="tabs">${TABS.map((t, i) => `<span${on.includes(i) ? ' class="on"' : ''}>${ic(t[0], 's')}${t[1]}${t[2] ? `<b class="cnt">${t[2]}</b>` : ''}</span>`).join('')}<span class="sp"></span>${extra}</div>`;

/** «Инструменты»: files (412) | changes (560, Изменения + Браузер) | strip. */
export function toolsPanel(mode) {
  if (mode === 'strip') return `<aside class="rp rtools strip" title="Инструменты · Alt 7 — раскрыть"><a class="sbi exp">${ic('panel')}</a><div class="sb-sep"></div><a class="sbi" title="Файлы">${ic('file')}</a><a class="sbi on" title="Изменения · 3 — раскрыть">${ic('diff')}<b class="bd">3</b></a><a class="sbi" title="Терминал">${ic('term')}</a><a class="sbi" title="Браузер">${ic('globe')}</a></aside>`;
  const header = `<div class="rp-h">${ic('panel')}<b>Инструменты</b><span class="n">${mode === 'files' ? 'сессия' : '2 файла из 3'}</span><span class="sp"></span>${kbd('Alt 7')}<span class="ib" title="Свернуть">${ic('r')}</span></div>`;
  if (mode === 'files') return `<aside class="rp rtools">${header}
  ${tabs([0])}
  <div class="split"><div class="pane" style="flex:1">
    <div class="ftabs"><span class="ft on">${ic('md', 's')}usage.md<i class="ic ic-x s"></i></span><span class="ft">${ic('html', 's')}index.html<i class="ic ic-x s"></i></span><span class="sp"></span><span class="seg mini"><span class="on">Рендер</span><span>Исходник</span></span></div>
    <div class="view" style="flex-direction:row">
      <div class="ftree" style="width:168px">
        <div>${ic('d', 's')}<span class="nm">apps</span></div><div class="d1">${ic('d', 's')}<span class="nm">desktop</span></div><div class="d2">${ic('d', 's')}<span class="nm">renderer</span></div><div class="d1">${ic('r', 's')}<span class="nm">packages</span></div>
        <div>${ic('d', 's')}<span class="nm">docs</span></div><div class="d1">${ic('file', 's')}<span class="nm">notes.md</span><span class="m">рендер</span></div><div class="d1 on">${ic('file', 's')}<span class="nm">usage.md</span></div>
        <div>${ic('file', 's')}<span class="nm">AGENTS.md</span><span class="m k">старт</span></div><div>${ic('file', 's')}<span class="nm">index.html</span><span class="m k">стр.</span></div>
      </div>
      <div class="viewb"><div class="mdr">
        <h1>Usage в статусе</h1><p class="meta">docs/usage.md · 18 строк · обновлён 14:03</p>
        <h2>Что отдаёт SDK</h2>
        <ul><li><code>percentage</code> — доля контекста, 0–100;</li><li><code>totalTokens</code>, <code>maxTokens</code>;</li><li><code>cost_usd</code> — только за ход.</li></ul>
        <h2>Откуда цена</h2>
        <p><code>message.usage</code> умножается на курс аккаунта; для подписки — доля лимита.</p>
      </div></div>
    </div>
  </div></div>
</aside>`;
  return `<aside class="rp rtools">${header}
  <div class="split">
    <div class="pane" style="flex:1.04">
      ${tabs([1], `<span class="dim xs">за ход · 2 файла из 3</span>`)}
      <div class="chg">
        <div class="chg-f">${ic('file', 's')}<code>RightRail.tsx</code><span class="dim">renderer/src/components</span><span class="r"><b class="add">+6</b><b class="del">−2</b><span class="btn sm">Принять файл</span></span></div>
        <div class="hunk">
          <div class="hh"><span class="dim">Хунк 1 · строки 6–9</span><span class="r"><span class="btn sm primary">${ic('check', 's')}Принять${kbd('⏎')}</span><span class="btn sm">${ic('x', 's')}Отклонить${kbd('⌫')}</span></span></div>
          <pre>${DIFF_LINES.replace(/^<pre>|<\/pre>$/g, '')}</pre>
        </div>
        <div class="hunk ok">
          <div class="hh"><span class="st ok">${ic('check', 's')}Хунк 2 · принят</span><span class="dim xs">строки 22–23</span><span class="r"><span class="lnk xs">вернуть</span></span></div>
        </div>
        <div class="chg-f" style="margin:0">${ic('r', 's')}<i class="ic ic-file s"></i><code>notes.md</code><span class="dim">docs</span><span class="r"><b class="add">+5</b></span></div>
        <div class="chg-f" style="margin:0">${ic('r', 's')}<i class="ic ic-file s"></i><code>ctxNumbers.spec.ts</code><span class="dim">renderer/src/lib</span><span class="r"><b class="add">+14</b></span></div>
      </div>
    </div>
    <div class="pane">
      ${tabs([3], `<span class="dim xs">профиль постоянный</span>`)}
      <div class="br">
        <div class="br-bar">${ic('back', 'dim')}${ic('r', 'dim')}${ic('restart', 'dim')}<div class="br-url">${ic('lock', 's')}localhost:5173/status<span class="r">${ic('more', 's dim')}</span></div></div>
        <div class="shot">${pgmini()}<span class="tagcap">1280×800 · 14:03</span></div>
        <div class="shot-cap"><span class="live"><i class="dot ok"></i>живой кадр</span><span>2 кадра/с · на сервере</span><span class="r"><span class="btn">${ic('img', 's')}Поделиться картинкой</span><span class="btn primary">${ic('ext', 's')}Открыть у меня</span></span></div>
      </div>
    </div>
  </div>
</aside>`;
}

export const pgmini = () => `<div class="pgmini">
  <div class="mb"><b>Perimeter</b><span>Настройки › Статус</span><span class="sp"></span><span>VPS</span></div>
  <div class="mg">
    <div class="ms"><i class="k"></i><i></i><i></i><i class="s"></i><i></i><i class="s"></i><i></i><i></i><i class="s"></i><i></i></div>
    <div class="mc">
      <div class="tiles">
        <div class="pt"><b>5</b><span>живых из 13</span><svg viewBox="0 0 60 12" preserveAspectRatio="none"><polyline points="0,8 10,6 20,7 30,4 40,6 50,3 60,5" fill="none" stroke="#2a78d6" stroke-width="1.5"/></svg></div>
        <div class="pt"><b>6,7</b><span>ГБ память</span><svg viewBox="0 0 60 12" preserveAspectRatio="none"><polyline points="0,9 10,7 20,8 30,6 40,5 50,4 60,3" fill="none" stroke="#2a78d6" stroke-width="1.5"/></svg></div>
        <div class="pt"><b>23</b><span>остывших</span><svg viewBox="0 0 60 12" preserveAspectRatio="none"><polyline points="0,4 10,5 20,4 30,6 40,5 50,7 60,6" fill="none" stroke="#a9a69c" stroke-width="1.5"/></svg></div>
        <div class="pt"><b>2,1 с</b><span>подгрузка, медиана</span><svg viewBox="0 0 60 12" preserveAspectRatio="none"><polyline points="0,5 10,7 20,4 30,8 40,6 50,5 60,7" fill="none" stroke="#a9a69c" stroke-width="1.5"/></svg></div>
      </div>
      <div class="ln"><svg viewBox="0 0 220 34" preserveAspectRatio="none"><path d="M0 6.5H220M0 17.5H220M0 28.5H220" stroke="#e7e5df" stroke-width="1" vector-effect="non-scaling-stroke"/><polyline points="0,27 30,23 60,24 90,17 120,19 150,13 180,14 220,9" fill="none" stroke="#2a78d6" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg></div>
      <div class="rows"><div class="rw"><b>редизайн клиента</b><span>живой</span><b>612 МБ</b></div><div class="rw"><b>Деплой на VPS</b><span>живой</span><b>384 МБ</b></div><div class="rw"><b>карточки приложений</b><span>остывшая</span><b>—</b></div><div class="rw"><b>codex: чистка ленты</b><span>подгружается</span><b>96 МБ</b></div><div class="rw"><b>порты и проброс</b><span>живой</span><b>1,6 ГБ</b></div></div>
      <div class="lns"><i></i><i class="s"></i></div>
    </div>
  </div>
</div>`;

/* ───── настройки ───── */
export const settingsSide = (on) => `<aside class="side"><div class="envpick">${ic('server', 's')}VPS velohost${ic('r')}</div>
<div class="snav">${[['set', 'Общие'], ['sun', 'Внешний вид'], ['key', 'Горячие клавиши'], ['bot', 'Аккаунты и модели'], ['server', 'Серверы'], ['act', 'Статус'], ['box', 'Архив и хранение'], ['shield', 'Доступ'], ['git', 'Слой проекта']].map(([i, t]) => `<a${t === on ? ' class="on"' : ''}>${ic(i)}${t}</a>`).join('')}</div></aside>`;

export const page = (inner, outline, wide = false) => `<section class="center"><div class="page${outline ? '' : ' one'}${wide ? ' wide' : ''}"><div class="page-in"><div class="inner">${inner}</div></div>${outline ? `<nav class="ol"><p class="t">На этой странице</p>${outline.map((o, i) => `<a${i === 0 ? ' class="on"' : ''}>${o}</a>`).join('')}</nav>` : ''}</div></section>`;

export const frame = (id, theme, caption, winHtml, num, size = '1440 × 900') => `<figure class="board" data-id="${id}">
  <figcaption class="cap"><b>${num}</b>${caption}<span>${size}</span></figcaption>
  <div class="zw"><div${theme ? ` data-theme="${theme}"` : ''}>${winHtml}</div></div>
</figure>`;
