// Кадры G «Стекло»: главное окно (тьма и свет), настройка колонки, новая сессия, меню среды, после переезда, настройки сред.
import { frame, frameP, ic, side, head, you, think, stepsCard, agent, perm, comp, column, cardDiff, cardTerm, cardApp, cardCtx, cardCollapsed, newSession, toast, handoffLine, win } from './lib.mjs';

const chat = ({ h, feed, c, t = '' }) => `<section class="chat">${h}<div class="feed"><div class="fcol">${feed}</div></div>${c}${t}</section>`;
const chatEmpty = ({ h, c }) => `<section class="chat">${h}<div class="feed emptyhost">${newSession()}</div>${c}</section>`;
const feedFull = you('Посмотри, как устроен клиент. Пересобери — для этого нужно удалить старую сборку.') + think() + stepsCard() + agent(false) + perm();
const feedCalm = you('Посмотри, как устроен клиент. Пересобери — для этого нужно удалить старую сборку.') + think() + stepsCard() + agent(false);

const mainWin = (c = comp()) => win(`${side({})}<section class="main">${chat({ h: head(), feed: feedFull, c })}${column([cardDiff(), cardTerm(), cardApp(), cardCtx()])}</section>`);

const PALS = [
  ['beta', '«Как сейчас»', 'цвета беты: сланцевые поверхности и индиго-акцент, кнопка — как в бете, с тёмным текстом'],
  ['mint', '«Мята»', 'аква-зелёный акцент на тёмно-хвойных обоях'],
  ['violet', '«Ультрафиолет»', 'сиреневый акцент, обои с индиго'],
  ['sunset', '«Закат»', 'коралловый акцент с янтарным градиентом, тёплые обои'],
  ['rose', '«Роза»', 'розовый акцент на винных обоях'],
  ['lime', '«Лайм»', 'жёлто-зелёный акцент; «готово» — бирюзовым, чтобы не сливаться'],
  ['graphite', '«Графит»', 'без цвета: светло-серый акцент, кнопка белая с тёмным текстом'],
];
const LIGHT = [['beta', '«Как сейчас»'], ['mint', '«Мята»'], ['sunset', '«Закат»']];
const swc = ([k, t]) => `<div class="swc wallbg" data-theme="dark" data-palette="${k}"><div class="nm">${t}</div><div class="hx">${{ beta: '#7c8cff', sky: '#0a84ff', mint: '#3fdcc0', violet: '#c084fc', sunset: '#ff8a5c', rose: '#ff7aa8', lime: '#c8f05a', graphite: '#e5e5ea' }[k]}</div>
  <div class="tx">Новая сессия · <span class="dim">5 сессий · 3 проекта</span></div><div class="bar"><i></i></div>
  <div class="dots"><i class="d1"></i><i class="d2"></i><i class="d3"></i><i class="d4"></i></div>
  <div class="row"><span class="btn sm primary">Разрешить</span><span class="pill">3 задачи</span><span class="lnk">RightRail.tsx</span></div></div>`;

export const paletteFrames = () => `
<section class="g-sec">Палитры — одна раскладка, разные гаммы</section>
${frame('t0', null, 'Восемь гамм рядом: обои, акцент, кнопка, ссылки, статусы. Ниже — главное окно в каждой (тёмная тема) и три в светлой', `<div class="ovw"><h2>Палитры</h2><p>Одна и та же раскладка G; меняются обои, акцент, кнопка и ссылки. Первая — цвета текущей версии, вторая — как в референсе</p><div class="swgrid">${[PALS[0], ['sky', '«Небо» — как в референсе'], ...PALS.slice(1)].map(swc).join('')}</div></div>`, 'П', '1440 × 620')}
${PALS.map(([k, t, d], i) => frameP(`t-${k}`, 'dark', k, `Главное окно в гамме ${t} — ${d}`, mainWin(), `П${i + 1}`)).join('')}
${LIGHT.map(([k, t], i) => frameP(`t-${k}l`, 'light', k, `То же окно в светлой теме, гамма ${t}`, mainWin(), `П${i + 8}`)).join('')}
`;

const page = () => `<section class="page">
  <div class="pg-h"><div><h1>Среды и синхронизация</h1><p>Где идут сессии и что между ними ездит само</p></div><div class="h-act"><span class="btn">${ic('plus', 's')}Добавить среду</span></div></div>
  <div class="chipsrow"><span class="tag">Обновлено только что</span><span class="tag">2 среды на связи</span><span class="tag">Синк в порядке</span></div>
  <div class="tiles">
    <div class="tile"><div class="v">2</div><div class="l"><i class="dot"></i>Среды</div><div class="s">обе на связи</div></div>
    <div class="tile"><div class="v">3</div><div class="l"><i class="dot"></i>Проекта</div><div class="s">один без git</div></div>
    <div class="tile"><div class="v">14</div><div class="l"><i class="dot"></i>Сессии</div><div class="s">9 на VPS · 5 здесь</div></div>
    <div class="tile"><div class="v">14:03</div><div class="l"><i class="dot"></i>Последний снапшот</div><div class="s">ушёл в origin</div></div>
  </div>
  <div class="envgrid">
    <div class="envc"><div class="eh">${ic('laptop')}Здесь · ноутбук<span class="st"><i class="dot ok"></i>на связи</span></div>
      <div class="el">Perimeter 0.4.0 · вход по ключу этого устройства</div>
      <div class="el">5 сессий · 3 проекта · синк в порядке</div>
      <div class="ea"><span class="btn sm">Сессии здесь</span><span class="btn sm">Настройки среды</span></div></div>
    <div class="envc"><div class="eh">${ic('server')}VPS · velohost<span class="st"><i class="dot ok"></i>на связи</span></div>
      <div class="el"><code>perimeter.pp.yan.dev</code> · Perimeter 0.4.0</div>
      <div class="el w">9 сессий · 3 проекта · «Делой»: нет доступа к репозиторию</div>
      <div class="ea"><span class="btn sm">Сессии на VPS</span><span class="btn sm">Настройки среды</span></div></div>
  </div>
  <h2 class="sec">Проекты<small>один проект — один remote; папка в каждой среде своя</small></h2>
  <table class="t">
    <thead><tr><th>Проект</th><th>remote</th><th>Здесь</th><th>VPS</th><th class="n">Снапшот</th></tr></thead>
    <tbody>
      <tr><td>perimeter</td><td><code>revealyan/perimeter</code></td><td><code>~/projects/perimeter</code></td><td><code>/home/yan/projects/perimeter</code></td><td class="n"><span class="st ok">${ic('check', 's')}14:03 · ушёл</span></td></tr>
      <tr class="hi"><td>Делой</td><td><code>yan/deloy</code></td><td><span class="miss">папки нет</span></td><td><code>/opt/deloy</code></td><td class="n"><span class="st w">${ic('warn', 's')}нет доступа</span></td></tr>
      <tr><td>конвейер</td><td><span class="miss">без git</span></td><td><code>~/конвейер</code></td><td><span class="miss">—</span></td><td class="n"><span class="miss">не синкается</span></td></tr>
    </tbody>
  </table>
  <h2 class="sec">Правила</h2>
  <div class="two">
    <div>
      <div class="swrow"><span class="tt">Сессии — в отдельных ветках<small>каждая в своём worktree, основная папка не тронута</small></span><span class="sw"></span></div>
      <div class="swrow"><span class="tt">В основную ветку — только руками<small>«Собрать в main» с просмотром хунков</small></span><span class="sw"></span></div>
      <div class="swrow"><span class="tt">Зеркало папки<small>«правлю здесь, dev-сервер там» — пока нет</small></span><span class="sw off"></span></div>
    </div>
    <div>
      <div class="rl">${ic('check')}<span><b>Едет само</b><small>задачи, база знаний, снапшот файлов сессии в конце хода, пересказ разговора при переезде</small></span></div>
      <div class="rl no">${ic('x')}<span><b>Никогда</b><small>секреты и ключи, история ленты, зависимости, базы и порты — у каждой среды свои</small></span></div>
    </div>
  </div>
</section>`;

export const frames = () => `
<section class="g-sec">Главное окно</section>
${frame('g1', 'dark', 'Сессия в работе. Слева — навигация и проекты с сессиями, в центре — лента и композер-«стекло» (модель, усилие, доступ; справа — среда вместо ветки, кольцо контекста, круглая отправка), справа — колонка карточек. Над кольцом — контекст. Тёмная тема', win(`${side({})}<section class="main">${chat({ h: head(), feed: feedFull, c: comp({ ctx: true }) })}${column([cardDiff(), cardTerm(), cardApp(), cardCtx()])}</section>`), '1')}
${frame('g1l', 'light', 'То же окно в светлой теме', win(`${side({})}<section class="main">${chat({ h: head(), feed: feedFull, c: comp({ ctx: true }) })}${column([cardDiff(), cardTerm(), cardApp(), cardCtx()])}</section>`), '1l')}
${frame('g2', null, 'Настройка колонки: карточки с пунктирной рамкой, палитра «Добавить карточку» над кнопкой; добавленное помечено галочкой', win(`${side({ filter: 'vps' })}<section class="main">${chat({ h: head(), feed: feedCalm, c: comp() })}${column([cardDiff(), cardCollapsed('spark', 'Контекст'), cardTerm()], { edit: true, pal: true })}</section>`), '2')}
${frame('g3', null, 'Новая сессия — пустое состояние: слева карточка сред, в центре проект и композер; под проектом — список проектов. Среда выбирается в композере, как ветка в референсе', win(`${side({ on: null, nav: 'new' })}<section class="main nocol">${chatEmpty({ h: head({ plain: true }), c: comp({ ph: 'Начать новую сессию…' }) })}</section>`), '3')}
<section class="g-sec">Среды и переезд</section>
${frame('g4', null, 'Среда сессии — в композере, справа. Клик: «Продолжить здесь» — одно действие; в строке сказано, что поедет', win(`${side({})}<section class="main">${chat({ h: head(), feed: feedFull, c: comp({ menu: true }) })}${column([cardDiff(), cardTerm(), cardApp()])}</section>`), '4')}
${frame('g4b', null, 'После переезда: первой строкой — откуда приехала и с чем; внизу тост с отменой; в списке у проекта две строки «редизайн клиента» — здесь и на VPS', win(`${side({ moved: true })}<section class="main">${chat({ h: head(), feed: handoffLine() + you('Продолжай: пересобери и прогони снимки стенда.') + think() + stepsCard() + agent(), c: comp({ env: 'here' }), t: toast() })}${column([cardDiff(), cardTerm(), cardApp()])}</section>`), '4b')}
${frame('g5', null, 'Настройки → «Среды и синхронизация»: плитки-показатели, карточки сред, проекты с папками и снапшотом, правила с переключателями', win(`${side({ settings: 'Среды и синхронизация' })}${page()}`), '5')}
`;
