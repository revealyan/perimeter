// Вызовы инструментов живой ленты: глагол, цель (путь сокращённо), краткий итог словами, текст результата для
// разворота, дифф по хункам с подсветкой. Режимы ленты: что видно и что раскрыто по умолчанию.
import { describe, expect, it } from 'vitest';
import type { FeedItem } from '../data/types';
import { diffOf, shortPath, stepResult, stepResultText, stepTarget, toolLabel } from './steps';
import { diffOpen, isFeedLevel, stepsShown, thinkOpen, thinkTitle, visibleIn } from './feedMode';

describe('steps: глагол и цель', () => {
  it('инструмент → глагол; mcp — «сервер · инструмент» (делегирование — «Воркер», ЭП-2); путь — последние сегменты; команда — первая строка до 120 знаков', () => {
    expect(toolLabel('Bash')).toBe('Команда');
    expect(toolLabel('Read')).toBe('Чтение');
    expect(toolLabel('Write')).toBe('Запись');
    expect(toolLabel('mcp__perimeter__delegate_to_agent')).toBe('Воркер');
    expect(toolLabel('mcp__other__tool')).toBe('other · tool');
    expect(toolLabel('Something')).toBe('Something');
    expect(shortPath('/home/u/proj/apps/web/src/components/RightRail.tsx')).toBe('…/src/components/RightRail.tsx');
    expect(shortPath('/proj/a.ts')).toBe('/proj/a.ts');
    expect(stepTarget('Edit', { file_path: '/a/b/c/d.ts' }, undefined)).toBe('…/b/c/d.ts');
    expect(stepTarget('Bash', { command: 'npm test &&\necho' }, undefined)).toBe('npm test &&');
    expect(stepTarget('Bash', { command: 'x' }, 'первая строка')).toBe('первая строка');
    expect(stepTarget('Glob', { pattern: '**/*.tsx', path: '/x' }, undefined)).toBe('**/*.tsx');
    expect(stepTarget('Q', { a: 1 }, undefined)).toBe('{"a":1}');
    expect(stepTarget('Bash', { command: 'x'.repeat(200) }, undefined).length).toBe(120);
    // воркер делегирования (ЭП-2): цель — первые слова задачи, без задачи — «сабагент»; итог — «запущен», отказ — первая строка, результат — текст content-блоков
    expect(stepTarget('mcp__perimeter__delegate_to_agent', { name: 'ремонт', prompt: 'сделай обзор\nподробно', account: 'zai' }, undefined)).toBe('сделай обзор');
    expect(stepTarget('mcp__perimeter__delegate_to_agent', {}, undefined)).toBe('сабагент');
    expect(stepResult('mcp__perimeter__delegate_to_agent', {}, undefined, 'running')).toEqual([['идёт', 'run']]);
    expect(stepResult('mcp__perimeter__delegate_to_agent', {}, { content: [{ type: 'text', text: 'Воркер «ремонт» запущен — сессия ' + 'a'.repeat(8) }] }, 'done', 1200)).toEqual([['запущен', 'ok'], [' · '], ['1 с']]);
    expect(stepResult('mcp__perimeter__delegate_to_agent', {}, { content: [{ type: 'text', text: 'DELEGATE_DISABLED: у аккаунта «yan» делегирование выключено' }] }, 'error')).toEqual([['DELEGATE_DISABLED: у аккаунта «yan» делегирование выключено', 'err']]);
    expect(stepResultText('mcp__perimeter__delegate_to_agent', { content: [{ type: 'text', text: 'Воркер запущен' }, { type: 'text', text: 'Второй блок' }] }, undefined, 'done')).toEqual({ text: 'Воркер запущен\n\nВторой блок' });
    expect(stepResultText('mcp__perimeter__delegate_to_agent', 'просто строка', undefined, 'done')).toEqual({ text: 'просто строка' });
  });
});

describe('steps: краткий итог и результат', () => {
  it('Bash — последняя строка вывода и время; Read — строки; Glob/Grep — числа; правки — без итога (счётчики у записи); идёт / ошибка', () => {
    expect(stepResult('Bash', {}, { stdout: 'a\nb\n\n', stderr: '' }, 'done', 6000)).toEqual([['b', 'dim'], [' · '], ['6 с']]);
    expect(stepResult('Bash', {}, { stdout: '', stderr: '' }, 'done', 300)).toEqual([['готово', 'ok'], [' · '], ['300 мс']]);
    expect(stepResult('Bash', {}, { stdout: '', stderr: 'x' }, 'done', 20)).toEqual([['готово', 'ok']]); // короче 50 мс — без времени
    expect(stepResult('Read', {}, { type: 'text', file: { startLine: 1, numLines: 12 } }, 'done')).toEqual([['строки 1–12', 'dim']]);
    expect(stepResult('Read', {}, { type: 'text', file: { startLine: 40, numLines: 1 } }, 'done')).toEqual([['строка 40', 'dim']]);
    expect(stepResult('Read', {}, { type: 'image', file: { base64: 'AAAA' } }, 'done')).toEqual([['картинка', 'dim']]);
    expect(stepResult('Glob', {}, { numFiles: 61, filenames: [] }, 'done')).toEqual([['61 файл', 'dim']]);
    expect(stepResult('Glob', {}, { filenames: ['a', 'b', 'c', 'd', 'f', 'g'] }, 'done')).toEqual([['6 файлов', 'dim']]);
    expect(stepResult('Grep', {}, { mode: 'content', numLines: 0 }, 'done')).toEqual([['нет совпадений', 'dim']]);
    expect(stepResult('Grep', {}, { numFiles: 3 }, 'done')).toEqual([['3 файла', 'dim']]);
    expect(stepResult('Edit', {}, { filePath: 'x' }, 'done', 300)).toEqual([]);
    expect(stepResult('Bash', {}, undefined, 'running')).toEqual([['идёт', 'run']]);
    expect(stepResult('Bash', {}, { stderr: 'ERR: nope\nmore' }, 'error')).toEqual([['ERR: nope', 'err']]);
    expect(stepResult('Bash', {}, { stdout: '', interrupted: true }, 'done')).toEqual([['прервано', 'dim']]);
    expect(stepResult('TodoWrite', {}, { newTodos: [{}, {}, {}] }, 'done')).toEqual([['3 пункта', 'dim']]);
  });
  it('текст результата разворота: stdout/stderr Bash, содержимое Read, картинка data URL, списки Glob, JSON иного', () => {
    expect(stepResultText('Bash', { stdout: 'out', stderr: 'err' }, undefined, 'done')).toEqual({ text: 'out\n— stderr —\nerr', title: 'вывод' });
    expect(stepResultText('Bash', undefined, 'живой хвост', 'running')).toEqual({ text: 'живой хвост', title: 'вывод' });
    expect(stepResultText('Bash', { stdout: 'x', interrupted: true }, undefined, 'done')).toMatchObject({ text: 'x\n— прервано —' });
    expect(stepResultText('Read', { type: 'text', file: { filePath: '/a.ts', content: 'a\nb', numLines: 2 } }, undefined, 'done')).toEqual({ text: 'a\nb', title: '/a.ts · 2 строк' });
    expect(stepResultText('Read', { type: 'image', file: { base64: 'AAAA', type: 'image/png' } }, undefined, 'done')).toEqual({ image: 'data:image/png;base64,AAAA' });
    expect(stepResultText('Read', 'data:image/jpeg;base64,/9j/', undefined, 'done')).toEqual({ image: 'data:image/jpeg;base64,/9j/' });
    expect(stepResultText('Glob', { filenames: ['a', 'b'] }, undefined, 'done')).toEqual({ text: 'a\nb', title: '2 файлов' });
    expect(stepResultText('X', { a: 1 }, undefined, 'done')).toEqual({ text: '{\n  "a": 1\n}' });
    expect(stepResultText('Task', [{ type: 'text', text: 'итог субагента' }], undefined, 'done')).toEqual({ text: 'итог субагента' });
    expect(stepResultText('Bash', undefined, undefined, 'running')).toEqual({ text: '' });
  });
  it('дифф из хунков: номера строк от начала хунка, код — с подсветкой', () => {
    const d = diffOf([{ oldStart: 6, newStart: 6, lines: [{ t: 'ctx', text: 'if (!d) return null;' }, { t: 'del', text: "const raw = d['usedPercentage'];" }, { t: 'add', text: "const pct = d['percentage'];" }] }]);
    expect(d.map((l) => [l.sign, l.a, l.b, l.kind ?? null])).toEqual([[' ', '6', '6', null], ['−', '7', null, 'del'], ['+', null, '7', 'add']]);
    expect(d[0]!.tokens).toEqual([['if', 'kw'], [' (!d) '], ['return', 'kw'], [' '], ['null', 'kw'], [';']]);
  });
});

describe('feedMode: режимы детализации', () => {
  const notice: FeedItem = { kind: 'notice', id: 'n', text: 'служебное' };
  it('служебное видно только в Verbose; остальное — всегда; Normal показывает три шага, Verbose — все; правки раскрыты только в Verbose', () => {
    expect(isFeedLevel('verbose')).toBe(true);
    expect(isFeedLevel('all')).toBe(false);
    expect(visibleIn(notice, 'normal')).toBe(false);
    expect(visibleIn(notice, 'thinking')).toBe(false);
    expect(visibleIn(notice, 'verbose')).toBe(true);
    expect(visibleIn({ kind: 'stop', id: 's' }, 'normal')).toBe(true);
    expect(stepsShown('normal', 12)).toBe(3);
    expect(stepsShown('thinking', 2)).toBe(2);
    expect(stepsShown('verbose', 12)).toBe(12);
    expect(thinkOpen('normal')).toBe(false);
    expect(thinkOpen('thinking')).toBe(true);
    expect(diffOpen('normal')).toBe(false);
    expect(diffOpen('verbose')).toBe(true);
  });
  it('подпись размышления в Normal: «Размышление · 8 с», печатает — «Размышляет…», без длительности — «Размышление»', () => {
    expect(thinkTitle(8000, false)).toBe('Размышление · 8 с');
    expect(thinkTitle(undefined, true)).toBe('Размышляет…');
    expect(thinkTitle(undefined, false)).toBe('Размышление');
    expect(thinkTitle(200, false)).toBe('Размышление');
  });
});

describe('steps: список задач (TaskCreate/TaskUpdate/TaskList/TaskGet, Э3-7b)', () => {
  it('глагол «Задача», цель — тема (не описание), правка без темы — «#id», итог — что стало с задачей', () => {
    expect(toolLabel('TaskCreate')).toBe('Задача');
    expect(toolLabel('TaskUpdate')).toBe('Задача');
    expect(toolLabel('TaskList')).toBe('Задачи');
    expect(toolLabel('TaskGet')).toBe('Задача');
    expect(stepTarget('TaskCreate', { subject: 'Разобрать баг', description: '…' }, undefined)).toBe('Разобрать баг');
    expect(stepTarget('TaskCreate', { description: 'только описание' }, undefined)).toBe('только описание');
    expect(stepTarget('TaskCreate', {}, undefined)).toBe('новая');
    expect(stepTarget('TaskUpdate', { taskId: '3', status: 'completed' }, undefined)).toBe('#3');
    expect(stepTarget('TaskUpdate', { taskId: '3', subject: 'Новое', status: 'pending' }, undefined)).toBe('Новое');
    expect(stepTarget('TaskGet', { taskId: '7' }, undefined)).toBe('#7');
    expect(stepTarget('TaskList', {}, undefined)).toBe('список');
    expect(stepResult('TaskCreate', { subject: 'x' }, { task: { id: '1' } }, 'done')).toEqual([['создана', 'dim']]);
    expect(stepResult('TaskUpdate', { taskId: '1', status: 'in_progress' }, { success: true }, 'done')).toEqual([['в работе', 'dim']]);
    expect(stepResult('TaskUpdate', { taskId: '1', status: 'completed' }, { success: true }, 'done')).toEqual([['готово', 'ok']]);
    expect(stepResult('TaskUpdate', { taskId: '1', status: 'deleted' }, { success: true }, 'done')).toEqual([['убрана', 'dim']]);
    expect(stepResult('TaskUpdate', { taskId: '1', subject: 'Новое' }, { success: true }, 'done')).toEqual([['обновлена', 'dim']]);
    expect(stepResult('TaskUpdate', { taskId: '1', status: 'completed' }, undefined, 'running')).toEqual([['идёт', 'run']]);
    expect(stepResult('TaskList', {}, { tasks: [{}, {}, {}] }, 'done')).toEqual([['3 задачи', 'dim']]);
    expect(stepResult('TaskList', {}, {}, 'done')).toEqual([['ok', 'ok']]);
    expect(stepResult('TaskGet', { taskId: '1' }, { task: { id: '1' } }, 'done')).toEqual([['прочитана', 'dim']]);
  });
});
