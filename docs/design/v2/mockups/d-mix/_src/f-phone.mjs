// Телефон (PWA 390×844): язык C — вкладки внизу, шторки, палитра, карточка разрешения, «Ещё»; раскраска токенами A.
import { ic, frame } from './lib.mjs';

const SIG = '<svg viewBox="0 0 18 12" width="18" height="12"><rect x="0" y="7" width="3" height="5" rx="1"/><rect x="5" y="5" width="3" height="7" rx="1"/><rect x="10" y="2.5" width="3" height="9.5" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>';
const WIFI = '<svg viewBox="0 0 16 12" width="16" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M1.5 4.4a9.5 9.5 0 0 1 13 0M4.5 7.6a5.5 5.5 0 0 1 7 0"/><circle cx="8" cy="10.6" r="1.2" fill="currentColor" stroke="none"/></svg>';
const BAT = '<svg viewBox="0 0 25 12" width="25" height="12"><rect x=".5" y=".5" width="21" height="11" rx="3.5" fill="none" stroke="currentColor" opacity=".45"/><rect x="2" y="2" width="15" height="8" rx="2"/><rect x="22.5" y="4" width="2" height="4" rx="1" opacity=".45"/></svg>';
const pstat = () => `<div class="pstat"><span>9:41</span><div class="r">${SIG}${WIFI}${BAT}</div></div>`;
const tabs = (on) => `<div class="ptabs">
  <a class="ptab${on === 's' ? ' on' : ''}">${ic('sessions')}Сессии</a>
  <a class="ptab${on === 'f' ? ' on' : ''}">${ic('act')}Лента</a>
  <a class="ptab${on === 'a' ? ' on' : ''}">${ic('app')}Приложение<span class="b">1</span></a>
  <a class="ptab${on === 'm' ? ' on' : ''}">${ic('more')}Ещё</a>
</div>`;
const phone = (inner) => `<div class="phone"><div class="island"></div>${pstat()}${inner}</div>`;
const stm = (cls, icon, t) => `<span class="st ${cls}">${icon}${t}</span>`;
const youband = (full) => `<div class="youband">
  <div class="h">${ic('bell')}Ждут тебя · 1<span class="r">2 мин</span></div>
  <div class="ycard"><b>Деплой на VPS<span class="tag">Claude</span><span class="ask">Разрешить команду?</span></b><div class="cmd">rm -rf apps/desktop/dist-renderer &amp;&amp; npm run build…</div>${full ? '<div class="btns"><span class="pbtn">Разрешить</span><span class="pbtn sec">Открыть</span></div>' : ''}</div>
</div>`;
const psrow = (t, s, r, on = false) => `<a class="psrow${on ? ' on' : ''}"><div class="t">${t}</div>${s ? `<div class="s">${s}</div>` : ''}<div class="r">${r}</div></a>`;
const RUN = stm('run', '<i class="dot run"></i>', 'работает');
const LOAD = stm('', ic('refresh', 's'), 'подгружается');

const listBody = `
  <div class="phead h1"><div><h1>Сессии</h1><div class="psub"><span class="st ok"><i class="dot ok"></i>velohost на связи</span><span>· 13 сессий</span></div></div><span class="pillbtn">${ic('server')}VPS${ic('d')}</span></div>
  <div class="pbody">
    <div class="psearch">${ic('search')}Сессии, задачи, база знаний…</div>
    ${youband(true)}
    <div class="pslist">
    <div class="pgrp"><div class="gh">perimeter<span class="tag">VPS</span><span class="n">6</span></div>
      ${psrow('редизайн клиента', 'Пересобираю клиента, дальше — форматирование', `${RUN}<span>2 мин</span>`, true)}
      ${psrow('codex: чистка ленты', '«Где копится дельта?» — загружаюсь', `${LOAD}<span>вчера</span>`)}
      ${psrow('стенд ленты', '', `${RUN}<span>2 ч</span>`)}
    </div>
    <div class="pgrp"><div class="gh">perimeter<span class="tag">ПК</span><span class="n">3</span></div>
      ${psrow('документация v2', '', '<span>20 мин</span>')}
      ${psrow('макеты D', '', '<span>1 ч</span>')}
    </div>
    <div class="pgrp"><div class="gh">Делой<span class="tag">VPS</span><span class="n">3</span> · одна ждёт тебя</div>
      ${psrow('перенос на xxl', '', '<span>2 дня</span>')}
    </div>
    </div>
  </div>`;

const M1 = phone(`${listBody}${tabs('s')}`);

const M2 = phone(`
  <div class="phead"><span class="pillbtn ico">${ic('back')}</span><div class="tt"><b>редизайн клиента</b><div class="psub">perimeter · VPS · <span class="mono">sonnet</span></div></div><span class="pillbtn">${ic('spark')}Normal${ic('d')}</span></div>
  <div class="ctxm"><span>контекст</span><div class="bar"><i></i></div><span>38% · 77k / 200k</span></div>
  <div class="pbody">
    <div class="pfeed">
      <div class="me"><div class="b">Посмотри, как устроен клиент. Пересобери — для этого нужно удалить старую сборку.</div></div>
      <div class="stepsm"><div class="sh">${ic('fold')}12 шагов<span class="c">3 мин · 2 файла</span></div>
        <div class="stepm">${ic('check')}<span class="v">Субагент</span><span class="p">«сборка»</span><span class="r warn">ждёт разрешения</span></div></div>
      <div class="permit">
        <div class="ph1">${ic('warn')}Разрешить команду?<span class="tag">Bash</span><span class="r">ждёт только это</span></div>
        <div class="cmd"><b>$ </b>rm -rf apps/desktop/dist-renderer &amp;&amp; npm run build</div>
        <div class="why">Удалить старую сборку и собрать клиент заново.</div>
        <span class="pbtn">Разрешить</span><span class="pbtn sec">Отклонить</span>
        <div class="never"><i></i>Дальше не спрашивать для Bash</div>
      </div>
      <div class="ag" style="margin-bottom:2px">Пока «сборка» ждёт, поправлю форматирование<span class="cur"></span></div>
    </div>
    <div class="compose">
      <div class="planm"><span class="t">План 2/4</span><span class="pl done">${ic('check')}Причина</span><span class="pl done">${ic('check')}Правка</span><span class="pl now"><i class="dot"></i>Сборка</span><span class="pl">Стенд</span></div>
      <div class="queuem">${ic('clock')}<span>В очереди: после сборки прогони тесты</span>${ic('x')}</div>
      <div class="cbox"><span class="plus">${ic('plus')}</span><div class="ph-in">Ответить или дать новую задачу…</div><span class="send">${ic('up')}</span></div>
    </div>
  </div>${tabs('f')}`);

const appc = (r1, meta, addr, log, acts) => `<div class="appc"><div class="r1">${r1}</div><div class="meta">${meta}</div>${addr ? `<div class="addr">${ic('link')}${addr}</div>` : ''}${log ? `<div class="log">${log}</div>` : ''}<div class="acts">${acts}</div></div>`;
const port = (p) => `<span class="port">${p}</span>`;
const M3 = phone(`
  <div class="phead h1"><div><h1>Приложение</h1><div class="psub">perimeter · VPS · <span class="mono">3 запущено</span></div></div><span class="pillbtn">${ic('plus')}Запустить</span></div>
  <div class="pbody">
    <div class="chips"><span class="pill on">Все · 3</span><span class="pill">UI · 1</span><span class="pill">API · 1</span><span class="pill">База · 1</span></div>
    <div class="plist">
      ${appc(`<b>vite</b><span class="tag acc">UI</span>${port(':5173')}${stm('run', '<i class="dot run"></i>', 'работает')}`, '<span>2 ч 14 мин</span><span>·</span><span>сессия «редизайн клиента»</span>', 'perimeter.pp.yan.dev/a/5173', 'VITE v7.1.2  <em>ready in 412 ms</em><br>➜&nbsp; Local: &nbsp;<b>http://localhost:5173/</b><br>[vite] hmr update /src/components/RightRail.tsx', '<span class="pbtn">Открыть</span><span class="pbtn sec">Журнал</span><span class="pbtn sec sm">⋯</span>')}
      ${appc(`<b>api</b><span class="tag acc">API</span>${port(':3000')}${stm('warn', ic('half', 's'), 'поднимается')}`, '<span>1 мин 12 с</span><span>·</span><span>проба молчит 8 с</span>', 'perimeter.pp.yan.dev/a/3000', '<em>&gt;</em> @perimeter/api dev<br>load env… ok<br>listening on <b>:3000</b> <em>сейчас</em>', '<span class="pbtn off">Открыть</span><span class="pbtn sec">Журнал</span>')}
      ${appc(`<b>postgres</b><span class="tag acc">База</span>${port(':5432')}${stm('run', '<i class="dot run"></i>', 'работает')}`, '<span>6 дней</span><span>·</span><span>docker · база perimeter</span>', '127.0.0.1:5432 · наружу не отдаётся', '', '<span class="pbtn sec">Журнал</span><span class="pbtn sec">Рестарт</span>')}
    </div>
  </div>
  <div class="scrim"></div>
  <div class="sheet">
    <div class="grab"></div>
    <div class="sh"><b>vite</b><span class="mono" style="color:var(--accent)">:5173</span>${stm('run', '<i class="dot run"></i>', 'работает')}<span class="x">${ic('x')}</span></div>
    <div class="sb">
      <div class="shaddr">${ic('link')}perimeter.pp.yan.dev/a/5173<span class="pbtn sec">Копировать</span></div>
      <div class="shlink">${ic('link')}<code>…/s/k3f9q2</code><span>до 14:06 завтра</span><span class="r"><span class="tag">QR</span><span class="tag">Выключить</span></span></div>
      <a class="mrow">${ic('ext')}Открыть здесь<span class="r">в браузере</span></a>
      <a class="mrow">${ic('globe')}Открыть на сервере<span class="r">браузер агента</span></a>
      <div class="msep"></div>
      <a class="mrow">${ic('restart')}Рестарт<span class="sm">в терминале сессии</span></a>
      <a class="mrow danger">${ic('stop')}Остановить<span class="sm">с подтверждением</span></a>
    </div>
  </div>${tabs('a')}`);

const MINI = `<div class="bpage">
  <div class="mtop"><b>Perimeter</b><span>Настройки › Статус</span><span style="margin-left:auto">perimeter / VPS velohost</span></div>
  <div class="mside"><div class="bt">Новая сессия</div>
    <div class="sr on">редизайн клиента<span class="st run">работает</span></div>
    <div class="sr">карточки приложений<span class="st run">работает</span></div>
    <div class="sr">Деплой на VPS<span class="st warn">${ic('bell', 's')}ждёт</span></div>
    <div class="sr">codex: чистка ленты<span class="st idle">${ic('refresh', 's')}загружаюсь</span></div>
    <div class="grp">конвейер</div><div class="sr">черновик идеи</div><div class="grp">Делой · VPS</div><div class="sr">перенос на xxl</div>
  </div>
  <div class="mmain">
    <div class="mh">Статус<span class="st ok"><i class="dot ok"></i>хаб и хост движков на связи</span><span class="dim">обновлено 2 с назад</span></div>
    <div class="mrow2">
      <div class="mtile"><div class="l">Живые процессы</div><div class="v">5 <span style="font-size:13px;color:var(--dim);font-weight:400">из 13</span></div></div>
      <div class="mtile"><div class="l">Память живых</div><div class="v">6,7 <span style="font-size:13px;color:var(--dim);font-weight:400">ГБ</span></div></div>
      <div class="mtile"><div class="l">Подгрузки за час</div><div class="v">3 <span style="font-size:13px;color:var(--dim);font-weight:400">в среднем 2,1 с</span></div></div>
    </div>
    <div class="mchart"><div class="t">Память живых процессов по средам · за 12 ч · ГБ</div>
      <svg viewBox="0 0 880 250" preserveAspectRatio="none"><g class="mgrid"><path d="M0 40H880M0 100H880M0 160H880M0 220H880"/></g><polyline points="0,190 80,170 160,180 240,130 320,140 400,110 480,120 560,90 640,100 720,70 800,80 880,60" fill="none" class="ml1"/><polyline points="0,215 80,216 160,218 240,210 320,205 400,200 480,204 560,198 640,200 720,194 800,196 880,192" fill="none" class="ml2"/></svg>
    </div>
  </div>
  <div class="msbar"><span class="m"><i></i>38% · 77k/200k</span><span>5ч 42% · нед 81%</span><span>0,42 $</span><span style="margin-left:auto">v2.0.3</span></div>
</div>`;
const M4 = phone(`
  <div class="phead"><span class="pillbtn ico">${ic('back')}</span><div class="tt"><b>Серверный браузер</b><div class="psub">сессия «редизайн клиента»</div></div><span class="pillbtn ico">${ic('refresh')}</span></div>
  <div class="pbody">
    <div class="br-top"><span class="br-tab">${ic('globe')}localhost:5173${ic('x')}</span><span class="pillbtn ico" style="height:30px">${ic('plus')}</span><span class="mono" style="margin-left:auto;font-size:12px;color:var(--dim)">1280 × 800</span></div>
    <div class="br-live">${stm('run', '<i class="dot run"></i>', 'снимок обновляется')}<span>2 с назад</span></div>
    <div class="pic">${MINI}<div class="pcap"><i></i>localhost:5173/status · снимок 12:03:08</div></div>
    <div class="hist"><div class="lbl">Снимки вкладки</div>
      <div class="film" style="padding:0"><div class="thumb"><i></i><div><b></b><b></b><b></b><b></b></div></div><div class="thumb"><i></i><div><b></b><b></b><b></b><b></b></div></div><div class="thumb on"><i></i><div><b></b><b></b><b></b><b></b></div></div></div>
    </div>
    <div class="hist"><div class="lbl">История вкладки</div>
      <div class="r"><span class="mono">12:02</span>агент открыл <b>localhost:5173/status</b></div>
      <div class="r"><span class="mono">12:03</span>нажал «Обновить» и сделал снимок</div>
    </div>
    <div class="br-acts"><span class="pbtn">${ic('ext')}Открыть на моём устройстве</span><span class="pbtn sec">${ic('img')}Поделиться картинкой</span></div>
    <div class="br-hint">Кадр идёт с VPS, ввод уходит назад. Ввод с телефона отключён, пока агент ведёт страницу.</div>
  </div>${tabs('a')}`);

const pr = (icon, b, m, s, on = false) => `<a class="pritem${on ? ' on' : ''}"><span class="icw">${ic(icon)}</span><b>${b}</b>${m ? `<span class="m">${m}</span>` : ''}${s ? `<span class="s">${s}</span>` : ''}</a>`;
const rh = (t, n) => `<div class="rh">${t}<span class="n">${n}</span></div>`;
const mk = (t) => `<mark>${t}</mark>`;
const M5 = phone(`
  <div class="phead h1"><div><h1>Сессии</h1><div class="psub"><span class="st ok"><i class="dot ok"></i>velohost на связи</span><span>· 13 сессий</span></div></div><span class="pillbtn">${ic('server')}VPS${ic('d')}</span></div>
  <div class="pbody">
    <div class="psearch focus">${ic('search')}настройка стенда</div>
    ${youband(false)}
  </div>
  <div class="scrim"></div>
  <div class="sheet" style="height:664px">
    <div class="grab"></div>
    <div style="padding:2px 16px 10px"><div class="pal-q">${ic('search')}<span>настройка стенда</span><span style="width:2px;height:26px;background:var(--accent);margin-left:-8px"></span><span class="x">${ic('x')}</span></div></div>
    <div class="chips" style="padding:0 16px 6px"><span class="pill on">Всё · 9</span><span class="pill">Команды · 2</span><span class="pill">Сессии · 2</span><span class="pill">Задачи · 1</span><span class="pill">База · 3</span><span class="pill">Среды · 1</span></div>
    <div class="pal-res">
      ${rh('Команды', 2)}${pr('plus', 'Новая сессия в perimeter')}${pr('set', 'Открыть: Настройки → Статус')}
      ${rh('Сессии', 2)}${pr('sessions', 'редизайн клиента', '2 мин', `…Поднял ${mk('стенд')} на :5173 и :8899, снимки кладу во временную папку…`)}${pr('sessions', 'протокол v2', 'вчера', `…«длинная лента» на 10 000 элементов; ${mk('настройка')} ${mk('стенда')} — в ui-shot.ts…`)}
      ${rh('Задачи', 1)}${pr('tasks', 'Настроить автосинк слоя проекта', 'к выполнению', `…слой проекта — файлы в git, синк без кнопок; ${mk('настройка')} — в Настройки → Слой…`)}
      ${rh('База знаний', 3)}${pr('kb', 'Стенд', 'docs/kb/stand.md', `## Съёмки экрана — <span class="mono">npx tsx packages/supervisor/scripts/ui-shot.ts</span>…`, true)}${pr('kb', 'AGENTS.md', 'правила', `…${mk('Стенд')} — визуальная проверка любого изменения UI. Никогда не подключается к прод…`)}
      ${rh('Среды', 1)}${pr('server', 'VPS · velohost', 'supervisor 2.0.3', `…инструменты: node 24, chromium для снимков; ${mk('стенд')}-демо на :8899…`)}
    </div>
    <div class="pal-f">${ic('shield')}Секреты в сниппетах закрыты<span class="r">VPS + ПК · 84 мс</span></div>
  </div>${tabs('s')}`);

const M6 = phone(`
  <div class="phead h1"><div><h1>Сессии</h1><div class="psub"><span class="st ok"><i class="dot ok"></i>velohost на связи</span><span>· 13 сессий</span></div></div><span class="pillbtn">${ic('server')}VPS${ic('d')}</span></div>
  <div class="pbody"><div class="psearch">${ic('search')}Сессии, задачи, база знаний…</div>${youband(false)}</div>
  <div class="scrim"></div>
  <div class="sheet">
    <div class="grab"></div>
    <div class="sh"><b>Ещё</b><span class="x">${ic('x')}</span></div>
    <div class="me-card"><div class="av">Я</div><div><b>Ян</b><span><span class="st ok"><i class="dot ok"></i>velohost · VPS на связи</span></span></div><span class="pillbtn">${ic('restart')}ПК</span></div>
    <div class="more-grid" style="margin-top:6px">
      <a class="more-it"><span class="icw">${ic('tasks')}</span><span>Задачи<span class="sm">2 ждут тебя</span></span></a>
      <a class="more-it"><span class="icw">${ic('kb')}</span><span>База знаний<span class="sm">1 черновик ждёт</span></span></a>
      <a class="more-it"><span class="icw">${ic('search')}</span><span>Поиск<span class="sm">по всем средам</span></span></a>
      <a class="more-it"><span class="icw">${ic('bell')}</span><span>Уведомления<span class="sm">1 новое</span></span></a>
      <a class="more-it"><span class="icw">${ic('set')}</span><span>Настройки<span class="sm">архив и доступ</span></span></a>
      <a class="more-it"><span class="icw">${ic('box')}</span><span>Архив<span class="sm">48 сессий</span></span></a>
    </div>
    <div class="sb" style="padding-top:12px"><div class="msep" style="margin:0 0 4px"></div><a class="mrow" style="height:40px;font-size:14px;color:var(--fg2)">${ic('qr')}Спарить устройство по QR</a></div>
  </div>${tabs('m')}`);

const ph = (id, theme, num, cap, html) => frame(id, theme, cap, html, num, '390 × 844');

export const phoneFrames = () => `
<div class="phones">
${ph('m1', null, 'М1', 'Сессии: поиск по всему сверху, «Ждут тебя» — единственная тёплая полоса, действовать можно прямо из списка. Группы по проекту и среде; у сессий только время и дело, без теплоты', M1)}
${ph('m1d', 'dark', 'М1', 'То же в тёмной теме', M1)}
${ph('m2', null, 'М2', 'Лента: твоя реплика — пузырь, агент — открытый текст, машина — моно. Шаги — одна карточка, карточка разрешения — с двумя большими кнопками; план и очередь над полем ввода', M2)}
${ph('m3', null, 'М3', 'Приложения: карточки во всю ширину — состояние значком и словом, адрес через шлюз, хвост журнала. Действия — нижней шторкой; ссылка со сроком и QR — в ней же', M3)}
${ph('m4', null, 'М4', 'Картинка серверного браузера: кадр идёт с VPS, открывается у себя или делится снимком; ниже — снимки вкладки и история того, что агент сделал', M4)}
${ph('m5', null, 'М5', 'Палитра: одно поле из любой вкладки ищет команды, сессии, задачи, базу знаний и среды — со сниппетами и подсветкой; секреты закрыты', M5)}
${ph('m6', null, 'М6', '«Ещё»: задачи, база знаний, поиск, уведомления, настройки и архив; сверху — кто и на какой среде, переключение среды здесь же', M6)}
</div>`;
