// Э3-6: проектор ленты на кадрах харнесов codex / ACP — «одна модель для всех харнесов» (§5): кадры, как их даёт движок
// (@perimeter/engine) с событий поддельных fake-codex-app-server.mjs и fake-acp-agent.mjs, ложатся в элементы ленты:
// печать, вызовы (команда — kind command с заголовком; правка — kind file_change с хунками сервера: apply_patch из unified
// diff Codex, write_file из content.diff ACP), результат хода, карточки разрешений с добавками харнесов (kind, options, diffs).
// Сквозной прогон настоящих поддельных — driver-harness.spec.ts в engine-host; здесь — таблица на формах кадров.
import { describe, expect, it } from 'vitest';
import type { Event } from '@perimeter/protocol';
import { unifiedEdit } from './hunks.js';
import { Projector, cardTitle, toolKind } from './projector.js';

const ts = 1794200000000;
let seq = 0;
// кадр с конвертом: тип — Event (проектор читает по type)
const ev = (draft: Record<string, unknown>): Event => ({ v: 1, ts: ts + seq, sessionId: 'sid', seq: seq++, ...draft } as unknown as Event);
const DIFF = '@@ -10,7 +10,7 @@\n export function greet(name: string) {\n-  return `Привет, ${name}`;\n+  return `Привет, ${name}!`;\n }\n';

describe('проектор на кадрах Codex', () => {
  it('обзор: размышления сводкой, текст, shell с результатом, apply_patch с хунками, итог хода', () => {
    const p = new Projector();
    p.delta(seq++, 'thinking', 'Смотрю');
    p.delta(seq++, 'thinking', ' папку.');
    p.apply(ev({ type: 'event:message.assistant', messageId: 'item_r', block: { type: 'thinking', thinking: 'Смотрю папку.' }, parentToolUseId: null }));
    p.delta(seq++, 'text', 'В папке');
    p.delta(seq++, 'text', ' два файла.');
    p.apply(ev({ type: 'event:message.assistant', messageId: 'item_m', block: { type: 'text', text: 'В папке два файла.' }, parentToolUseId: null }));
    // item/started → строка активности «выполняет shell…», item/completed → вызов и результат
    p.delta(seq++, 'input_json', '', 'shell');
    p.apply(ev({ type: 'event:message.assistant', messageId: 'item_c', block: { type: 'tool_use', id: 'item_c', name: 'shell', input: { command: 'ls -la', cwd: '/w' } }, parentToolUseId: null }));
    p.apply(ev({ type: 'event:message.user', toolUseId: 'item_c', isError: undefined, result: { output: 'README.md\n', exitCode: 0, durationMs: 15 } }));
    p.delta(seq++, 'input_json', '', 'apply_patch');
    p.apply(ev({ type: 'event:message.assistant', messageId: 'item_f', block: { type: 'tool_use', id: 'item_f', name: 'apply_patch', input: { changes: [{ path: 'src/app.ts', kind: 'update', diff: DIFF }] } }, parentToolUseId: null }));
    p.apply(ev({ type: 'event:message.user', toolUseId: 'item_f', result: { status: 'completed' } }));
    p.apply(ev({ type: 'event:turn.result', subtype: 'completed', durationMs: 820 }));
    const items = p.list();
    expect(items.map((i) => i.kind)).toEqual(['thinking', 'text', 'tool', 'tool', 'turn']);
    expect(items[0]).toMatchObject({ kind: 'thinking', data: { text: 'Смотрю папку.' } });
    expect(items[1]).toMatchObject({ kind: 'text', data: { text: 'В папке два файла.' } });
    expect(items[2]).toMatchObject({ kind: 'tool', data: { tool: 'shell', kind: 'command', title: 'ls -la', status: 'done', result: { output: 'README.md\n', exitCode: 0, durationMs: 15 } } });
    // правка Codex: kind file_change, заголовок — путь из changes[0], хунки — из unified diff сервером (окно LCS не делает)
    const patch = items[3]!;
    expect(patch.kind === 'tool' && patch.data).toMatchObject({ tool: 'apply_patch', kind: 'file_change', title: 'src/app.ts', status: 'done' });
    const edit = patch.kind === 'tool' ? patch.data.edit : undefined;
    expect(edit).toMatchObject({ path: 'src/app.ts', added: 1, removed: 1 });
    expect(edit).not.toHaveProperty('truncated');
    expect(edit?.hunks[0]).toMatchObject({ oldStart: 10, oldLines: 7, newStart: 10, newLines: 7, lines: [
      { t: 'ctx', text: 'export function greet(name: string) {' },
      { t: 'del', text: '  return `Привет, ${name}`;' },
      { t: 'add', text: '  return `Привет, ${name}!`;' },
      { t: 'ctx', text: '}' },
    ] });
    expect(items[4]).toMatchObject({ kind: 'turn', data: { interrupted: false, isError: false, durationMs: 820 } });
  });

  it('карточка Codex с вариантами и правкой → сигнал всем; решение → элемент permission с инструментом; харнес закрыл — timeout', () => {
    const p = new Projector();
    expect(p.apply(ev({ type: 'event:permission.request', requestId: 'r1', toolName: 'shell', input: { command: 'rm -rf dist' }, kind: 'command', title: 'Команда удаляет файлы', options: [{ id: 'accept', label: 'Разрешить' }, { id: 'decline', label: 'Отклонить' }] }))).toMatchObject({ signal: true });
    expect(p.apply(ev({ type: 'event:permission.result', requestId: 'r1', behavior: 'allow' })).item).toMatchObject({ kind: 'permission', data: { behavior: 'allow', toolName: 'shell' } });
    p.apply(ev({ type: 'event:permission.request', requestId: 'r2', toolName: 'apply_patch', input: { changes: 1 }, kind: 'file_change', title: 'Правка файлов', diffs: [{ path: 'src/app.ts', diff: DIFF }] }));
    expect(p.apply(ev({ type: 'event:permission.result', requestId: 'r2', behavior: 'timeout', reason: 'Codex закрыл запрос' })).item).toMatchObject({ kind: 'permission', data: { behavior: 'timeout', toolName: 'apply_patch', reason: 'Codex закрыл запрос' } });
    expect(p.list().map((i) => i.kind)).toEqual(['permission', 'permission']);
  });

  it('упавший ход: итог с ошибкой и кодом причины', () => {
    const p = new Projector();
    p.apply(ev({ type: 'event:turn.result', subtype: 'failed', result: 'лимит исчерпан (UsageLimitExceeded)', isError: true }));
    expect(p.list()[0]).toMatchObject({ kind: 'turn', data: { isError: true, error: 'лимит исчерпан (UsageLimitExceeded)' } });
  });
});

describe('проектор на кадрах ACP', () => {
  it('обзор Gemini: размышления текстом, текст, run_shell_command, write_file с дифом из content.diff, итог с остановкой', () => {
    const p = new Projector();
    p.delta(seq++, 'thinking', 'Смотрю');
    p.apply(ev({ type: 'event:message.assistant', messageId: 'acp_1', block: { type: 'thinking', thinking: 'Смотрю' }, parentToolUseId: null }));
    p.delta(seq++, 'text', 'Привет');
    p.apply(ev({ type: 'event:message.assistant', messageId: 'acp_2', block: { type: 'text', text: 'Привет' }, parentToolUseId: null }));
    p.delta(seq++, 'input_json', '', 'run_shell_command');
    p.apply(ev({ type: 'event:message.assistant', messageId: 'call_1', block: { type: 'tool_use', id: 'call_1', name: 'run_shell_command', input: { command: 'ls' } }, parentToolUseId: null }));
    p.apply(ev({ type: 'event:message.user', toolUseId: 'call_1', result: { output: 'README.md', exitCode: 0 } }));
    p.delta(seq++, 'input_json', '', 'write_file');
    p.apply(ev({ type: 'event:message.assistant', messageId: 'call_2', block: { type: 'tool_use', id: 'call_2', name: 'write_file', input: { file_path: 'src/app.ts', content: 'новый текст', diff: { path: 'src/app.ts', oldText: 'export const a = 1;\n', newText: 'export const a = 2;\n' } } }, parentToolUseId: null }));
    p.apply(ev({ type: 'event:message.user', toolUseId: 'call_2', result: { written: true } }));
    // контекст и итог (usage_update → session.usage; stopReason end_turn → успех)
    expect(p.apply(ev({ type: 'event:session.usage', used: 900, size: 1_000_000, costUsd: 0.001 }))).toMatchObject({ signal: true });
    p.apply(ev({ type: 'event:turn.result', subtype: 'success', totalCostUsd: 0.001, durationMs: 1500 }));
    const items = p.list();
    expect(items.map((i) => i.kind)).toEqual(['thinking', 'text', 'tool', 'tool', 'turn']);
    expect(items[2]).toMatchObject({ kind: 'tool', data: { tool: 'run_shell_command', kind: 'command', title: 'ls', status: 'done' } });
    const write = items[3]!;
    expect(write.kind === 'tool' && write.data).toMatchObject({ tool: 'write_file', kind: 'file_change', title: 'src/app.ts', status: 'done' });
    const edit = write.kind === 'tool' ? write.data.edit : undefined;
    expect(edit).toMatchObject({ path: 'src/app.ts', added: 1, removed: 1 });
    expect(edit?.hunks[0]?.lines).toEqual([{ t: 'del', text: 'export const a = 1;' }, { t: 'add', text: 'export const a = 2;' }]);
    expect(items[4]).toMatchObject({ kind: 'turn', data: { costUsd: 0.001, durationMs: 1500, isError: false } });
  });

  it('карточка ACP: kind по инструменту, заголовок из ввода; вариативные имена чужих агентов — общим «tool»', () => {
    expect(toolKind('shell')).toBe('command');
    expect(toolKind('run_shell_command')).toBe('command');
    expect(toolKind('apply_patch')).toBe('file_change');
    expect(toolKind('write_file')).toBe('file_change');
    expect(toolKind('replace')).toBe('file_change');
    expect(toolKind('mcp__serena__find_symbol')).toBe('mcp');
    expect(toolKind('collabAgentToolCall')).toBeUndefined();
    expect(cardTitle('shell', { command: 'npm test -- --watch\nвтороя строка' })).toBe('npm test -- --watch');
    expect(cardTitle('apply_patch', { changes: [{ path: 'a/b.ts' }, { path: 'c.ts' }] })).toBe('a/b.ts');
    expect(cardTitle('webSearch', { query: 'x' })).toBe('webSearch');
  });
});

describe('unified diff → хунки', () => {
  it('заголовки @@ задают номера, строки — контекст/удаление/добавление; служебные строки пропускаются; несколько хунков', () => {
    const e = unifiedEdit('src/x.ts', '--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -10,2 +10,3 @@\n+d\n e\n f\n');
    expect(e.added).toBe(2);
    expect(e.removed).toBe(1);
    expect(e.hunks).toHaveLength(2);
    expect(e.hunks[0]).toMatchObject({ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [{ t: 'ctx', text: 'a' }, { t: 'del', text: 'b' }, { t: 'add', text: 'B' }, { t: 'ctx', text: 'c' }] });
    expect(e.hunks[1]).toMatchObject({ oldStart: 10, lines: [{ t: 'add', text: 'd' }, { t: 'ctx', text: 'e' }, { t: 'ctx', text: 'f' }] });
    // без заголовков — одним хунком от первой строки; пустой диф — без хунков
    expect(unifiedEdit('p', '-a\n+b\n').hunks[0]?.lines).toEqual([{ t: 'del', text: 'a' }, { t: 'add', text: 'b' }]);
    expect(unifiedEdit('p', '')).toEqual({ path: 'p', hunks: [], added: 0, removed: 0 });
  });

  it('тяжёлый диф обрезается с truncated (лимит байт на правку)', () => {
    const big = Array.from({ length: 60_000 }, (_, i) => `+строка ${i} ${'x'.repeat(60)}`).join('\n');
    const e = unifiedEdit('big.ts', `@@ -0,0 +1,60000 @@\n${big}`);
    expect(e.truncated).toBe(true);
    expect(e.hunks.length).toBeLessThan(1);
  });
});
