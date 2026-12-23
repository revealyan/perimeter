// Субагенты хоста (этап 3.5, ЭП-1): копия спеки беты (supervisor/src/delegate.spec.ts), адаптированная к драйверу —
// проверки, ожидание воркера, аккаунт и режим, хранилище настроек, worktree, read-only обёртка. Механика работает
// с DelegateHost (что ей нужно от драйвера) — здесь его подставной; настоящий драйвер, хост и хаб — delegate-driver.spec.ts.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isWriteTool, wrapReadonly, type EventDraft } from '@perimeter/engine';
import type { SessionSeed } from './driver.js';
import type { GitRunner } from './git.js';
import {
  delegateRun, delegateTool, delegateValidate, makeWorktree, matchAccount, waitChildResult, worktreeChanges, DelegatePrefsStore,
  toolDescription, DELEGATE_ENV, DELEGATE_SERVER, DELEGATE_TOOL, DELEGATE_WAIT_MS, DELEGATE_WATCH_MS,
  type DelegateDeps, type DelegateHost, type DelegateProfiles, type ProfileView,
} from './index.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Временная папка в канонической форме: на Windows os.tmpdir() даёт короткое имя (RUNNER~1), а git — длинное. */
const tmp = (prefix: string): string => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
const id = (n: number): string => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

/** Подставной драйвер: что заводили (seed воркера и промпт), что уходило репликами, подписки наблюдателей. */
interface FakeHost extends DelegateHost {
  seeds: Map<string, SessionSeed>;
  started: Array<{ seed: SessionSeed; prompt: string }>;
  sent: Array<{ id: string; text: string; internal?: boolean }>;
  /** кадр сессии — наблюдателям (как драйвер: dispatch / setState) */
  emit(sessionId: string, draft: EventDraft): void;
}
function fakeHost(): FakeHost {
  const seeds = new Map<string, SessionSeed>();
  const watchers = new Map<string, Set<(d: EventDraft) => void>>();
  const h: FakeHost = {
    seeds, started: [], sent: [],
    seedOf: (sid) => seeds.get(sid),
    startWorker: (seed, prompt) => { seeds.set(seed.id, seed); h.started.push({ seed, prompt }); },
    send: (sid, text, o) => { h.sent.push({ id: sid, text, ...(o.internal ? { internal: true } : {}) }); },
    watch: (sid, fn) => {
      let set = watchers.get(sid);
      if (!set) { set = new Set(); watchers.set(sid, set); }
      set.add(fn);
      const mine = set;
      return () => { mine.delete(fn); if (mine.size === 0) watchers.delete(sid); };
    },
    emit: (sid, draft) => { for (const fn of [...watchers.get(sid) ?? []]) fn(draft); },
  };
  return h;
}

/** Сценарий воркера: пауза → текст → итог (успешный ход); так ведёт себя настоящая сессия через dispatch драйвера. */
function runWorker(h: FakeHost, childId: string, o: { text?: string; ms?: number; turns?: number } = {}): void {
  void (async () => {
    await sleep(o.ms ?? 40);
    h.emit(childId, { type: 'event:message.assistant', messageId: `m-${childId}`, block: { type: 'text', text: o.text ?? 'Обзор готов: три панели, всё живое.' }, parentToolUseId: null });
    h.emit(childId, { type: 'event:turn.result', subtype: 'success', numTurns: o.turns ?? 2, durationMs: 40 });
  })();
}

/** git-фейк: по умолчанию «не репозиторий». */
const noGit: GitRunner = async (args) => ({ code: 1, stdout: '', stderr: String(args[0]), timedOut: false });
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
/** git-фейк живого репо с чистой копией. */
const cleanRepoGit: GitRunner = async (args) => {
  const a = args.join(' ');
  if (a === 'rev-parse --is-inside-work-tree') return { code: 0, stdout: 'true\n', stderr: '', timedOut: false };
  if (a === 'rev-parse --show-toplevel') return { code: 0, stdout: '/repo\n', stderr: '', timedOut: false };
  if (a.startsWith('rev-parse --git-path')) return { code: 0, stdout: '/repo/.git/info/exclude\n', stderr: '', timedOut: false };
  if (a.startsWith('worktree add')) return { code: 0, stdout: '', stderr: '', timedOut: false };
  if (a === 'status --porcelain=v1') return { code: 0, stdout: '', stderr: '', timedOut: false };
  return { code: 1, stdout: '', stderr: `нет команды: ${a}`, timedOut: false };
};

/** Реестр: yan может делегировать, zai (displayName «z.ai · GLM») — воркер; kodex — делегирование выключено. */
const views: ProfileView[] = [
  { name: 'yan' },
  { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]' },
  { name: 'kodex', delegate: false },
];
const profiles: DelegateProfiles = { views: () => views, delegateAllowed: (name) => name === undefined || views.find((p) => p.name === name)?.delegate !== false };

/** Зависимости с подставным драйвером; родитель — сессия yan в /repo/app (или своя cwd). */
function setup(o: { git?: GitRunner; prefs?: DelegatePrefsStore; waitFirstTurn?: boolean; waitMs?: number; noProfiles?: boolean } = {}) {
  const host = fakeHost();
  const deps: DelegateDeps = {
    host,
    ...(o.noProfiles ? {} : { profiles }),
    ...(o.prefs ? { prefs: o.prefs } : {}),
    git: o.git ?? noGit,
    ...(o.waitFirstTurn !== undefined ? { waitFirstTurn: o.waitFirstTurn } : {}),
    ...(o.waitMs !== undefined ? { waitMs: o.waitMs } : {}),
  };
  const parent = (extra: Partial<SessionSeed> = {}): string => {
    const sid = extra.id ?? id(1);
    host.seeds.set(sid, { id: sid, name: 'родитель', cwd: '/repo/app', profile: 'yan', projectId: 'p1', ...extra });
    return sid;
  };
  return { host, deps, parent };
}

describe('delegateValidate', () => {
  it('нет родителя / глубина / тумблер / неизвестный аккаунт', () => {
    const { host, deps, parent } = setup();
    const parentId = parent();
    expect(delegateValidate(deps, 'нет-uuid', 'zai')).toEqual({ ok: false, error: expect.stringContaining('DELEGATE_NO_CALLER') });

    // воркер не делегирует дальше (глубина 1)
    const child = parent({ id: id(2), name: 'воркер', profile: 'zai', parentSessionId: parentId, agentOf: DELEGATE_TOOL });
    expect(delegateValidate(deps, child, 'zai').ok).toBe(false);
    expect(delegateValidate(deps, child, 'zai')).toMatchObject({ error: expect.stringContaining('DELEGATE_DEPTH') });

    // тумблер выключен записью профиля delegate: false
    const off = parent({ id: id(3), name: 'кодекс', profile: 'kodex' });
    const v = delegateValidate(deps, off, 'zai');
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain('DELEGATE_DISABLED');

    // базовый аккаунт (служебный, без профиля) валиден как родитель
    expect(delegateValidate(deps, parent({ id: id(4), profile: undefined }), 'zai')).toEqual({ ok: true, profile: 'zai' });
    // модель могла написать displayName — понимаем и его, и начало имени
    expect(delegateValidate(deps, parentId, 'z.ai · GLM')).toEqual({ ok: true, profile: 'zai' });
    expect(delegateValidate(deps, parentId, 'za')).toEqual({ ok: true, profile: 'zai' });
    const bad = delegateValidate(deps, parentId, 'nope');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('UNKNOWN_PROFILE');
  });

  it('без реестра профилей делегирование всё равно работает (аккаунт один — окружение службы)', () => {
    const { deps, parent } = setup({ noProfiles: true });
    const parentId = parent({ profile: undefined });
    expect(delegateValidate(deps, parentId)).toEqual({ ok: true, profile: undefined });
    expect(delegateValidate(deps, parentId, 'zai')).toMatchObject({ ok: false, error: expect.stringContaining('UNKNOWN_PROFILE') });
  });
});

describe('delegateRun (фон: родитель не блокируется)', () => {
  it('инструмент отвечает сразу («запущен»); итог воркера приходит родителю internal-сообщением', async () => {
    const { host, deps, parent } = setup({ git: repoGit });
    const parentId = parent();
    const res = await delegateRun(deps, parentId, { account: 'zai', prompt: 'почини тесты', name: 'ремонт' });
    // инструмент вернулся мгновенно — ход родителя не ждёт воркера
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('запущен');
    expect(res.content[0]!.text).toContain('Не жди');
    expect(host.sent).toEqual([]); // итог ещё не приехал

    // воркер создан правильно: worktree, editable, проект наследуется; у родителя нет явного режима — воркер
    // получает тот же серверный дефолт, что и родитель (своего не задаём)
    const child = host.started.at(-1)!;
    expect(child.prompt).toBe('почини тесты');
    expect(child.seed.cwd?.replaceAll(String.fromCharCode(92), '/')).toMatch(/\/repo\/\.perimeter\/wt\/[0-9a-f]{8}$/);
    expect(child.seed.editable).toBe(true);
    expect(child.seed.permissionMode).toBeUndefined();
    expect(child.seed).toMatchObject({ parentSessionId: parentId, agentOf: DELEGATE_TOOL, projectId: 'p1', name: 'ремонт', profile: 'zai' });
    expect(host.seedOf(child.seed.id)).toBe(child.seed); // воркер — сессия в реестре драйвера

    // сценарий воркера (~40 мс) закончился → родителю приехало сообщение с итогом и сводкой правок
    runWorker(host, child.seed.id);
    for (let i = 0; i < 40 && host.sent.length === 0; i++) await sleep(25);
    expect(host.sent).toHaveLength(1);
    expect(host.sent[0]).toMatchObject({ id: parentId, internal: true });
    expect(host.sent[0]!.text).toContain('воркер «ремонт» · z.ai · GLM — zai');
    expect(host.sent[0]!.text).toContain('Обзор готов');
    expect(host.sent[0]!.text).toContain('ходов 2');
    expect(host.sent[0]!.text).toContain('git merge perimeter/w-');
  });

  it('вне git: воркер read-only в общей папке (editable нет, default), текст инструмента — «только чтение»', async () => {
    const { host, deps, parent } = setup(); // noGit
    const parentId = parent({ cwd: 'C:\\docs' });
    const res = await delegateRun(deps, parentId, { account: 'zai', prompt: 'обзор' });
    expect(res.content[0]!.text).toContain('запущен');
    const child = host.started.at(-1)!;
    expect(child.seed.cwd).toBe('C:\\docs');
    expect(child.seed.editable).toBeUndefined();
    expect(child.seed.permissionMode).toBe('default');
    expect(res.content[0]!.text).toContain('только чтение');
  });

  it('воркер умер до хода — родителю сообщение с причиной (не ошибка инструмента: родитель уже получил «запущен»)', async () => {
    const { host, deps, parent } = setup();
    const parentId = parent();
    await delegateRun(deps, parentId, { prompt: 'обзор' });
    const child = host.started.at(-1)!;
    host.emit(child.seed.id, { type: 'event:error', code: 'ENGINE_CRASH', message: 'spawn ENOENT' });
    for (let i = 0; i < 40 && host.sent.length === 0; i++) await sleep(25);
    expect(host.sent[0]!.text).toContain('воркер упал: spawn ENOENT');
  });

  it('родитель удалён к концу хода воркера — итог остаётся в ленте воркера, инструмент не падает', async () => {
    const { host, deps, parent } = setup();
    const parentId = parent();
    await delegateRun(deps, parentId, { prompt: 'обзор' });
    const child = host.started.at(-1)!;
    const send = host.send;
    host.send = (sid, text, o) => { send(sid, text, o); throw new Error(`нет сессии ${sid}`); };
    runWorker(host, child.seed.id);
    await sleep(150);
    expect(host.sent).toHaveLength(1);
  });
});

describe('delegateRun (waitFirstTurn: срез 1 беты — инструмент ждёт первый ход)', () => {
  it('ход воркера закончился — tool_result с текстом, статистикой и правками; сообщения родителю нет', async () => {
    const { host, deps, parent } = setup({ git: repoGit, waitFirstTurn: true, waitMs: 5000 });
    const parentId = parent();
    const running = delegateRun(deps, parentId, { account: 'zai', prompt: 'обзор', name: 'ревизор' });
    await until0(() => host.started.length === 1);
    runWorker(host, host.started[0]!.seed.id, { text: 'Нашёл три ошибки', turns: 4 });
    const res = await running;
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('воркер «ревизор»');
    expect(res.content[0]!.text).toContain('Нашёл три ошибки');
    expect(res.content[0]!.text).toContain('ходов 4');
    expect(res.content[0]!.text).toContain('git merge perimeter/w-');
    await sleep(120);
    expect(host.sent).toEqual([]); // итог уже в tool_result — сообщением не дублируем
  });

  it('дольше waitMs — tool_result «задача ещё идёт» (не ошибка); поздний итог — сообщением родителю', async () => {
    const { host, deps, parent } = setup({ waitFirstTurn: true, waitMs: 150 });
    const parentId = parent();
    const running = delegateRun(deps, parentId, { prompt: 'обзор', name: 'медленный' });
    await until0(() => host.started.length === 1);
    const child = host.started[0]!.seed.id;
    const res = await running;
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('Задача ещё идёт');
    expect(res.content[0]!.text).toContain('не перезапускай');
    expect(res.content[0]!.text).toContain(child);
    expect(host.sent).toEqual([]);
    // воркер закончил позже — итог приезжает сообщением
    runWorker(host, child, { ms: 10 });
    for (let i = 0; i < 40 && host.sent.length === 0; i++) await sleep(25);
    expect(host.sent).toHaveLength(1);
    expect(host.sent[0]).toMatchObject({ id: parentId, internal: true });
    expect(host.sent[0]!.text).toContain('Обзор готов');
  });

  it('воркер упал до хода — tool_result с ошибкой и причиной; сообщением ничего не шлём', async () => {
    const { host, deps, parent } = setup({ waitFirstTurn: true, waitMs: 5000 });
    const parentId = parent();
    const running = delegateRun(deps, parentId, { prompt: 'обзор' });
    await until0(() => host.started.length === 1);
    host.emit(host.started[0]!.seed.id, { type: 'event:error', code: 'ENGINE_CRASH', message: 'spawn ENOENT' });
    const res = await running;
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('воркер упал: spawn ENOENT');
    await sleep(100);
    expect(host.sent).toEqual([]);
  });
});

async function until0(test: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) { if (Date.now() > end) throw new Error('не дождался'); await sleep(5); }
}

describe('аккаунт и режим сабагента (10.12): без явного указания — как у родителя', () => {
  it('без account воркер идёт под аккаунтом родителя и в его режиме («Авто» у родителя — «Авто» у воркера)', async () => {
    const { host, deps, parent } = setup({ git: cleanRepoGit });
    const parentId = parent({ permissionMode: 'auto' });
    const res = await delegateRun(deps, parentId, { prompt: 'обзор' });
    expect(host.started.at(-1)!.seed.profile).toBe('yan');
    expect(host.started.at(-1)!.seed.permissionMode).toBe('auto');
    expect(host.started.at(-1)!.seed.editable).toBe(true);
    expect(res.content[0]!.text).toContain('под аккаунтом этой сессии');
  });

  it('в настройках выбран другой аккаунт — без account воркер идёт под ним, режим как у родителя', async () => {
    const { host, deps, parent } = setup({ git: cleanRepoGit });
    deps.prefs = new DelegatePrefsStore();
    deps.prefs.set({ account: 'zai' });
    const parentId = parent({ permissionMode: 'auto' });
    const res = await delegateRun(deps, parentId, { prompt: 'обзор' });
    expect(host.started.at(-1)!.seed.profile).toBe('zai');
    expect(host.started.at(-1)!.seed.permissionMode).toBe('auto');
    expect(res.content[0]!.text).toContain('на аккаунте z.ai · GLM — zai');
  });

  it('явный account в вызове важнее настройки', async () => {
    const { host, deps, parent } = setup({ git: cleanRepoGit });
    deps.prefs = new DelegatePrefsStore();
    deps.prefs.set({ account: 'zai' });
    const parentId = parent();
    await delegateRun(deps, parentId, { account: 'yan', prompt: 'обзор' });
    expect(host.started.at(-1)!.seed.profile).toBe('yan');
  });

  it('режим из настроек важнее родительского; без настройки у родителя без явного режима — серверный дефолт, как у него', async () => {
    const { host, deps, parent } = setup({ git: cleanRepoGit });
    deps.prefs = new DelegatePrefsStore();
    deps.prefs.set({ mode: 'acceptEdits' });
    await delegateRun(deps, parent({ id: id(1), name: 'авто', permissionMode: 'auto' }), { prompt: 'обзор' });
    expect(host.started.at(-1)!.seed.permissionMode).toBe('acceptEdits');
    deps.prefs.set({ mode: null });
    await delegateRun(deps, parent({ id: id(2), name: 'тихая' }), { prompt: 'обзор' });
    expect(host.started.at(-1)!.seed.permissionMode).toBeUndefined();
  });

  it('в настройках аккаунт, которого нет, — ошибка с подсказкой, где поправить; «как у родителя» — аккаунт родителя', () => {
    const { deps, parent } = setup();
    deps.prefs = new DelegatePrefsStore();
    deps.prefs.set({ account: 'ghost' });
    const parentId = parent();
    const bad = delegateValidate(deps, parentId);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('настройках сабагентов');
    deps.prefs.set({ account: null });
    expect(delegateValidate(deps, parentId)).toEqual({ ok: true, profile: 'yan' });
  });

  it('вне git воркер read-only: режим «спрашивать», даже если родитель в «Авто»', async () => {
    const { host, deps, parent } = setup(); // noGit
    const parentId = parent({ permissionMode: 'auto' });
    const res = await delegateRun(deps, parentId, { prompt: 'обзор' });
    expect(host.started.at(-1)!.seed.editable).toBeUndefined();
    expect(host.started.at(-1)!.seed.permissionMode).toBe('default');
    expect(res.content[0]!.text).toContain('только чтение');
  });

  it('хранилище настроек: файл читается, запись атомарная, null — «как у родителя»; битый файл — не падаем', () => {
    const dir = tmp('delegate-');
    try {
      const file = join(dir, 'delegate.json');
      writeFileSync(file, JSON.stringify({ account: 'zai', mode: null }));
      const store = new DelegatePrefsStore(file);
      expect(store.get()).toEqual({ account: 'zai', mode: null });
      expect(store.set({ mode: 'auto' })).toEqual({ account: 'zai', mode: 'auto' });
      expect(store.set({ account: null })).toEqual({ account: null, mode: 'auto' });
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ account: null, mode: 'auto' });
      // битый файл — не падаем: «как у родителя», строка в журнал
      const logs: string[] = [];
      writeFileSync(file, '{ не json');
      expect(new DelegatePrefsStore(file, (l) => logs.push(l)).get()).toEqual({ account: null, mode: null });
      expect(logs[0]).toContain('не прочитан');
      expect(new DelegatePrefsStore(join(dir, 'нет-файла.json')).get()).toEqual({ account: null, mode: null });
      expect(new DelegatePrefsStore().get()).toEqual({ account: null, mode: null });
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  });
});

describe('waitChildResult', () => {
  it('dead воркера до хода — неудача с причиной; текст и число ходов — из кадров движка', async () => {
    const host = fakeHost();
    const child = id(9);
    host.seeds.set(child, { id: child, cwd: '/p', parentSessionId: id(1) });
    const wait = waitChildResult(host, child, { timeoutMs: 2000 });
    await sleep(20);
    host.emit(child, { type: 'event:session.state', state: 'dead' });
    const out = await wait;
    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') expect(out.reason).toContain('остановлен');
    // успешный ход: последний текст-блок и num_turns
    const child2 = id(8);
    const wait2 = waitChildResult(host, child2, { timeoutMs: 2000 });
    host.emit(child2, { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'первый' }, parentToolUseId: null });
    host.emit(child2, { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'второй' }, parentToolUseId: null });
    host.emit(child2, { type: 'event:turn.result', subtype: 'success', numTurns: 3 });
    expect(await wait2).toEqual({ kind: 'done', text: 'второй', numTurns: 3 });
    // таймаут — не ошибка
    expect(await waitChildResult(host, id(7), { timeoutMs: 30 })).toEqual({ kind: 'timeout' });
    expect(DELEGATE_WAIT_MS).toBe(30 * 60_000);
    expect(DELEGATE_WATCH_MS).toBe(2 * 60 * 60_000);
  });
});

describe('worktree воркера', () => {
  it('makeWorktree (фейк): копия на ветке perimeter/w-*; не-git — null; занятый путь — переиспользование', async () => {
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
    expect(await makeWorktree(busy, '/repo', '11111111-2222-4333-8444-555555555555')).toEqual({ path: join('/repo', '.perimeter', 'wt', '11111111'), branch: 'perimeter/w-11111111' });
  });

  it('makeWorktree (настоящий git): репозиторий во временной папке — ветка с HEAD, папка скрыта из статуса родителя; воркер правит свободно', async () => {
    const dir = tmp('delegate-wt-');
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
      git('init', '-q', '-b', 'main');
      git('config', 'core.autocrlf', 'false'); // на windows-раннере autocrlf=true: checkout давал бы CRLF
      writeFileSync(join(dir, 'a.txt'), 'один\n');
      git('add', 'a.txt');
      git('commit', '-q', '-m', 'init');
      const { realGit } = await import('./git.js');
      const wt = await makeWorktree(realGit, dir, '4265f11d-e860-47ad-9b54-306e22e68390');
      expect(wt).toEqual({ path: join(dir, '.perimeter', 'wt', '4265f11d'), branch: 'perimeter/w-4265f11d' });
      expect(readFileSync(join(wt!.path, 'a.txt'), 'utf8')).toBe('один\n');
      expect(git('branch', '--list', 'perimeter/w-4265f11d').trim()).toMatch(/perimeter\/w-4265f11d$/); // «+ » — ветка на другом worktree
      // правки воркера — в его копии, родитель их не видит
      writeFileSync(join(wt!.path, 'b.txt'), 'новый\n');
      expect(git('status', '--porcelain=v1', '--untracked-files=all').trim()).toBe('');
      expect(readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8')).toContain('.perimeter/wt/');
      const changes = await worktreeChanges(realGit, wt!);
      expect(changes).toContain('1 файл');
      expect(changes).toContain('git merge perimeter/w-4265f11d');
      // не-git папка — null
      const plain = tmp('delegate-plain-');
      try { expect(await makeWorktree(realGit, plain, '22222222-2222-4222-8222-222222222222')).toBeNull(); } finally { rmSync(plain, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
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

describe('описание инструмента и разбор аккаунта', () => {
  it('toolDescription: список аккаунтов с моделями (displayName — name); выключенные не предлагаются; без реестра — без списка', () => {
    const text = toolDescription(profiles);
    expect(text).toContain('Аккаунты (аргумент account — короткое имя): yan, z.ai · GLM — zai (glm-5.3[1m]).');
    expect(text).not.toContain('kodex');
    expect(toolDescription()).not.toContain('Аккаунты');
    expect(toolDescription({ views: () => [{ name: 'a', delegate: false }], delegateAllowed: () => false })).not.toContain('Аккаунты');
  });

  it('matchAccount: имя, displayName, начало имени — без учёта регистра; мимо — null', () => {
    expect(matchAccount(profiles, 'zai')).toBe('zai');
    expect(matchAccount(profiles, 'ZAI')).toBe('zai');
    expect(matchAccount(profiles, 'z.ai · GLM')).toBe('zai');
    expect(matchAccount(profiles, 'ya')).toBe('yan');
    expect(matchAccount(profiles, 'z.ai')).toBe('zai');
    expect(matchAccount(profiles, 'nope')).toBeNull();
    expect(matchAccount(profiles, '  ')).toBeNull();
    expect(matchAccount(undefined, 'zai')).toBeNull();
  });

  it('delegateTool: обработчик инструмента напрямую — тот же путь, что вызов из Claude Code (ошибка валидации — isError)', async () => {
    const { host, deps, parent } = setup();
    const parentId = parent();
    const tool = delegateTool(deps, { callerId: parentId });
    expect(tool.name).toBe(DELEGATE_TOOL);
    expect(tool.description).toContain('yan');
    expect(Object.keys(tool.inputSchema).sort()).toEqual(['account', 'model', 'name', 'prompt']);
    await expect(tool.handler({ prompt: '' }, {})).rejects.toThrow(); // схема: пустая задача — отказ инструмента
    const ok = await tool.handler({ prompt: 'обзор' }, {});
    expect(ok.isError).toBeUndefined();
    expect(host.started).toHaveLength(1);
    const no = await delegateTool(deps, { callerId: id(2) }).handler({ prompt: 'x' }, {}); // сессии нет
    expect(no.isError).toBe(true);
    expect(no.content[0]!.text).toContain('DELEGATE_NO_CALLER');
    expect(DELEGATE_SERVER).toBe('perimeter');
    expect(DELEGATE_ENV).toBe('PERIMETER_DELEGATE');
  });
});

describe('wrapReadonly (read-only воркер)', () => {
  it('write-семейство — отказ с причиной, inner не зовётся; остальное проходит', async () => {
    let inner = 0;
    const wrapped = wrapReadonly(async () => { inner++; return { behavior: 'allow' as const }; });
    for (const t of ['Edit', 'MultiEdit', 'Write', 'NotebookEdit']) {
      const r = await wrapped(t, { file_path: '/a' });
      expect(r.behavior).toBe('deny');
      expect(r.message).toContain('read-only');
    }
    expect(inner).toBe(0);
    expect(isWriteTool('Bash')).toBe(false);
    const ok = await wrapped('Bash', { command: 'ls' });
    expect(ok.behavior).toBe('allow');
    expect(inner).toBe(1);
  });
});
