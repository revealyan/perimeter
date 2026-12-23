// Сквозные сабагенты по аккаунтам: проверки делегирования, ожидание воркера, read-only обёртка.
import { describe, expect, it, vi } from 'vitest';
import { SessionManager, type SpawnInfo } from './session/manager.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { ProfileRegistry } from './profiles.js';
import { isWriteTool, wrapReadonly } from './session/sdk.js';
import {
  createDelegateServerConfig, delegateRun, delegateValidate, makeWorktree, waitChildResult, watchArgsSchema, watchReleaseTool, worktreeChanges,
  DelegatePrefsStore, DELEGATE_TOOL, WATCH_TOOL, WATCH_TOOL_DESCRIPTION, WATCH_TOOL_NAME,
  GITHUB_SUBSCRIBE_TOOL, GITHUB_SUBSCRIBE_TOOL_DESCRIPTION, GITHUB_SUBSCRIBE_TOOL_NAME, githubSubscribeArgsSchema, githubSubscribeTool,
  type DelegateDeps,
} from './delegate.js';
import type { HookEvent } from '@perimeter/protocol';
import type { GitRunner } from './storage.js';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Фабрика-мок: возвращает QueryLike (генератор сценария + interrupt). */
function queryLike(script: (hooks: EngineHooks) => AsyncGenerator<SdkMsg>) {
  return (_input: AsyncIterable<SdkUserInput>, hooks: EngineHooks) => {
    const g = script(hooks);
    return {
      [Symbol.asyncIterator]: () => g,
      interrupt: async () => undefined,
      close: async () => { /* генератор доедет сам */ },
    };
  };
}

/** git-фейк: по умолчанию «не репозиторий» (иначе тест создал бы настоящий worktree в живом репо). */
const noGit: GitRunner = async (args) => ({ code: 1, stdout: '', stderr: String(args[0]), timedOut: false });

/** Реестр: yan может делегировать, zai — воркер. Фабрика-шпион пишет, с чем её звали. */
function setup(script: (hooks: EngineHooks) => AsyncGenerator<SdkMsg> = async function* () {}, git: GitRunner = noGit) {
  const manager = new SessionManager();
  const profiles = new ProfileRegistry([
    { name: 'yan', delegate: true },
    { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]' },
  ]);
  const factoryCalls: Array<{ sess: SpawnInfo & { parentSessionId?: string; editable?: boolean }; id: string }> = [];
  const deps: DelegateDeps = {
    manager,
    profiles,
    factoryFor: (sess, id) => {
      factoryCalls.push({ sess: { ...sess }, id });
      return queryLike(script);
    },
    resumeFactory: () => queryLike(script),
    git,
  };
  return { manager, profiles, deps, factoryCalls };
}

/** Сценарий воркера: init → текст → result (успешный ход). Каждый вызов — свежий генератор
 *  (один общий на модуль делился бы между родителем и воркером). */
function workerScript(hooks: EngineHooks): AsyncGenerator<SdkMsg> {
  void hooks;
  return (async function* () {
    yield { type: 'system', subtype: 'init', tools: ['Read'], mcp_servers: [], model: 'glm-5.3[1m]', permissionMode: 'default' } as SdkMsg;
    await sleep(40);
    yield { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Обзор готов: три панели, всё живое.' }] } } as SdkMsg;
    yield { type: 'result', subtype: 'success', total_cost_usd: 0.01, num_turns: 2, duration_ms: 40 } as SdkMsg;
    await sleep(2000);
  })();
}

describe('delegateValidate', () => {
  it('нет родителя / глубина / тумблер / неизвестный аккаунт', async () => {
    const { manager, profiles, deps } = setup();
    const parentId = manager.create({ name: 'родитель', cwd: process.cwd(), profile: 'yan', factory: queryLike(workerScript) });

    expect(delegateValidate(deps, 'нет-uuid', 'zai')).toEqual({ ok: false, error: expect.stringContaining('DELEGATE_NO_CALLER') });

    // воркер не делегирует дальше (глубина 1)
    const child = manager.create({ name: 'воркер', cwd: process.cwd(), profile: 'zai', parentSessionId: parentId, agentOf: DELEGATE_TOOL, factory: queryLike(workerScript) });
    expect(delegateValidate(deps, child, 'zai').ok).toBe(false);

    // тумблер выключен у аккаунта без записи delegate
    const off = manager.create({ name: 'клод', cwd: process.cwd(), profile: 'zai', factory: queryLike(workerScript) });
    const v = delegateValidate(deps, off, 'zai');
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain('DELEGATE_DISABLED');

    // базовый аккаунт валиден как цель
    expect(delegateValidate(deps, parentId, profiles.baseName() ?? 'default').ok).toBe(true);
    // модель могла написать displayName — понимаем и его, и начало имени
    const v2 = delegateValidate(deps, parentId, 'z.ai · GLM');
    expect(v2.ok).toBe(true);
    if (v2.ok) expect(v2.account).toBe('zai');
    expect(delegateValidate(deps, parentId, 'za').ok).toBe(true);
    const bad = delegateValidate(deps, parentId, 'nope');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('UNKNOWN_PROFILE');
  });
});

describe('delegateRun (асинхронный: родитель не блокируется)', () => {
  /** git-фейк живого репо: worktree add проходит, в копии есть правки. */
  const repoGit: GitRunner = async (args) => {
    const a = args.join(' ');
    if (a === 'rev-parse --is-inside-work-tree') return { code: 0, stdout: 'true\n', stderr: '', timedOut: false };
    if (a === 'rev-parse --show-toplevel') return { code: 0, stdout: '/repo\n', stderr: '', timedOut: false };
    if (a.startsWith('rev-parse --git-path')) return { code: 0, stdout: '/repo/.git/info/exclude\n', stderr: '', timedOut: false };
    if (a.startsWith('worktree add')) return { code: 0, stdout: '', stderr: '', timedOut: false };
    if (a === 'status --porcelain=v1') return { code: 0, stdout: ' M a.ts\n?? b.ts\n', stderr: '', timedOut: false };
    if (a === 'diff --shortstat') return { code: 0, stdout: ' 1 file changed, 2 insertions(+), 1 deletion(-)\n', stderr: '', timedOut: false };
    if (a === 'diff --cached --shortstat') return { code: 0, stdout: '', stderr: '', timedOut: false };
    return { code: 1, stdout: '', stderr: `нет команды: ${a}`, timedOut: false };
  };

  it('инструмент отвечает сразу («запущен»); итог воркера приходит родителю сообщением', async () => {
    const parentInputs: string[] = [];
    const capture = (input: AsyncIterable<SdkUserInput>) => {
      void (async () => {
        for await (const m of input) {
          const c = m.message.content;
          parentInputs.push(typeof c === 'string' ? c : JSON.stringify(c));
        }
      })().catch(() => undefined);
    };
    const { manager, deps, factoryCalls } = setup(workerScript, repoGit);
    const parentId = manager.create({
      name: 'главная', cwd: '/repo/app', profile: 'yan', projectId: 'p1',
      factory: (input, hooks) => { capture(input); return queryLike(workerScript)(input, hooks); },
    });

    const res = await delegateRun(deps, parentId, { account: 'zai', prompt: 'почини тесты', name: 'ремонт' });
    // инструмент вернулся мгновенно — ход родителя не ждёт воркера
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('запущен');
    expect(res.content[0]!.text).toContain('Не жди');

    // воркер создан правильно: worktree, editable, проект наследуется; у родителя нет явного режима — воркер
    // получает тот же серверный дефолт, что и родитель (своего не задаём)
    const child = factoryCalls.at(-1)!;
    expect(child.sess.cwd?.replaceAll(String.fromCharCode(92), '/')).toMatch(/\/repo\/\.perimeter\/wt\/[0-9a-f]{8}$/);
    expect(child.sess.editable).toBe(true);
    expect(child.sess.permissionMode).toBeUndefined();
    const info = manager.get(child.id);
    expect(info?.parentSessionId).toBe(parentId);
    expect(info?.agentOf).toBe(DELEGATE_TOOL);
    expect(info?.projectId).toBe('p1');
    expect(info?.name).toBe('ремонт');

    // сценарий воркера (~40 мс) закончился → родителю приехало сообщение с итогом и сводкой правок
    for (let i = 0; i < 40 && parentInputs.length === 0; i++) await sleep(50);
    expect(parentInputs[0]).toContain('воркер «ремонт» · zai');
    expect(parentInputs[0]).toContain('Обзор готов');
    expect(parentInputs[0]).toContain('git merge perimeter/w-');
  });

  it('вне git: воркер read-only в общей папке (editable нет, default)', async () => {
    const { manager, deps, factoryCalls } = setup(workerScript); // noGit
    const parentId = manager.create({ name: 'главная', cwd: 'C:\\docs', profile: 'yan', factory: queryLike(workerScript) });
    const res = await delegateRun(deps, parentId, { account: 'zai', prompt: 'обзор' });
    expect(res.content[0]!.text).toContain('запущен');
    const child = factoryCalls.at(-1)!;
    expect(child.sess.cwd).toBe('C:\\docs');
    expect(child.sess.editable).toBeUndefined();
    expect(child.sess.permissionMode).toBe('default');
  });
});

describe('аккаунт и режим сабагента (10.12): без явного указания — как у родителя', () => {
  /** git-фейк живого репо: worktree add проходит, копия чистая. */
  const repoGit: GitRunner = async (args) => {
    const a = args.join(' ');
    if (a === 'rev-parse --is-inside-work-tree') return { code: 0, stdout: 'true\n', stderr: '', timedOut: false };
    if (a === 'rev-parse --show-toplevel') return { code: 0, stdout: '/repo\n', stderr: '', timedOut: false };
    if (a.startsWith('rev-parse --git-path')) return { code: 0, stdout: '/repo/.git/info/exclude\n', stderr: '', timedOut: false };
    if (a.startsWith('worktree add')) return { code: 0, stdout: '', stderr: '', timedOut: false };
    if (a === 'status --porcelain=v1') return { code: 0, stdout: '', stderr: '', timedOut: false };
    return { code: 1, stdout: '', stderr: `нет команды: ${a}`, timedOut: false };
  };

  it('без account воркер идёт под аккаунтом родителя и в его режиме («Авто» у родителя — «Авто» у воркера)', async () => {
    const { manager, deps, factoryCalls } = setup(workerScript, repoGit);
    const parentId = manager.create({ name: 'главная', cwd: '/repo/app', profile: 'yan', permissionMode: 'auto', factory: queryLike(workerScript) });
    const res = await delegateRun(deps, parentId, { prompt: 'обзор' });
    expect(factoryCalls.at(-1)!.sess.profile).toBe(deps.profiles.internal('yan'));
    expect(factoryCalls.at(-1)!.sess.permissionMode).toBe('auto');
    expect(factoryCalls.at(-1)!.sess.editable).toBe(true);
    expect(res.content[0]!.text).toContain('под аккаунтом этой сессии');
    expect(res.content[0]!.text).not.toContain('нет серверов родителя');
  });

  it('в настройках выбран другой аккаунт — без account воркер идёт под ним, режим как у родителя; недостающие серверы — со ссылкой', async () => {
    const { manager, deps, factoryCalls } = setup(workerScript, repoGit);
    deps.prefs = new DelegatePrefsStore();
    deps.prefs.set({ account: 'zai' });
    deps.mcpNamesOf = (name) => (name === 'yan' ? ['figma', 'git'] : name === 'zai' ? ['git'] : []);
    const parentId = manager.create({ name: 'главная', cwd: '/repo/app', profile: 'yan', permissionMode: 'auto', factory: queryLike(workerScript) });
    const res = await delegateRun(deps, parentId, { prompt: 'обзор' });
    expect(factoryCalls.at(-1)!.sess.profile).toBe('zai');
    expect(factoryCalls.at(-1)!.sess.permissionMode).toBe('auto');
    expect(res.content[0]!.text).toContain('на аккаунте zai');
    expect(res.content[0]!.text).toContain('нет серверов родителя: figma');
    expect(res.content[0]!.text).toContain('perimeter://settings/env');
    // на том же аккаунте, что родитель, — серверы те же, предупреждать не о чем
    expect(res.content[0]!.text).not.toContain('нет серверов родителя: git');
  });

  it('явный account в вызове важнее настройки', async () => {
    const { manager, deps, factoryCalls } = setup(workerScript, repoGit);
    deps.prefs = new DelegatePrefsStore();
    deps.prefs.set({ account: 'zai' });
    const parentId = manager.create({ name: 'главная', cwd: '/repo/app', profile: 'yan', factory: queryLike(workerScript) });
    await delegateRun(deps, parentId, { account: 'yan', prompt: 'обзор' });
    expect(factoryCalls.at(-1)!.sess.profile).toBe(deps.profiles.internal('yan'));
  });

  it('режим из настроек важнее родительского; без настройки у родителя без явного режима — серверный дефолт, как у него', async () => {
    const { manager, deps, factoryCalls } = setup(workerScript, repoGit);
    deps.prefs = new DelegatePrefsStore();
    deps.prefs.set({ mode: 'acceptEdits' });
    const loud = manager.create({ name: 'авто', cwd: '/repo/app', profile: 'yan', permissionMode: 'auto', factory: queryLike(workerScript) });
    await delegateRun(deps, loud, { prompt: 'обзор' });
    expect(factoryCalls.at(-1)!.sess.permissionMode).toBe('acceptEdits');
    deps.prefs.set({ mode: null });
    const quiet = manager.create({ name: 'тихая', cwd: '/repo/app', profile: 'yan', factory: queryLike(workerScript) });
    await delegateRun(deps, quiet, { prompt: 'обзор' });
    expect(factoryCalls.at(-1)!.sess.permissionMode).toBeUndefined();
  });

  it('в настройках аккаунт, которого нет, — ошибка с подсказкой, где поправить; «как у родителя» — аккаунт родителя', () => {
    const { manager, deps } = setup();
    deps.prefs = new DelegatePrefsStore();
    deps.prefs.set({ account: 'ghost' });
    const parentId = manager.create({ name: 'род', profile: 'yan', factory: queryLike(workerScript) });
    const bad = delegateValidate(deps, parentId);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('настройках сабагентов');
    deps.prefs.set({ account: null });
    const ok = delegateValidate(deps, parentId);
    expect(ok.ok && ok.account).toBe('yan');
  });

  it('вне git воркер read-only: режим «спрашивать», даже если родитель в «Авто»', async () => {
    const { manager, deps, factoryCalls } = setup(workerScript); // noGit
    const parentId = manager.create({ name: 'главная', cwd: 'C:\\docs', profile: 'yan', permissionMode: 'auto', factory: queryLike(workerScript) });
    const res = await delegateRun(deps, parentId, { prompt: 'обзор' });
    expect(factoryCalls.at(-1)!.sess.editable).toBeUndefined();
    expect(factoryCalls.at(-1)!.sess.permissionMode).toBe('default');
    expect(res.content[0]!.text).toContain('только чтение');
  });

  it('хранилище настроек: файл читается, запись атомарная, null — «как у родителя»', () => {
    const dir = mkdtempSync(join(tmpdir(), 'delegate-'));
    const file = join(dir, 'delegate.json');
    writeFileSync(file, JSON.stringify({ account: 'zai', mode: null }));
    const store = new DelegatePrefsStore(file);
    expect(store.get()).toEqual({ account: 'zai', mode: null });
    expect(store.set({ mode: 'auto' })).toEqual({ account: 'zai', mode: 'auto' });
    expect(store.set({ account: null })).toEqual({ account: null, mode: 'auto' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ account: null, mode: 'auto' });
    // битый файл — не падаем: «как у родителя»
    writeFileSync(file, '{ не json');
    expect(new DelegatePrefsStore(file).get()).toEqual({ account: null, mode: null });
    expect(new DelegatePrefsStore(join(dir, 'нет-файла.json')).get()).toEqual({ account: null, mode: null });
  });
});

describe('waitChildResult', () => {
  it('dead воркера до хода — неудача с причиной', async () => {
    const { manager } = setup();
    const parentId = manager.create({ name: 'род', cwd: process.cwd(), profile: 'yan', factory: queryLike(async function* () {}) });
    const childId = manager.create({ name: 'воркер', cwd: process.cwd(), profile: 'zai', parentSessionId: parentId, factory: queryLike(async function* () {}) });
    const wait = waitChildResult(manager, childId, { timeoutMs: 2000 });
    await sleep(50);
    await manager.stop(childId); // событие dead приходит уже под подпиской
    const out = await wait;
    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') expect(out.reason).toContain('остановлен');
  });
});

describe('watch_release (23.12): второй инструмент сервера perimeter — слежение за релизом', () => {
  it('обработчик напрямую: ставит сторожа для сессии-клиента и отвечает «следит» (без ожидания); повторно — «уже слежу»; нет сессии — WATCH_NO_CALLER; нет сторожей на сервере — WATCH_UNAVAILABLE; чужая сессия — ошибка с кодом', async () => {
    const { manager, deps } = setup();
    const parentId = manager.create({ name: 'родитель', cwd: process.cwd(), profile: 'yan', factory: queryLike(workerScript) });
    const started: Array<[string, string | undefined]> = [];
    deps.watchers = {
      start: (tag, sid) => {
        started.push([tag, sid]);
        return { ok: true, existing: false, watch: { id: '11111111-1111-4111-8111-111111111111', tag, sessionId: sid, state: 'queued', createdAt: 1, updatedAt: 1 } };
      },
    };
    const res = await watchReleaseTool(deps, parentId, { tag: 'v0.3.37' });
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('Слежу за релизом v0.3.37');
    expect(res.content[0]!.text).toContain('не жди');
    expect(res.content[0]!.text).not.toContain('инструмент'); // модель — не про инструменты, а про то, что делать
    expect(started).toEqual([['v0.3.37', parentId]]);
    // тот же тег — «уже слежу», не ошибка
    deps.watchers = { start: () => ({ ok: true, existing: true, watch: { id: '11111111-1111-4111-8111-111111111111', tag: 'v0.3.37', sessionId: parentId, state: 'running', createdAt: 1, updatedAt: 1 } }) };
    const again = await watchReleaseTool(deps, parentId, { tag: 'v0.3.37' });
    expect(again.isError).toBeUndefined();
    expect(again.content[0]!.text).toContain('уже слежу');
    // сессии нет / сервер без сторожей / тег занят другой сессией — isError с кодом
    expect((await watchReleaseTool(deps, 'нет-сессии', { tag: 'v0.3.37' })).content[0]!.text).toContain('WATCH_NO_CALLER');
    const bare = setup();
    const p2 = bare.manager.create({ name: 'р', cwd: process.cwd(), profile: 'yan', factory: queryLike(workerScript) });
    expect((await watchReleaseTool(bare.deps, p2, { tag: 'v0.3.37' })).content[0]!.text).toContain('WATCH_UNAVAILABLE');
    deps.watchers = { start: () => ({ ok: false, code: 'WATCH_EXISTS', error: 'за тегом v0.3.37 уже следит сессия «другая» — итог придёт туда' }) };
    const busy = await watchReleaseTool(deps, parentId, { tag: 'v0.3.37' });
    expect(busy.isError).toBe(true);
    expect(busy.content[0]!.text).toContain('WATCH_EXISTS: за тегом v0.3.37 уже следит');
  });

  it('аргумент — только тег vX.Y.Z (sha не спрашиваем: run берётся по head_branch); описание велит не следить руками; always_ask — только у делегирования, watch_release — в allowedTools', () => {
    expect(watchArgsSchema.safeParse({ tag: 'v0.3.37' }).success).toBe(true);
    expect(watchArgsSchema.safeParse({ tag: 'v2.0.0-pre.6' }).success).toBe(true);
    expect(watchArgsSchema.safeParse({ tag: '0.3.37' }).success).toBe(false);
    expect(watchArgsSchema.safeParse({ tag: 'v0.3.37', sha: 'a'.repeat(40) }).success).toBe(true); // лишнее поле — не мешает
    expect(watchArgsSchema.safeParse({}).success).toBe(false);
    expect(WATCH_TOOL).toBe('watch_release');
    expect(WATCH_TOOL_NAME).toBe(`mcp__perimeter__${WATCH_TOOL}`);
    expect(WATCH_TOOL_DESCRIPTION).toContain('НЕ запускай relwatch.py');
    expect(WATCH_TOOL_DESCRIPTION).toContain('принести итог в ЭТУ сессию');
    const { deps } = setup();
    const cfg = createDelegateServerConfig(deps, { callerId: '11111111-1111-4111-8111-111111111111' }) as unknown as { tools: unknown; name: string };
    expect(cfg.tools).toEqual([{ name: DELEGATE_TOOL, permission_policy: 'always_ask' }]);
    expect(cfg.name).toBe('perimeter');
  });
});

describe('github_subscribe (23.12): третий инструмент сервера perimeter — события GitHub через вебхук в эту сессию', () => {
  it('обработчик напрямую: подписывает сессию-клиента; созданный секрет в ответ НЕ входит (окно покажет); повторно — «уже подписана»; нет сессии — NO_CALLER; сервер без вебхуков — UNAVAILABLE; ошибка подписки — с кодом', async () => {
    const { manager, deps } = setup();
    const parentId = manager.create({ name: 'родитель', cwd: process.cwd(), profile: 'yan', factory: queryLike(workerScript) });
    const calls: Array<[string, HookEvent[] | undefined]> = [];
    deps.hooks = {
      subscribe: (sid, events) => { calls.push([sid, events]); return { ok: true, value: { created: true, github: { url: 'https://perimeter.example/hooks/github', events: events ?? ['push'], secretConfigured: true, sessionId: sid, secret: 'S'.repeat(43) } } }; },
      get: () => null,
    };
    const res = await githubSubscribeTool(deps, parentId, { events: ['push', 'pull_request'] });
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('Подписал эту сессию на события GitHub: push, pull_request');
    expect(res.content[0]!.text).toContain('https://perimeter.example/hooks/github');
    expect(res.content[0]!.text).not.toContain('S'.repeat(43)); // секрет — не в транскрипт
    expect(res.content[0]!.text).toContain('Сменить секрет');
    expect(calls).toEqual([[parentId, ['push', 'pull_request']]]);
    deps.hooks = { subscribe: () => ({ ok: true, value: { created: false, github: { url: '', events: ['push'], secretConfigured: true, sessionId: parentId } } }), get: () => null };
    const again = await githubSubscribeTool(deps, parentId, {});
    expect(again.isError).toBeUndefined();
    expect(again.content[0]!.text).toContain('уже подписана на события GitHub: push');
    expect(again.content[0]!.text).toContain('Публичный адрес сервера не включён');
    expect((await githubSubscribeTool(deps, 'нет-сессии', {})).content[0]!.text).toContain('GITHUB_HOOKS_NO_CALLER');
    const bare = setup();
    const p2 = bare.manager.create({ name: 'р', cwd: process.cwd(), profile: 'yan', factory: queryLike(workerScript) });
    expect((await githubSubscribeTool(bare.deps, p2, {})).content[0]!.text).toContain('GITHUB_HOOKS_UNAVAILABLE');
    deps.hooks = { subscribe: () => ({ ok: false, code: 'SESSION_NOT_FOUND', error: 'нет сессии' }), get: () => null };
    const bad = await githubSubscribeTool(deps, parentId, {});
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toContain('SESSION_NOT_FOUND: нет сессии');
  });

  it('аргумент — события из списка (1..10) или пусто; имя — mcp__perimeter__github_subscribe; описание: куда смотреть и что секрет не выводится', () => {
    expect(githubSubscribeArgsSchema.safeParse({}).success).toBe(true);
    expect(githubSubscribeArgsSchema.safeParse({ events: ['push'] }).success).toBe(true);
    expect(githubSubscribeArgsSchema.safeParse({ events: ['ping'] }).success).toBe(false);
    expect(githubSubscribeArgsSchema.safeParse({ events: [] }).success).toBe(false);
    expect(GITHUB_SUBSCRIBE_TOOL).toBe('github_subscribe');
    expect(GITHUB_SUBSCRIBE_TOOL_NAME).toBe('mcp__perimeter__github_subscribe');
    expect(GITHUB_SUBSCRIBE_TOOL_DESCRIPTION).toContain('Секрет в сессию не выводится');
    expect(GITHUB_SUBSCRIBE_TOOL_DESCRIPTION).toContain('[github · push · main]');
  });
});

describe('worktree воркера', () => {
  /** git-фейк живого репо: worktree add проходит, в копии есть правки. */
  const repoGit: GitRunner = async (args) => {
    const a = args.join(' ');
    if (a === 'rev-parse --is-inside-work-tree') return { code: 0, stdout: 'true\n', stderr: '', timedOut: false };
    if (a === 'rev-parse --show-toplevel') return { code: 0, stdout: '/repo\n', stderr: '', timedOut: false };
    if (a.startsWith('rev-parse --git-path')) return { code: 0, stdout: '/repo/.git/info/exclude\n', stderr: '', timedOut: false };
    if (a.startsWith('worktree add')) return { code: 0, stdout: '', stderr: '', timedOut: false };
    if (a === 'status --porcelain=v1') return { code: 0, stdout: ' M a.ts\n?? b.ts\n', stderr: '', timedOut: false };
    if (a === 'diff --shortstat') return { code: 0, stdout: ' 1 file changed, 2 insertions(+), 1 deletion(-)\n', stderr: '', timedOut: false };
    if (a === 'diff --cached --shortstat') return { code: 0, stdout: '', stderr: '', timedOut: false };
    return { code: 1, stdout: '', stderr: `нет команды: ${a}`, timedOut: false };
  };

  it('makeWorktree: копия на ветке perimeter/w-*; не-git — null; занятый путь — переиспользование', async () => {
    const wt = await makeWorktree(repoGit, '/repo/sub', '4265f11d-e860-47ad-9b54-306e22e68390');
    expect(wt).toEqual({ path: join('/repo', '.perimeter', 'wt', '4265f11d'), branch: 'perimeter/w-4265f11d' });
    expect(await makeWorktree(noGit, '/tmp', 'x'.repeat(40))).toBeNull();
    const busy: GitRunner = async (args) => {
      const a = args.join(' ');
      if (a === 'rev-parse --is-inside-work-tree') return { code: 0, stdout: 'true\n', stderr: '', timedOut: false };
      if (a === 'rev-parse --show-toplevel') return { code: 0, stdout: '/repo\n', stderr: '', timedOut: false };
      if (a.startsWith('worktree add')) return { code: 128, stdout: '', stderr: 'already exists', timedOut: false };
      return { code: 1, stdout: '', stderr: '', timedOut: false };
    };
    // add занят, но worktree существует → переиспользуем
    const re = await makeWorktree(busy, '/repo', '11111111-2222-4333-8444-555555555555');
    expect(re).toEqual({ path: join('/repo', '.perimeter', 'wt', '11111111'), branch: 'perimeter/w-11111111' });
  });

  it('worktreeChanges: сводка правок словами; чистая копия — null', async () => {
    const text = await worktreeChanges(repoGit, { path: '/repo/.perimeter/wt/x', branch: 'perimeter/w-x' });
    expect(text).toContain('2 файла');
    expect(text).toContain('perimeter/w-x');
    expect(text).toContain('git merge perimeter/w-x');
    const clean: GitRunner = async (args) => (args.join(' ') === 'status --porcelain=v1' ? { code: 0, stdout: '', stderr: '', timedOut: false } : { code: 1, stdout: '', stderr: '', timedOut: false });
    expect(await worktreeChanges(clean, { path: '/x', branch: 'b' })).toBeNull();
  });


});

describe('wrapReadonly (read-only воркер)', () => {
  it('write-семейство — отказ с причиной, inner не зовётся; остальное проходит', async () => {
    const inner = vi.fn(async () => ({ behavior: 'allow' as const }));
    const wrapped = wrapReadonly(inner);
    for (const t of ['Edit', 'MultiEdit', 'Write', 'NotebookEdit']) {
      const r = await wrapped(t, { file_path: '/a' });
      expect(r.behavior).toBe('deny');
      expect(r.message).toContain('read-only');
    }
    expect(inner).not.toHaveBeenCalled();
    expect(isWriteTool('Bash')).toBe(false);
    const ok = await wrapped('Bash', { command: 'ls' });
    expect(ok.behavior).toBe('allow');
    expect(inner).toHaveBeenCalledTimes(1);
  });
});
