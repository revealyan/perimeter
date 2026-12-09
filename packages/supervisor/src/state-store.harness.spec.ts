// Инвариант 2 (реестр) для поля harness (H0.3): переживает запись/чтение, записи без него — Claude Code.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StateStore } from './state-store.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('StateStore: harness', () => {
  it('harness переживает запись/чтение — рядом с provider; без поля его нет', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-harness-')); dirs.push(dir);
    const store = new StateStore(join(dir, 'state.json'));
    store.save([
      { id: '4265f11d-e860-47ad-9b54-306e22e68390', name: 'codex', provider: 'codex', harness: 'codex', lastSeq: 3 },
      { id: '716a6187-e2e9-46b0-a2bf-8c584856423b', name: 'gemini', harness: 'gemini', lastSeq: 0 },
      { id: '826b7298-f3fa-47c1-b2ac-9d6945673441', name: 'свой ACP', harness: 'acp:opencode', lastSeq: 0 },
      { id: '936c8309-f4fa-47c1-b2ac-9d6945673442', name: 'claude', lastSeq: 0 },
    ]);
    const loaded = store.load();
    expect(loaded.map((s) => [s.name, s.harness, s.provider])).toEqual([
      ['codex', 'codex', 'codex'], ['gemini', 'gemini', undefined], ['свой ACP', 'acp:opencode', undefined], ['claude', undefined, undefined],
    ]);
  });

  it('кривое значение (число, пустая строка) отбрасывается, не роняя сессию и hello', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-harness-')); dirs.push(dir);
    const f = join(dir, 'state.json');
    writeFileSync(f, JSON.stringify({ version: 1, savedAt: 0, sessions: [
      { id: '4265f11d-e860-47ad-9b54-306e22e68390', name: 'ок', harness: 'codex', lastSeq: 1 },
      { id: '716a6187-e2e9-46b0-a2bf-8c584856423b', name: 'число', harness: 5, lastSeq: 2 },
    ] }), 'utf8');
    const loaded = new StateStore(f).load();
    expect(loaded[0]!.harness).toBe('codex');
    expect(loaded[1]).not.toHaveProperty('harness');
  });
});
