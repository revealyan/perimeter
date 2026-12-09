// Кадры сред: новая сессия и «где», ноутбук не в сети, меню переезда, после переезда, исключения синка.
import { act, feed, plan, comp, frame, side, head2, status2, column, cardDiff, cardTerm, cardApp, cardCtx, handoffLine, toast } from './lib.mjs';

const feedWith = (top, inner = feed()) => inner.replace('<div class="col">', `<div class="col">${top}`);
/** Лента без блока кода: в центре 740 px код забирает высоту у карточки разрешения. */
const feedNoCode = () => feed().replace(/<div class="code">[\s\S]*?<\/pre><\/div>/, '');
const center = (head, inner = feedNoCode(), tail = '') => `<section class="center md">${head}${inner}${plan(false)}${comp({ q: false })}${tail}</section>`;

export const envFrames = () => `
<section class="g-sec">Среды и переезд</section>
${frame('e5', null, 'Новая сессия: проект общий для всех сред, «где» — выбор из двух, по умолчанию — там, где запускали в прошлый раз. Кнопка слева показывает, где стартует; подсказка объясняет, что поедет с файлами', `<div class="win cards">
  ${act('sessions')}${side({ npop: true })}${center(head2({ env: 'vps' }))}${column()}${status2('vps')}
</div>`, '5')}
${frame('e5b', null, 'Фильтр «Здесь», ноутбук не в сети: сессии видны и читаются, писать в них нельзя — строки тихие, состояния скрыты. Фильтр и строка сред показывают, что не в сети, — это единственное место, где состояние среды на виду', `<div class="win cards">
  ${act('sessions')}${side({ filter: 'here', off: true })}${center(head2({ env: 'vps' }))}${column()}${status2('vps', true)}
</div>`, '5b')}
${frame('e6', null, 'Среда сессии — в шапке. Клик: «Продолжить здесь» — одно действие; в строке сказано, что поедет (снапшот 14:03, ветка сессии). Старая сессия остаётся на месте', `<div class="win cards">
  ${act('sessions')}${side({})}${center(head2({ env: 'vps', menu: true }))}${column({ cards: [cardDiff(), cardTerm(), cardApp()] })}${status2('vps')}
</div>`, '6')}
${frame('e6b', null, 'После переезда: сессия открыта «здесь», первой строкой — откуда приехала и с чем; «Изменения» показывают снапшот. В списке у проекта две строки «редизайн клиента» — здесь и на VPS. Тост даёт отменить', `<div class="win cards">
  ${act('sessions')}${side({ moved: true })}${center(head2({ env: 'here' }), feedWith(handoffLine(), feed({ tools: true })), toast())}${column()}${status2('here')}
</div>`, '6b')}
${frame('e7', null, 'Исключения — там, где случились: у проекта «Делой» карточка «на VPS нет доступа к репозиторию» с ключом и кнопкой; у сессии «карточки приложений» строка «2 снапшота не ушли». Пока всё уезжает — об этом не написано нигде', `<div class="win cards">
  ${act('sessions')}${side({ exc: true, warn: true })}${center(head2({ title: 'карточки приложений', warn: true }), feed({ tools: true }))}${column({ cards: [cardDiff(), cardTerm(), cardApp(), cardCtx()] })}${status2('vps')}
</div>`, '7')}
`;
