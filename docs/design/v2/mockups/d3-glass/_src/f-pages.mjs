// Страницы G в стиле «Стекло»: Внешний вид, Задачи (и диалог «Отправить агенту»), Поиск, База знаний, Аккаунты, Доступ,
// Архив, Статус — и телефон: сессии, лента с разрешением, «Ещё».
import { frame, ic, side, head, you, think, stepsCard, agent, perm, comp, column, cardDiff, cardTerm, cardApp, cardCtx, win, ptabs, phone, pheader, prow } from './lib.mjs';

const HX = { beta: '#7c8cff', sky: '#0a84ff', mint: '#3fdcc0', violet: '#c084fc', sunset: '#ff8a5c', rose: '#ff7aa8', lime: '#c8f05a', graphite: '#e5e5ea' };
const NAMES = [['beta', '«Как сейчас»'], ['sky', '«Небо»'], ['mint', '«Мята»'], ['violet', '«Ультрафиолет»'], ['sunset', '«Закат»'], ['rose', '«Роза»'], ['lime', '«Лайм»'], ['graphite', '«Графит»']];
const sw = ([k, t]) => `<div class="swc small wallbg${k === 'sky' ? ' sel' : ''}" data-theme="dark" data-palette="${k}"><div class="nm">${t}</div><div class="hx">${HX[k]}</div><div class="bar"><i></i></div><div class="row"><span class="btn sm primary">Кнопка</span><span class="lnk">ссылка</span></div><span class="ck">${ic('check', 's')}</span></div>`;
const sel = (icon, text) => `<span class="sel" style="width:100%">${icon ? ic(icon) : ''}${text}<span class="sp"></span>${ic('d')}</span>`;
const swOn = (on) => `<span class="sw${on ? '' : ' off'}"></span>`;
const bar = (l, v, pct, w = false) => `<div class="bar"><div class="l"><span>${l}</span><span class="num">${v}</span></div><div class="tr${w ? ' w' : ''}"><i style="width:${pct}%"></i></div></div>`;

const APPEARANCE = `<section class="page">
  <div class="pg-h"><div><h1>Внешний вид</h1><p>Тема, стекло и палитра — на этом устройстве</p></div></div>
  <h2 class="sec" style="margin-top:2px">Тема</h2>
  <div class="set"><span class="tt"><b>Тема</b><small>«Как в системе» меняется днём и ночью</small></span><span class="seg"><span>Светлая</span><span>Тёмная</span><span class="on">Как в системе</span></span></div>
  <div class="set"><span class="tt"><b>Стекло</b><small>полупрозрачные поверхности и размытие; на слабой машине — ровный цвет</small></span>${swOn(true)}</div>
  <div class="set"><span class="tt"><b>Обои</b><small>мягкие пятна за стеклом</small></span><span class="seg"><span class="on">Обои</span><span>Ровный цвет</span></span></div>
  <h2 class="sec">Палитра<small>акцент, кнопки, ссылки и оттенок обоев</small></h2>
  <div class="swatches">${NAMES.map(sw).join('')}</div>
</section>`;

const task = (t, ag, cls, step, sess, tm, hi = false) => `<div class="bcard${hi ? ' hi' : ''}"><b>${t}</b><div class="m"><span class="ag ${cls}">${ag}</span><span>·</span>${step}</div><div class="f"><span class="lnk">${sess}</span><span class="sp"></span><span>${tm}</span></div></div>`;
const TASKS = `<section class="page" style="padding-bottom:14px">
  <div class="pg-h"><div><h1>Задачи</h1><p><span class="pick" style="font-size:15px">perimeter ${ic('d', 's')}</span></p></div><div class="h-act"><span class="gbtn lite">${ic('filter', 's')}Мои</span><span class="btn primary">${ic('edit', 's')}Отправить агенту</span></div></div>
  <div class="chipsrow"><span class="tag">12 открытых</span><span class="tag">3 в работе</span><span class="tag">2 ждут приёмки</span></div>
  <div class="kanban">
    <div class="bcol"><div class="bh">В очереди<span class="n">5</span></div>
      ${task('Проверить карточки приложений на стенде', '', '', 'без исполнителя', 'задача', '2 ч')}
      ${task('Обновить карту программы', '', '', 'без исполнителя', 'задача', '1 дн')}
      ${task('Сжать старые ленты', '', '', 'без исполнителя', 'задача', '2 дн')}</div>
    <div class="bcol"><div class="bh">В работе<span class="n">3</span></div>
      ${task('Правая колонка карточек', 'Кеплер', 'b', 'шаг 2 из 4 · правка', 'редизайн клиента', 'сейчас', true)}
      ${task('Протокол v2: срез 1', 'Ферма', 'a', 'шаг 1 из 3 · ресерч', 'протокол v2', '12 мин')}
      ${task('Стенд ленты: 2 000 элементов', 'Кантор', 'c', 'ждёт субагента', 'стенд ленты', '2 ч')}</div>
    <div class="bcol"><div class="bh">На проверке<span class="n">2</span></div>
      ${task('Снапшоты в конце хода', 'Ферма', 'a', 'итог в карточке', 'порты и проброс', '1 ч')}
      ${task('Фильтр сред в списке', 'Кеплер', 'b', 'итог в карточке', 'карточки приложений', 'вчера')}</div>
    <div class="bcol"><div class="bh">Готово<span class="n">4</span></div>
      ${task('Карточка разрешения после переоткрытия', 'Кантор', 'c', 'принято 09.12', 'архив', '09.12')}
      ${task('Ссылка со сроком на порт', 'Ферма', 'a', 'принято 08.12', 'архив', '08.12')}</div>
  </div></section>`;
const DIALOG = `<div class="scrim"></div><div class="modal">
  <h2>Отправить агенту</h2><p class="sub">Задача станет сессией с вводной; итог вернётся в карточку</p>
  <div class="fl">Кому</div>${sel('bot', 'Claude · подписка · opus')}
  <div class="fl">Что получит агент</div>
  <div class="gets"><div>${ic('branch')}Ветка <code>main</code> <span class="dim">— свежий снапшот за 14:02</span></div><div>${ic('tasks')}Задача «Проверить карточки приложений на стенде»</div><div>${ic('kb')}База знаний проекта <span class="dim">— 12 страниц, 3 с пометкой «старт»</span></div></div>
  <div class="fl">Вводная</div><div class="tx">Подними vite и api на стенде, сними два снимка и приложи к карточке</div>
  <div class="mf"><span class="dim" style="font-size:13px">${ic('server', 's')} Идёт на VPS · velohost</span><span class="sp"></span><span class="btn">Отмена</span><span class="btn primary">Отправить</span></div></div>`;

const sres = (t, sn, meta, on = false) => `<div class="srow2${on ? ' on' : ''}"><div class="t">${t}</div><div class="sn">${sn}</div><div class="meta">${meta}</div></div>`;
const SEARCH = `<section class="page">
  <div class="srch">${ic('search')}контекст в статусе<span class="sp"></span><span class="dim" style="font-size:13px">21 результат · 0,12 с</span></div>
  <div class="sres"><div>
    <div class="sgroup"><div class="gh">${ic('sessions', 's')}Сессии<span class="n">14</span></div>
      ${sres('редизайн клиента', '…клиент читает <mark>usedPercentage</mark>, а SDK отдаёт <mark>percentage</mark> — поправил в RightRail.tsx, тест зелёный…', 'VPS · 2 мин · Claude', true)}
      ${sres('порты и проброс', '…<mark>контекст</mark> в <mark>статусе</mark> берётся из message.usage, для подписки — доля недельного лимита…', 'VPS · 1 ч · Claude')}
      ${sres('документация v2', '…в <mark>статусе</mark> одно: <mark>контекст</mark>, лимиты и цена хода; теплота — только в настройках…', 'Здесь · 20 мин · Claude')}</div>
    <div class="sgroup"><div class="gh">${ic('tasks', 's')}Задачи<span class="n">2</span></div>
      ${sres('Показывать <mark>контекст</mark> кольцом в композере', 'Задача · в работе · Кеплер · «правая колонка карточек»', 'VPS')}
      ${sres('Статус: шкала <mark>контекста</mark> и лимитов', 'Задача · принято 08.12', 'VPS')}</div>
    <div class="sgroup"><div class="gh">${ic('kb', 's')}База знаний<span class="n">4</span></div>
      ${sres('Как устроен клиент', '…через <code class="inl">message.usage</code> приходят percentage, totalTokens и maxTokens; <mark>контекст</mark> в статусе…', 'perimeter · обновлена 14:03')}</div>
  </div><div class="sfilt">
    <div class="fh">Среда</div><div class="frow on">${ic('env', 's')}Везде<span class="n">21</span></div><div class="frow">${ic('laptop', 's')}Здесь<span class="n">6</span></div><div class="frow">${ic('server', 's')}VPS<span class="n">15</span></div>
    <div class="fh" style="margin-top:12px">Период</div><div class="frow on">За неделю</div><div class="frow">За месяц</div><div class="frow">Всё время</div>
    <div class="fh" style="margin-top:12px">Где искать</div><div class="frow on">${ic('check', 's')}Сессии</div><div class="frow on">${ic('check', 's')}Задачи</div><div class="frow on">${ic('check', 's')}База знаний</div>
  </div></div></section>`;

const kbi = (nm, m, o = {}) => `<div class="kbi${o.on ? ' on' : ''}${o.l2 ? ' l2' : ''}">${ic(o.draft ? 'draft' : 'md', 's')}<span class="nm">${nm}</span>${m ? `<span class="m${o.w ? ' w' : ''}">${m}</span>` : ''}</div>`;
const KB = `<section class="page" style="padding:0"><header class="mhead"><span class="ttl">База знаний</span><span class="pick">perimeter ${ic('d', 's')}</span><span class="sp"></span><span class="gbtn lite">${ic('search', 's')}Поиск</span><span class="btn primary">${ic('plus', 's')}Страница</span></header>
  <div class="kb"><div class="kbtree"><div class="th">perimeter<span class="sp"></span><span class="lnk" style="font-size:13px;font-weight:500">12 страниц</span></div>
    ${kbi('Как устроен клиент', 'старт', { on: true })}${kbi('Карта программы')}${kbi('Хаб и хост движков', '', { l2: true })}${kbi('Протокол ленты', '', { l2: true })}
    ${kbi('Правки и снимки стенда', 'старт')}${kbi('Среды и синк', 'черновик', { draft: true, w: true })}
    <div class="th" style="margin-top:10px">Общее — между проектами</div>${kbi('Как отпускать релиз', 'старт')}${kbi('Что нельзя на серверах')}
  </div><div class="kbart"><h1>Как устроен клиент</h1><div class="meta">Обновлена 14:03 · читают и агент, и человек · агент получает на старте</div>
    <div class="draft">${ic('draft')}Агент предлагает раздел «Среды и синк» — записать в базу?<span class="sp"></span><span class="btn sm">Открыть черновик</span></div>
    <h2>Что отдаёт SDK</h2><p>Через <code class="inl">message.usage</code> приходят <code class="inl">percentage</code>, <code class="inl">totalTokens</code> и <code class="inl">maxTokens</code>. Цена — <code class="inl">cost_usd</code>, только за ход.</p>
    <h2>Откуда цена в статусе</h2><ul><li>подписка — доля недельного лимита по <code class="inl">percentage</code>;</li><li>ключ API — <code class="inl">cost_usd</code> на курс аккаунта;</li><li>за шлюзом — как ключ, без серверной проверки.</li></ul>
    <h2>Правки</h2><p>Изменения в эту страницу агент вносит черновиком; в базу попадает после «Записать».</p>
  </div></div></section>`;

const rowc = (icon, b, small, right = '') => `<div class="rowc">${ic(icon)}<span class="tt"><b>${b}</b><small>${small}</small></span>${right}</div>`;
const ACCOUNTS = `<section class="page" style="padding-bottom:14px">
  <div class="pg-h"><div><h1>Аккаунты и модели</h1><p>Кто отвечает, по какой цене и что по умолчанию</p></div><div class="h-act"><span class="btn primary">${ic('plus', 's')}Добавить</span></div></div>
  <h2 class="sec" style="margin-top:4px">Аккаунты<small>секреты остаются на своей среде</small></h2>
  ${rowc('bot', 'Claude · подписка', 'Pro · sonnet по умолчанию · на VPS и здесь', bar('неделя', '81%', 81, true) + bar('5 часов', '38%', 38))}
  ${rowc('bot', 'Codex · рабочий', 'ChatGPT Plus · через шов харнесов', bar('неделя', '42%', 42))}
  ${rowc('key', 'z.ai · ключ API', '<code>•••• •••• 7f2a</code> · шлюз z.ai · 12,4 $ за месяц', `<span class="st">${ic('warn', 's')}без серверной проверки</span>`)}
  <h2 class="sec">По умолчанию</h2>
  <div class="set"><span class="tt"><b>Новая сессия</b><small>аккаунт и модель</small></span><span style="width:340px">${sel('bot', 'Claude · подписка · sonnet')}</span></div>
  <div class="set"><span class="tt"><b>Усилие</b><small>для новой сессии</small></span><span class="seg"><span>Малое</span><span class="on">Среднее</span><span>Высокое</span></span></div>
  <h2 class="sec">Авто-режим</h2>
  <div class="set"><span class="tt"><b>Серверная проверка</b><small>за шлюзом не работает — тогда спрашивает каждое действие</small></span><span class="seg"><span class="on">Как у Claude</span><span>Выключена</span></span></div>
  <div class="set"><span class="tt"><b>Модель проверок</b><small>лёгкая модель для проверки команд</small></span><span style="width:340px">${sel('spark', 'haiku')}</span></div>
</section>`;

const ACCESS = `<section class="page" style="padding-bottom:14px">
  <div class="pg-h"><div><h1>Доступ</h1><p>Кто и как входит: домен, второй вход, устройства</p></div></div>
  <h2 class="sec" style="margin-top:4px">Вход наружу</h2>
  ${rowc('globe', 'perimeter.pp.yan.dev', 'свой домен · TLS от установщика · продлевается сам', `<span class="st ok">${ic('check', 's')}на месте</span>`)}
  ${rowc('shield', 'Второй вход «без домена»', 'Tailscale Funnel — публичный HTTPS без открытия портов', `<span class="st">выключен</span>`)}
  <h2 class="sec">Устройства<small>устройство — ключ; отзыв — одной кнопкой</small></h2>
  <table class="t"><thead><tr><th>Устройство</th><th>Видно</th><th>Права</th><th>Последний вход</th><th class="n"></th></tr></thead><tbody>
    <tr><td>Этот ноутбук</td><td>Здесь · VPS</td><td>Администратор</td><td>сейчас</td><td class="n"><span class="lnk" style="font-size:14px">этот ключ</span></td></tr>
    <tr><td>Телефон · PWA</td><td>VPS</td><td>Разрешение и запись</td><td>2 ч</td><td class="n"><span class="lnk" style="font-size:14px">Отозвать</span></td></tr>
    <tr><td>Планшет · PWA</td><td>VPS</td><td>Чтение</td><td>3 дн</td><td class="n"><span class="lnk" style="font-size:14px">Отозвать</span></td></tr></tbody></table>
  <div style="display:flex;gap:8px;margin-top:12px"><span class="btn">${ic('qr', 's')}Спарить по QR</span></div>
  <h2 class="sec">Команда</h2>
  <div class="set"><span class="tt"><b>Командный хаб на этом сервере</b><small>присутствие, уведомления и «поделиться» для других supervisor'ов</small></span>${swOn(false)}</div>
</section>`;

const ARCHIVE = `<section class="page" style="padding-bottom:14px">
  <div class="pg-h"><div><h1>Архив и хранение</h1><p>Что происходит с лентами, когда сессия остывает</p></div><div class="h-act"><span class="btn">${ic('box', 's')}Открыть архив</span></div></div>
  <h2 class="sec" style="margin-top:4px">Политика</h2>
  <div class="set"><span class="tt"><b>Консервировать</b><small>через 30 дней простоя лента уезжает в архив, из списка исчезает</small></span>${swOn(true)}</div>
  <div class="set"><span class="tt"><b>Сжимать</b><small>через 180 дней</small></span>${swOn(true)}</div>
  <div class="set"><span class="tt"><b>Удалять автоматически</b><small>никогда по умолчанию; вручную — только выбранное и с подтверждением</small></span>${swOn(false)}</div>
  <h2 class="sec">Место<small>на VPS · velohost</small></h2>
  ${rowc('box', 'Ленты', '2,1 ГБ · 13 живых и 23 остывших', bar('', 'из 40 ГБ', 5))}
  ${rowc('box', 'Транскрипты', '130 МБ · остаются у харнеса', bar('', 'из 40 ГБ', 1))}
  ${rowc('box', 'Индекс поиска', '48 МБ · пересобирается из своих данных', `<span class="st ok">${ic('check', 's')}целый</span>`)}
</section>`;

const tile = (v, l, dot, s) => `<div class="tile"><div class="v">${v}</div><div class="l"><i class="dot" style="background:${dot}"></i>${l}</div><div class="s">${s}</div></div>`;
const STATUS = `<section class="page" style="padding-bottom:14px">
  <div class="pg-h"><div><h1>Статус</h1><p>Живые процессы, память и подгрузки по всем средам · обновляется раз в 5 с</p></div><div class="h-act"><span class="gbtn lite">${ic('env', 's')}Все среды ${ic('d')}</span></div></div>
  <div class="tiles">${tile('5', 'Живые из 14', 'var(--accent)', '2 заняты ходом · 1 ждёт субагентов')}${tile('6,7', 'ГБ память', 'var(--accent-2)', 'из 8 ГБ · под правилом N / M')}${tile('23', 'Остывших', '#bf7af0', 'ленты 2,1 ГБ · поиск работает')}${tile('2,1', 'с подгрузка', 'var(--ok)', 'медиана · дольше всех 4,8 с')}</div>
  <h2 class="sec">Правило памяти<small>гасим только простаивающих и тяжёлых</small></h2>
  <div class="set"><span class="tt"><b>Простой не меньше</b><small>минут до того, как гасить</small></span><span style="width:220px">${sel('', '30 минут')}</span></div>
  <div class="set"><span class="tt"><b>Тяжелее</b><small>памяти живого процесса</small></span><span style="width:220px">${sel('', '400 МБ')}</span></div>
  <div class="set"><span class="tt"><b>Ждущих субагентов не гасить</b><small>и занятых ходом или карточкой</small></span>${swOn(true)}</div>
  <h2 class="sec">Сессии</h2>
  <table class="t"><thead><tr><th>Сессия</th><th>Среда</th><th>Состояние</th><th class="n">Память</th></tr></thead><tbody>
    <tr><td>редизайн клиента</td><td>VPS</td><td><span class="st">живой · ход</span></td><td class="n">612 МБ</td></tr>
    <tr><td>стенд ленты</td><td>VPS</td><td><span class="st">живой · ждёт субагента</span></td><td class="n">1,6 ГБ</td></tr>
    <tr><td>codex: чистка</td><td>Здесь</td><td><span class="st">подгружается</span></td><td class="n">96 МБ</td></tr>
    <tr><td>протокол v2</td><td>VPS</td><td><span class="st">остывшая</span></td><td class="n">—</td></tr></tbody></table>
</section>`;

/* ───── телефон ───── */
const dotOk = '<i class="dot" style="background:var(--ok)"></i>';
const GM1 = phone(`${pheader('Сессии', `<span>${dotOk} VPS на связи · 13 сессий</span>`, `<span class="btn primary" style="height:34px;padding:0 14px">${ic('plus', 's')}Новая</span>`)}
  <div class="pbody"><div class="pchips"><span class="pchip on">Все 13</span><span class="pchip"><i class="dot"></i>Здесь 4</span><span class="pchip"><i class="dot"></i>VPS 9</span></div>
  <div class="plist"><div class="pgroup">
    <div class="prow" style="padding-left:10px"><span class="nm">Деплой на VPS</span><span class="st w"><i class="dot"></i>ждёт</span><span class="tm">2 мин</span></div>
    <div class="pproj">${ic('folder')}perimeter<span class="n">9</span></div>
    ${prow('редизайн клиента', 'VPS', 'сейчас', { on: true, run: true })}${prow('карточки приложений', 'VPS', '12 мин')}${prow('порты и проброс', 'VPS', '1 ч')}${prow('документация v2', 'здесь', '20 мин')}${prow('макеты G', 'здесь', '1 ч')}${prow('codex: чистка', 'здесь', '4 ч')}
  </div><div class="pgroup"><div class="pproj">${ic('folder')}Делой<span class="n">2</span></div>${prow('перенос на xxl', 'VPS', '2 дн')}</div></div></div>${ptabs('s')}`);
const GM2 = phone(`<div class="phead"><span class="gbtn ic" style="width:34px;height:34px">${ic('r', 's')}</span><div class="tt"><b>редизайн клиента</b><div class="sub">perimeter · VPS · работает</div></div><span class="btn ghost" style="padding:0 8px">${ic('spark', 's')}Normal ${ic('d', 's')}</span></div>
  <div class="pbody"><div class="pfeed">
    <div class="pme">Пересобери клиент — для этого удалить старую сборку</div>
    <div class="psteps"><div class="sh">${ic('d', 's')}12 шагов<span class="r">3 мин · 2 файла</span></div>
      <div class="pstep"><span>Правка</span><span class="o">…/RightRail.tsx</span><span class="res"><b class="add">+6</b> <b class="del">−2</b></span></div>
      <div class="pstep"><span>Команда</span><span class="o">npm test -- RightRail</span><span class="res">14 passed</span></div></div>
    <div class="pagent">Нашёл причину: клиент читает <code class="inl">usedPercentage</code>, а SDK отдаёт <code class="inl">percentage</code>.</div>
    <div class="pperm"><div class="ph">${ic('warn')}Разрешить команду?<span class="tag">Bash</span><span class="when">12 с</span></div><div class="cmd">$ rm -rf apps/desktop/dist-renderer &amp;&amp; npm run build</div><p class="why">Удалить старую сборку и собрать клиент заново</p><span class="pbtn">Разрешить</span><span class="pbtn sec">Отклонить</span></div>
  </div>
  <div class="pcomp"><div class="pcbox"><div class="ctext">Написать агенту…</div><div class="pcbar"><span class="plus">${ic('plus')}</span><span class="pick">${ic('spark')}Sonnet ${ic('d')}</span><span class="pick">${ic('shield')}Авто ${ic('d')}</span><span class="sp"></span><span class="send">${ic('up')}</span></div></div></div></div>${ptabs('f')}`);
const GM3 = phone(`${pheader('Ещё', `<span>${dotOk} 2 среды на связи · синк в порядке</span>`)}
  <div class="pbody">
    <div class="pcard"><div class="t">Среды</div>Сессии и синк проектов · обновлено только что
      <div class="row">${ic('laptop')}Здесь · ноутбук<span class="r">4 сессии</span></div><div class="bar"><i style="width:18%"></i></div>
      <div class="row">${ic('server')}VPS · velohost<span class="r">9 сессий</span></div><div class="bar"><i style="width:42%"></i></div></div>
    <div class="pnav">
      <a class="pni">${ic('tasks')}Задачи<span class="sp"></span><span class="r"><span class="pill n">3</span></span></a>
      <a class="pni">${ic('kb')}База знаний<span class="sp"></span><span class="r">12 страниц</span></a>
      <a class="pni">${ic('search')}Поиск</a>
      <a class="pni">${ic('bell')}Уведомления<span class="sp"></span><span class="r">2 новых</span></a>
      <a class="pni">${ic('set')}Настройки</a>
    </div></div>${ptabs('m')}`);
const ph = (id, cap, html) => frame(id, null, cap, html, id.replace('gm', 'М'), '390 × 844');

export const pageFrames = () => `
<section class="g-sec">Остальное — в том же языке</section>
<section class="g-sub">Настройки</section>
${frame('g6', null, 'Настройки → «Внешний вид»: тема, стекло, обои и палитра — все восемь, у каждой живая кнопка и ссылка', win(`${side({ settings: 'Внешний вид' })}${APPEARANCE}`), '6')}
<section class="g-sub">Разделы сайдбара</section>
${frame('g7', null, 'Задачи: доска проекта; в карточке — исполнитель цветом, шаг и ссылка на сессию; статус следует за сессией', win(`${side({ nav: 'tasks' })}${TASKS}`), '7')}
${frame('g7b', null, '«Отправить агенту»: кому, что получит агент (ветка, задача, база знаний) и вводная', win(`${side({ nav: 'tasks' })}${TASKS}${DIALOG}`), '7b')}
${frame('g8', null, 'Поиск по всему: сессии, задачи, база знаний; сниппеты с подсветкой, справа — среда, период и где искать', win(`${side({ nav: 'search' })}${SEARCH}`), '8')}
${frame('g9', null, 'База знаний: дерево страниц с пометками «старт» и «черновик», страница с рендером; предложение агента записать в базу решает человек', win(`${side({ nav: 'kb' })}${KB}`), '9')}
<section class="g-sub">Настройки · аккаунты, доступ, архив, статус</section>
${frame('g10', null, 'Настройки → «Аккаунты и модели»: аккаунты с лимитами, по умолчанию, авто-режим', win(`${side({ settings: 'Аккаунты и модели' })}${ACCOUNTS}`), '10')}
${frame('g11', null, 'Настройки → «Доступ»: домен, второй вход, устройства-ключи с правами, командный хаб', win(`${side({ settings: 'Доступ' })}${ACCESS}`), '11')}
${frame('g12', null, 'Настройки → «Архив и хранение»: политика переключателями и место на диске', win(`${side({ settings: 'Архив и хранение' })}${ARCHIVE}`), '12')}
${frame('g13', null, 'Настройки → «Статус»: плитки, правило памяти и таблица сессий — единственное место, где видна теплота', win(`${side({ settings: 'Статус' })}${STATUS}`), '13')}
<section class="g-sec">Телефон · PWA 390×844</section>
<div class="phones" style="display:flex;flex-wrap:wrap;gap:30px 34px;justify-content:center;max-width:1240px;margin:22px auto 0;padding:0 20px">
${ph('gm1', 'Сессии: проекты папками, среда и время у строки, фильтр сред чипами; внизу — стеклянные вкладки', GM1)}
${ph('gm2', 'Лента: твоя реплика — пузырь цвета кнопки, шаги — стеклянная карточка, разрешение — с большими кнопками; композер-стекло', GM2)}
${ph('gm3', '«Ещё»: карточка сред и разделы — задачи, база знаний, поиск, уведомления, настройки', GM3)}
</div>`;
