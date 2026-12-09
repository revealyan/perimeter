// H2.2: диф правки в самом входе вызова (content.diff агентов ACP → input.diff {path, oldText, newText}) общий
// форматтер показывает как правку Claude — карточкой с дифом сразу, до результата; счётчик строк — в строке шага и в
// сводке. Правило одно на любой инструмент, логики «если gemini» нет; у инструментов Claude поля diff нет — они не меняются.
// Новый файл: toolFormat.spec.ts и feedModel.spec.ts не правятся.
import { describe, expect, it } from 'vitest';
import type { FeedItem } from '../supervisor';
import { editPatch, editStats, inputDiff, resultView, toolHead } from './toolFormat';
import { stepResult, stepsSummary } from './feedModel';

const OLD = 'export function greet(name: string) {\n  return `Привет, ${name}`;\n}\n';
const NEW = 'export function greet(name: string) {\n  return `Привет, ${name}!`;\n}\n';
const WRITE = { file_path: 'src/app.ts', content: NEW, diff: { path: 'src/app.ts', oldText: OLD, newText: NEW } };
const SHELL = { command: 'ls -la' };
const EDIT = { file_path: '/r/a.ts', old_string: 'a\nb', new_string: 'a\nc' };

describe('inputDiff — диф во входе вызова', () => {
  it('content.diff {path, oldText, newText} → построчный диф; новый файл (oldText null) — всё добавлено; путь — из diff, иначе file_path', () => {
    const d = inputDiff(WRITE)!;
    expect(d.path).toBe('src/app.ts');
    expect(d.lines.map((l) => l.sign + l.text)).toEqual([' export function greet(name: string) {', '-  return `Привет, ${name}`;', '+  return `Привет, ${name}!`;', ' }', ' ']); // последняя — пустая строка после \n
    expect(inputDiff({ file_path: 'n.ts', diff: { oldText: null, newText: 'x\ny' } })!.lines.map((l) => l.sign)).toEqual(['+', '+']);
    expect(inputDiff({ file_path: 'n.ts', diff: { newText: 'x' } })).toEqual({ path: 'n.ts', lines: [{ sign: '+', text: 'x', newNo: 1 }] });
    expect(inputDiff({ diff: { path: 'p.ts', oldText: '', newText: 'x' } })!.path).toBe('p.ts');
  });

  it('нет дифа — null: у инструментов Claude, у команды, у строки diff, без newText, не объект', () => {
    expect(inputDiff(EDIT)).toBeNull();
    expect(inputDiff(SHELL)).toBeNull();
    expect(inputDiff({ diff: '@@ -1,2 +1,2 @@\n-a\n+b\n' })).toBeNull();
    expect(inputDiff({ diff: { oldText: 'a' } })).toBeNull();
    expect(inputDiff({ diff: { oldText: 'a', newText: 7 } })).toBeNull();
    expect(inputDiff(undefined)).toBeNull();
    expect(inputDiff('строка')).toBeNull();
  });
});

describe('общий форматтер', () => {
  it('шапка: правка чужого харнеса — как у Edit (путь), с именем своего инструмента; команда и инструменты Claude — как раньше', () => {
    expect(toolHead('write_file', WRITE)).toEqual({ kind: 'edit', verb: 'write_file', target: 'src/app.ts' });
    expect(toolHead('run_shell_command', SHELL)).toMatchObject({ kind: 'other', verb: 'run_shell_command' });
    expect(toolHead('Edit', EDIT)).toEqual({ kind: 'edit', verb: 'Правка', target: '/r/a.ts' });
    expect(toolHead('Bash', { command: 'ls', description: 'd' })).toEqual({ kind: 'shell', verb: 'Команда', target: 'ls', note: 'd' });
  });

  it('диф и итог строки: +1 −1 из входа, результата не нужно; в работе — «выполняется»; ошибка — текстом', () => {
    expect(editPatch('write_file', WRITE, undefined)).toMatchObject({ path: 'src/app.ts', added: 1, removed: 1, hunks: [{ oldStart: 1, newStart: 1 }] });
    expect(editStats('write_file', WRITE, { written: true })).toEqual({ added: 1, removed: 1, path: 'src/app.ts' });
    expect(editStats('run_shell_command', SHELL, { output: 'x' })).toBeNull();
    expect(stepResult('write_file', WRITE, { written: true }, false, true)).toEqual({ text: '', tone: 'ok', added: 1, removed: 1 });
    expect(stepResult('write_file', WRITE, undefined, false, false)).toEqual({ text: 'выполняется', tone: 'run' });
    expect(stepResult('write_file', WRITE, { output: 'disk full', exitCode: 1 }, true, true)).toEqual({ text: 'ошибка', tone: 'err' }); // объект — не текст: как у всех
    // вызов прерван (ход остановили, агент не завершил инструмент): «прервано» у любого инструмента
    expect(stepResult('run_shell_command', SHELL, { stdout: '', stderr: '', interrupted: true }, false, true)).toEqual({ text: 'прервано', tone: 'dim' });
    expect(stepResult('Bash', { command: 'npm run build' }, { stdout: '', stderr: '', interrupted: true }, false, true)).toEqual({ text: 'прервано', tone: 'dim' });
    // Claude не изменился
    expect(stepResult('Edit', EDIT, { structuredPatch: [] }, false, true)).toMatchObject({ added: 1, removed: 1 });
  });

  it('тело карточки: диф сразу — до результата и после; ошибка — не диф; служебный результат чужого инструмента — как раньше', () => {
    const running = resultView('write_file', WRITE, undefined, false, 't1');
    expect(running.type === 'patch' ? running.patch.added : null).toBe(1);
    const done = resultView('write_file', WRITE, { written: true }, false, 't1');
    expect(done.type === 'patch' ? done.patch.path : null).toBe('src/app.ts');
    expect(resultView('write_file', WRITE, { written: false }, true, 't1')).toMatchObject({ type: 'text', lang: 'json', error: true });
    expect(resultView('run_shell_command', SHELL, { output: 'total 24', exitCode: 0 }, false, 't2')).toMatchObject({ type: 'text', lang: 'json', error: false });
    expect(resultView('run_shell_command', SHELL, { stdout: '', stderr: '', interrupted: true }, false, 't2')).toEqual({ type: 'console', stdout: '', stderr: '', interrupted: true });
    expect(resultView('run_shell_command', SHELL, undefined, false, 't2')).toEqual({ type: 'none' });
    expect(resultView('Edit', EDIT, undefined)).toEqual({ type: 'none' });
  });

  it('сводка шагов: правка чужого харнеса считается файлом изменённым и строками', () => {
    let n = 0;
    const it_ = (kind: FeedItem['kind'], data: Record<string, unknown> = {}): FeedItem => ({ id: `x${++n}`, kind, data });
    const items: FeedItem[] = [
      it_('tool-use', { id: 't1', name: 'run_shell_command', input: SHELL, result: { output: 'x' }, isError: false, done: true }),
      it_('tool-use', { id: 't2', name: 'write_file', input: WRITE, result: { written: true }, isError: false, done: true }),
    ];
    expect(stepsSummary(items)).toMatchObject({ count: 2, files: 1, added: 1, removed: 1, running: 0, errors: 0 });
  });
});
