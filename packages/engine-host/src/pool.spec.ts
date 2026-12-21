// Пул тёплых процессов (ЭП-6; копия спеки беты supervisor/src/pool.spec.ts, адаптированная): дозаправка, отказ prewarm,
// остановка, canUseTool/флаги стрима на prewarm, закрытие забранного процесса, дефолты claim, пул по аккаунтам, reset.
// Новое против беты: врата и холодный fallback при отказе claim (реплики не теряются), option_not_applied (сессия идёт),
// закрытие во время claim (ничего не поднимает), память мала — не греем и пробуем позже, launchPool поверх claudeLaunch
// (host-level опции на prewarm — как у холодного пути; параметры сессии — в claim; resume/окно/bypass — холодно).
// Живой claude не нужен: prewarm подменяется фейком.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EngineHooks, Options, SdkMsg, SdkUserInput, SpareProcess } from '@perimeter/engine';
import { launchPool, poolProfiles, PrewarmPool, ProfilePools, spareClaimFactory, type ClaimParams, type PoolSlot } from './pool.js';
import { ProfileEnvs } from './profiles.js';
import type { EngineQueryFactory, SessionSeed } from './driver.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = 1024 * 1024;

interface FakeSpare {
  spare: SpareProcess;
  claims: Array<{ options: Record<string, unknown>; prompt: AsyncIterable<SdkUserInput> }>;
  closed: () => number;
  queryClosed: () => number;
  /** подбросить сообщение в поток забранного процесса */
  push: (m: SdkMsg) => void;
}

/** Спэр, чей claim отвечает: ok — принимается, refuse — отклоняется причиной, hang — не отвечает до close() (spare_closed). */
function fakeSpare(o: { refuse?: string; hang?: boolean } = {}): FakeSpare {
  let exit!: () => void;
  const exited = new Promise<void>((r) => { exit = r; });
  const claims: FakeSpare['claims'] = [];
  let closed = 0;
  let queryClosed = 0;
  const queue: SdkMsg[] = [];
  let settle: 'ok' | 'refuse' | 'hang' = o.refuse ? 'refuse' : o.hang ? 'hang' : 'ok';
  let resolveClaimed!: (v: unknown) => void;
  let rejectClaimed!: (e: unknown) => void;
  const claimed = new Promise<unknown>((res, rej) => { resolveClaimed = res; rejectClaimed = rej; });
  claimed.catch(() => undefined);
  const answer = (): void => {
    if (settle === 'ok') resolveClaimed({ cwd: '/x', sessionId: 's1' });
    else if (settle === 'refuse') rejectClaimed(new Error(o.refuse));
    settle = 'ok'; // дальнейшие обращения — как принято
  };
  const query = {
    next: async () => (queue.length > 0 ? { value: queue.shift()!, done: false } : new Promise<never>(() => undefined)), // поток «живого» процесса
    [Symbol.asyncIterator]() { return this; },
    close: () => { queryClosed++; exit(); },
    interrupt: async () => undefined,
    initializationResult: async () => ({ sessionId: 's1' }),
  };
  const spare = {
    get claimed() {
      // промис один на спэр: ответ — после claim(); hang — только от close()
      return claimed;
    },
    exited,
    claim: (p: { options: Record<string, unknown>; prompt: AsyncIterable<SdkUserInput> }) => { claims.push(p); setTimeout(answer, 0); return query; },
    close: () => { closed++; exit(); rejectClaimed(new Error('spare_closed')); },
    [Symbol.asyncDispose]: async () => undefined,
  } as unknown as SpareProcess;
  return { spare, claims, closed: () => closed, queryClosed: () => queryClosed, push: (m) => queue.push(m) };
}

function fakePrewarm(opts: { refuse?: string; hang?: boolean } = {}) {
  const made: FakeSpare[] = [];
  const options: Options[] = [];
  const fn = async (p: { options: Options }) => {
    options.push(p.options);
    const f = fakeSpare(opts);
    made.push(f);
    return f.spare;
  };
  return { fn, made, options };
}

const noInput: AsyncIterable<SdkUserInput> = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }) };
const denyHooks: EngineHooks = { canUseTool: async () => ({ behavior: 'deny', message: 'нет' }) };

describe('PrewarmPool', () => {
  it('take() отдаёт тёплый слот и сразу дозаправляет пул до целевого размера', async () => {
    const pw = fakePrewarm();
    const pool = new PrewarmPool(1, {}, { prewarmFn: pw.fn });
    await pool.fill();
    expect(pool.warm).toBe(1);
    expect(pool.take({ cwd: '/x' })).not.toBeNull();
    await sleep(10);
    expect(pool.warm).toBe(1); // раньше: 0 до смерти забранного процесса
    expect(pw.made).toHaveLength(2);
    pool.stop();
  });

  it('prewarm недоступен → fill() выходит, а не крутит спавн в цикле; журнал — одной строкой', async () => {
    let calls = 0;
    const lines: string[] = [];
    const pool = new PrewarmPool(1, {}, {
      log: (l) => lines.push(l),
      prewarmFn: async () => {
        calls++;
        if (calls > 3) return new Promise<never>(() => undefined); // предохранитель для старого кода
        throw new Error('CLI слишком старый для --await-claim');
      },
    });
    await Promise.race([pool.fill(), sleep(100)]);
    expect(calls).toBe(1);
    expect(pool.warm).toBe(0);
    expect(lines.some((l) => l.includes('prewarm недоступен') && l.includes('--await-claim'))).toBe(true);
  });

  it('stop(): закрытые при остановке спэры не перегреваются заново', async () => {
    const pw = fakePrewarm();
    const pool = new PrewarmPool(2, {}, { prewarmFn: pw.fn });
    await pool.fill();
    expect(pw.made).toHaveLength(2);
    pool.stop();
    await sleep(10);
    expect(pw.made).toHaveLength(2);
    expect(pw.made.every((f) => f.closed() === 1)).toBe(true);
  });

  it('prewarm с флагами стрима и canUseTool; canUseTool спэра ведёт в движок забравшей сессии', async () => {
    const pw = fakePrewarm();
    const pool = new PrewarmPool(1, {}, { prewarmFn: pw.fn });
    await pool.fill();
    const opts = pw.options[0]!;
    expect(opts.includePartialMessages).toBe(true);
    expect(opts.forwardSubagentText).toBe(true);
    expect(typeof opts.canUseTool).toBe('function');
    // до привязки — отказ словами: карточек нет, сессия молча не разрешает
    expect((await opts.canUseTool!('Bash', { command: 'ls' }, { signal: new AbortController().signal, toolUseID: 't0' } as never))?.behavior).toBe('deny');

    const asked: string[] = [];
    const hooks: EngineHooks = {
      canUseTool: async (name, _input, o) => { asked.push(`${name}:${o?.signal ? 'signal' : 'нет'}`); return { behavior: 'allow' }; },
    };
    const factory = pool.take({ cwd: '/x' })!;
    factory(noInput, hooks);
    const r = await opts.canUseTool!('Bash', { command: 'ls' }, { signal: new AbortController().signal, toolUseID: 't1' } as never);
    expect(asked).toEqual(['Bash:signal']);
    expect(r?.behavior).toBe('allow');
    pool.stop();
  });

  it('close() забранной сессии закрывает процесс (простой/stop не оставляют сирот)', async () => {
    const pw = fakePrewarm();
    const pool = new PrewarmPool(1, {}, { prewarmFn: pw.fn });
    await pool.fill();
    const q = pool.take({ cwd: '/x' })!(noInput, denyHooks);
    void q[Symbol.asyncIterator]().next(); // первый next() = claim
    await sleep(10);
    expect(pw.made[0]!.claims).toHaveLength(1);
    expect(q.close).toBeTypeOf('function');
    await q.close!();
    expect(pw.made[0]!.queryClosed()).toBe(1);
    pool.stop();
  });

  it('дефолты аккаунта (модель/режим/cwd) применяются к claim, если сессия их не задала', async () => {
    const pw = fakePrewarm();
    const pool = new PrewarmPool(1, {}, { prewarmFn: pw.fn, defaults: { model: 'glm-5.3[1m]', permissionMode: 'acceptEdits', cwd: '/srv' } });
    await pool.fill();
    const q = pool.take({})!(noInput, denyHooks);
    void q[Symbol.asyncIterator]().next();
    await sleep(10);
    expect(pw.made[0]!.claims[0]!.options).toEqual({ cwd: '/srv', model: 'glm-5.3[1m]', permissionMode: 'acceptEdits' });
    pool.stop();
  });

  it('усилие, ultracode и лимит ответа — оверлеем настроек в claim (как applyFlagSettings)', async () => {
    const pw = fakePrewarm();
    const pool = new PrewarmPool(1, {}, { prewarmFn: pw.fn });
    await pool.fill();
    const q = pool.take({ cwd: '/w', model: 'm', effort: 'high', ultracode: true, outputTokens: 32000 })!(noInput, denyHooks);
    void q[Symbol.asyncIterator]().next();
    await sleep(10);
    expect(pw.made[0]!.claims[0]!.options).toEqual({
      cwd: '/w', model: 'm',
      settings: { effortLevel: 'high', ultracode: true, env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000' } },
    });
    pool.stop();
  });

  it('памяти мало — не греем (журнал словами), пробуем позже; освободилось — тёплый готов', async () => {
    const pw = fakePrewarm();
    let free = 100 * MB;
    const lines: string[] = [];
    const pool = new PrewarmPool(1, {}, { prewarmFn: pw.fn, freeMem: () => free, minFreeBytes: 300 * MB, retryMs: 20, log: (l) => lines.push(l) });
    await pool.fill();
    expect(pw.made).toHaveLength(0);
    expect(lines.some((l) => l.includes('свободной памяти мало') && l.includes('100 МБ'))).toBe(true);
    free = 1000 * MB;
    await sleep(60); // повтор по таймеру
    expect(pool.warm).toBe(1);
    pool.stop();
    expect(pool.warm).toBe(0);
  });

  it('наблюдатель: warm/target изменились — тёплый готов, забран, остановлен', async () => {
    const pw = fakePrewarm();
    const pool = new PrewarmPool(1, {}, { prewarmFn: pw.fn });
    const seen: number[] = [];
    pool.watch(() => seen.push(pool.warm));
    await pool.fill();
    expect(pool.take({})).not.toBeNull();
    expect(seen).toEqual([1, 0]);
    await sleep(10);
    expect(seen.at(-1)).toBe(1);
    pool.stop();
    expect(seen.at(-1)).toBe(0);
  });
});

describe('врата и холодный fallback (spareClaimFactory)', () => {
  const input = (): { it: AsyncIterable<SdkUserInput>; pulled: () => number; feed: (text: string) => void } => {
    const items: SdkUserInput[] = [];
    let pulled = 0;
    const it = {
      [Symbol.asyncIterator]() { return this; },
      async next(): Promise<IteratorResult<SdkUserInput>> {
        for (;;) {
          const x = items.shift();
          if (x) { pulled++; return { value: x, done: false }; }
          await sleep(2);
        }
      },
    };
    return { it, pulled: () => pulled, feed: (text) => items.push({ type: 'user', message: { role: 'user', content: text } }) };
  };
  const userText = (x: SdkUserInput): string => String(x.message.content);
  const coldStub = (pulled: () => number = () => 0): { factory: EngineQueryFactory; calls: Array<{ input: unknown; pulled: number }> } => {
    const calls: Array<{ input: unknown; pulled: number }> = [];
    return {
      calls,
      factory: (inp) => {
        calls.push({ input: inp, pulled: pulled() });
        return { [Symbol.asyncIterator]() { return { next: async () => ({ value: undefined, done: true }) }; }, interrupt: async () => undefined, initializationResult: async () => 'cold' };
      },
    };
  };

  it('claim принят → реплики движка уходят процессу через врата; сообщения процесса — в поток', async () => {
    const f = fakeSpare();
    const slot: PoolSlot = { spare: f.spare, bind: () => undefined };
    const inp = input();
    const q = spareClaimFactory(slot, { cwd: '/w', model: 'm' })(inp.it, denyHooks);
    await q.initializationResult!(); // initialize = claim
    expect(f.claims).toHaveLength(1);
    inp.feed('первая');
    const got: string[] = [];
    for await (const x of f.claims[0]!.prompt) { got.push(userText(x)); if (got.length === 1) break; }
    expect(got).toEqual(['первая']);
    f.push({ type: 'result', subtype: 'success', result: 'ок' } as unknown as SdkMsg);
    expect((await q[Symbol.asyncIterator]().next()).value).toMatchObject({ type: 'result' });
    expect(f.queryClosed()).toBe(0);
  });

  it('claim отклонён (cwd_not_found) → холодная фабрика получает вход нетронутым; спэр закрыт, журнал словами', async () => {
    const f = fakeSpare({ refuse: 'cwd_not_found: /nope' });
    const slot: PoolSlot = { spare: f.spare, bind: () => undefined };
    const inp = input();
    const cold = coldStub(inp.pulled);
    const lines: string[] = [];
    const q = spareClaimFactory(slot, { cwd: '/nope' }, () => cold.factory, (l) => lines.push(l))(inp.it, denyHooks);
    inp.feed('не потеряться');
    expect(await q.initializationResult!()).toBe('cold');
    expect(cold.calls).toHaveLength(1);
    expect(cold.calls[0]!.input).toBe(inp.it);
    expect(cold.calls[0]!.pulled).toBe(0); // врата не открывались — реплику заберёт холодный процесс
    expect(f.closed()).toBe(1);
    expect(lines.some((l) => l.includes('claim отклонён') && l.includes('cwd_not_found'))).toBe(true);
  });

  it('option_not_applied (модель не принята) — сессия идёт на спэре: холодная фабрика не зовётся, реплики уходят процессу', async () => {
    const f = fakeSpare({ refuse: 'option_not_applied: model' });
    const slot: PoolSlot = { spare: f.spare, bind: () => undefined };
    const inp = input();
    const cold = coldStub();
    const q = spareClaimFactory(slot, { cwd: '/w', model: 'm' }, () => cold.factory)(inp.it, denyHooks);
    void q.initializationResult!(); // claim отправлен; ответ (отказ по опции) — на следующем тике
    await sleep(5);
    expect(f.claims).toHaveLength(1);
    inp.feed('идём');
    const got: string[] = [];
    for await (const x of f.claims[0]!.prompt) { got.push(userText(x)); break; }
    await q.initializationResult!();
    expect(got).toEqual(['идём']);
    expect(cold.calls).toHaveLength(0);
    expect(f.closed()).toBe(0);
  });

  it('закрыли сессию, пока claim был в полёте — процесс погашен, ничего не поднимается (холодная фабрика не зовётся)', async () => {
    const f = fakeSpare({ hang: true });
    const slot: PoolSlot = { spare: f.spare, bind: () => undefined };
    const cold = coldStub();
    const q = spareClaimFactory(slot, { cwd: '/w' }, () => cold.factory)(input().it, denyHooks);
    const init = q.initializationResult!();
    await sleep(5);
    await q.close!();
    expect(await init).toBeUndefined();
    expect(f.queryClosed()).toBe(1);
    expect(cold.calls).toHaveLength(0);
    expect((await q[Symbol.asyncIterator]().next()).done).toBe(true);
  });

  it('без холодной фабрики отказ claim прокидывается в поток (движок: ошибка, следующее сообщение возродит холодно)', async () => {
    const f = fakeSpare({ refuse: 'permission_mode_not_claimable' });
    const slot: PoolSlot = { spare: f.spare, bind: () => undefined };
    const q = spareClaimFactory(slot, { cwd: '/w', permissionMode: 'plan' })(input().it, denyHooks);
    await expect(q.initializationResult!()).rejects.toThrow('permission_mode_not_claimable');
    expect(f.closed()).toBe(1);
  });
});

describe('пул по аккаунтам (ProfilePools)', () => {
  it('у профиля свой тёплый процесс с env профиля; сессия берёт слот своего профиля; профиля без пула — холодный путь', async () => {
    const pw = fakePrewarm();
    const pools = new ProfilePools((profile) => new PrewarmPool(1, profile === undefined ? {} : { env: { WHO: profile } }, { prewarmFn: pw.fn }), [undefined, 'yan', 'zai']);
    pools.fill();
    await sleep(20);
    expect(pools.warm).toBe(3);
    expect(pools.target).toBe(3);
    expect(pools.keys().sort()).toEqual(['', 'yan', 'zai']);
    expect(pw.options.map((o) => (o.env as Record<string, string> | undefined)?.['WHO'] ?? 'default').sort()).toEqual(['default', 'yan', 'zai']);
    // сессия zai получает тёплый процесс, прогретый с env zai
    const f = pools.take({ cwd: '/w' }, 'zai');
    expect(f).not.toBeNull();
    const q = f!(noInput, denyHooks);
    void q[Symbol.asyncIterator]().next();
    await sleep(10);
    const zai = pw.made.find((_, i) => (pw.options[i]!.env as Record<string, string> | undefined)?.['WHO'] === 'zai')!;
    expect(zai.claims).toHaveLength(1);
    // профиля без пула — холодный путь
    expect(pools.take({}, 'нет-такого')).toBeNull();
    pools.stop();
    expect(pools.warm).toBe(0);
  });

  it('reset — слот профиля пересоздаётся (новый ключ из UI), старый процесс гасится; новым слот — fresh fill', async () => {
    const pw = fakePrewarm();
    let gen = 0;
    const pools = new ProfilePools((profile) => new PrewarmPool(1, { env: { GEN: String(++gen), WHO: profile ?? 'default' } }, { prewarmFn: pw.fn }), ['zai']);
    pools.fill();
    await sleep(20);
    const first = pw.made[0]!;
    pools.reset('zai');
    await sleep(20);
    expect(first.closed()).toBe(1);
    expect(pw.made).toHaveLength(2);
    expect((pw.options[1]!.env as Record<string, string>)['GEN']).toBe('2');
    expect(pools.warm).toBe(1);
    pools.stop();
  });

  it('reset профилю без пула (добавлен при PERIMETER_POOL_PROFILES=all) — заводит пул; make отверг — ничего', async () => {
    const pw = fakePrewarm();
    let all = true;
    const pools = new ProfilePools((profile) => (profile !== undefined && all ? new PrewarmPool(1, { env: { WHO: profile } }, { prewarmFn: pw.fn }) : null), []);
    expect(pools.keys()).toEqual([]);
    pools.reset('yan');
    await sleep(20);
    expect(pools.keys()).toEqual(['yan']);
    expect(pools.warm).toBe(1);
    all = false;
    pools.reset('yan');
    expect(pools.keys()).toEqual([]);
    expect(pw.made[0]!.closed()).toBe(1);
    pools.stop();
  });

  it('какие профили греть: all, список, default; неизвестные пропускаются', () => {
    expect(poolProfiles(undefined, ['yan', 'zai'], 1)).toEqual([undefined]);
    expect(poolProfiles(undefined, ['yan'], 0)).toEqual([]);
    expect(poolProfiles('all', ['yan', 'zai'], 1)).toEqual([undefined, 'yan', 'zai']);
    expect(poolProfiles('zai, нет', ['yan', 'zai'], 0)).toEqual(['zai']);
    expect(poolProfiles('default,yan', ['yan'], 0)).toEqual([undefined, 'yan']);
  });
});

describe('launchPool поверх claudeLaunch (host-main)', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  /** Подставной claudeLaunch: всё, что кладёт настоящий (tasks.ts) — по seed и профилю. */
  function fakeLaunch(o: { window?: boolean; routing?: boolean } = {}) {
    const calls: Array<{ seed: SessionSeed; resume: boolean; extra: unknown }> = [];
    const launch = (seed: SessionSeed, resume: boolean, extra?: unknown) => {
      calls.push({ seed: { ...seed }, resume, extra });
      return {
        cwd: seed.cwd, model: seed.model ?? 'acct-default', permissionMode: seed.permissionMode, ...(seed.effort !== undefined ? { effort: seed.effort } : {}),
        ...(o.window ? { window: 200_000 } : {}),
        ...(resume && seed.claudeSessionId !== undefined ? { resume: seed.claudeSessionId } : {}),
        env: { WHO: seed.profile ?? 'default' }, allowedTools: ['TaskCreate'],
        ...(o.routing ? { routingEnv: { ANTHROPIC_AUTH_TOKEN: 'x' }, launchSettings: { dir: dirs[0]!, key: seed.id } } : {}),
        ...(extra !== undefined ? { mcpServers: (extra as { mcpServers?: unknown }).mcpServers, readonly: (extra as { readonly?: boolean }).readonly } : {}),
      };
    };
    return { launch, calls };
  }

  it('выкл (0, без профилей) — null; слот греется host-level опциями холодного пути (env, инструменты, оверлей запуска своим файлом), без cwd/модели/MCP', async () => {
    expect(launchPool({ launch: fakeLaunch().launch as never, size: 0 })).toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'pm-pool-launch-'));
    dirs.push(dir);
    const fl = fakeLaunch({ routing: true });
    const pw = fakePrewarm();
    const profiles = new ProfileEnvs({ registryFile: join(dir, 'profiles.json'), dir: join(dir, 'profiles') });
    const pool = launchPool({ launch: fl.launch as never, profiles, size: 1, profileSpec: 'all', prewarmFn: pw.fn, freeMem: () => 1e12 })!;
    expect(pool).not.toBeNull();
    expect(pool.keys()).toEqual(['']);
    expect(pool.target).toBe(1);
    pool.fill();
    await sleep(10);
    expect(pw.made).toHaveLength(1);
    const opts = pw.options[0]!;
    expect(opts.env).toEqual({ WHO: 'default' });
    expect(opts.allowedTools).toEqual(['TaskCreate']);
    expect(opts.cwd).toBeUndefined();
    expect(opts.model).toBeUndefined();
    expect(opts.mcpServers).toBeUndefined();
    expect(opts.permissionMode).toBeUndefined();
    expect(opts.includePartialMessages).toBe(true);
    expect(typeof opts.canUseTool).toBe('function');
    // оверлей запуска с кредами — файлом `pool-default` (файл сессии — по её id)
    expect(typeof opts.settings).toBe('string');
    expect(readdirSync(dir)).toContain('pool-default.json');
    expect(JSON.parse(readFileSync(String(opts.settings), 'utf8'))).toEqual({ env: { ANTHROPIC_AUTH_TOKEN: 'x' } });
    // сам launch звался без resume и без extra — только host-level часть
    expect(fl.calls).toEqual([{ seed: { id: 'pool-default', profile: undefined }, resume: false, extra: undefined }]);
    pool.stop();
  });

  it('take(): claim получает параметры сессии из того же launch (cwd, модель аккаунта, режим, усилие); после take пул дозаправлен', async () => {
    const fl = fakeLaunch();
    const pw = fakePrewarm();
    const pool = launchPool({ launch: fl.launch as never, size: 1, prewarmFn: pw.fn })!;
    pool.fill();
    await sleep(10);
    const seed: SessionSeed = { id: 's1', cwd: '/proj', permissionMode: 'acceptEdits', effort: 'high' };
    const cold = (): EngineQueryFactory => { throw new Error('не нужен'); };
    const warm = pool.take(seed, cold);
    expect(warm).not.toBeNull();
    expect(pool.warm).toBe(0);
    warm!({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }) }, denyHooks)[Symbol.asyncIterator]().next().catch(() => undefined);
    await sleep(10);
    expect(pw.made[0]!.claims[0]!.options).toEqual({ cwd: '/proj', model: 'acct-default', permissionMode: 'acceptEdits', settings: { effortLevel: 'high' } });
    expect(pool.warm).toBe(1);
    pool.stop();
  });

  it('холодно (null): возобновление с claudeSessionId, окно компакта аккаунта, bypassPermissions', async () => {
    const fl = fakeLaunch({ window: true });
    const pw = fakePrewarm();
    const pool = launchPool({ launch: fl.launch as never, size: 1, prewarmFn: pw.fn })!;
    pool.fill();
    await sleep(10);
    const cold = (): EngineQueryFactory => { throw new Error('не нужен'); };
    expect(pool.take({ id: 'a', cwd: '/p' }, cold)).toBeNull(); // окно компакта — cold path
    expect(pool.take({ id: 'b', cwd: '/p', permissionMode: 'bypassPermissions' }, cold)).toBeNull();
    const fl2 = fakeLaunch();
    const pool2 = launchPool({ launch: fl2.launch as never, size: 1, prewarmFn: pw.fn })!;
    expect(pool2.take({ id: 'c', cwd: '/p', claudeSessionId: 'native-1' }, cold)).toBeNull();
    expect(pw.made[0]!.claims).toHaveLength(0);
    pool.stop();
    pool2.stop();
  });

  it('профили: PERIMETER_POOL_PROFILES=all греет профили реестра (по 1), список — только названных; размер профиля 0 — аккаунт службы только', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-pool-profiles-'));
    dirs.push(dir);
    const { writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'profiles'));
    writeFileSync(join(dir, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'yan' }, { name: 'zai' }] }));
    writeFileSync(join(dir, 'profiles', 'yan.env'), 'WHO=yan\n');
    writeFileSync(join(dir, 'profiles', 'zai.env'), 'WHO=zai\n');
    const profiles = new ProfileEnvs({ registryFile: join(dir, 'profiles.json'), dir: join(dir, 'profiles') });
    const fl = fakeLaunch();
    const pw = fakePrewarm();
    const all = launchPool({ launch: fl.launch as never, profiles, size: 2, profileSpec: 'all', prewarmFn: pw.fn })!;
    expect(all.keys().sort()).toEqual(['', 'yan', 'zai']);
    expect(all.target).toBe(4);
    const list = launchPool({ launch: fl.launch as never, profiles, size: 0, profileSpec: 'zai', prewarmFn: pw.fn })!;
    expect(list.keys()).toEqual(['zai']);
    expect(list.target).toBe(1);
    const none = launchPool({ launch: fl.launch as never, profiles, size: 0, profileSpec: 'zai', profileSize: 0, prewarmFn: pw.fn });
    expect(none).toBeNull(); // размер профиля 0 и аккаунт службы 0 — греть некого
    all.stop(); list.stop();
  });
});
