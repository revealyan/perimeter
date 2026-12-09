// Сборка D2 «Парящая колонка»: d2.css = части смеси D (без изменений) + parts/80-float.css; index.html из модулей.
// Запуск: node build.mjs   (выход — на уровень выше). В макете JS — только тема и ?only=.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainFrames } from './f-main.mjs';
import { cardFrames } from './f-cards.mjs';
import { envFrames } from './f-env.mjs';
import { setFrames } from './f-set.mjs';
import { phoneFrames } from './f-phone.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, '..');
const MIX = resolve(HERE, '../../d-mix/_src/parts');
const parts = ['10-tokens.css', '15-icons.css', '20-frame.css', '30-feed.css', '40-panels.css', '50-tasks-search.css', '60-settings.css', '70-phone.css'];
const css = [...parts.map((p) => readFileSync(resolve(MIX, p), 'utf8')), readFileSync(resolve(HERE, 'parts/80-float.css'), 'utf8')].join('\n');

const IDS = ['e1', 'e1d', 'e2', 'e3', 'e4', 'e5', 'e9', 'e10', 'e5b', 'e6', 'e6b', 'e7', 'e8', 'em1', 'em2'];
const html = `<!doctype html>
<html lang="ru" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Perimeter v2 · D2 «Парящая колонка» · макеты</title>
<link rel="stylesheet" href="d2.css">
<script>
(function(){var d=document.documentElement,q=new URLSearchParams(location.search),s=null;try{s=localStorage.getItem('d2-theme')}catch(e){}
d.dataset.theme=q.get('theme')||s||'light';if(q.get('zoom')==='1')d.dataset.view='raw';
addEventListener('DOMContentLoaded',function(){var b=document.querySelectorAll('[data-th]'),set=function(t){d.dataset.theme=t;try{localStorage.setItem('d2-theme',t)}catch(e){}b.forEach(function(x){x.setAttribute('aria-pressed',x.dataset.th===t?'true':'false')})};
b.forEach(function(x){x.onclick=function(){set(x.dataset.th)}});set(d.dataset.theme);
var only=q.get('only');if(only)document.querySelectorAll('figure.board').forEach(function(f){f.style.display=f.dataset.id===only?'':'none'});
});
})();
</script>
</head>
<body>
<header class="g-head">
  <h1>Perimeter v2 <span>· D2 «Парящая колонка» — по обратной связи на смесь D</span></h1>
  <span class="sp"></span>
  <span class="dim sm">Тема страницы:</span>
  <div class="g-toggle" role="group" aria-label="Тема">
    <button type="button" data-th="light">Светлая</button>
    <button type="button" data-th="dark">Тёмная</button>
  </div>
</header>
<section class="g-intro">
  <p><b>Смесь D с двумя заменами.</b> Владелец (09.12): правая сторона хочется «парящей» колонкой карточек, которые можно
  добавлять, переставлять и закрывать, — «а не жёстко прибито гвоздями»; кадр с двумя панелями и поповером проектов — «тяжело»;
  по умолчанию две среды, «здесь» и VPS, и невидимый синк проектов между ними. Настройки и телефон из смеси D остались как были
  (<a href="../d-mix/index.html">галерея смеси D</a>); токены, лента, композер и телефон здесь — те же, без изменений.</p>
  <ul>
    <li><b>Одна колонка карточек вместо двух панелей.</b> «Изменения», «Терминал», «Приложение», «Браузер», «Файлы», «Контекст» — каждый вид сам по себе: убрать, переставить, свернуть, вынести в плавающее окно. Список сессий больше не сжимается в рейку.</li>
    <li><b>Карточке тесно — разворачивается.</b> «Развернуть» — карточка плывёт почти на весь центр, хунки читаются целиком; «Свернуть» или Esc — обратно в колонку.</li>
    <li><b>Лента не уже 640 px.</b> На 1440 при полном списке и колонке ей остаётся 740; на 1280 список и колонка сужаются на шаг.</li>
    <li><b>Проект один на все среды.</b> Среда — свойство сессии: у строки тихая метка «VPS» или «здесь», фильтр «Везде · Здесь · VPS». Проект опознаётся по git remote и появляется везде сам.</li>
    <li><b>Синк невидим, пока в порядке.</b> Видны только исключения: снапшоты не уходят, у среды нет доступа к репозиторию. Подробности — страницей в настройках.</li>
    <li><b>Переезд — одно действие.</b> Среда сессии в шапке → «Продолжить здесь»: файлы едут снапшотом, разговор — сжатым.</li>
  </ul>
</section>
${mainFrames()}
${cardFrames()}
${envFrames()}
${setFrames()}
${phoneFrames()}
<section class="g-note">
  <p><b>Как смотреть.</b> Тема переключается вверху страницы и действует на все кадры, кроме пары «светлая / тёмная» (1 и 1d).
  Любой кадр по одному в истинном размере: <code>index.html?only=e1&amp;theme=dark&amp;zoom=1</code> (id — <code>${IDS.join('</code>, <code>')}</code>).
  Почему так — в <code>README.md</code> рядом и в <code>../../research/environments-sync.md</code>.</p>
</section>
</body>
</html>
`;
writeFileSync(resolve(OUT, 'd2.css'), css);
writeFileSync(resolve(OUT, 'index.html'), html);
console.log('ok', OUT, 'd2.css', css.length, 'index.html', html.length);
