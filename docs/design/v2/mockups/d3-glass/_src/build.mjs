// Сборка G «Стекло»: glass.css = иконки смеси D + дополнительные + parts/glass.css; index.html — галерея. Выход на уровень выше.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frames, paletteFrames } from './frames.mjs';
import { pageFrames } from './f-pages.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, '..');
const MIX = resolve(HERE, '../../d-mix/_src/parts/15-icons.css');
const css = [readFileSync(MIX, 'utf8'), readFileSync(resolve(HERE, 'parts/95-icons-extra.css'), 'utf8'), readFileSync(resolve(HERE, 'parts/glass.css'), 'utf8'), readFileSync(resolve(HERE, 'parts/glass-pages.css'), 'utf8')].join('\n');
const IDS = ['g1', 'g1l', 'g2', 'g3', 'g4', 'g4b', 'g5', 'g6', 'g7', 'g7b', 'g8', 'g9', 'g10', 'g11', 'g12', 'g13', 'gm1', 'gm2', 'gm3', 't0', 't-beta', 't-mint', 't-violet', 't-sunset', 't-rose', 't-lime', 't-graphite', 't-betal', 't-mintl', 't-sunsetl'];
const html = `<!doctype html>
<html lang="ru" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Perimeter v2 · направление G — «Стекло» · макеты</title>
<link rel="stylesheet" href="glass.css">
<script>
(function(){var d=document.documentElement,q=new URLSearchParams(location.search),s=null;try{s=localStorage.getItem('g-theme')}catch(e){}
d.dataset.theme=q.get('theme')||s||'dark';if(q.get('zoom')==='1')d.dataset.view='raw';
addEventListener('DOMContentLoaded',function(){var b=document.querySelectorAll('[data-th]'),set=function(t){d.dataset.theme=t;try{localStorage.setItem('g-theme',t)}catch(e){}b.forEach(function(x){x.setAttribute('aria-pressed',x.dataset.th===t?'true':'false')})};
b.forEach(function(x){x.onclick=function(){set(x.dataset.th)}});set(d.dataset.theme);
var only=q.get('only');if(only)document.querySelectorAll('figure.board').forEach(function(f){f.style.display=f.dataset.id===only?'':'none'});
});
})();
</script>
</head>
<body>
<header class="g-head">
  <h1>Perimeter v2 <span>· направление G — «Стекло»</span></h1>
  <span class="sp"></span>
  <span class="dim">Тема страницы:</span>
  <div class="g-toggle" role="group" aria-label="Тема">
    <button type="button" data-th="dark">Тёмная</button>
    <button type="button" data-th="light">Светлая</button>
  </div>
</header>
<section class="g-intro">
  <p><b>Стиль — по скринам glasscode, структура — из D2.</b> Тёмное стекло над абстрактными формами, крупные радиусы, воздух, системный шрифт
  крупнее, один синий, управление без подсказок с клавиатуры. Внутри — то же, что в D2: колонка независимых карточек справа, проект один
  на все среды, среда — свойство сессии, синк невидим, пока в порядке, переезд одним действием.</p>
  <ul>
    <li><b>Окно как mac-приложение:</b> светофоры, сайдбар-навигация («Новая сессия · Задачи · База знаний · Поиск»), внизу пилюля «Настройки».</li>
    <li><b>Сессии — как потоки в референсе:</b> проект папкой, под ним строки с состоянием, средой и временем; фильтр сред — Chips с точками.</li>
    <li><b>Композер — стекло:</b> плюс, модель, усилие, доступ; справа среда (как ветка), кольцо контекста, круглая отправка.</li>
    <li><b>Карточки — стекло:</b> шапка с крестиком, тело; колонка настраивается палитрой.</li>
    <li><b>Настройки — плитки и переключатели</b> как страница Usage в референсе.</li>
    <li><b>Восемь палитр</b> — в том числе цвета текущей версии («Как сейчас»); кадры главного окна в каждой.</li>
  </ul>
</section>
${frames()}
${paletteFrames()}
${pageFrames()}
<section class="g-note">
  <p><b>Как смотреть.</b> Тема переключается вверху; пара «светлая / тёмная» — своего цвета. Кадр по одному в истинном размере:
  <code>index.html?only=g1&amp;theme=dark&amp;zoom=1</code> (id — <code>${IDS.join('</code>, <code>')}</code>).</p>
</section>
</body>
</html>
`;
writeFileSync(resolve(OUT, 'glass.css'), css);
writeFileSync(resolve(OUT, 'index.html'), html);
console.log('ok', OUT, 'glass.css', css.length, 'index.html', html.length);
