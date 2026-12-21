// Мелкое от беты (этап 3.5, ЭП-7 — «паритет с бетой») в драйвере хоста — на настоящих сокетах (хост + хаб + клиенты уровней
// 2 и 1) с подставной фабрикой движка (testkit.ts): cmd:keys.list/create/check (ssh — фейк, домашняя папка временная),
// cmd:session.fork (подставная forkFactory: seed с forkOf и без claudeSessionId, свой id из init; без фабрики / без истории /
// чужая / codex — FORK_IMPOSSIBLE; тёплый слот не берёт; остывшая без своего id возрождается снова форком, с id — resume),
// cmd:session.archive ({ session } как бета, event:session.updated уровню 2, возврат из архива снимает movedTo),
// cmd:transcript.image (синтетический транскрипт профиля с картинкой — буквенная base64-заглушка), cmd:env.probe (подставной
// запускатель программ; live — живые процессы сессий), cmd:session.runtime (модель/окно/лимит/размышления/усилие/ultracode/режим —
// как claudeLaunch). Формы и коды — supervisor/src/wss.ts: старое окно (уровень 1) на хабе v2 работает без переделок.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import { parseFrame } from '@perimeter/protocol';
import { transcriptPath, type SdkMsg } from '@perimeter/engine';
import { FileSeedStore, ProfileEnvs, ProfileStore, startEngineHost, type EngineHost, type EngineQueryFactory, type LaunchExtras, type PoolLike, type SessionDriver, type SessionDriverOptions, type SessionSeed, type SshRunner } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until, type FakeIo } from './testkit.js';

const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 25_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

/** Подставной пул (как pool-driver.spec.ts): take пишет книгу учёта и отдаёт подставной запрос, пока есть тёплые. */
class FakePool implements PoolLike {
  warm: number;
  readonly target: number;
  stopped = false;
  readonly takes: SessionSeed[] = [];
  constructor(warm = 1) { this.warm = warm; this.target = warm; }
  take(seed: SessionSeed, _cold: () => EngineQueryFactory): EngineQueryFactory | null {
    this.takes.push({ ...seed });
    if (this.warm === 0) return null;
    this.warm--;
    return fakeQuery(newIo(), (x) => echo(x, { nativeId: 'native-warm' }));
  }
  reset(): void { /* тесту не нужно */ }
  stop(): void { this.stopped = true; this.warm = 0; }
}

interface Made { seed: SessionSeed; kind: 'new' | 'resume' | 'fork'; io: FakeIo }
interface Rig {
  dir: string; token: string; url: string; host: EngineHost; driver: SessionDriver;
  /** папка Claude Code аккаунта службы (транскрипты — синтетические) и рабочая папка сессий */
  cfg: string; proj: string;
  /** домашняя папка пользователя службы (ключи — фейк ssh-keygen пишет сюда) */
  home: string;
  /** каждый подставной запрос: с какими сведениями и какой фабрикой поднимался */
  made: Made[];
  /** вызовы фейка ssh / ssh-keygen */
  sshCalls: string[][];
  pool: FakePool | null;
  driverOpts: SessionDriverOptions;
  profilesFile: string;
}

/** Опубликованный ключ хоста GitHub (не секрет): фейк ssh-keygen пишет его в .pub. */
const ED = 'AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';
/** Фейк ssh/ssh-keygen: -G — IdentityFile по умолчанию, -T — приветствие GitHub, -F — github.com нет в known_hosts, генерация — файлы на месте. */
function fakeSsh(calls: string[][]): SshRunner {
  return async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'ssh' && args[0] === '-G') return { code: 0, stdout: 'identityfile ~/.ssh/id_ed25519\nidentityfile ~/.ssh/id_rsa\n', stderr: '' };
    if (cmd === 'ssh' && args[0] === '-T') return { code: 1, stdout: '', stderr: "Hi revealyan! You've successfully authenticated, but GitHub does not provide shell access." };
    // есть ли хост в known_hosts: как настоящий ssh-keygen -F — по файлу
    if (cmd === 'ssh-keygen' && args[0] === '-F') {
      const kh = args[args.indexOf('-f') + 1]!;
      const found = existsSync(kh) && readFileSync(kh, 'utf8').includes('github.com ');
      return found ? { code: 0, stdout: '# Host github.com found', stderr: '' } : { code: 1, stdout: '', stderr: '' };
    }
    if (cmd === 'ssh-keygen') {
      const f = args[args.indexOf('-f') + 1]!;
      writeFileSync(f, 'PRIVATE-PLACEHOLDER');
      writeFileSync(`${f}.pub`, `ssh-ed25519 ${ED} ${args[args.indexOf('-C') + 1]}\n`);
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 127, stdout: '', stderr: `fake: ${cmd}` };
  };
}

/** Фейк программ машины для cmd:env.probe (таблица как в спеке беты): всё есть, кроме Xvfb; демон docker не отвечает. */
function fakePrograms() {
  const out = (stdout: string, stderr = '') => ({ code: 0, stdout, stderr });
  const table: Record<string, ReturnType<typeof out>> = {
    'claude --version': out('2.1.319 (Claude Code)'), 'git --version': out('git version 2.47.3'),
    'ssh -V': { code: 0, stdout: '', stderr: 'OpenSSH_10.0p2 Debian-7, OpenSSL 3.5.4' }, 'python3 --version': out('Python 3.13.5'),
    'gcc --version': out('gcc (Debian 14.2.0-19) 14.2.0'), 'make --version': out('GNU Make 4.4.1'), 'docker --version': out('Docker version 29.9.3, build x'),
    'chromium --version': out('Chromium 156.0.8078.1'),
  };
  const run: SshRunner = async (cmd, args) => {
    const key = `${cmd.split(/[\\/]/).pop()} ${args.join(' ')}`.replace(/^claude(\.exe)? /, 'claude ');
    for (const [k, v] of Object.entries(table)) if (key.startsWith(k)) return v;
    return { code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' };
  };
  return { run, chromium: () => '/fake/chromium', has: () => null, pty: async () => ({}), dockerHost: () => null, platform: 'linux' as NodeJS.Platform };
}

async function rig(o: { fork?: boolean; pool?: FakePool; store?: boolean; profiles?: boolean; delegateOff?: boolean } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'engine-parity-'));
  const token = randomBytes(8).toString('hex');
  const cfg = join(dir, 'claude');
  const proj = join(dir, 'proj');
  const home = join(dir, 'home');
  mkdirSync(proj, { recursive: true });
  const r = { dir, token, cfg, proj, home, made: [], sshCalls: [], pool: o.pool ?? null, profilesFile: join(dir, 'profiles.json') } as unknown as Rig;
  const make = (kind: Made['kind'], nativeId: string, noInit = false) => (seed: SessionSeed, _extra?: LaunchExtras) => {
    const io = newIo();
    r.made.push({ seed: { ...seed }, kind, io });
    // noInit — процесс, который так и не прислал system/init (умер до первой реплики): у сессии нет claudeSessionId
    const script = noInit ? async function* (x: FakeIo): AsyncGenerator<SdkMsg> { while (!x.closed) await new Promise((res) => setTimeout(res, 5)); } : (x: FakeIo) => echo(x, { nativeId });
    return fakeQuery(io, script);
  };
  let profiles: ProfileEnvs | undefined;
  if (o.profiles) {
    const store = new ProfileStore({ registryFile: r.profilesFile });
    profiles = new ProfileEnvs({ registryFile: r.profilesFile, dir: store.dir });
    store.create({ name: 'yan', model: 'glm-x', compactWindow: 200_000, outputTokens: { default: 32_000, high: 64_000 } });
    store.create({ name: 'zai', ultracode: false, model: 'glm-z' });
  }
  r.driverOpts = {
    factory: make('new', 'native-new'), resumeFactory: make('resume', 'native-new'),
    ...(o.fork ? { forkFactory: make('fork', 'native-fork') } : {}),
    ...(o.store ? { store: new FileSeedStore(join(dir, 'sessions.json'), 0) } : {}),
    ...(profiles ? { profiles } : {}),
    ...(o.pool ? { pool: o.pool } : {}),
    ...(o.delegateOff ? { delegate: { env: { PERIMETER_DELEGATE: '0' } } } : {}),
    claudeConfigDir: () => cfg,
    keys: { home: () => home, run: fakeSsh(r.sshCalls) },
    probe: fakePrograms(),
  };
  const started = await startEngineHost({ port: 0, token, driver: r.driverOpts });
  Object.assign(r, started);
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже */ } rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return r;
}

async function hubFor(r: Rig): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: join(r.dir, 'feeds'), version: '0.0.0-test', engine: { url: r.url, token: r.token } });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже */ } });
  await until('канал хаб→хост', () => started.link.connected);
  return started;
}

/** Уровень 2 (пульт) или 1 (старое окно: hello без proto). */
async function client(hub: HubWithHost, level: 1 | 2 = 2): Promise<TestClient> {
  const c = await TestClient.open(hub.server.url);
  const hello = await c.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) });
  expect(hello['ok'], JSON.stringify(hello)).toBe(true);
  cleanups.push(async () => { c.close(); });
  return c;
}

async function newSession(r: Rig, c: TestClient, f: Record<string, unknown> = {}): Promise<string> {
  const reply = await c.cmd({ type: 'cmd:session.new', cwd: r.proj, model: 'claude-fake', ...f });
  expect(reply['ok'], JSON.stringify(reply)).toBe(true);
  return String((reply['data'] as { sessionId: string }).sessionId);
}

/** Довести сессию до system/init (подставной запрос шлёт его после первой реплики) и до конца хода: у неё есть claudeSessionId. */
async function withHistory(r: Rig, c: TestClient, hub: HubWithHost, sid: string): Promise<void> {
  const sent = await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' });
  expect(sent['ok'], JSON.stringify(sent)).toBe(true);
  await until('ход кончился', () => hub.registry.summary(sid)?.state === 'idle' && r.driver.seeds().find((x) => x.id === sid)?.claudeSessionId !== undefined);
}

/** Синтетический транскрипт профиля: вызов Read картинки и её результат (картинка — буквенная base64-заглушка QUJD = «ABC»). */
function putImageTranscript(r: Rig, claudeSessionId: string, toolUseId = 'toolu_img'): string {
  const file = transcriptPath(r.cfg, r.proj, claudeSessionId);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, [
    JSON.stringify({ type: 'user', cwd: r.proj, message: { role: 'user', content: 'покажи картинку' } }),
    JSON.stringify({ type: 'assistant', cwd: r.proj, message: { id: 'm1', content: [{ type: 'tool_use', id: toolUseId, name: 'Read', input: { file_path: '/a.png' } }] } }),
    JSON.stringify({ type: 'user', cwd: r.proj, toolUseResult: { type: 'image', file: { base64: 'QUJD', type: 'image/png', originalSize: 3 } }, message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } }] }] } }),
  ].map((l) => `${l}\n`).join(''), 'utf8');
  return file;
}

const data = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] ?? {}) as Record<string, unknown>;
const sessionOf = (f: Record<string, unknown>) => data(f)['session'] as Record<string, unknown>;

describe('Мелкое от беты (ЭП-7): команды через хаб — уровни 2 и 1', () => {
  it('cmd:keys.*: список пуст без ~/.ssh; создание — id_ed25519 без пароля с комментарием perimeter@хост и метка github; проверка GitHub — приветствие и ключи хоста в known_hosts; KEYS_FAILED на ошибке; приватная часть — не клиенту', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const one = await client(hub, 1);
    const two = await client(hub, 2);
    // уровня 1 (старое окно «С сервера»): папки .ssh нет — пустой список, не ошибка
    const empty = await one.cmd({ type: 'cmd:keys.list' });
    expect(empty['ok'], JSON.stringify(empty)).toBe(true);
    expect(data(empty)).toEqual({ keys: [] });
    // создать: фейк ssh-keygen пишет файлы в домашнюю папку службы; ответ — открытый ключ (форма беты)
    const created = await two.cmd({ type: 'cmd:keys.create' });
    expect(created['ok'], JSON.stringify(created)).toBe(true);
    expect(data(created)['key']).toMatchObject({ file: 'id_ed25519', type: 'ssh-ed25519', hasPrivate: true, github: true, fingerprint: 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU' });
    expect((data(created)['key'] as { publicKey: string }).publicKey).toMatch(new RegExp(`^ssh-ed25519 ${ED} perimeter@\\S+$`)); // комментарий — perimeter@<хост>
    expect((data(created)['key'] as { comment: string }).comment).toMatch(/^perimeter@\S+$/);
    // сама генерация — без пароля, с комментарием perimeter@<хост>, в ~/.ssh/id_ed25519 службы (после неё listKeys спрашивает ssh -G)
    expect(r.sshCalls.find((c) => c[0] === 'ssh-keygen')).toEqual(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', expect.stringMatching(/^perimeter@\S+$/), '-f', join(r.home, '.ssh', 'id_ed25519')]);
    expect(existsSync(join(r.home, '.ssh', 'id_ed25519'))).toBe(true);
    expect(existsSync(join(r.home, '.ssh', 'id_ed25519.pub'))).toBe(true);
    // список обоим уровням — тот же ключ первым (для GitHub); second create — уже есть → KEYS_FAILED словами беты
    const list = await one.cmd({ type: 'cmd:keys.list' });
    expect((data(list)['keys'] as unknown[]).length).toBe(1);
    expect((data(list)['keys'] as Array<Record<string, unknown>>)[0]).toMatchObject({ file: 'id_ed25519', github: true, hasPrivate: true });
    // второй — id_ed25519_perimeter (id_ed25519 занят; для GitHub нужен IdentityFile — метка github false), третий — «уже есть»
    const second = await two.cmd({ type: 'cmd:keys.create' });
    expect(second['ok'], JSON.stringify(second)).toBe(true);
    expect(data(second)['key']).toMatchObject({ file: 'id_ed25519_perimeter', hasPrivate: true, github: false });
    const again = await two.cmd({ type: 'cmd:keys.create' });
    expect(again).toMatchObject({ ok: false, code: 'KEYS_FAILED' });
    expect(String(again['message'])).toMatch(/уже есть/);
    // проверка GitHub: github.com нет в known_hosts — дописаны опубликованные ключи хоста, ssh — строго по ним (BatchMode, StrictHostKeyChecking=yes)
    const check = await two.cmd({ type: 'cmd:keys.check' });
    expect(check['ok'], JSON.stringify(check)).toBe(true);
    expect(data(check)).toEqual({ ok: true, login: 'revealyan', message: 'GitHub пускает: вход как revealyan', hostKeysAdded: true });
    expect(r.sshCalls.at(-1)).toEqual(['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=yes', 'git@github.com']);
    const kh = readFileSync(join(r.home, '.ssh', 'known_hosts'), 'utf8');
    expect(kh.split('\n').filter((l) => l.startsWith('github.com ')).length).toBe(3);
    // повторно — known_hosts на месте, ничего не дописано
    const check2 = await one.cmd({ type: 'cmd:keys.check' });
    expect(data(check2)).toMatchObject({ ok: true, hostKeysAdded: false });
    expect(readFileSync(join(r.home, '.ssh', 'known_hosts'), 'utf8')).toBe(kh);
    // приватная часть не покидала хост: ни в ответах, ни в кадрах (схема v1 кадры уровня 1 пропускает)
    expect(JSON.stringify([...one.frames, ...two.frames])).not.toContain('PRIVATE-PLACEHOLDER');
    for (const f of [empty, created, list, check]) expect(parseFrame(JSON.parse(JSON.stringify(f))).ok).toBe(true);
  });

  it('cmd:env.probe: что стоит на машине (подставные программы) и live — число живых процессов сессий, лимита в v2 нет; обоим уровням; ошибка — PROBE_FAILED', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const one = await client(hub, 1);
    const two = await client(hub, 2);
    const p0 = await two.cmd({ type: 'cmd:env.probe' });
    expect(p0['ok'], JSON.stringify(p0)).toBe(true);
    const d0 = data(p0);
    expect(d0['live']).toEqual({ count: 0, max: null });
    expect(d0).toMatchObject({ platform: 'linux', node: process.versions.node });
    expect(typeof d0['host']).toBe('string');
    const by = (d: Record<string, unknown>, id: string) => (d['tools'] as Array<Record<string, unknown>>).find((t) => t['id'] === id)!;
    expect(by(d0, 'claude')).toMatchObject({ status: 'ok', version: '2.1.319' });
    expect(by(d0, 'git')).toMatchObject({ status: 'ok', version: '2.47.3', feature: 'git' });
    expect(by(d0, 'browser')).toMatchObject({ status: 'warn', version: '156.0.8078', feature: 'browser' });
    expect(String(by(d0, 'browser')['detail'])).toMatch(/нет Xvfb/);
    expect(by(d0, 'docker')).toMatchObject({ status: 'warn', detail: 'клиент есть, демон не отвечает' });
    expect(by(d0, 'build')).toMatchObject({ status: 'ok', version: 'gcc 14.2.0' });
    // живая сессия считается: одна с процессом → count 1 (после stop — 0); уровень 1 — та же форма
    const sid = await newSession(r, one, { name: 'Зонд' });
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    const p1 = await one.cmd({ type: 'cmd:env.probe' });
    expect(data(p1)['live']).toEqual({ count: 1, max: null });
    const stopped = await one.cmd({ type: 'cmd:session.stop', sessionId: sid });
    expect(stopped['ok']).toBe(true);
    await until('dead', () => hub.registry.summary(sid)?.state === 'dead');
    const p2 = await one.cmd({ type: 'cmd:env.probe' });
    expect(data(p2)['live']).toEqual({ count: 0, max: null });
    expect(parseFrame(JSON.parse(JSON.stringify(p1))).ok).toBe(true);
    // запускатель бросил — PROBE_FAILED, как бета
    const bad = await rig({ profiles: true });
    bad.driverOpts.probe = { run: async () => { throw new Error('диск умер'); } };
    const hub2 = await hubFor(bad);
    const c2 = await client(hub2, 2);
    const fail = await c2.cmd({ type: 'cmd:env.probe' });
    expect(fail).toMatchObject({ ok: false, code: 'PROBE_FAILED', message: 'диск умер' });
  });

  it('cmd:session.runtime: чем запущена сессия — модель/окно/лимит/размышления/усилие/ultracode/режим (сессия → аккаунт → Claude Code), как claudeLaunch; чужая — SESSION_NOT_FOUND; уровни 1 и 2', async () => {
    const r = await rig({ profiles: true });
    const hub = await hubFor(r);
    const one = await client(hub, 1);
    const two = await client(hub, 2);
    // сессия аккаунта yan без своих настроек: модель и окно — аккаунта, лимит — default аккаунта, усилие null, ultracode false
    const yan = await newSession(r, one, { profile: 'yan', name: 'Ян', model: undefined });
    const rt = await one.cmd({ type: 'cmd:session.runtime', sessionId: yan });
    expect(rt['ok'], JSON.stringify(rt)).toBe(true);
    expect(data(rt)['runtime']).toEqual({ model: 'glm-x', window: 200_000, outputTokens: 32_000, thinking: 'adaptive', thinkingDisplay: 'summarized', effort: null, ultracode: false });
    // свои: модель, усилие xhigh («высокое» — лимит high аккаунта, как в бете), ultracode, режим разрешений, окно сессии
    const custom = await newSession(r, two, { profile: 'yan', model: 'claude-fake', effort: 'xhigh', ultracode: true, permissionMode: 'acceptEdits', compactWindow: 150_000, name: 'Своя' });
    const rt2 = await two.cmd({ type: 'cmd:session.runtime', sessionId: custom });
    expect(data(rt2)['runtime']).toEqual({ model: 'claude-fake', window: 150_000, outputTokens: 64_000, thinking: 'adaptive', thinkingDisplay: 'summarized', effort: 'xhigh', ultracode: true, permissionMode: 'acceptEdits' });
    // смена настроек отражается: усилие сброшено → null и лимит default; окно сброшено — снова аккаунта
    const set = await two.cmd({ type: 'cmd:session.settings', sessionId: custom, effort: null, compactWindow: null });
    expect(set['ok'], JSON.stringify(set)).toBe(true);
    const rt3 = await two.cmd({ type: 'cmd:session.runtime', sessionId: custom });
    expect(data(rt3)['runtime']).toEqual({ model: 'claude-fake', window: 200_000, outputTokens: 32_000, thinking: 'adaptive', thinkingDisplay: 'summarized', effort: null, ultracode: true, permissionMode: 'acceptEdits' });
    // аккаунт службы без реестра: что задано сессией, остальное — Claude Code (outputTokens null, окна нет)
    const plain = await newSession(r, two, { name: 'Служба', model: undefined });
    const rt4 = await two.cmd({ type: 'cmd:session.runtime', sessionId: plain });
    expect(data(rt4)['runtime']).toEqual({ outputTokens: null, thinking: 'adaptive', thinkingDisplay: 'summarized', effort: null, ultracode: false });
    // аккаунт с ultracode: false — сессии с ultracode: true в сводке ultracode, а запуск — без него (как claudeLaunch)
    const zai = await newSession(r, two, { profile: 'zai', ultracode: true, name: 'Запрет', model: undefined });
    expect(hub.registry.summary(zai)?.ultracode).toBe(true);
    expect(data(await two.cmd({ type: 'cmd:session.runtime', sessionId: zai }))['runtime']).toMatchObject({ model: 'glm-z', ultracode: false });
    expect(await two.cmd({ type: 'cmd:session.runtime', sessionId: '00000000-0000-4000-8000-000000000000' })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    expect(parseFrame(JSON.parse(JSON.stringify(rt))).ok).toBe(true);
  });

  it('cmd:transcript.image: картинка результата инструмента из транскрипта профиля по toolUseId (буквенная base64-заглушка) — { src } data URL; нет истории/картинки — {}; чужая сессия — SESSION_NOT_FOUND; уровни 1 и 2', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const one = await client(hub, 1);
    const two = await client(hub, 2);
    const sid = await newSession(r, two, { name: 'Картинки' });
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    // до первого хода у сессии нет claudeSessionId (init ленивый) — не ошибка, пустой ack, как бета
    expect(await one.cmd({ type: 'cmd:transcript.image', sessionId: sid, toolUseId: 'toolu_img' })).toMatchObject({ ok: true });
    expect(data(await one.cmd({ type: 'cmd:transcript.image', sessionId: sid, toolUseId: 'toolu_img' }))).toEqual({});
    await withHistory(r, two, hub, sid);
    const claudeSessionId = r.driver.seeds().find((x) => x.id === sid)!.claudeSessionId!;
    expect(claudeSessionId).toBe('native-new');
    putImageTranscript(r, claudeSessionId);
    const img = await one.cmd({ type: 'cmd:transcript.image', sessionId: sid, toolUseId: 'toolu_img' });
    expect(img['ok'], JSON.stringify(img)).toBe(true);
    expect(data(img)).toEqual({ src: 'data:image/jpeg;base64,QUJD' });
    const img2 = await two.cmd({ type: 'cmd:transcript.image', sessionId: sid, toolUseId: 'toolu_img' });
    expect(data(img2)).toEqual({ src: 'data:image/jpeg;base64,QUJD' });
    // вызов без картинки и неизвестный вызов — {}; чужая сессия — SESSION_NOT_FOUND (как бета)
    expect(data(await two.cmd({ type: 'cmd:transcript.image', sessionId: sid, toolUseId: 'toolu_nope' }))).toEqual({});
    expect(await two.cmd({ type: 'cmd:transcript.image', sessionId: '00000000-0000-4000-8000-000000000000', toolUseId: 'toolu_img' })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    expect(parseFrame(JSON.parse(JSON.stringify(img))).ok).toBe(true);
  });

  it('cmd:session.archive: в архив и обратно — { session } как бета (уровень 1 читает из ack), уровню 2 — event:session.updated записью m; возврат из архива снимает пометку «переехала → …»; чужая — SESSION_NOT_FOUND', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const one = await client(hub, 1);
    const two = await client(hub, 2);
    const sid = await newSession(r, one, { name: 'Архив' });
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    const a1 = await one.cmd({ type: 'cmd:session.archive', sessionId: sid, archived: true });
    expect(a1['ok'], JSON.stringify(a1)).toBe(true);
    expect(sessionOf(a1)).toMatchObject({ id: sid, archived: true, state: 'idle' }); // процесс не трогаем
    expect(hub.registry.summary(sid)).toMatchObject({ archived: true, state: 'idle' });
    await until('updated дошёл', () => two.of('event:session.updated').some((f) => (f['session'] as Record<string, unknown>)?.archived === true));
    // список уровня 1 (hello) несёт archived — старое окно уводит вниз сайдбара
    const fresh = await TestClient.open(hub.server.url);
    await fresh.cmd({ type: 'cmd:hello', lastSeq: {} });
    expect(((fresh.of('event:hello')[0]!['sessions'] as Array<Record<string, unknown>>).find((s) => s['id'] === sid))).toMatchObject({ archived: true });
    fresh.close();
    // вернули — флага нет; уровню 2 — updated без archived
    const a2 = await two.cmd({ type: 'cmd:session.archive', sessionId: sid, archived: false });
    expect(sessionOf(a2)).toMatchObject({ id: sid, state: 'idle' });
    expect(sessionOf(a2)['archived']).toBeUndefined();
    expect(hub.registry.summary(sid)?.archived).toBeUndefined();
    await until('updated: не в архиве', () => two.of('event:session.updated').filter((f) => f['session'] && (f['session'] as Record<string, unknown>)?.id === sid).at(-1)!['archived'] === undefined);
    // несостоявшийся переезд: export пометил «переехала → VPS» (архив), возврат из архива снимает movedTo тоже
    await withHistory(r, one, hub, sid);
    const file = transcriptPath(r.cfg, r.proj, 'native-new');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: r.proj, message: { role: 'user', content: 'привет' } })}\n`);
    const exp = await one.cmd({ type: 'cmd:session.export', sessionId: sid, to: 'VPS' });
    expect(exp['ok'], JSON.stringify(exp)).toBe(true);
    expect(hub.registry.summary(sid)).toMatchObject({ archived: true, movedTo: 'VPS', state: 'dead' });
    const back = await one.cmd({ type: 'cmd:session.archive', sessionId: sid, archived: false });
    expect(sessionOf(back)).toMatchObject({ id: sid, state: 'dead' });
    expect(sessionOf(back)['archived']).toBeUndefined();
    expect(sessionOf(back)['movedTo']).toBeUndefined();
    expect(hub.registry.summary(sid)).not.toHaveProperty('movedTo');
    expect(hub.registry.summary(sid)).not.toHaveProperty('archived');
    await until('updated: без movedTo', () => { const last = two.of('event:session.updated').filter((f) => (f['session'] as Record<string, unknown> | undefined)?.id === sid).at(-1); return last !== undefined && !('movedTo' in (last['session'] as Record<string, unknown>)) && !('archived' in (last['session'] as Record<string, unknown>)); });
    expect(await one.cmd({ type: 'cmd:session.archive', sessionId: '00000000-0000-4000-8000-000000000000', archived: true })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    expect(parseFrame(JSON.parse(JSON.stringify(a1))).ok).toBe(true);
  });

  it('cmd:session.fork: новая сессия «форк · <имя>» с полями источника, forkOf = его claudeSessionId, без своего id — до init; поднимает forkFactory (resume + forkSession у владельца), event:session.created обоим уровням', async () => {
    const r = await rig({ fork: true, profiles: true, store: true });
    const hub = await hubFor(r);
    const one = await client(hub, 1);
    const two = await client(hub, 2);
    const sid = await newSession(r, two, { name: 'Исходная', profile: 'yan', model: 'claude-fake', effort: 'xhigh', ultracode: true, permissionMode: 'acceptEdits', projectId: 'p1' });
    await withHistory(r, two, hub, sid);
    // ещё без claudeSessionId (сессия, не ходившая ни разу) — FORK_IMPOSSIBLE, как бета
    const virgin = await newSession(r, two, { name: 'Нет истории' });
    await until('готова', () => hub.registry.summary(virgin)?.state === 'idle');
    expect(await one.cmd({ type: 'cmd:session.fork', sessionId: virgin })).toMatchObject({ ok: false, code: 'FORK_IMPOSSIBLE', message: 'сессия не найдена, ещё без claudeSessionId или форк не сконфигурирован' });
    const from = one.frames.length;
    const fr = await one.cmd({ type: 'cmd:session.fork', sessionId: sid });
    expect(fr['ok'], JSON.stringify(fr)).toBe(true);
    const fid = String(data(fr)['sessionId']);
    expect(fid).not.toBe(sid);
    // поднимлась forkFactory с полями источника и forkOf, без claudeSessionId, без пометок воркера
    const made = r.made.find((m) => m.seed.id === fid)!;
    expect(made.kind).toBe('fork');
    expect(made.seed).toMatchObject({ id: fid, name: 'форк · Исходная', forkOf: 'native-new', cwd: r.proj, model: 'claude-fake', profile: 'yan', effort: 'xhigh', ultracode: true, permissionMode: 'acceptEdits', projectId: 'p1' });
    expect(made.seed.claudeSessionId).toBeUndefined();
    expect(hub.registry.summary(fid)).toMatchObject({ id: fid, name: 'форк · Исходная', model: 'claude-fake', profile: 'yan', effort: 'xhigh', projectId: 'p1' });
    expect(hub.registry.summary(fid)).not.toHaveProperty('archived');
    await until('created обоим уровням', () => one.frames.slice(from).some((f) => f['type'] === 'event:session.created' && (f['session'] as Record<string, unknown>)?.id === fid) && two.of('event:session.created').some((f) => (f['session'] as Record<string, unknown>)?.id === fid));
    // новый id приходит с init первого хода; сводка — как у новой сессии; в реестре на диске — forkOf (переживает рестарт)
    await until('готова', () => hub.registry.summary(fid)?.state === 'idle');
    await withHistory(r, two, hub, fid);
    expect(r.driver.seeds().find((x) => x.id === fid)).toMatchObject({ forkOf: 'native-new', claudeSessionId: 'native-fork' });
    expect(JSON.parse(readFileSync(join(r.dir, 'sessions.json'), 'utf8')).sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: fid, forkOf: 'native-new', claudeSessionId: 'native-fork' })]));
    // исходная не тронута
    expect(r.driver.seeds().find((x) => x.id === sid)).toMatchObject({ claudeSessionId: 'native-new', name: 'Исходная' });
    expect(r.driver.seeds().find((x) => x.id === sid)).not.toHaveProperty('forkOf');
  });

  it('cmd:session.fork: отказы одним кодом FORK_IMPOSSIBLE — чужая сессия, форк не сконфигурирован (нет forkFactory), codex-харнес; тёплый слот форк не берёт (claim не умеет resume)', async () => {
    const r0 = await rig({ profiles: true });
    const hub0 = await hubFor(r0);
    const c0 = await client(hub0, 2);
    const s0 = await newSession(r0, c0, { name: 'Без фабрики' });
    await withHistory(r0, c0, hub0, s0);
    expect(await c0.cmd({ type: 'cmd:session.fork', sessionId: s0 })).toMatchObject({ ok: false, code: 'FORK_IMPOSSIBLE' });
    expect(r0.made).toHaveLength(1);
    // чужая
    expect(await c0.cmd({ type: 'cmd:session.fork', sessionId: '00000000-0000-4000-8000-000000000000' })).toMatchObject({ ok: false, code: 'FORK_IMPOSSIBLE' });
    // пул: обычная сессия берёт тёплый слот, форк — нет (forkFactory)
    const pool = new FakePool(2);
    const r = await rig({ fork: true, pool, delegateOff: true });
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const sid = await newSession(r, c, { name: 'Тёплая' });
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    expect(pool.takes).toHaveLength(1);
    expect(pool.takes[0]).toMatchObject({ id: sid });
    await withHistory(r, c, hub, sid);
    const fr = await c.cmd({ type: 'cmd:session.fork', sessionId: sid });
    expect(fr['ok'], JSON.stringify(fr)).toBe(true);
    const fid = String(data(fr)['sessionId']);
    await until('готов форк', () => hub.registry.summary(fid)?.state === 'idle');
    expect(pool.takes).toHaveLength(1); // второй take не было: форк — холодно
    expect(r.made.map((m) => [m.kind, m.seed.id])).toEqual([['fork', fid]]);
    expect(pool.stopped).toBe(false);
    // codex-сессия (харнес не Claude): историю так не скопировать — FORK_IMPOSSIBLE, новых сессий нет
    const r2 = await rig({ fork: true });
    const hub2 = await hubFor(r2);
    const c2 = await client(hub2, 2);
    const madeBefore = r2.made.length;
    // seed с harness: codex поднимается рантаймом только с реестром харнесов; здесь — сессия уже в реестре хоста (restore)
    const codexSeed: SessionSeed = { id: '11111111-1111-4111-8111-111111111111', cwd: r2.proj, name: 'Кодекс', harness: 'codex', provider: 'codex', claudeSessionId: 'codex-native' };
    r2.driver.restore([codexSeed]);
    await until('в реестре хаба', () => hub2.registry.summary(codexSeed.id) !== undefined);
    const fr3 = await c2.cmd({ type: 'cmd:session.fork', sessionId: codexSeed.id });
    expect(fr3).toMatchObject({ ok: false, code: 'FORK_IMPOSSIBLE' });
    expect(r2.made.length).toBe(madeBefore);
  });

  it('cmd:session.fork после смерти процесса: остывшая без своего claudeSessionId возрождается снова форком; с id — обычным resume', async () => {
    const r = await rig({ fork: true, store: true });
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const sid = await newSession(r, c, { name: 'История' });
    await withHistory(r, c, hub, sid);
    // форк, чей процесс не дожил до init (ready без хода — init подставной запрос шлёт только первой репликой): остановлен — dead без claudeSessionId
    const fr = await c.cmd({ type: 'cmd:session.fork', sessionId: sid });
    const fid = String(data(fr)['sessionId']);
    await until('готов (ready)', () => hub.registry.summary(fid)?.state === 'idle');
    await c.cmd({ type: 'cmd:session.stop', sessionId: fid });
    await until('dead', () => hub.registry.summary(fid)?.state === 'dead');
    expect(r.driver.seeds().find((x) => x.id === fid)).toMatchObject({ forkOf: 'native-new' });
    expect(r.driver.seeds().find((x) => x.id === fid)!.claudeSessionId).toBeUndefined();
    // wake → снова forkFactory (копия истории источника), а не пустая новая
    const wakes = await c.cmd({ type: 'cmd:session.wake', sessionId: fid });
    expect(data(wakes)).toEqual({ result: 'woken' });
    expect(r.made.filter((m) => m.seed.id === fid).map((m) => m.kind)).toEqual(['fork', 'fork']);
    await c.cmd({ type: 'cmd:session.stop', sessionId: fid });
    await until('dead', () => hub.registry.summary(fid)?.state === 'dead');
    // форк с историей (дожил до init) после stop/wake — resume, как любая сессия
    const fid2 = String(data(await c.cmd({ type: 'cmd:session.fork', sessionId: sid }))['sessionId']);
    await until('готов', () => hub.registry.summary(fid2)?.state === 'idle');
    await withHistory(r, c, hub, fid2);
    expect(r.driver.seeds().find((x) => x.id === fid2)).toMatchObject({ forkOf: 'native-new', claudeSessionId: 'native-fork' });
    const madeBefore = r.made.filter((m) => m.seed.id === fid2).length;
    await c.cmd({ type: 'cmd:session.stop', sessionId: fid2 });
    await until('dead', () => hub.registry.summary(fid2)?.state === 'dead');
    await c.cmd({ type: 'cmd:session.wake', sessionId: fid2 });
    await until('готов', () => hub.registry.summary(fid2)?.state === 'idle');
    expect(r.made.filter((m) => m.seed.id === fid2).slice(madeBefore).map((m) => m.kind)).toEqual(['resume']);
  });
});
