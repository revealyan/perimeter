// Реестр харнесов (H0.3): что уходит в hello.harnesses и чем судит session.new {harness}.
import { describe, expect, it } from 'vitest';
import { harnessInfoSchema } from '@perimeter/protocol';
import { HarnessRegistry, type HarnessRegistryDeps } from './registry.js';
import { CLAUDE_CAPS, CODEX_CAPS, GEMINI_CAPS, capsOf, harnessName } from './caps.js';

const calls: Array<[string, string[]]> = [];
const deps = (env: NodeJS.ProcessEnv, answers: Record<string, { code: number | null; stdout: string; stderr: string }> = {}): HarnessRegistryDeps => ({
  env,
  sdkVersion: () => '0.1.9',
  run: async (cmd, args) => {
    calls.push([cmd, args]);
    const key = [cmd, ...args].join(' ');
    const hit = Object.entries(answers).find(([prefix]) => key.startsWith(prefix));
    return hit ? hit[1] : { code: 1, stdout: '', stderr: 'не запускается' };
  },
});

describe('HarnessRegistry', () => {
  it('list() без запуска процессов: Claude установлен (бинарь SDK), Codex и Gemini — только с явной переменной', () => {
    const none = new HarnessRegistry(deps({})).list();
    expect(none.map((h) => [h.id, h.installed, h.version])).toEqual([['claude', true, undefined], ['codex', false, undefined], ['gemini', false, undefined]]);
    expect(calls).toHaveLength(0);
    const own = new HarnessRegistry(deps({ PERIMETER_CODEX_BIN: 'node "/tmp/fake codex.mjs"', PERIMETER_GEMINI_BIN: 'gemini' })).list();
    expect(own.map((h) => [h.id, h.installed, h.detail])).toEqual([
      ['claude', true, "Agent SDK 0.1.9 · обновляется вместе с supervisor'ом"],
      ['codex', true, 'до установщика — из PERIMETER_CODEX_BIN'],
      ['gemini', true, 'до установщика — из PERIMETER_GEMINI_BIN'],
    ]);
    // «node "путь с пробелом"» → ['node', 'путь с пробелом'] — как splitCmd у resolveClaudeBin
    expect(new HarnessRegistry(deps({ PERIMETER_CODEX_BIN: 'node "/tmp/fake codex.mjs"' })).binOf('codex')).toEqual(['node', '/tmp/fake codex.mjs']);
  });

  it('всё, что отдаёт реестр, проходит схему hello.harnesses', () => {
    for (const h of new HarnessRegistry(deps({ PERIMETER_GEMINI_BIN: 'gemini' })).list()) {
      const r = harnessInfoSchema.safeParse(h);
      expect(r.success, `${h.id}: ${r.success ? '' : r.error.message}`).toBe(true);
    }
  });

  it('get: известные — по id, незнакомые (acp:* до среза 6, опечатка) — undefined', () => {
    const reg = new HarnessRegistry(deps({}));
    expect(reg.get('codex')?.caps).toEqual(CODEX_CAPS);
    expect(reg.get('acp:opencode')).toBeUndefined();
    expect(reg.get('клод')).toBeUndefined();
  });

  it('refresh(): версии — из --version каждого установленного; Claude не запустился → installed: false; не установленных не трогает', async () => {
    calls.length = 0;
    const reg = new HarnessRegistry(deps({ PERIMETER_CLAUDE_BIN: 'claude', PERIMETER_CODEX_BIN: 'node fake.mjs' }, {
      'node fake.mjs --version': { code: 0, stdout: '', stderr: 'codex-cli 0.174.0\n' },
      'claude --version': { code: 0, stdout: '2.1.337 (Claude Code)\n', stderr: '' },
    }));
    const got = await reg.refresh();
    expect(got.map((h) => [h.id, h.installed, h.version])).toEqual([['claude', true, '2.1.337'], ['codex', true, '0.174.0'], ['gemini', false, undefined]]);
    expect(reg.get('claude')?.version).toBe('2.1.337');
    // gemini без переменной — процесс не поднимали
    expect(calls.map(([c, a]) => [c, ...a].join(' ')).sort()).toEqual(['claude --version', 'node fake.mjs --version']);

    const dead = new HarnessRegistry(deps({ PERIMETER_CLAUDE_BIN: 'claude' }, { 'claude --version': { code: null, stdout: '', stderr: 'ENOENT' } }));
    const after = await dead.refresh();
    expect(after[0]).toMatchObject({ id: 'claude', installed: false });
    expect(after[0]!.version).toBeUndefined();
    // список после refresh — тот же, что list()
    expect(dead.list()).toEqual(after);
  });
});

describe('способности', () => {
  it('имена и способности по id; acp:<id> — имя агента и способности как у Gemini (тот же адаптер ACP)', () => {
    expect(['claude', 'codex', 'gemini', 'acp:opencode'].map(harnessName)).toEqual(['Claude Code', 'Codex', 'Gemini CLI', 'opencode']);
    expect(capsOf('claude')).toBe(CLAUDE_CAPS);
    expect(capsOf('acp:opencode')).toBe(GEMINI_CAPS);
  });

  it('Claude — по нынешнему поведению движка: карточки, очередь CLI, сжатие репликой, fork и чужие транскрипты', () => {
    expect(CLAUDE_CAPS).toMatchObject({
      topology: 'process-per-session', nativeIdAtOpen: false, queue: 'cli', permissions: 'cards', permissionOptions: true,
      questions: true, modes: 'claude', effortFromProvider: false, contextBreakdown: true, compactNow: true, compactWindow: true,
      compactTrigger: 'message', cost: true, limits: true, turnDiff: false, plan: true, childThreads: false, rulesFiles: ['CLAUDE.md'], reasoning: 'text',
    });
  });

  it('Codex и Gemini расходятся с Claude там, где расходятся разборы: очередь, разрешения, деньги, диф', () => {
    expect(CODEX_CAPS).toMatchObject({ topology: 'server-per-account', nativeIdAtOpen: true, queue: 'steer', permissions: 'policy', modes: 'policy', effortFromProvider: true, contextBreakdown: false, compactTrigger: 'rpc', cost: false, turnDiff: true, childThreads: true, rulesFiles: ['AGENTS.md'], reasoning: 'summary' });
    expect(GEMINI_CAPS).toMatchObject({ topology: 'server-per-account', nativeIdAtOpen: true, fork: false, queue: 'client', permissions: 'acp', modes: 'acp', cost: true, limits: false, turnDiff: false, plan: false, rulesFiles: ['GEMINI.md'] });
  });
});
