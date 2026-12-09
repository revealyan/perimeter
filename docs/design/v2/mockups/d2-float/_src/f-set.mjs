// Настройки → «Среды и синхронизация» (e8) и телефон: список с фильтром сред и ноутбуком не в сети (em1).
import { ic, kbd, act, frame, page, status2 } from './lib.mjs';

const side2 = (on) => `<aside class="side"><div class="envpick">${ic('server', 's')}Все среды${ic('r')}</div>
<div class="snav">${[['set', 'Общие'], ['sun', 'Внешний вид'], ['key', 'Горячие клавиши'], ['bot', 'Аккаунты и модели'], ['env', 'Среды и синхронизация'], ['act', 'Статус'], ['box', 'Архив и хранение'], ['shield', 'Доступ'], ['git', 'Слой проекта']].map(([i, t]) => `<a${t === on ? ' class="on"' : ''}>${ic(i)}${t}</a>`).join('')}</div></aside>`;

const where = (path) => `<div class="where"><code>${path}</code></div>`;
const ENVS = page(`
  <div class="pg-h"><div><h1 class="pg">Среды и синхронизация</h1><p>Где идут сессии и что между ними ездит само</p></div></div>
  <div class="sec">
    <div class="sh"><h2 class="sec">Среды</h2><p>две — по умолчанию</p><div class="h-act"><span class="btn">${ic('plus', 's')}Добавить среду</span></div></div>
    <div class="envgrid">
      <div class="envc"><div class="eh">${ic('laptop')}Здесь · ноутбук<span class="st ok">${ic('dot', 's')}на связи</span></div>
        <div class="el">Perimeter 0.4.0 · macOS · вход по ключу этого устройства</div>
        <div class="el">4 сессии · 3 проекта · синк в порядке</div>
        <div class="ea"><span class="btn">${ic('r', 's')}Сессии здесь</span><span class="btn">${ic('set', 's')}Настройки среды</span></div></div>
      <div class="envc"><div class="eh">${ic('server')}VPS · velohost<span class="st ok">${ic('dot', 's')}на связи</span></div>
        <div class="el"><code>perimeter.pp.yan.dev</code> · Perimeter 0.4.0 · ставился установщиком</div>
        <div class="el warn">9 сессий · 3 проекта · «Делой»: нет доступа к репозиторию</div>
        <div class="ea"><span class="btn">${ic('r', 's')}Сессии на VPS</span><span class="btn">${ic('set', 's')}Настройки среды</span></div></div>
    </div>
  </div>
  <div class="sec">
    <div class="sh"><h2 class="sec">Проекты</h2><p>один проект — один remote; папка в каждой среде своя</p></div>
    <table class="t">
      <thead><tr><th>Проект</th><th>remote</th><th>Здесь</th><th>VPS</th><th class="n">Снапшот</th></tr></thead>
      <tbody>
        <tr><td><b>perimeter</b></td><td><code>revealyan/perimeter</code></td><td>${where('~/projects/perimeter')}</td><td>${where('/home/yan/projects/perimeter')}</td><td class="n"><span class="st ok">${ic('check', 's')}14:03 · ушёл</span></td></tr>
        <tr class="hi"><td><b>Делой</b></td><td><code>yan/deloy</code></td><td><span class="miss">папки нет — здесь не запускали</span></td><td>${where('/opt/deloy')}</td><td class="n"><span class="st warn">${ic('warn', 's')}нет доступа</span></td></tr>
        <tr><td><b>конвейер</b></td><td><span class="miss">без git</span></td><td>${where('~/конвейер')}</td><td><span class="miss">—</span></td><td class="n"><span class="miss">не синкается</span></td></tr>
      </tbody>
    </table>
    <p class="tbl-note">Папка находится сама по remote; не нашлась — спросим один раз. Ключ для VPS — на карточке исключения в списке сессий.</p>
  </div>
  <div class="sec">
    <div class="sh"><h2 class="sec">Что происходит при «Продолжить здесь»</h2></div>
    <div class="rules2" style="grid-template-columns:repeat(3,minmax(0,1fr))">
      <div class="rl yes">${ic('git')}<span><b>Снапшот уже уехал</b><small>в конце каждого хода supervisor фиксирует дерево сессии и отправляет в origin — секреты остаются на машине</small></span></div>
      <div class="rl yes">${ic('branch')}<span><b>Разворачивается в новой среде</b><small>своя ветка и worktree на ноутбуке; на VPS ничего не тронуто</small></span></div>
      <div class="rl yes">${ic('sessions')}<span><b>Новая сессия — с пересказа</b><small>разговор сжат в summary; полная история остаётся на старой среде и читается оттуда</small></span></div>
    </div>
  </div>
  <div class="sec">
    <div class="sh"><h2 class="sec">Что едет и что нет</h2></div>
    <div class="two" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:22px;align-items:start">
      <div class="rules2">
        <div class="rl yes">${ic('check')}<span><b>Задачи, база знаний, пайплайны</b><small>файлы в git, едут сами</small></span></div>
        <div class="rl yes">${ic('check')}<span><b>Файлы сессии</b><small>снапшот в конце хода — в origin</small></span></div>
        <div class="rl yes">${ic('check')}<span><b>Разговор</b><small>сжатый — при переезде</small></span></div>
        <div class="rl no">${ic('x')}<span><b>Секреты, ключи, <code>.env</code></b><small>никогда: у каждой среды свои</small></span></div>
        <div class="rl no">${ic('x')}<span><b>История ленты</b><small>остаётся на своей среде</small></span></div>
        <div class="rl no">${ic('x')}<span><b>Зависимости, базы, порты</b><small>у каждой среды свои</small></span></div>
      </div>
      <div class="chklist">
        <div class="chk"><i></i><span>Сессии — в отдельных ветках<small>каждая в своём worktree, основная папка не тронута</small></span></div>
        <div class="chk"><i></i><span>В основную ветку — только руками<small>«Собрать в main» с просмотром хунков</small></span></div>
        <div class="chk"><i class="off"></i><span>Зеркало папки<small>пока нет: «правлю здесь, dev-сервер там» — в бэклоге</small></span></div>
      </div>
    </div>
  </div>
`, ['Среды', 'Проекты', 'Переезд', 'Что едет и что нет'], true);

export const setFrames = () => `
${frame('e8', null, 'Настройки → «Среды и синхронизация»: две карточки сред, по проекту — папка в каждой среде и последний снапшот; что едет и что никогда. Единственная страница, где синк виден целиком', `<div class="win set">
  ${act('set')}${side2('Среды и синхронизация')}${ENVS}${status2('vps')}
</div>`, '8')}
`;
