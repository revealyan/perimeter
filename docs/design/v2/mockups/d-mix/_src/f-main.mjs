// Кадры главного окна: обе панели (список-рейка), чтение (обе свёрнуты, полный список), «Приложение», «Инструменты».
import { ic, kbd, act, sideFull, rail, head, feed, plan, comp, status, appPanel, toolsPanel, frame, flyout } from './lib.mjs';

const both = (theme, id, num, cap) => frame(id, theme, cap, `<div class="win both">
  ${act('sessions')}${rail()}
  <section class="center sm">${head({ crumb: false, full: false, app: true, tools: true })}${feed({ short: true })}${plan(true)}${comp({ sm: true, q: false, short: true })}</section>
  ${appPanel('compact')}${toolsPanel('files')}${status()}
</div>`, num);

export const mainFrames = () => `
<section class="g-sec">Главное окно</section>
${both('light', 'd1', '1', 'Сессия в работе, обе правые панели открыты. Список сжат в рейку проектов — лента держит 664 px (правило: не уже 640). «Приложение» — компактные карточки, «Инструменты» — Файлы с рендером markdown. Светлая тема')}
${both('dark', 'd1d', '1', 'То же окно, тёмная тема')}
${frame('d1b', null, 'Рейка: клик по значку проекта раскрывает его сессии списком поверх ленты — панели не сворачиваются, лента остаётся на месте. Выбор — клик или <kbd>⏎</kbd>, <kbd>Esc</kbd> закрывает', `<div class="win both">
  ${act('sessions')}${rail()}${flyout('perimeter')}
  <section class="center sm">${head({ crumb: false, full: false, app: true, tools: true })}${feed({ short: true })}${plan(true)}${comp({ sm: true, q: false, short: true })}</section>
  ${appPanel('compact')}${toolsPanel('files')}${status()}
</div>`, '1b')}
${frame('d2', null, 'Для чтения: обе панели свёрнуты в полоски иконок (<kbd>Ctrl \\</kbd>), полный список сессий — 13 строк, группы по проекту и среде, «Ждут тебя» с командой прямо в строке. Лента — документ на 720 px', `<div class="win read">
  ${act('sessions')}${sideFull()}
  <section class="center">${head({ crumb: true, full: true })}${feed()}${plan(false)}${comp()}</section>
  ${appPanel('strip')}${toolsPanel('strip')}${status()}
</div>`, '2')}
${frame('d3', null, '«Приложение» раскрыто одной панелью (400 px) — список остаётся полным. Карточка: тип и порт, адреса шлюза и сервера, журнал, действия; «Поделиться» — ссылка со сроком на один порт, без входа в пульт. «Инструменты» свёрнуты', `<div class="win appw">
  ${act('sessions')}${sideFull()}
  <section class="center sm">${head({ crumb: false, full: false, app: true })}${feed({ tools: true })}${plan(true)}${comp({ sm: true, short: true })}</section>
  ${appPanel('wide', { pop: true })}${toolsPanel('strip')}${status()}
</div>`, '3')}
${frame('d3b', null, '«Инструменты» раскрыты широко (580 px) — Изменения по хункам сверху, Браузер — картинка серверного браузера снизу; список снова в рейке, лента держит 708 px. «Приложение» свёрнуто в полоску с счётчиком', `<div class="win tools">
  ${act('sessions')}${rail()}
  <section class="center sm">${head({ crumb: true, full: false, tools: true })}${feed({ tools: true })}${plan(true)}${comp({ sm: true, short: true })}</section>
  ${appPanel('strip')}${toolsPanel('changes')}${status()}
</div>`, '3b')}
`;
