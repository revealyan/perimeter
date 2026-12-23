// Субагенты в драйвере хоста (этап 3.5, ЭП-1) — на настоящих сокетах с настоящим хабом и подставной фабрикой движка:
// обработчик инструмента зовём напрямую (delegateToolOf — тот же обработчик, что уходит фабрике в LaunchExtras.mcpServers
// и который вызвал бы Claude Code) → воркер создан (session.created с agentOf/parentSessionId), его ход (подставная фабрика)
// → итог родителю (tool_result / внутренняя реплика в ленте); read-only вне git и worktree в git-репозитории; таймаут
// «ещё идёт»; глубина 1; cmd:delegate.settings get/set; delegate: false → инструмент не установлен; реестр переживает рестарт.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import { parseFrame, parseFrameV2 } from '@perimeter/protocol';
import type { SdkMsg } from '@perimeter/engine';
import { FileSeedStore, ProfileEnvs, startEngineHost, type EngineHost, type LaunchExtras, type SessionDriver, type SessionDriverOptions, type SessionSeed } from './index.js';
import { DelegatePrefsStore, delegateValidate, DELEGATE_SERVER, DELEGATE_TOOL } from './index.js';
import { echo, fakeQuery, newIo, sleep, TestClient, textMsg, until, userText, type FakeIo } from './testkit.js';

// ходы на таймерах и сокетах: запас против медленного CI
const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 25_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

interface Made { seed: SessionSeed; resume: boolean; extra: LaunchExtras | undefined; io: FakeIo }
type Script = (io: FakeIo) => AsyncGenerator<SdkMsg>;
interface Rig {
  dir: string;
  token: string;
  host: EngineHost;
  driver: SessionDriver;
  url: string;
  made: Made[];
  /** папка без git (read-only воркеры) и git-репозиторий с одним коммитом (worktree) */
  plain: string;
  repo: string;
  profilesFile: string;
  prefsFile: string;
  driverOpts: SessionDriverOptions;
  /** сценарий воркера (по умолчанию — echo) */
  worker: Script | undefined;
}

const gitIn = (repo: string, ...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

async function rig(o: { profiles?: Array<{ name: string; displayName?: string; model?: string; delegate?: boolean }>; noProfiles?: boolean; env?: Record<string, string | undefined>; waitFirstTurn?: boolean; waitMs?: number; store?: boolean } = {}): Promise<Rig> {
  // каноническая форма: на Windows os.tmpdir() даёт короткое имя (RUNNER~1), а git/драйвер — длинное
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-delegate-')));
  const token = randomBytes(8).toString('hex');
  const plain = join(dir, 'plain');
  const repo = join(dir, 'repo');
  mkdirSync(plain, { recursive: true });
  mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'один\n');
  gitIn(repo, 'add', 'a.txt');
  gitIn(repo, 'commit', '-q', '-m', 'init');
  const profilesFile = join(dir, 'data', 'profiles.json');
  const prefsFile = join(dir, 'data', 'delegate.json');
  const r = { dir, token, made: [], plain, repo, profilesFile, prefsFile, worker: undefined } as unknown as Rig;
  const make = (resume: boolean) => (seed: SessionSeed, extra?: LaunchExtras) => {
    const script = resume || seed.parentSessionId === undefined ? echo : (r.worker ?? echo);
    const io = newIo();
    r.made.push({ seed: { ...seed }, resume, extra, io });
    return fakeQuery(io, (x) => script(x));
  };
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(profilesFile, JSON.stringify({ profiles: o.profiles ?? [{ name: 'yan' }, { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]' }, { name: 'kodex', delegate: false }] }));
  r.driverOpts = {
    factory: make(false), resumeFactory: make(true),
    ...(o.noProfiles ? {} : { profiles: new ProfileEnvs({ registryFile: profilesFile, dir: join(dir, 'data', 'profiles') }) }),
    delegate: { prefs: new DelegatePrefsStore(prefsFile), env: o.env ?? {}, ...(o.waitFirstTurn !== undefined ? { waitFirstTurn: o.waitFirstTurn } : {}), ...(o.waitMs !== undefined ? { waitMs: o.waitMs } : {}), version: '0.0.0-test' },
    ...(o.store ? { store: new FileSeedStore(join(dir, 'sessions.json'), 0) } : {}),
  };
  const started = await startEngineHost({ port: 0, token, driver: r.driverOpts });
  Object.assign(r, started);
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже остановлен */ } rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  return r;
}

async function hubFor(r: Rig): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: r.dir, version: '0.0.0-test', engine: { url: r.url, token: r.token } });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже остановлен */ } });
  return started;
}

async function newSession(r: Rig, c: TestClient, f: Record<string, unknown> = {}): Promise<string> {
  const reply = await c.cmd({ type: 'cmd:session.new', cwd: r.plain, model: 'claude-fake', permissionMode: 'default', ...f });
  expect(reply['ok'], JSON.stringify(reply)).toBe(true);
  return String((reply['data'] as { sessionId: string }).sessionId);
}

async function subscribe(c: TestClient, sid: string): Promise<void> {
  const ack = await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
  expect(ack['ok'], JSON.stringify(ack)).toBe(true);
}

/** Созданные клиенту сессии с указанным agentOf — кадры session.created (форма уровня соединения). */
const createdWith = (c: TestClient, agentOf: string): Array<Record<string, unknown>> =>
  c.of('event:session.created').map((f) => f['session'] as Record<string, unknown>).filter((s) => s['agentOf'] === agentOf);
const dataOf = (i: Record<string, unknown>): Record<string, unknown> => i['data'] as Record<string, unknown>;
const internalItems = (c: TestClient): Array<Record<string, unknown>> => c.items('user').filter((i) => dataOf(i)['internal'] === true);
const itemText = (i: Record<string, unknown>): string => (i['data'] as { text: string }).text;

/** Сценарий воркера, который пишет файл в свою папку (cwd воркера — его worktree) и отвечает. */
function writer(cwd: string): Script {
  return async function* (io): AsyncGenerator<SdkMsg> {
    while (io.received.length < 1) { if (io.closed) return; await sleep(5); }
    const text = userText(io.received[0]!);
    writeFileSync(join(cwd, 'from-worker.txt'), `${text}\n`);
    yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'claude-fake', permissionMode: 'default', session_id: 'native-worker' } as SdkMsg;
    yield textMsg('w-1', `обзор готов: ${text}`);
    yield { type: 'result', subtype: 'success', result: 'готово', num_turns: 3, duration_ms: 5 } as SdkMsg;
    await sleep(500);
  };
}
/** Сценарий воркера, который долго не отвечает (ход дольше waitMs). */
const slow: Script = async function* (io): AsyncGenerator<SdkMsg> {
  while (io.received.length < 1) { if (io.closed) return; await sleep(5); }
  await sleep(700);
  yield textMsg('w-1', 'поздний обзор');
  yield { type: 'result', subtype: 'success', result: 'готово', num_turns: 1, duration_ms: 700 } as SdkMsg;
  await sleep(500);
};

describe('делегирование в драйвере: инструмент → воркер → итог родителю', () => {
  it('фоном (как в бете): обработчик отвечает «запущен»; воркер создан (session.created с agentOf и parentSessionId, уровень 2 и 1), read-only вне git; его ход → родителю внутренняя реплика в ленте и агенту', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const one = await TestClient.open(hub.server.url); // старое окно (уровень 1) — вложенная строка сайдбара
    await one.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
    const sid = await newSession(r, c, { name: 'главная', profile: 'yan', projectId: 'p1' });
    await until('фабрика родителя', () => r.made.length === 1);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    await subscribe(c, sid);
    // родителю — MCP-сервер делегирования в LaunchExtras (только ему, только этому query); инструмент — модель видит
    const parent = r.made[0]!;
    expect(parent.extra?.mcpServers?.[DELEGATE_SERVER]).toMatchObject({ type: 'sdk', name: DELEGATE_SERVER, tools: [{ name: DELEGATE_TOOL, permission_policy: 'always_ask' }] });
    expect(parent.extra?.readonly).toBeUndefined();
    const tool = r.driver.delegateToolOf(sid)!;
    expect(tool.description).toContain('Аккаунты (аргумент account — короткое имя): yan, z.ai · GLM — zai (glm-5.3[1m]).');
    expect(tool.description).not.toContain('kodex');
    // вызов обработчика напрямую — как его вызвал бы Claude Code
    const res = await tool.handler({ prompt: 'сделай обзор', name: 'ремонт' }, {});
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('запущен под аккаунтом этой сессии — вне git: только чтение');
    expect(res.content[0]!.text).toContain('Не жди его в этом ходе');
    // воркер создан: сессия в реестре хоста и хаба, клиенту — session.created с agentOf/parentSessionId
    await until('воркер заведён', () => r.made.length === 2);
    const worker = r.made[1]!;
    const childId = worker.seed.id;
    expect(worker.resume).toBe(false);
    expect(worker.seed).toMatchObject({ parentSessionId: sid, agentOf: DELEGATE_TOOL, profile: 'yan', projectId: 'p1', name: 'ремонт', permissionMode: 'default', cwd: r.plain });
    expect(worker.seed.editable).toBeUndefined();
    expect(worker.extra).toEqual({ readonly: true }); // вне git — read-only, инструмента у воркера нет
    expect(r.driver.delegateToolOf(childId)).toBeUndefined();
    await until('created дошёл уровню 2', () => createdWith(c, DELEGATE_TOOL).length === 1);
    await until('created дошёл уровню 1', () => createdWith(one, DELEGATE_TOOL).length === 1);
    for (const s of [...createdWith(c, DELEGATE_TOOL), ...createdWith(one, DELEGATE_TOOL)]) {
      expect(s).toMatchObject({ id: childId, name: 'ремонт', parentSessionId: sid, agentOf: DELEGATE_TOOL, profile: 'yan', projectId: 'p1' });
    }
    // кадр уровня 2 — по схеме v2 (поля parentSessionId/agentOf в сводке); уровень 1 — по схеме v1
    const frame2 = c.of('event:session.created').find((f) => (f['session'] as Record<string, unknown>)['id'] === childId)!;
    expect(parseFrameV2(frame2).ok).toBe(true);
    const frame1 = one.of('event:session.created').find((f) => (f['session'] as Record<string, unknown>)['id'] === childId)!;
    expect(parseFrame(frame1).ok).toBe(true);
    // список и hello уровня 1 несут то же
    const list = (await c.cmd({ type: 'cmd:session.list' }))['data'] as { sessions: Array<Record<string, unknown>> };
    expect(list.sessions.find((s) => s['id'] === childId)).toMatchObject({ parentSessionId: sid, agentOf: DELEGATE_TOOL });
    // опоздавший клиент уровня 1 узнаёт воркера из hello (список сессий) — теми же полями
    const late = await TestClient.open(hub.server.url);
    await late.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
    expect((late.frames[0]!['sessions'] as Array<Record<string, unknown>>).find((s) => s['id'] === childId)).toMatchObject({ parentSessionId: sid, agentOf: DELEGATE_TOOL });
    late.close();
    // ход воркера (подставная фабрика: echo) → итог — родителю внутренней репликой в ленте и агенту
    await until('итог воркера в ленте родителя', () => internalItems(c).length === 1, 10_000);
    const msg = itemText(internalItems(c)[0]!);
    expect(msg).toContain(`[воркер «ремонт» · yan · `);
    expect(msg).toContain('ответ 0 на «сделай обзор»'); // последний текст-блок воркера — как в бете
    expect(msg).toContain('сессия ' + childId);
    expect(internalItems(c)[0]).toMatchObject({ data: expect.objectContaining({ internal: true, status: 'sent' }) });
    await until('реплика ушла агенту родителя', () => r.made[0]!.io.received.length === 1);
    expect(userText(r.made[0]!.io.received[0]!)).toBe(msg);
    // воркер — обычная сессия: реплика-задача в его ленте от «человека» (не internal), ответ и итог
    await subscribe(c, childId);
    await c.shot(childId); // ход воркера уже прошёл — лента снапшотом
    await until('лента воркера', () => c.items('user').some((i) => dataOf(i)['internal'] !== true && itemText(i) === 'сделай обзор'));
    // журнал родителя: реплика internal — записью u с флагом
    const lines = readFileSync(join(r.dir, `${sid}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.filter((l) => l['t'] === 'u' && l['internal'] === true)).toHaveLength(1);
    c.close();
    one.close();
  });

  it('git-репозиторий: воркер в своём worktree (ветка perimeter/w-<id8>, editable — не read-only), пишет файл в копию; итог родителю — со сводкой правок', async () => {
    const r = await rig();
    // воркер пишет в свою копию: cwd узнаём из seed последнего заведённого запроса (он и есть воркер)
    r.worker = (io) => writer(r.made.at(-1)?.seed.cwd ?? '')(io);
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c, { name: 'главная', cwd: r.repo, profile: 'yan', permissionMode: 'acceptEdits' });
    await until('фабрика родителя', () => r.made.length === 1);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    await subscribe(c, sid);
    const res = await r.driver.delegateToolOf(sid)!.handler({ prompt: 'почини', name: 'ремонт', account: 'zai' }, {});
    expect(res.content[0]!.text).toContain('в своей ветке perimeter/w-');
    expect(res.content[0]!.text).toContain('на аккаунте z.ai · GLM — zai');
    await until('воркер заведён', () => r.made.length === 2);
    const worker = r.made[1]!;
    const short = worker.seed.id.replace(/-/g, '').slice(0, 8);
    const wt = join(r.repo, '.perimeter', 'wt', short);
    expect(worker.seed).toMatchObject({ cwd: wt, editable: true, permissionMode: 'acceptEdits', profile: 'zai', parentSessionId: sid, agentOf: DELEGATE_TOOL });
    expect(worker.extra).toEqual({}); // своя ветка: правит свободно, инструмента нет
    expect(existsSync(join(wt, 'a.txt'))).toBe(true);
    expect(gitIn(r.repo, 'branch', '--list', `perimeter/w-${short}`)).toMatch(/perimeter\/w-/);
    expect(gitIn(r.repo, 'status', '--porcelain=v1')).toBe(''); // служебная папка скрыта из статуса родителя
    expect(readFileSync(join(r.repo, '.git', 'info', 'exclude'), 'utf8')).toContain('.perimeter/wt/');
    await until('итог со сводкой правок', () => internalItems(c).length === 1, 10_000);
    const msg = itemText(internalItems(c)[0]!);
    expect(msg).toContain('[воркер «ремонт» · z.ai · GLM — zai · ');
    expect(msg).toContain('обзор готов: почини');
    expect(msg).toContain('ходов 3');
    expect(msg).toContain(`Правки воркера: 1 файл`);
    expect(msg).toContain(`git merge perimeter/w-${short}`);
    expect(existsSync(join(wt, 'from-worker.txt'))).toBe(true);
    expect(existsSync(join(r.repo, 'from-worker.txt'))).toBe(false); // правки воркера — в его копии
    // родитель (acceptEdits) не получил readonly
    expect(r.made[0]!.extra?.readonly).toBeUndefined();
    c.close();
  });

  it('waitFirstTurn (срез 1 беты): tool_result — текст итога со статистикой; дольше waitMs — «задача ещё идёт», поздний итог — внутренней репликой', async () => {
    const r = await rig({ waitFirstTurn: true, waitMs: 300 }); // echo отвечает за ~10 мс, slow — 700 мс
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c, { name: 'главная', profile: 'yan' });
    await until('фабрика родителя', () => r.made.length === 1);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    await subscribe(c, sid);
    expect(r.driver.delegateToolOf(sid)!.description).toContain('Вызов ждёт первый ход воркера');
    const fast = await r.driver.delegateToolOf(sid)!.handler({ prompt: 'быстрый обзор', name: 'быстрый' }, {});
    expect(fast.isError).toBeUndefined();
    expect(fast.content[0]!.text).toContain('[воркер «быстрый» · yan · ');
    expect(fast.content[0]!.text).toContain('ответ 0 на «быстрый обзор»');
    expect(fast.content[0]!.text).toContain('сессия ' + r.made[1]!.seed.id);
    await sleep(200);
    expect(internalItems(c)).toEqual([]); // итог в tool_result — сообщением не дублируем
    // медленный воркер: ход дольше waitMs → «ещё идёт», не ошибка; поздний итог — сообщением
    r.worker = slow;
    const slowRes = await r.driver.delegateToolOf(sid)!.handler({ prompt: 'медленный обзор', name: 'медленный' }, {});
    expect(slowRes.isError).toBeUndefined();
    expect(slowRes.content[0]!.text).toContain('Задача ещё идёт: воркер «медленный»');
    expect(slowRes.content[0]!.text).toContain('сессия ' + r.made[2]!.seed.id);
    expect(internalItems(c)).toEqual([]);
    await until('поздний итог родителю', () => internalItems(c).length === 1, 10_000);
    expect(itemText(internalItems(c)[0]!)).toContain('[воркер «медленный»');
    c.close();
  });

  it('глубина 1: у воркера инструмента нет (фабрика без mcpServers, delegateToolOf → undefined), делегировать от его имени — DELEGATE_DEPTH; воркер, заведённый кадром session.new { parentSessionId }', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c, { name: 'главная', profile: 'yan' });
    await until('фабрика родителя', () => r.made.length === 1);
    // демо-стенд/тесты заводят воркера кадром — как в бете (UI не шлёт)
    const made = await c.cmd({ type: 'cmd:session.new', name: 'воркер', cwd: r.plain, profile: 'zai', parentSessionId: sid, agentOf: DELEGATE_TOOL });
    expect(made['ok'], JSON.stringify(made)).toBe(true);
    const childId = String((made['data'] as { sessionId: string }).sessionId);
    await until('фабрика воркера', () => r.made.length === 2);
    expect(r.made[1]!.extra).toEqual({ readonly: true });
    expect(hub.registry.summary(childId)).toMatchObject({ parentSessionId: sid, agentOf: DELEGATE_TOOL, profile: 'zai' });
    expect(r.driver.delegateToolOf(childId)).toBeUndefined();
    // сам валидатор — тоже: сабагент не делегирует дальше
    const v = delegateValidate({ host: { seedOf: (id) => r.driver.seeds().find((s) => s.id === id), startWorker: () => undefined, send: () => undefined, watch: () => () => undefined }, profiles: r.driverOpts.profiles as never }, childId);
    expect(v).toEqual({ ok: false, error: expect.stringContaining('DELEGATE_DEPTH') });
    // родителя нет — SESSION_NOT_FOUND до хоста не дошло
    const bad = await c.cmd({ type: 'cmd:session.new', name: 'сирота', cwd: r.plain, parentSessionId: '00000000-0000-4000-8000-000000000000' });
    expect(bad).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    c.close();
  });

  it('cmd:delegate.settings get/set (уровни 2 и 1, форма беты): ack { account, mode }, set — файл delegate.json и следующий воркер под выбранным аккаунтом; неизвестный режим — err BAD_MODE', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const one = await TestClient.open(hub.server.url);
    const hello = await one.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
    expect((hello['data'] as { features: string[] }).features).toContain('delegate-settings'); // уровень 1: возможность объявлена и теперь исполняется
    expect((await c.cmd({ type: 'cmd:delegate.settings' }))['data']).toEqual({ account: null, mode: null });
    expect((await c.cmd({ type: 'cmd:delegate.settings.set', account: 'zai', mode: 'auto' }))['data']).toEqual({ account: 'zai', mode: 'auto' });
    expect(JSON.parse(readFileSync(r.prefsFile, 'utf8'))).toEqual({ account: 'zai', mode: 'auto' });
    expect((await c.cmd({ type: 'cmd:delegate.settings' }))['data']).toEqual({ account: 'zai', mode: 'auto' });
    // старое окно (уровень 1) — те же команды и форма ответа, то же состояние
    expect((await one.cmd({ type: 'cmd:delegate.settings' }))['data']).toEqual({ account: 'zai', mode: 'auto' });
    expect((await one.cmd({ type: 'cmd:delegate.settings.set', mode: null }))['data']).toEqual({ account: 'zai', mode: null });
    expect((await c.cmd({ type: 'cmd:delegate.settings' }))['data']).toEqual({ account: 'zai', mode: null });
    expect((await one.cmd({ type: 'cmd:delegate.settings.set', mode: 'auto' }))['data']).toEqual({ account: 'zai', mode: 'auto' });
    const bad = await c.cmd({ type: 'cmd:delegate.settings.set', mode: 'bogus' });
    expect(bad).toMatchObject({ ok: false, code: 'BAD_MODE' });
    expect((await c.cmd({ type: 'cmd:delegate.settings.set', mode: 'bogus' }))['message']).toContain('acceptEdits, default, plan, auto');
    expect(JSON.parse(readFileSync(r.prefsFile, 'utf8'))).toEqual({ account: 'zai', mode: 'auto' }); // отказ ничего не поменял
    // настройка действует на следующего воркера: без account — под zai и в «Авто», хотя родитель yan в default
    const sid = await newSession(r, c, { name: 'главная', profile: 'yan', permissionMode: 'default' });
    await until('фабрика родителя', () => r.made.length === 1);
    const res = await r.driver.delegateToolOf(sid)!.handler({ prompt: 'обзор' }, {});
    expect(res.content[0]!.text).toContain('на аккаунте z.ai · GLM — zai');
    expect(r.made[1]!.seed).toMatchObject({ profile: 'zai', permissionMode: 'default' }); // вне git режим — «спрашивать», даже если в настройках «Авто»
    expect((await c.cmd({ type: 'cmd:delegate.settings.set', account: null }))['data']).toEqual({ account: null, mode: 'auto' });
    // новый хост с тем же файлом читает настройки
    expect(new DelegatePrefsStore(r.prefsFile).get()).toEqual({ account: null, mode: 'auto' });
    c.close();
    one.close();
  });

  it('флаг delegate: false в записи профиля → инструмент не установлен (фабрика без mcpServers, delegateToolOf → undefined), у остальных — есть; PERIMETER_DELEGATE=0 → ни у кого; без реестра профилей — у всех', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    // возможность `delegate` (ЭП-2): хост объявляет её в host.attach.features → ack на hello уровня 2 — пульт по ней показывает раздел «Субагенты»
    expect(r.driver.features).toContain('delegate');
    await until('хаб получил возможности хоста', () => hub.server.hub.features().includes('delegate'));
    const c = await TestClient.open(hub.server.url);
    expect(((await c.hello())['data'] as { features: string[] }).features).toContain('delegate');
    const off = await newSession(r, c, { name: 'кодекс', profile: 'kodex' });
    const on = await newSession(r, c, { name: 'ян', profile: 'yan' });
    const base = await newSession(r, c, { name: 'служба', profile: undefined });
    await until('три фабрики', () => r.made.length === 3);
    const extraOf = (id: string) => r.made.find((m) => m.seed.id === id)!.extra;
    expect(extraOf(off)).toEqual({});
    expect(r.driver.delegateToolOf(off)).toBeUndefined();
    expect(extraOf(on)?.mcpServers?.[DELEGATE_SERVER]).toBeDefined();
    expect(extraOf(base)?.mcpServers?.[DELEGATE_SERVER]).toBeDefined(); // аккаунт службы — тоже по умолчанию включён
    expect(r.driver.delegateEnabled).toBe(true);
    // тумблер — про аккаунт родителя: воркера под выключенным аккаунтом завести можно, но в описании инструмента его не предлагают
    expect(r.driver.delegateToolOf(on)!.description).not.toContain('kodex');
    await r.driver.delegateToolOf(on)!.handler({ prompt: 'x', account: 'kodex' }, {});
    await until('воркер под kodex', () => r.made.length === 4);
    expect(r.made[3]!.seed.profile).toBe('kodex');
    c.close();
    // PERIMETER_DELEGATE=0 — выключено всем
    const r0 = await rig({ env: { PERIMETER_DELEGATE: '0' } });
    const hub0 = await hubFor(r0);
    const c0 = await TestClient.open(hub0.server.url);
    await c0.hello();
    const sid0 = await newSession(r0, c0, { name: 'ян', profile: 'yan' });
    await until('фабрика', () => r0.made.length === 1);
    expect(r0.made[0]!.extra).toEqual({});
    expect(r0.driver.delegateToolOf(sid0)).toBeUndefined();
    expect(r0.driver.delegateEnabled).toBe(false);
    expect(r0.driver.features).not.toContain('delegate'); // выключено — возможность не объявляется
    await until('хаб0 получил возможности хоста', () => hub0.server.hub.features().includes('panels'));
    expect(hub0.server.hub.features()).not.toContain('delegate');
    expect((await c0.hello())['data']).toMatchObject({ features: expect.not.arrayContaining(['delegate']) });
    c0.close();
    // реестра профилей нет (профили не настроены) — делегирование всё равно включено: аккаунт один, окружение службы
    const r1 = await rig({ noProfiles: true });
    const hub1 = await hubFor(r1);
    const c1 = await TestClient.open(hub1.server.url);
    await c1.hello();
    const sid1 = await newSession(r1, c1, { name: 'служба' });
    await until('фабрика', () => r1.made.length === 1);
    expect(r1.made[0]!.extra?.mcpServers?.[DELEGATE_SERVER]).toBeDefined();
    expect(r1.driver.delegateToolOf(sid1)!.description).not.toContain('Аккаунты');
    await r1.driver.delegateToolOf(sid1)!.handler({ prompt: 'обзор' }, {});
    await until('воркер без профиля', () => r1.made.length === 2);
    expect(r1.made[1]!.seed.profile).toBeUndefined();
    c1.close();
  });

  it('реестр на диске: воркер с parentSessionId/agentOf/editable возвращается после рестарта хоста остывшим — инструмент у него по-прежнему не положен, resume-фабрика видит его ветку (не read-only)', async () => {
    const r = await rig({ store: true });
    // воркер пишет в свою копию: cwd узнаём из seed последнего заведённого запроса (он и есть воркер)
    r.worker = (io) => writer(r.made.at(-1)?.seed.cwd ?? '')(io);
    const hosts: EngineHost[] = [r.host];
    const hubs: HubWithHost[] = [];
    const clients: TestClient[] = [];
    const hubUp = async (url: string): Promise<HubWithHost> => { const h = await startHub({ port: 0, feedsDir: r.dir, version: '0.0.0-test', engine: { url, token: r.token } }); hubs.push(h); return h; };
    try {
      let hub = await hubUp(r.url);
      let c = await TestClient.open(hub.server.url);
      clients.push(c);
      await c.hello();
      const sid = await newSession(r, c, { name: 'главная', cwd: r.repo, profile: 'yan' });
      await until('фабрика родителя', () => r.made.length === 1);
      await r.driver.delegateToolOf(sid)!.handler({ prompt: 'почини', name: 'ремонт' }, {});
      await until('воркер', () => r.made.length === 2);
      const childId = r.made[1]!.seed.id;
      await until('воркер остыл с claudeSessionId в реестре', () => (r.driverOpts.store!.load().find((s) => s.id === childId)?.claudeSessionId) === 'native-worker', 10_000);
      const saved = r.driverOpts.store!.load().find((s) => s.id === childId)!;
      expect(saved).toMatchObject({ parentSessionId: sid, agentOf: DELEGATE_TOOL, editable: true, profile: 'yan', claudeSessionId: 'native-worker' });
      // рестарт хоста: тот же реестр на диске — обе сессии остывшие, воркер — со своими полями
      c.close();
      await hub.server.close();
      await r.host.close();
      const restarted = await startEngineHost({ port: 0, token: r.token, driver: r.driverOpts });
      hosts.push(restarted.host);
      expect(restarted.driver.load()).toBe(2);
      expect(r.made).toHaveLength(2);
      hub = await hubUp(restarted.url);
      c = await TestClient.open(hub.server.url);
      clients.push(c);
      await c.hello();
      expect(hub.registry.summary(childId)).toMatchObject({ state: 'dead', parentSessionId: sid, agentOf: DELEGATE_TOOL });
      expect(hub.registry.summary(sid)).toMatchObject({ state: 'dead' });
      expect(restarted.driver.delegateToolOf(childId)).toBeUndefined(); // воркер остался воркером: глубина 1 после рестарта
      expect(restarted.driver.delegateToolOf(sid)).toBeDefined();
      const woken = await c.cmd({ type: 'cmd:session.wake', sessionId: childId });
      expect((woken['data'] as { result: string }).result).toBe('woken');
      await until('resume-фабрика воркера', () => r.made.length === 3);
      expect(r.made[2]).toMatchObject({ resume: true, extra: {}, seed: expect.objectContaining({ id: childId, claudeSessionId: 'native-worker', editable: true, parentSessionId: sid }) });
      await until('возобновлена', () => hub.registry.summary(childId)?.state === 'idle', 10_000);
    } finally {
      for (const x of clients) x.close();
      for (const h of hubs) await h.server.close().catch(() => undefined);
      for (const h of hosts) await h.close().catch(() => undefined);
    }
  });
});
