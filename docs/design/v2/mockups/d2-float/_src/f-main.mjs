// Кадры главного окна D2: колонка карточек (свет и тьма), настройка колонки, карточка в плавающем окне, окно 1280.
import { act, feed, plan, comp, frame, side, head2, status2, column, cardDiff, cardTerm, cardApp, cardCtx, slot, floatCard } from './lib.mjs';

/** Лента без блока кода: в центре 740 px код забирает высоту у карточки разрешения. */
const feedNoCode = () => feed().replace(/<div class="code">[\s\S]*?<\/pre><\/div>/, '');
const center = (head, inner = feedNoCode(), tail = '') => `<section class="center md">${head}${inner}${plan(false)}${comp({ q: false })}${tail}</section>`;

export const mainFrames = () => `
<section class="g-sec">Правая колонка — карточки</section>
${frame('e1', 'light', 'Главное окно: справа одна колонка независимых карточек — «Изменения», «Терминал», «Приложение» и свёрнутый «Контекст». Каждую можно убрать, переставить, вынести в окно. Список сессий остаётся полным: у проекта одна группа, среда отмечена у сессии; лента — 740 px. Светлая тема', `<div class="win cards">
  ${act('sessions')}${side({})}${center(head2({ env: 'vps' }))}${column()}${status2('vps')}
</div>`, '1')}
${frame('e1d', 'dark', 'То же окно, тёмная тема: карточки подняты над колонкой тенью', `<div class="win cards">
  ${act('sessions')}${side({})}${center(head2({ env: 'vps' }))}${column()}${status2('vps')}
</div>`, '1d')}
${frame('e2', null, 'Настройка колонки: у карточек появились ручки и «убрать», между ними — слот «перетащите сюда»; палитра «Добавить карточку» перечисляет, что ещё бывает, и помечает добавленное. Новая карточка открывается в колонке или сразу в окне', `<div class="win cards">
  ${act('sessions')}${side({ filter: 'vps' })}${center(head2({ env: 'vps' }))}${column({ edit: true, pal: true, cards: [cardDiff(), slot, cardCtx(), cardTerm()] })}${status2('vps')}
</div>`, '2')}
${frame('e3', null, 'Карточка «Браузер» вынесена в плавающее окно поверх ленты — её можно двигать, она остаётся, пока сессия открыта; «В колонку» возвращает на место. В колонке остались три карточки', `<div class="win cards">
  ${act('sessions')}${side({})}${center(head2({ env: 'vps' }), feed({ short: true }), floatCard())}${column({ cards: [cardDiff({ x: false }), cardTerm({ x: false }), cardApp({ x: false })], count: 4 })}${status2('vps')}
</div>`, '3')}
${frame('e4', null, 'Окно 1280: список и колонка уже на шаг (240 и 348 px), лента держит 640 px. Ещё уже — колонка плывёт поверх ленты, не сжимая её', `<div class="win narrow">
  ${act('sessions')}${side({ filter: 'vps' })}${center(head2({ env: 'vps', crumb: false }), feed({ tools: true }))}${column({ cards: [cardDiff(), cardTerm(), cardApp()] })}${status2('vps')}
</div>`, '4', '1280 × 800')}
`;
