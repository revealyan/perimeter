// Экран 16 · Настройки — Голос: как встаёт новая секция настроек (строка в сайдбаре, плитки, те же SettingsRow).
// ═══ 16 · Настройки — Голос (пример расширения) ═══
const VOICE = [...SECTIONS.slice(0, 5), ['mic', 'Голос'], ...SECTIONS.slice(5)];
const g16 = await screen('16 · Настройки — Голос (как встаёт новая секция)', 4620, 3000);
await sidebar(g16, null, { settings: 'Голос', sections: VOICE, newSection: 'Голос' });
const p16 = pageCol(g16);
fill(add(p16, await pageHead('Голос', 'Диктовка и голосовые сообщения: чем распознаётся речь и где живут записи', [await button('Secondary', 'Проверить микрофон', 'mic')])));
add(p16, gap(16));
await tilesRow(p16, [['accent', '2,4', 'ГБ · модель', 'Whisper large-v3 · скачана сюда'], ['accent-2', '0,9', 'с · фраза', 'медиана на 20 слов'], ['status/ok', '12', 'Голосовых за неделю', 'все распознаны здесь'], ['status/violet', '0', 'Уехало на VPS', 'аудио не покидает среду']]);
add(p16, gap(22)); add(p16, secHead('Распознавание')); add(p16, gap(8));
fill(add(p16, await settingsRow('Select', 'Модель', 'Скачивается один раз; на слабой машине — medium', { value: 'Whisper large-v3 · 2,4 ГБ', w: 340 })));
fill(add(p16, await settingsRow('Select', 'Язык', 'Автоматом — по первой фразе', { value: 'Авто · русский и английский', w: 340 })));
fill(add(p16, await settingsRow('Switch', 'Распознавать только здесь', 'Аудио не покидает этот компьютер', { on: true })));
add(p16, gap(22)); add(p16, secHead('Ввод')); add(p16, gap(8));
fill(add(p16, await settingsRow('Select', 'Клавиша диктовки', 'Нажать и держать — в композере', { value: '⌥ Option', w: 220 })));
fill(add(p16, await settingsRow('Segment', 'Голосовые сообщения', 'Кружок справа от композера; субтитры приходят текстом', { labels: ['Выключены', 'Только здесь', 'Везде'], on: 2 })));
add(p16, gap(22)); add(p16, secHead('Что едет между средами')); add(p16, gap(10));
const rl16 = rules([['x', 'text/faint', 'Никогда', 'аудио, модель и личный словарь — у каждой среды свои'], ['check', 'status/ok', 'Едет само', 'расшифровка — обычным сообщением, как будто напечатано']]);
add(p16, rl16); fill(rl16);

return { createdNodeIds: [/* id созданной рамки */] };
