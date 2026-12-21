// Картинка из транскрипта по требованию (ЭП-7, копия.findToolResultImage из спеки беты supervisor/src/transcript.spec.ts):
// синтетический jsonl во временной папке, картинка — буквенная base64-заглушка (QUJD = «ABC»), как пишет CLI.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findToolResultImage } from './transcript.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'host-img-')); dirs.push(d); return d; };
const file = (lines: unknown[]) => { const f = join(dir(), 't.jsonl'); writeFileSync(f, lines.map((l) => `${JSON.stringify(l)}\n`).join(''), 'utf8'); return f; };
const call = { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/a.png' } }] } };
const block = (toolUseId: string, data: string, media = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type: media, data } });

describe('вырезанная картинка достаётся из транскрипта по требованию (findToolResultImage)', () => {
  it('Read картинки: как пишет CLI — блок в tool_result.content и дубль в toolUseResult; берётся data URL', async () => {
    const f = file([
      { type: 'user', message: { role: 'user', content: 'покажи' } },
      call,
      { type: 'user', toolUseResult: { type: 'image', file: { base64: 'QUJD', type: 'image/png', originalSize: 3 } }, message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result', content: [block('toolu_1', 'QUJD', 'image/jpeg')] }] } },
    ]);
    expect(await findToolResultImage(f, 'toolu_1')).toBe('data:image/jpeg;base64,QUJD');
  });
  it('блока в content нет (только toolUseResult.file) — берётся оттуда', async () => {
    const f = file([
      call,
      { type: 'user', toolUseResult: { type: 'image', file: { base64: 'QUJD', type: 'image/webp' } }, message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result', content: [{ type: 'text', text: 'картинка' }] }] } },
    ]);
    expect(await findToolResultImage(f, 'toolu_1')).toBe('data:image/webp;base64,QUJD');
  });
  it('нет такого вызова, нет файла, картинки в результате нет, битая строка — null', async () => {
    const f = file([
      call,
      'не json — строка с toolu_1 внутри: { "toolUseId": "toolu_1" }',
      { type: 'user', toolUseResult: { stdout: 'ok' }, message: { role: 'user', content: [{ tool_use_id: 'toolu_2', type: 'tool_result', content: [{ type: 'text', text: 'ок' }] }] } },
    ]);
    expect(await findToolResultImage(f, 'toolu_2')).toBeNull(); // вызов есть, картинки нет
    expect(await findToolResultImage(f, 'toolu_nope')).toBeNull();
    expect(await findToolResultImage(join(dir(), 'нет.jsonl'), 'toolu_1')).toBeNull();
  });
});
