// Экран 06 · Настройки — Среды и синхронизация: шапка, плитки, карточки сред, таблица, правила.
// ═══ 06 · Настройки — Среды и синхронизация ═══
const g5 = await screen('06 · Настройки — Среды и синхронизация', 1540, 1000);
await sidebar(g5, null, { settings: 'Среды и синхронизация' });
const p6 = pageCol(g5);
fill(add(p6, await pageHead('Среды и синхронизация', 'Где идут сессии и что между ними ездит само', [await button('Secondary', 'Добавить среду', 'plus')])));
add(p6, gap(10));
const cr = row('chipsrow'); cr.itemSpacing = 6; for (const l of ['Обновлено только что', '2 среды на связи', 'Синк в порядке']) add(cr, await tag(l)); add(p6, cr); add(p6, gap(16));
const tiles = row('tiles'); tiles.itemSpacing = 12;
for (const [dot, v, l, s] of [['accent', '2', 'Среды', 'обе на связи'], ['accent-2', '3', 'Проекта', 'один без git'], ['status/violet', '14', 'Сессии', '9 на VPS · 5 здесь'], ['status/ok', '14:03', 'Последний снапшот', 'ушёл в origin']]) { const t = await tile(dot, v, l, s); add(tiles, t); fill(t); }
add(p6, tiles); add(p6, gap(16));
const envs = row('envgrid'); envs.itemSpacing = 12;
for (const [icon, name, lines, acts] of [['laptop', 'Здесь · ноутбук', ['Perimeter 0.4.0 · вход по ключу этого устройства', '5 сессий · 3 проекта · синк в порядке'], ['Сессии здесь', 'Настройки среды']], ['server', 'VPS · velohost', [{ parts: [ctxt('perimeter.pp.yan.dev'), ' · Perimeter 0.4.0'] }, { warn: '9 сессий · 3 проекта · «Делой»: нет доступа к репозиторию' }], ['Сессии на VPS', 'Настройки среды']]]) {
  const c = col('envc'); c.paddingLeft = 18; c.paddingRight = 18; c.paddingTop = 16; c.paddingBottom = 14; c.itemSpacing = 4; glass(c, { r: 18 });
  const h = row('eh'); h.itemSpacing = 9; add(h, ic(icon, 'accent')); add(h, txt(name, 'title/17-semi', 'text/primary')); fill(add(h, spacer())); add(h, await use('StatusDot', 'Tone=OK')); add(h, txt('на связи', 'label/14', 'text/tertiary')); add(c, h); fill(h);
  for (const ln of lines) { if (ln.parts) { const lr = row('el'); lr.itemSpacing = 0; for (const x of ln.parts) add(lr, typeof x === 'string' ? txt(x, 'label/14', 'text/tertiary') : x); add(c, lr); } else if (typeof ln === 'string') add(c, txt(ln, 'label/14', 'text/tertiary')); else add(c, txt(ln.warn, 'label/14', 'status/warn')); }
  const a = row('ea'); a.itemSpacing = 8; a.paddingTop = 10; for (const l of acts) add(a, await button('Secondary', l, null, true)); add(c, a);
  add(envs, c); fill(c);
}
add(p6, envs); add(p6, gap(22)); add(p6, secHead('Проекты', 'один проект — один remote; папка в каждой среде своя')); add(p6, gap(10));
const m = (s) => txt(s, 'label/14', 'text/tertiary');
fill(add(p6, table([110, 220, 260, 280, 164], ['Проект', 'remote', 'Здесь', 'VPS', 'Снапшот'], [
  [txt('perimeter', 'label/14', 'text/primary'), ctxt('revealyan/perimeter'), ctxt('~/projects/perimeter'), ctxt('/home/yan/projects/perimeter'), st('check', '14:03 · ушёл', 'ok')],
  [txt('Делой', 'label/14', 'text/primary'), ctxt('yan/deloy'), m('папки нет'), ctxt('/opt/deloy'), st('warn', 'нет доступа', 'warn')],
  [txt('конвейер', 'label/14', 'text/primary'), m('без git'), ctxt('~/конвейер'), m('—'), m('не синкается')]], { hi: 1 })));
add(p6, gap(22)); add(p6, secHead('Правила')); add(p6, gap(10));
const two = row('two'); two.itemSpacing = 24; two.counterAxisAlignItems = 'MIN';
const L = col('rules'); L.itemSpacing = 0;
for (const [b, s, on] of [['Сессии — в отдельных ветках', 'каждая в своём worktree, основная папка не тронута', true], ['В основную ветку — только руками', '«Собрать в main» с просмотром хунков', true], ['Зеркало папки', '«правлю здесь, dev-сервер там» — пока нет', false]]) {
  const r = row('swrow'); r.itemSpacing = 14; r.paddingTop = 8; r.paddingBottom = 8; const tt = col('tt'); tt.itemSpacing = 0; add(tt, txt(b, 'ui/15', 'text/primary')); add(tt, txt(s, 'meta/13', 'text/tertiary')); add(r, tt); fill(add(r, spacer())); add(r, await use('Switch', `On=${on}`)); add(L, r); fill(r);
}
const R = col('rls'); R.itemSpacing = 0;
for (const [icon, color, b, s] of [['check', 'status/ok', 'Едет само', 'задачи, база знаний, снапшот файлов сессии в конце хода, пересказ разговора при переезде'], ['x', 'text/faint', 'Никогда', 'секреты и ключи, история ленты, зависимости, базы и порты — у каждой среды свои']]) {
  const r = row('rl'); r.itemSpacing = 10; r.paddingTop = 5; r.paddingBottom = 5; r.counterAxisAlignItems = 'MIN'; add(r, ic(icon, color)); const tt = col('tt'); tt.itemSpacing = 0; add(tt, txt(b, 'ui/15-semi', 'text/primary')); add(tt, para(s, 420, 'meta/13')); add(r, tt); add(R, r);
}
fixedRow(L, 505, L.height); fixedRow(R, 505, R.height); add(two, L); add(two, R); add(p6, two);

return { createdNodeIds: [/* id созданной рамки */] };
