// Доска задач с диалогом «Отправить агенту» (структура B) и сквозной поиск (структура B) — в оформлении A.
import { ic, kbd, act, status, frame } from './lib.mjs';

const av = (t) => `<span class="av">${t}</span>`;
const sess = (n) => `<span class="lnk">сессия «${n}»${ic('arrow', 's')}</span>`;
const tc = (cls, id, title, meta, extra = '') => `<div class="tc ${cls}"><span class="id">${id}</span><div class="tct">${title}</div>${meta}${extra}</div>`;
const send = `<span class="lnk">отправить…</span>`;
const hi = `<span class="st warn">${ic('warn', 's')}высокий</span>`;

const board = (dialog) => `<section class="pgfull">
  <div class="pgh"><h1>Задачи<span> · perimeter</span></h1><div class="seg"><span class="on">Все 18</span><span>Мои 8</span><span>Пайплайны 2</span></div>
    <span class="r"><span class="inp sm sel">Исполнитель: все</span><span class="btn primary">${ic('plus')}Задача${kbd('Ctrl N')}</span><span class="note">${ic('git', 's')} синк 12 с назад · без расхождений</span></span></div>
  <div class="cols">
    <div class="colk" data-s="todo"><div class="ch"><span class="sw"></span>К выполнению<span class="cnt">5</span>${ic('plus', 's')}</div><div class="cl">
      ${tc('hi cur', 'pm-a1b2', 'Правая панель: две группы вместо семи вкладок', `<div class="tcm">${hi}<span class="sp"></span><span class="dim">2 дня</span>${send}</div>`)}
      ${tc('', 'pm-c3d4', 'Ресерч: проброс портов в вебе и на телефоне', `<div class="tcm"><span class="pipe">ресерч → постановка</span><span class="sp"></span><span class="dim">вчера</span></div>`)}
      ${tc('', 'pm-e5f6', 'Обновить decisions.md по решениям v2', `<div class="tcm"><span class="dim">низкий</span><span class="sp"></span><span class="dim">5 дней</span></div>`)}
      ${tc('', 'pm-g1h2', 'Спаривание по QR: код подтверждения в пульте', `<div class="tcm"><span class="dim">средний</span><span class="sp"></span><span class="dim">сегодня</span></div>`)}
      ${tc('', 'pm-i2j3', 'Telegram-уведомитель: только сигналы и «разрешить / запретить»', `<div class="tcm"><span class="tag">потом · P2</span><span class="sp"></span></div>`)}
      <div class="tc ghost">${ic('plus', 's')}Задача${kbd('Ctrl N')}</div>
    </div></div>
    <div class="colk" data-s="doing"><div class="ch"><span class="sw"></span>В работе<span class="cnt">3</span></div><div class="cl">
      ${tc('hi', 'pm-b7c8', 'Пересобрать клиент и починить цену в статусе', `<div class="tcm">${av('cl')}Claude · sonnet${sess('редизайн клиента')}<span class="sp"></span><span class="st run">${ic('act', 's')}3 мин</span></div><div class="tcm"><span class="pipe">сделать → ревью → поправить</span><span class="dim">шаг 1 из 3</span></div>`)}
      ${tc('', 'pm-d9e0', 'Сжать журналирование хаба: батчинг дельт 30–50 мс', `<div class="tcm">${av('cx')}Codex · gpt-5${sess('codex: чистка ленты')}<span class="sp"></span><span class="dim">2 ч</span></div>`)}
      ${tc('', 'pm-k3l4', 'Диф в ленте: подсветка слов внутри строки', `<div class="tcm">${av('cl')}Claude · haiku${sess('макеты D')}<span class="sp"></span><span class="dim">40 мин</span></div>`)}
      <div class="tc ghost">${ic('plus', 's')}Взять в работу</div>
    </div></div>
    <div class="colk" data-s="review"><div class="ch"><span class="sw"></span>На проверке<span class="cnt">3</span><span class="wait">ждут тебя</span></div><div class="cl">
      ${tc('', 'pm-f1a2', 'Заметки по usage в docs/notes.md', `<div class="tcm">${av('cl')}Claude · sonnet${sess('стенд ленты')}<span class="sp"></span><span class="dim">20 мин</span></div><div class="tcm"><span class="btn sm primary">Принять${kbd('⏎')}</span><span class="btn sm">Вернуть с правками…</span></div>`)}
      ${tc('', 'pm-a3b4', 'Стенд: сценарий «длинная лента» на 10 000 элементов', `<div class="tcm">${av('cl')}Claude · opus${sess('стенд ленты')}<span class="sp"></span><span class="dim">1 ч</span></div><div class="verdict">Итог: 56 fps, ни одного long task — бюджет раздела 4 соблюдён.${'<span class="lnk" style="margin-left:6px">смотреть</span>'}</div><div class="tcm"><span class="btn sm primary">Принять${kbd('⏎')}</span><span class="btn sm">Вернуть с правками…</span></div>`)}
      ${tc('', 'pm-m4n5', 'Архив: удаление выбранного с подтверждением', `<div class="tcm">${av('cx')}Codex · gpt-5${sess('деплой-скрипт')}<span class="sp"></span><span class="dim">2 ч</span></div><div class="tcm"><span class="btn sm primary">Принять${kbd('⏎')}</span><span class="btn sm">Вернуть с правками…</span></div>`)}
      <div class="tc ghost">${ic('plus', 's')}Задача</div>
    </div></div>
    <div class="colk" data-s="done"><div class="ch"><span class="sw"></span>Готово<span class="cnt">7</span></div><div class="cl">
      ${tc('done', 'pm-0a1b', 'Строка статуса: не больше пяти пунктов', `<div class="tcm"><span class="st ok">${ic('check', 's')}принято</span><span class="sp"></span><span class="dim">yan · 2 дня</span></div>`)}
      ${tc('done', 'pm-2c3d', 'Шкала контекста в статусе', `<div class="tcm"><span class="st ok">${ic('check', 's')}принято</span><span class="sp"></span><span class="dim">yan · 3 дня</span></div>`)}
      ${tc('done', 'pm-4e5f', 'Убрать SyncDialog: проект привязывается к среде по remote', `<div class="tcm"><span class="st ok">${ic('check', 's')}принято</span><span class="sp"></span><span class="dim">yan · 4 дня</span></div>`)}
      ${tc('done', 'pm-6f7a', 'Индикаторы теплоты — со списков на страницу «Статус»', `<div class="tcm"><span class="st ok">${ic('check', 's')}принято</span><span class="sp"></span><span class="dim">yan · 6 дней</span></div>`)}
      <div class="tc mored"><span class="lnk">ещё 3 задачи${ic('d', 's')}</span></div>
    </div></div>
  </div>
  ${dialog ? '<div class="scrim"></div>' + dialog : ''}
</section>`;

const DIALOG = `<div class="dlg" style="left:calc(50% - 320px);top:74px">
  <div class="dlg-h">${ic('send')}Отправить агенту<span class="id">pm-a1b2</span><span class="sp"></span>${kbd('Esc')}${ic('x')}</div>
  <div class="dlg-b">
    <div class="frow"><label>Задача</label><div><b style="font-size:13.5px">Правая панель: две группы вместо семи вкладок</b><span class="dim sm"> · к выполнению · perimeter</span><div class="sub">Новая сессия получит имя задачи; итог вернётся в карточку</div></div></div>
    <div class="frow"><label>Кому</label><div class="ctl"><span class="inp sel">Claude</span><span class="inp sel">подписка</span><span class="inp sel">sonnet</span><span class="inp sel">усилие: среднее</span></div></div>
    <div class="frow"><label>Где</label><div>
      <div class="ctl"><span class="inp sel">perimeter</span><span class="path">/home/yan/projects/perimeter · VPS velohost</span></div>
      <div class="rads" style="margin-top:6px"><span class="rad on">Новая сессия — свежий контекст</span><span class="rad">В существующую<span class="inp sm sel">спокойные: 3</span></span></div>
      <div class="ctl" style="margin-top:6px"><span class="chk"><i></i>в своей копии<span class="dim"> — ветка <span class="mono xs">perimeter/w-a1b2</span> от main</span></span></div>
    </div></div>
    <div class="frow"><label>Вводная</label><div><div class="area">Правая панель: две группы «Приложение» и «Инструменты» вместо семи вкладок. «Задачи» — в activity bar, «Контекст» — шкалой в статусе.<span class="caret"></span></div></div></div>
    <div class="frow"><label>Пайплайн</label><div><span class="inp sel" style="min-width:236px">Сделать → Ревью → Поправить</span>
      <div class="pipe"><span class="ps"><b>1</b>Сделать<i class="ic ic-dot s run"></i></span>${ic('arrow')}<span class="ps human"><b>2</b>Ревью${ic('clock', 'warn s')}</span>${ic('arrow')}<span class="ps"><b>3</b>Поправить</span><span class="sub">после ревью — ждёт владельца</span></div>
    </div></div>
    <div class="preview"><b>Получит агент:</b> Задача: Правая панель: две группы… · Проект: perimeter (/home/yan/projects/perimeter) · Ветка: perimeter/w-a1b2
Что вернуть в конце — одним сообщением: что сделано (файлы, ветка) · как проверено (команды и результат) · что осталось непроверенным.</div>
  </div>
  <div class="dlg-f"><span class="note">Запуск — кнопкой человека. Каждый шаг — сессия, которую видно в окне.</span><span class="sp"></span><span class="btn">Отменить</span><span class="btn primary">Отправить${kbd('⏎')}</span></div>
</div>`;

const rr = (cls, icon, title, meta, sn, tm) => `<div class="rr ${cls}">${ic(icon)}<div><div class="rr-t">${title}${meta}</div><div class="rr-s">${sn}</div></div><span class="go">Открыть${kbd('⏎')}</span></div>`;
const rgh = (icon, name, n) => `<div class="rg-h">${ic(icon, 's')}${name}<b>${n}</b><span class="lnk">все</span></div>`;
const M = (t) => `<mark>${t}</mark>`;
const qp = `${M('проброс')} ${M('портов')}`;

const SEARCH = `<section class="pgfull">
  <div class="pgh"><h1>Поиск</h1><span class="sub">по всем средам, к которым есть доступ</span></div>
  <div class="srch">
    <div class="sres">
      <div class="sq">${ic('search')}<b>проброс портов</b><span class="caret"></span><span class="sp"></span><span class="dim">2 среды · 84 мс · секреты в сниппетах скрыты</span>${kbd('Esc')}</div>
      <div class="sf"><span class="inp sm sel">Среда: все</span><span class="inp sm sel">Проект: все</span><span class="inp sm sel">Тип: всё</span><span class="inp sm sel">Время: всё</span><span class="sp"></span><span class="dim sm">Найдено 10</span><span class="dim xs">↑↓ выбор · ⏎ открыть</span></div>
      <div class="rg">${rgh('sessions', 'Сессии', 4)}
        ${rr('sel', 'sessions', 'редизайн клиента', '<span class="tag">VPS</span><span class="dim">сегодня 14:02 · Claude</span>', `…для телефона без ssh нужен ${qp} через шлюз с токеном на своём домене, публичный ${M('порт')} — никогда…`, '')}
        ${rr('warm', 'sessions', 'Деплой на VPS', '<span class="tag">VPS</span><span class="dim">6 декабря · Claude</span>', `…вход в подписку шёл через серверный браузер: headless не пускал, ${M('проброса')} на сервере нет…`)}
        ${rr('', 'ext', 'nightly-refactor', '<span class="tag">Вне Perimeter</span><span class="tag">ПК</span><span class="dim">2 декабря · импорт, только читать</span>', `…джоба падает на шаге upload: ${M('порты')} 443 закрыты файрволом, <span class="mono">Bearer <span class="mask">▇▇▇▇▇▇▇▇</span></span>…`)}
        ${rr('', 'sessions', 'карточки приложений', '<span class="tag">VPS</span><span class="dim">сегодня 13:40 · Codex</span>', `…vite отдаёт сборку на :5173; ${M('проброс')} — только для своих устройств, для команды — шлюз…`)}
      </div>
      <div class="rg">${rgh('tasks', 'Задачи', 2)}
        ${rr('', 'tasks', 'Ресерч: проброс портов в вебе и на телефоне', '<span class="tag">к выполнению</span><span class="dim">perimeter</span>', `…основной путь — <span class="mono">ssh -L</span> на десктопе; вебу, PWA и телефону нужен шлюз в supervisor с токеном…`)}
        ${rr('', 'tasks', 'Шлюз по токену для приложений', '<span class="tag ok">готово</span><span class="dim">perimeter</span>', `…итог: адрес <span class="mono">perimeter.pp.yan.dev/a/5173</span>, срок ссылки — настройкой…`)}
      </div>
      <div class="rg">${rgh('kb', 'База знаний', 3)}
        ${rr('', 'file', 'Проброс портов и шлюз', '<span class="path">docs/kb · строка 14</span><span class="dim">perimeter</span>', `…${M('проброс')} — только для своих устройств; для команды — именованный шлюз по токену на своём домене…`)}
        ${rr('warm', 'file', 'Веб-пульт: транспорт', '<span class="path">черновик от агента · docs/kb</span>', `…без ssh останутся варианты D / E / G, и это решение транспорта, а не браузера…`)}
        ${rr('', 'file', 'Правила работы в репозитории', '<span class="path">AGENTS.md · строка 31</span><span class="dim">perimeter</span>', `…Стенд <b>никогда</b> не подключается к прод <span class="mono">8790</span>; ${M('порты')} стенда останавливать по PID…`)}
      </div>
      <div class="rg">${rgh('server', 'Среды', 1)}
        ${rr('', 'server', 'VPS velohost', '<span class="tag acc">основная</span><span class="dim">supervisor 2.0.3 · 9 сессий</span>', `<span class="mono">открыты 22, 80, 443 · perimeter 127.0.0.1:8790 · vite :5173 · postgres :5432</span>`)}
      </div>
    </div>
    <div class="filters">
      <h4>Среда</h4><div class="fgrp"><span class="on">${ic('check', 's')}Все<span class="n">10</span></span><span><i class="dot ok"></i>VPS velohost<span class="n">7</span></span><span><i class="dot ok"></i>Этот компьютер<span class="n">3</span></span><span><i class="dot"></i>xxl<span class="st idle">не в линии</span></span></div>
      <h4>Искать в</h4><div class="fgrp"><span class="on">${ic('check', 's')}Сессии и ленты<span class="n">4</span></span><span class="on">${ic('check', 's')}Задачи<span class="n">2</span></span><span class="on">${ic('check', 's')}База знаний<span class="n">3</span></span><span class="on">${ic('check', 's')}Среды<span class="n">1</span></span><span>${ic('dash', 's')}Файлы проекта<span class="n">—</span></span></div>
      <h4>Время</h4><div class="fgrp"><span class="on">${ic('check', 's')}Всё время</span><span>${ic('dash', 's')}Неделя</span><span>${ic('dash', 's')}С архивом<span class="n">вкл.</span></span></div>
      <div class="fnote">${ic('info')}<span>Индекс — свой у каждой среды; запрос уходит только тем, к которым есть доступ. Чужое личное не покидает машину.</span></div>
    </div>
  </div>
</section>`;

export const taskFrames = () => `
<section class="g-sec">Задачи и поиск</section>
${frame('d4', null, 'Доска задач проекта — раздел в activity bar. Колонки следуют за сессией; в карточке — исполнитель, ссылка на сессию и шаг пайплайна. «На проверке» — с итогом и кнопкой принятия', `<div class="win full">${act('tasks', 11)}${board(false)}${status()}</div>`, '4')}
${frame('d4b', null, 'Диалог «Отправить агенту» по <kbd>⏎</kbd> на выбранной карточке: кому, где, вводная, пайплайн. Внизу — ровно то, что получит агент. Доска остаётся за ним', `<div class="win full">${act('tasks', 11)}${board(DIALOG)}${status()}</div>`, '4b')}
${frame('d5', null, 'Сквозной поиск <kbd>Ctrl K</kbd> по всем средам: сессии и ленты (включая импорт), задачи, база знаний, среды — со сниппетами, подсветкой и маской секретов. Справа — где искать', `<div class="win full">${act('search')}${SEARCH}${status()}</div>`, '5')}
`;
