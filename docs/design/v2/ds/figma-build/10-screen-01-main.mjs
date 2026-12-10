// Экран 01 · Главное окно — сессия в работе (страница «03 · Экраны · Десктоп»).
// ═══ ЭКРАН 01: главное окно ═══
const g1 = await screen('01 · Главное окно — сессия в работе', 0, 0);
await sidebar(g1, 'new', { activeSession: 'редизайн клиента' });
await headSession(g1, 'редизайн клиента', { status: 'работает', lit: true });
const feed = col('feed'); feed.itemSpacing = 14; place(g1, feed, 360, 76); feed.resize(680, 10); feed.counterAxisSizingMode = 'FIXED'; feed.primaryAxisSizingMode = 'AUTO';
const you = row('you'); you.strokes = [bp('line/strong')]; you.strokeWeight = 2; you.strokeLeftWeight = 2; you.strokeTopWeight = 0; you.strokeBottomWeight = 0; you.strokeRightWeight = 0; you.paddingLeft = 14; you.paddingTop = 4; you.paddingBottom = 4; you.counterAxisAlignItems = 'MIN';
add(you, para('Посмотри, как устроен клиент. Пересобери — для этого нужно удалить старую сборку.', 660, 'body/16', 'text/primary')); add(feed, you); fill(you);
const think = row('think'); think.itemSpacing = 8; think.paddingLeft = 4; add(think, ic('spark')); add(think, txt('Размышление · 8 с', 'label/14', 'text/tertiary')); add(feed, think);
const steps = col('steps'); steps.itemSpacing = 0; radius(steps, 16); glassBox(steps); add(feed, steps); fill(steps);
const sh = row('stepshead'); sh.paddingLeft = 16; sh.paddingRight = 16; sh.itemSpacing = 6; add(sh, ic('d')); add(sh, txt('12 шагов', 'ui/15-semi', 'text/primary')); add(sh, txt('· 3 мин · 2 файла', 'label/14', 'text/tertiary')); fill(add(sh, spacer())); add(sh, txt('+12', 'label/14-medium', 'diff/add-tx')); add(sh, txt('−4', 'label/14-medium', 'diff/del-tx')); add(steps, sh); fill(sh); sh.resize(sh.width, 46); sh.counterAxisSizingMode = 'FIXED';
const stepRow = async (tool, tw, target, res, resColor) => { const r = await use('StepRow', 'Open=false'); T(r, 'tool', tool); r.findOne((n) => n.type === 'TEXT' && n.name === 'tool').resize(tw, 18); T(r, 'target', target); T(r, 'result', res); if (resColor) r.findOne((n) => n.type === 'TEXT' && n.name === 'result').fills = [bp(resColor)]; add(steps, r); fill(r); return r; };
await stepRow('Поиск', 48, 'apps/desktop/renderer/src/**/*.tsx', '61 файл');
await stepRow('Правка', 52, '…/src/components/RightRail.tsx', '+6 −2');
const dw = row('diffwrap'); dw.paddingLeft = 16; dw.paddingRight = 16; dw.paddingTop = 8; dw.paddingBottom = 8; add(dw, await diffBlock([['6', '', "if (!id) return null;", 'Ctx'], ['7', '−', "const raw = d['usedPercentage'];", 'Del'], ['7', '+', "const pct = d['percentage'];", 'Add'], ['8', '−', "if (typeof raw === 'number')", 'Del'], ['8', '+', "if (typeof pct === 'number')", 'Add']], 646)); add(steps, dw); fill(dw);
await stepRow('Команда', 76, 'npm test -- RightRail', '14 passed · 6 с', 'status/ok');
const said = row('said'); said.layoutWrap = 'WRAP'; said.counterAxisSpacing = 4; said.itemSpacing = 4; said.counterAxisAlignItems = 'CENTER';
for (const part of [['t', 'Нашёл причину: клиент читает '], ['c', 'usedPercentage'], ['t', ', а SDK отдаёт '], ['c', 'percentage'], ['t', '. Разбор поправил в '], ['c', 'RightRail.tsx'], ['t', ', тест зелёный — 14 из 14.']]) { if (part[0] === 'c') { const k = await use('InlineCode'); T(k, 'code', part[1]); add(said, k); } else add(said, txt(part[1], 'body/16', 'text/primary')); }
add(feed, said); said.resize(680, said.height); said.primaryAxisSizingMode = 'FIXED'; said.counterAxisSizingMode = 'AUTO';
add(feed, await permCard({ time: 'ждёт 12 с', command: '$ rm -rf apps/desktop/dist-renderer && npm run build -w @perimeter/desktop', why: 'Удалить старую сборку и собрать клиент заново', more: 'Дальше не спрашивать' }));
// колонка карточек
const cards = col('cards'); cards.itemSpacing = 8; place(g1, cards, 1068, 12); cards.resize(358, 10); cards.counterAxisSizingMode = 'FIXED'; cards.primaryAxisSizingMode = 'AUTO';
const chRow = async (c, icon, name, target, res) => { const r = row('file'); r.paddingLeft = 16; r.paddingRight = 14; r.itemSpacing = 8; add(r, ic(icon)); add(r, txt(name, 'ui/15', 'text/primary')); if (target) add(r, txt(target, 'code/12', 'text/tertiary')); fill(add(r, spacer())); if (res) add(r, txt(res, 'label/14-medium', 'diff/add-tx')); add(c, r); fill(r); fixedRow(r, 372, 34); };
const c1 = await card('Изменения', 'за ход · 3 файла'); await chRow(c1, 'diff', 'Изменён', 'RightRail.tsx', '+6 −2');
const d2w = row('diffwrap'); d2w.paddingLeft = 16; d2w.paddingRight = 16; d2w.paddingTop = 6; d2w.paddingBottom = 8; add(d2w, await diffBlock([['6', '', "if (!id) return null;", 'Ctx'], ['7', '−', "const raw = d['usedPercentage'];", 'Del'], ['7', '+', "const pct = d['percentage'];", 'Add'], ['8', '−', "if (typeof raw === 'number')", 'Del'], ['8', '+', "if (typeof pct === 'number')", 'Add']], 326)); add(c1, d2w); fill(d2w);
await chRow(c1, 'diff', 'Изменён', 'notes.md', '+5'); await chRow(c1, 'diff', 'Изменён', 'ctxNumbers.spec.ts', '+14');
add(cards, c1);
const c2 = await card('Терминал', 'npm run build'); const term = col('term'); term.paddingLeft = 14; term.paddingTop = 9; term.paddingBottom = 9; term.itemSpacing = 0; term.fills = [bp('terminal/bg')];
for (const [s, color] of [['~/perimeter $ npm run build', 'text/tertiary'], ['> electron-vite build', 'text/tertiary'], ['renderer   built in 2.41 s   214 modules', 'terminal/fg'], ['preload    built in 0.18 s', 'terminal/fg'], ['main       built in 1.03 s', 'terminal/fg'], ['vite v7.1.2  ready in 412 ms', 'text/tertiary']]) add(term, txt(s, 'code/13', color));
add(c2, term); fixedRow(term, 358, 138); add(cards, c2);
const c3 = await card('Приложение', '3 запущено');
const appRow = async (name, port, status, tone) => { const r = row('app'); r.paddingLeft = 16; r.paddingRight = 16; r.itemSpacing = 8; add(r, ic('app')); add(r, txt(name, 'ui/15-medium', 'text/primary')); add(r, txt(':' + port, 'label/14', 'text/tertiary')); fill(add(r, spacer())); if (status) { add(r, await use('StatusDot', `Tone=${tone}`)); add(r, txt(status, 'label/14', tone === 'Warn' ? 'status/warn' : 'text/tertiary')); } add(c3, r); fill(r); fixedRow(r, 372, 36); };
await appRow('vite', '5173', 'работает', 'OK'); await appRow('api', '3000', 'поднимается', 'Warn'); await appRow('postgres', '5432', null);
const c3b = row('actions'); c3b.paddingLeft = 12; c3b.paddingRight = 12; c3b.paddingTop = 4; c3b.paddingBottom = 12; c3b.itemSpacing = 6; add(c3b, await button('Primary', 'Открыть')); add(c3b, await button('Secondary', 'Журнал')); fill(add(c3b, spacer())); const share = row('share'); share.itemSpacing = 6; add(share, ic('link')); add(share, txt('поделиться', 'label/14-medium', 'text/secondary')); add(c3b, share); add(c3, c3b); fill(c3b); add(cards, c3);
const c4 = await card('Контекст', '');
const barRow = async (c, label, pct, color) => { const v = col('bar'); v.paddingLeft = 16; v.paddingRight = 16; v.paddingBottom = 8; v.itemSpacing = 4; const r = row('l'); add(r, txt(label, 'ui/15', 'text/secondary')); fill(add(r, spacer())); add(r, txt(pct + '%', 'label/14-medium', color)); add(v, r); fill(r); const tr = figma.createFrame(); tr.name = 'track'; tr.fills = [bp('surface/active')]; tr.resize(340, 6); tr.cornerRadius = 3; const fr = figma.createRectangle(); fr.name = 'fill'; fr.resize(340 * pct / 100, 6); fr.cornerRadius = 3; fr.fills = [bp(color === 'status/warn' ? 'status/warn' : 'run')]; tr.appendChild(fr); fr.x = 0; fr.y = 0; add(v, tr); add(c, v); fill(v); };
await barRow(c4, 'Сессия', 38, 'run'); await barRow(c4, 'Неделя', 81, 'status/warn'); add(cards, c4);
const addc = row('addcard'); addc.strokes = [bp('line/strong')]; addc.strokeWeight = 1; addc.dashPattern = [6, 6]; radius(addc, 16); add(addc, ic('plus')); add(addc, txt('Карточка', 'ui/15-medium', 'text/secondary')); add(cards, addc); fixedRow(addc, 372, 46);
const comp = await composer(g1, { x: 346 });
const popCtx = col('popover'); popCtx.itemSpacing = 4; popCtx.paddingLeft = 16; popCtx.paddingRight = 16; popCtx.paddingTop = 14; popCtx.paddingBottom = 12; radius(popCtx, 16); glassBox(popCtx, { pop: true }); popCtx.effects = [{ type: 'BACKGROUND_BLUR', radius: 40, visible: true }, shadowFx(true)];
const pt = txt('Контекст: 38%', 'ui/15-semi', 'text/primary'); pt.textAlignHorizontal = 'CENTER'; pt.textAutoResize = 'HEIGHT'; pt.resize(288, pt.height); add(popCtx, pt);
for (const s of ['77 492 / 200 000 токенов', 'Сожмётся само на 80% · по дневным CLI']) { const q = txt(s, 'meta/13', 'text/tertiary'); q.textAlignHorizontal = 'CENTER'; q.textAutoResize = 'HEIGHT'; q.resize(288, q.height); add(popCtx, q); }
place(g1, popCtx, 684, 708);

return { createdNodeIds: [/* id созданной рамки */] };
