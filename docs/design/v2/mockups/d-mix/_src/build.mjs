// Сборка index.html направления D «Смесь» из модулей (в макете JS — только тема и ?only=).
import { writeFileSync } from 'node:fs';
import { mainFrames } from './f-main.mjs';
import { taskFrames } from './f-tasks.mjs';
import { settingsFrames } from './f-settings.mjs';
import { phoneFrames } from './f-phone.mjs';

const OUT = process.argv[2] ?? '/home/perimeter/projects/perimeter/.perimeter/wt/c83afdb9/docs/design/v2/mockups/d-mix/index.html';

const html = `<!doctype html>
<html lang="ru" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Perimeter v2 · направление D — «Смесь» · макеты</title>
<link rel="stylesheet" href="mix.css">
<script>
(function(){var d=document.documentElement,q=new URLSearchParams(location.search),s=null;try{s=localStorage.getItem('d-theme')}catch(e){}
d.dataset.theme=q.get('theme')||s||'light';if(q.get('zoom')==='1')d.dataset.view='raw';
addEventListener('DOMContentLoaded',function(){var b=document.querySelectorAll('[data-th]'),set=function(t){d.dataset.theme=t;try{localStorage.setItem('d-theme',t)}catch(e){}b.forEach(function(x){x.setAttribute('aria-pressed',x.dataset.th===t?'true':'false')})};
b.forEach(function(x){x.onclick=function(){set(x.dataset.th)}});set(d.dataset.theme);
var only=q.get('only');if(only)document.querySelectorAll('figure.board').forEach(function(f){f.style.display=f.dataset.id===only?'':'none'});
});
})();
</script>
</head>
<body>
<header class="g-head">
  <h1>Perimeter v2 <span>· направление D — «Смесь»</span></h1>
  <span class="sp"></span>
  <span class="dim sm">Тема страницы:</span>
  <div class="g-toggle" role="group" aria-label="Тема">
    <button type="button" data-th="light">Светлая</button>
    <button type="button" data-th="dark">Тёмная</button>
  </div>
</header>
<section class="g-intro">
  <p><b>Один продукт, собранный из трёх направлений.</b> Визуальный язык и лента — из A «Редактор»: тёплая бумага, светлая и тёмная темы,
  текст 15/1,6, hairline-линии, один чернильно-синий акцент, лента одной колонкой как документ, шаги — тихие строки, состояние — значком и словом,
  хоткей подписан у действия. Каркас окна — из B «Пульт»: две правые панели видны одновременно, каждая сворачивается в полоску, список сессий плотный.
  Мобильный язык — из C «Свой язык»: телефон спроектирован раньше десктопа — вкладки внизу, шторки, палитра, три голоса.</p>
  <ul>
    <li><b>Правая сторона не отжимает ленту.</b> Лента всегда не уже 640 px. Если при полном списке места не хватает — список сжимается в рейку проектов (56 px): обе панели открыты или «Инструменты» раскрыты широко.</li>
    <li><b>Две панели — две группы.</b> «Приложение» (карточки процессов, адреса, журнал, ссылка со сроком) и «Инструменты» (файлы, изменения, терминал, браузер); <kbd>Ctrl \\</kbd> сворачивает обе в полоски.</li>
    <li><b>Тишина.</b> Теплоты на основных экранах нет — только значок подгрузки. Подробно — Настройки → «Статус».</li>
    <li><b>Клавиатура — первый класс.</b> <kbd>Ctrl K</kbd> поиск, <kbd>Ctrl N</kbd> новая, <kbd>Ctrl O</kbd> детализация, <kbd>Alt 1…5</kbd> зоны, <kbd>Alt 6</kbd> / <kbd>Alt 7</kbd> панели, <kbd>Y</kbd> / <kbd>N</kbd> разрешение, <kbd>Esc</kbd> стоп.</li>
    <li><b>Доска задач и поиск</b> — по структуре B: колонки следуют за сессией, диалог «Отправить агенту» показывает, что получит агент; поиск — по всем средам с маской секретов.</li>
    <li><b>Телефон — равный клиент.</b> Вкладки Сессии · Лента · Приложение · Ещё; всё второстепенное — шторки; раскрашен теми же токенами, что и десктоп.</li>
  </ul>
</section>
${mainFrames()}
${taskFrames()}
${settingsFrames()}
<section class="g-sec">Телефон · PWA 390×844</section>
${phoneFrames()}
<section class="g-note">
  <p><b>Как смотреть.</b> Тема переключается вверху страницы и действует на все кадры, кроме пары «светлая / тёмная» в начале и телефона <code>m1d</code>.
  Любой кадр можно открыть по одному в истинном размере: <code>index.html?only=d1&amp;theme=dark&amp;zoom=1</code>
  (id кадра — <code>d1</code>, <code>d1d</code>, <code>d1b</code>, <code>d2</code>, <code>d3</code>, <code>d3b</code>, <code>d4</code>, <code>d4b</code>, <code>d5</code>, <code>d6</code>,
  <code>d7a</code>, <code>d7b</code>, <code>d8</code>, <code>m1</code>–<code>m6</code>, <code>m1d</code>).</p>
  <p>Принципы, токены, что откуда взято и осознанные компромиссы — в <code>README.md</code> рядом. Горячие клавиши на макетах подписаны как <kbd>Ctrl</kbd>; на macOS — <kbd>⌘</kbd>.</p>
</section>
</body>
</html>
`;
writeFileSync(OUT, html);
console.log('ok', OUT, html.length);
