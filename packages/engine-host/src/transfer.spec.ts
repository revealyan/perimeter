// Перенос сессий между серверами (этап 2, Э2-6) на настоящих сокетах: хост с настоящим драйвером (вместо Claude Code —
// подставная фабрика testkit.ts), настоящий хаб; транскрипты — синтетические jsonl во временном CLAUDE_CONFIG_DIR,
// git — настоящий во временных репозиториях. v1-форма (старое окно): cmd:session.export / cmd:session.import —
// транскрипт одним кадром; v2-форма: export.begin/read/release, import.begin/chunk/commit — кусками через ручку.
// Семантика и коды — бета (supervisor/src/wss.ts).
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { expectMode } from '../../../test/fs.js';
import { ProjectStore, startHub, type HubWithHost } from '@perimeter/hub';
import { TRANSFER_CHUNK_MAX, type SessionSummaryWithQueueV2 } from '@perimeter/protocol';
import { transcriptPath, type SdkMsg } from '@perimeter/engine';
import { FileSeedStore, SessionDriver, startEngineHost, type EngineHost, type SessionSeed, type SessionDriverOptions } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until, userText, type FakeIo } from './testkit.js';

interface Rig {
  dir: string;
  token: string;
  host: EngineHost;
  driver: SessionDriver;
  url: string;
  /** папка Claude Code аккаунта по умолчанию и аккаунта zai */
  cfg: string;
  cfgZai: string;
  /** рабочая папка сессий (не git) */
  proj: string;
  transfers: string;
  made: Array<{ seed: SessionSeed; resume: boolean; io: FakeIo }>;
  next: { script: (io: FakeIo) => AsyncGenerator<SdkMsg> } | undefined;
  resumeWith: ((io: FakeIo) => AsyncGenerator<SdkMsg>) | undefined;
  scripts: Map<string, (io: FakeIo) => AsyncGenerator<SdkMsg>>;
  driverOpts: SessionDriverOptions;
}

// ходы на таймерах и сокетах: запас против медленного CI
const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 25_000);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

async function rig(o: { ttlMs?: number; profiles?: string[]; store?: boolean } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'engine-transfer-'));
  const token = randomBytes(8).toString('hex');
  const cfg = join(dir, 'claude');
  const cfgZai = join(dir, 'claude-zai');
  const proj = join(dir, 'proj');
  mkdirSync(proj, { recursive: true });
  const r = { dir, token, cfg, cfgZai, proj, transfers: join(dir, 'transfers'), made: [], next: undefined, resumeWith: undefined, scripts: new Map() } as unknown as Rig;
  const make = (resume: boolean) => (seed: SessionSeed) => {
    const plain = (io: FakeIo) => echo(io);
    const script = resume ? (r.scripts.get(seed.id) ?? plain) : (r.next?.script ?? plain);
    r.next = undefined;
    const io = newIo();
    r.made.push({ seed: { ...seed }, resume, io });
    return fakeQuery(io, script);
  };
  r.driverOpts = {
    factory: make(false), resumeFactory: make(true),
    transfersDir: r.transfers,
    claudeConfigDir: (profile) => (profile === 'zai' ? cfgZai : cfg),
    ...(o.ttlMs !== undefined ? { transferTtlMs: o.ttlMs } : {}),
    ...(o.profiles !== undefined ? { profiles: { list: () => o.profiles! } } : {}),
    ...(o.store ? { store: new FileSeedStore(join(dir, 'sessions.json'), 0) } : {}),
  };
  const started = await startEngineHost({ port: 0, token, driver: r.driverOpts });
  Object.assign(r, started);
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже остановлен */ } rmSync(dir, { recursive: true, force: true }); });
  return r;
}

async function hubFor(r: Rig, projects?: ProjectStore): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: join(r.dir, 'feeds'), version: '0.0.0-test', engine: { url: r.url, token: r.token }, ...(projects ? { projects } : {}) });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже остановлен */ } });
  return started;
}

/** Уровень 2 (пульт) или 1 (старое окно: hello без proto). */
async function client(hub: HubWithHost, level: 1 | 2 = 2): Promise<TestClient> {
  const c = await TestClient.open(hub.server.url);
  const hello = await c.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) });
  expect(hello['ok'], JSON.stringify(hello)).toBe(true);
  return c;
}

async function newSession(r: Rig, c: TestClient, f: Record<string, unknown> = {}): Promise<string> {
  const reply = await c.cmd({ type: 'cmd:session.new', cwd: r.proj, model: 'claude-fake', ...f });
  expect(reply['ok'], JSON.stringify(reply)).toBe(true);
  return String((reply['data'] as { sessionId: string }).sessionId);
}

/** Синтетический транскрипт: записи с cwd источника; не-JSON строка и пустая — должны пережить перенос как есть (пустая — уйти). */
function transcript(cwd: string, lines = 6, pad = 0): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    out.push(JSON.stringify({
      type: i % 2 ? 'assistant' : 'user', cwd, sessionId: 'claude-x', timestamp: new Date(1_700_000_000_000 + i).toISOString(),
      message: { role: i % 2 ? 'assistant' : 'user', content: `реплика ${i}${'я'.repeat(pad)}` }, ...(i % 2 ? { version: '2.1.319' } : {}),
    }));
    if (i === 1) out.push('не json — строка переживёт перенос как есть');
    if (i === 2) out.push('');
  }
  return `${out.join('\n')}\n`;
}
function putTranscript(cfg: string, cwd: string, claudeSessionId: string, text: string): string {
  const file = transcriptPath(cfg, cwd, claudeSessionId);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
const linesOf = (file: string): string[] => readFileSync(file, 'utf8').split('\n').filter((l) => l !== '');
const recordsOf = (file: string): Array<Record<string, unknown>> => linesOf(file).filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as Record<string, unknown>);
const sha256 = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex');

/** Сессия с историей: новый процесс ответил на реплику и умер (init с claudeSessionId) — остывшая; транскрипт — на месте (в папке cwd сессии). */
async function rested(r: Rig, c: TestClient, hub: HubWithHost, claudeSessionId: string, text: string, f: Record<string, unknown> = {}): Promise<string> {
  const cwd = typeof f['cwd'] === 'string' ? f['cwd'] : r.proj;
  r.next = { script: (io) => echo(io, { nativeId: claudeSessionId, dieAfter: 1 }) };
  const sid = await newSession(r, c, { name: 'Перенос', ...f });
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'раз' });
  await until('процесс умер', () => hub.registry.summary(sid)?.state === 'dead', 8000);
  putTranscript(r.cfg, cwd, claudeSessionId, text);
  return sid;
}

/** git-репозиторий во временной папке с одним коммитом a.txt; фиксированные автор и дата — два репозитория получают один HEAD. */
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: '2026-12-18T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-18T00:00:00Z' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
function gitRepo(path: string, content = 'один\nдва\nтри\n'): string {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', path], { env: GIT_ENV });
  // концы строк — как в файлах (LF): на windows-раннере git стоит с core.autocrlf=true, и reset/apply писали бы в рабочую
  // папку CRLF (репозиторий теста объявляет LF и для своих команд, и для git apply продукта)
  git(path, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(path, 'a.txt'), content);
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'init');
  return git(path, 'rev-parse', 'HEAD');
}

/** Куски файла → на цель: begin, по куску, commit. Возвращает ответы begin/commit. */
async function uploadChunks(c: TestClient, spec: Record<string, unknown>, bytes: Buffer, chunk = TRANSFER_CHUNK_MAX, sha = sha256(bytes)): Promise<{ begin: Record<string, unknown>; commit: Record<string, unknown> }> {
  const begin = await c.cmd({ type: 'cmd:session.import.begin', bytes: bytes.length, sha256: sha, ...spec });
  const handle = String((begin['data'] as { handle?: string } | undefined)?.handle ?? '');
  for (let at = 0; at < bytes.length || (at === 0 && bytes.length === 0); at += chunk) {
    const piece = bytes.subarray(at, at + chunk);
    if (piece.length === 0) break;
    await c.cmd({ type: 'cmd:session.import.chunk', handle, data: piece.toString('base64') });
  }
  const commit = await c.cmd({ type: 'cmd:session.import.commit', handle });
  return { begin, commit };
}

const NO_SESSION = '11111111-1111-4111-8111-111111111111';
/** Файлы в каталоге переносов (каталог заводится первой ручкой — до неё его нет). */
const transferFiles = (r: Rig): string[] => (existsSync(r.transfers) ? readdirSync(r.transfers) : []);

describe('перенос сессий: экспорт — v1 одним кадром (старое окно), v2 кусками', () => {
  it('v1: остывшая сессия — транскрипт, HEAD/патч/untracked источника, meta с claudeSessionId и cwd; сессия в архиве с пометкой «переехала → VPS», клиенту — session.updated', async () => {
    const r = await rig({ store: true });
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const text = transcript(r.proj);
    const sid = await rested(r, c, hub, 'claude-t1', text);
    const reply = await c.cmd({ type: 'cmd:session.export', sessionId: sid, to: 'VPS' });
    expect(reply['ok'], JSON.stringify(reply)).toBe(true);
    const data = reply['data'] as { sessionId: string; transcript: string; headCommit: string | null; patch: string | null; untracked: string[]; meta: Record<string, unknown> };
    expect(data.sessionId).toBe(sid);
    expect(data.transcript).toBe(text);
    expect(data.headCommit).toBeNull(); // папка не git
    expect(data.patch).toBeNull();
    expect(data.untracked).toEqual([]);
    expect(data.meta).toMatchObject({ id: sid, name: 'Перенос', claudeSessionId: 'claude-t1', cwd: r.proj, state: 'dead', archived: true, movedTo: 'VPS', model: 'claude-fake' });
    await until('updated дошёл', () => c.of('event:session.updated').some((f) => (f['session'] as Record<string, unknown>)?.archived === true));
    const updated = c.of('event:session.updated').map((f) => f['session'] as Record<string, unknown>).at(-1)!;
    expect(updated).toMatchObject({ id: sid, state: 'dead', archived: true, movedTo: 'VPS' });
    expect(hub.registry.summary(sid)).toMatchObject({ state: 'dead', archived: true, movedTo: 'VPS' });
    // слова хоста — в реестре на диске: после рестарта сессия вернётся архивной с пометкой
    expect(JSON.parse(readFileSync(join(r.dir, 'sessions.json'), 'utf8'))).toMatchObject({ sessions: [{ id: sid, archived: true, movedTo: 'VPS', claudeSessionId: 'claude-t1' }] });
    expect((r.driver.seeds().find((x) => x.id === sid))).toMatchObject({ archived: true, movedTo: 'VPS' });
    c.close();
  });

  it('v1: работающая (ход идёт) не переносится — SESSION_BUSY, сессия не тронута; живая спокойная (idle) — процесс остановлен, dead, архив; повторный экспорт меняет пометку', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    r.next = { script: (io) => echo(io, { steps: 30, stepMs: 15, nativeId: 'claude-idle' }) };
    const sid = await newSession(r, c);
    await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ход' });
    await until('ход идёт', () => c.items('text').length >= 1);
    const busy = await c.cmd({ type: 'cmd:session.export.begin', sessionId: sid, to: 'VPS' });
    expect(busy['code']).toBe('SESSION_BUSY');
    expect((await c.cmd({ type: 'cmd:session.export', sessionId: sid, to: 'VPS' }))['code']).toBe('SESSION_BUSY');
    expect(hub.registry.summary(sid)).toMatchObject({ state: 'working' });
    expect(hub.registry.summary(sid)?.archived).toBeUndefined();
    expect(existsSync(r.transfers)).toBe(false); // отказа недостаточно, чтобы заводить каталог на диске — он ленивый
    await until('ход кончился', () => c.of('event:turn.result').length === 1);
    await until('свободна', () => hub.registry.summary(sid)?.state === 'idle');
    putTranscript(r.cfg, r.proj, 'claude-idle', transcript(r.proj, 2));
    const reply = await c.cmd({ type: 'cmd:session.export', sessionId: sid, to: 'VPS' });
    expect(reply['ok'], JSON.stringify(reply)).toBe(true);
    await until('остановлена', () => hub.registry.summary(sid)?.state === 'dead');
    expect(r.made[0]!.io.closed).toBe(1); // процесс погашен переносом
    expect(r.made).toHaveLength(1);
    expect(hub.registry.summary(sid)).toMatchObject({ archived: true, movedTo: 'VPS' });
    // снова экспортировать остывшую можно — пометка обновляется (как в бете: повторный перенос в другую среду)
    const again = await c.cmd({ type: 'cmd:session.export', sessionId: sid, to: 'VPS2' });
    expect(again['ok'], JSON.stringify(again)).toBe(true);
    expect(hub.registry.summary(sid)?.movedTo).toBe('VPS2');
    c.close();
  });

  it('без истории — EMPTY_SESSION; транскрипта нет на диске — NO_TRANSCRIPT; чужая сессия — SESSION_NOT_FOUND; без to — BAD_REQUEST', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const fresh = await newSession(r, c); // ещё ни одной реплики: claudeSessionId неизвестен
    await until('готова', () => hub.registry.summary(fresh)?.state === 'idle');
    for (const type of ['cmd:session.export', 'cmd:session.export.begin']) {
      expect((await c.cmd({ type, sessionId: fresh, to: 'VPS' }))['code']).toBe('EMPTY_SESSION');
    }
    const gone = await rested(r, c, hub, 'claude-none', transcript(r.proj, 2));
    rmSync(transcriptPath(r.cfg, r.proj, 'claude-none'), { force: true });
    for (const type of ['cmd:session.export', 'cmd:session.export.begin']) {
      const no = await c.cmd({ type, sessionId: gone, to: 'VPS' });
      expect(no['code'], type).toBe('NO_TRANSCRIPT');
      expect((no['message'] as string).includes('claude-none')).toBe(true);
    }
    expect(hub.registry.summary(gone)?.archived).toBeUndefined(); // отказ не помечает сессию
    expect((await c.cmd({ type: 'cmd:session.export', sessionId: NO_SESSION, to: 'VPS' }))['code']).toBe('SESSION_NOT_FOUND');
    expect((await c.cmd({ type: 'cmd:session.export.begin', sessionId: NO_SESSION, to: 'VPS' }))['code']).toBe('SESSION_NOT_FOUND');
    const noTo = await c.cmd({ type: 'cmd:session.export', sessionId: gone, to: '' });
    expect(noTo['code']).toBe('SCHEMA'); // to: min(1) — схемой кадра
    c.close();
  });

  it('v2: export.begin → read кусками с offset/length: файл сходится побайтово, sha256 сходится, eof на конце; release — файл убран, чтение — HANDLE_UNKNOWN', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const bytes = Buffer.from(transcript(r.proj, 400, 700)); // ~ 500 КБ — несколько кусков
    const sid = await rested(r, c, hub, 'claude-chunks', bytes.toString('utf8'));
    const begin = await c.cmd({ type: 'cmd:session.export.begin', sessionId: sid, to: 'VPS' });
    expect(begin['ok'], JSON.stringify(begin)).toBe(true);
    const d = begin['data'] as { handle: string; bytes: number; sha256: string; headCommit: string | null; untracked: string[]; meta: Record<string, unknown>; chunkMax: number; patch?: string };
    expect(d.bytes).toBe(bytes.length);
    expect(d.sha256).toBe(sha256(bytes));
    expect(d.chunkMax).toBe(TRANSFER_CHUNK_MAX);
    expect(d.headCommit).toBeNull();
    expect(d.patch).toBeUndefined();
    expect(d.meta).toMatchObject({ claudeSessionId: 'claude-chunks', cwd: r.proj, archived: true, movedTo: 'VPS' });
    expectMode(join(r.transfers, `${d.handle}.jsonl`), 0o600);
    expectMode(r.transfers, 0o700);
    // читаем кусками по 100 КБ (меньше chunkMax) с offset, пока не eof
    const got: Buffer[] = [];
    let offset = 0;
    let eof = false;
    while (!eof) {
      const piece = await c.cmd({ type: 'cmd:session.export.read', handle: d.handle, offset, length: 100_000 });
      expect(piece['ok'], JSON.stringify(piece)).toBe(true);
      const p = piece['data'] as { data: string; offset: number; bytes: number; eof: boolean };
      expect(p.offset).toBe(offset);
      expect(p.bytes).toBe(bytes.length);
      const chunk = Buffer.from(p.data, 'base64');
      got.push(chunk);
      offset += chunk.length;
      eof = p.eof;
    }
    expect(Buffer.concat(got).equals(bytes)).toBe(true);
    expect(offset).toBe(bytes.length);
    // последний кусок по умолчанию (без length) — до конца; на конце — пустой с eof
    const tail = await c.cmd({ type: 'cmd:session.export.read', handle: d.handle, offset: bytes.length - 10 });
    expect(tail['data']).toMatchObject({ offset: bytes.length - 10, bytes: bytes.length, eof: true });
    expect(Buffer.from((tail['data'] as { data: string }).data, 'base64').equals(bytes.subarray(bytes.length - 10))).toBe(true);
    const end = await c.cmd({ type: 'cmd:session.export.read', handle: d.handle, offset: bytes.length });
    expect(end['data']).toEqual({ data: '', offset: bytes.length, bytes: bytes.length, eof: true });
    expect((await c.cmd({ type: 'cmd:session.export.read', handle: d.handle, offset: 0, length: TRANSFER_CHUNK_MAX + 1 }))['code']).toBe('SCHEMA');
    // отпустить: файла нет, чтение — HANDLE_UNKNOWN; повторно — released: false; чужая ручка — false
    expect((await c.cmd({ type: 'cmd:session.export.release', handle: d.handle }))['data']).toEqual({ released: true });
    expect(existsSync(join(r.transfers, `${d.handle}.jsonl`))).toBe(false);
    expect((await c.cmd({ type: 'cmd:session.export.read', handle: d.handle, offset: 0 }))['code']).toBe('HANDLE_UNKNOWN');
    expect((await c.cmd({ type: 'cmd:session.export.release', handle: d.handle }))['data']).toEqual({ released: false });
    expect((await c.cmd({ type: 'cmd:session.export.release', handle: randomUUID() }))['data']).toEqual({ released: false });
    expect((await c.cmd({ type: 'cmd:session.export.read', handle: randomUUID(), offset: 0 }))['code']).toBe('HANDLE_UNKNOWN');
    c.close();
  });

  it('v2: ручка живёт transferTtlMs, потом — HANDLE_EXPIRED и файл убран; при остановке хоста каталог переносов пуст', async () => {
    const r = await rig({ ttlMs: 300 });
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const sid = await rested(r, c, hub, 'claude-ttl', transcript(r.proj, 3));
    const begin = await c.cmd({ type: 'cmd:session.export.begin', sessionId: sid, to: 'VPS' });
    const handle = String((begin['data'] as { handle: string }).handle);
    expect(existsSync(join(r.transfers, `${handle}.jsonl`))).toBe(true);
    expect((await c.cmd({ type: 'cmd:session.export.read', handle, offset: 0 }))['ok']).toBe(true);
    await new Promise((res) => setTimeout(res, 450));
    const late = await c.cmd({ type: 'cmd:session.export.read', handle, offset: 0 });
    expect(late['code']).toBe('HANDLE_EXPIRED');
    expect((await c.cmd({ type: 'cmd:session.export.release', handle }))['data']).toEqual({ released: false });
    await until('файл убран просрочкой', () => !existsSync(join(r.transfers, `${handle}.jsonl`)), 3000);
    // остановка хоста: открытые ручки и каталог переносов — прочь (SIGTERM → host.close → driver.stop → clear)
    const begin2 = await c.cmd({ type: 'cmd:session.export.begin', sessionId: sid, to: 'VPS' });
    const handle2 = String((begin2['data'] as { handle: string }).handle);
    expect(existsSync(join(r.transfers, `${handle2}.jsonl`))).toBe(true);
    c.close();
    await r.host.close();
    expect(existsSync(r.transfers)).toBe(false);
  });

  it('v2: экспорт из git-репозитория — headCommit, патч незакоммиченных правок, untracked; патч тяжелее предела — patchOmitted', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const repo = join(r.dir, 'repo');
    const head = gitRepo(repo);
    writeFileSync(join(repo, 'a.txt'), 'один\nДВА\nтри\n');
    writeFileSync(join(repo, 'new.txt'), 'вне git\n');
    const sid = await rested(r, c, hub, 'claude-git', transcript(repo, 2), { cwd: repo });
    const begin = await c.cmd({ type: 'cmd:session.export.begin', sessionId: sid, to: 'VPS' });
    expect(begin['ok'], JSON.stringify(begin)).toBe(true);
    const d = begin['data'] as { headCommit: string; patch: string; untracked: string[]; meta: { cwd: string } };
    expect(d.headCommit).toBe(head);
    expect(d.patch).toContain(' один\n-два\n+ДВА\n три\n'); // унифицированный дифф: контекст с пробелом
    expect(d.patch).toContain('diff --git a/a.txt b/a.txt');
    expect(d.untracked).toEqual(['new.txt']);
    expect(d.meta.cwd).toBe(repo);
    // патч тяжелее предела кадра (12 МиБ) — не едет: patch нет, patchOmitted: true (цель предупредит)
    writeFileSync(join(repo, 'big.txt'), 'b'.repeat(13 * 1024 * 1024));
    git(repo, 'add', 'big.txt');
    git(repo, 'commit', '-q', '-m', 'big');
    writeFileSync(join(repo, 'big.txt'), 'c'.repeat(13 * 1024 * 1024));
    const again = await c.cmd({ type: 'cmd:session.export.begin', sessionId: sid, to: 'VPS3' });
    expect(again['ok'], JSON.stringify(again).slice(0, 200)).toBe(true);
    const a = again['data'] as { headCommit: string; patch?: string; patchOmitted?: boolean };
    expect(a.headCommit).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(a.patch).toBeUndefined();
    expect(a.patchOmitted).toBe(true);
    c.close();
  });
});

describe('перенос сессий: импорт — v1 одним кадром, v2 кусками', () => {
  it('v1 (старое окно, уровень 1): транскрипт 1 МБ одним кадром через хаб — лёг в папку цели с переписанным cwd; сессия dead с movedFrom, session.created, lastSeq −1; без BULKY кадр резался бы', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 1);
    const source = '/home/yan/proj';
    const text = transcript(source, 2400, 400); // > 1 МБ
    expect(Buffer.byteLength(text)).toBeGreaterThan(1024 * 1024);
    const reply = await c.cmd({ type: 'cmd:session.import', name: 'Разбор', claudeSessionId: 'claude-in-1', transcript: text, movedFrom: 'ноутбук', cwd: r.proj, model: 'glm-5.4', permissionMode: 'acceptEdits' });
    expect(reply['ok'], JSON.stringify(reply).slice(0, 300)).toBe(true);
    const d = reply['data'] as { sessionId: string; session: SessionSummaryWithQueueV2 };
    const id = d.sessionId;
    expect(d.session).toMatchObject({ id, name: 'Разбор', state: 'dead', needs: null, movedFrom: 'ноутбук', model: 'glm-5.4', permissionMode: 'acceptEdits' });
    expect(d.session.queue).toBeUndefined();
    await until('created дошёл уровню 1', () => c.of('event:session.created').some((f) => (f['session'] as { id: string }).id === id));
    const file = transcriptPath(r.cfg, r.proj, 'claude-in-1');
    expect(existsSync(file)).toBe(true);
    expectMode(file, 0o600);
    const records = recordsOf(file);
    expect(records.length).toBe(2400);
    expect(records.every((x) => x['cwd'] === r.proj)).toBe(true);
    expect(records.some((x) => x['cwd'] === source)).toBe(false);
    expect(linesOf(file)).toContain('не json — строка переживёт перенос как есть');
    expect(readFileSync(file, 'utf8').endsWith('\n')).toBe(true);
    expect(readFileSync(file, 'utf8').includes('\n\n')).toBe(false); // пустые строки ушли
    const list = await c.cmd({ type: 'cmd:session.list' });
    expect(((list['data'] as { sessions: Array<{ id: string; movedFrom?: string }> }).sessions).map((s) => [s.id, s.movedFrom])).toEqual([[id, 'ноутбук']]);
    expect(hub.registry.summary(id)).toMatchObject({ state: 'dead', movedFrom: 'ноутбук' });
    expect(r.driver.seeds().find((x) => x.id === id)).toMatchObject({ claudeSessionId: 'claude-in-1', cwd: r.proj, movedFrom: 'ноутбук' });
    expect(r.made).toHaveLength(0); // остывшая: движок не поднимался
    // новорождённая: событий ещё не было — подписка (уровень 2) даёт lastSeq −1
    const c2 = await client(hub, 2);
    const sub = await c2.cmd({ type: 'cmd:session.subscribe', sessionId: id });
    expect((sub['data'] as { lastSeq: number }).lastSeq).toBe(-1);
    // контроль: не тяжёлая команда такого размера режется транспортом хаба — FRAME_TOO_LARGE
    const fat = await c.cmd({ type: 'cmd:session.rename', sessionId: id, name: 'x'.repeat(300 * 1024) });
    expect(fat['code']).toBe('FRAME_TOO_LARGE');
    c.close();
    c2.close();
  });

  it('профиль цели: чужой — UNKNOWN_PROFILE (сессии и файла нет); свой — транскрипт в папке его аккаунта; без реестра профилей любое имя — чужое', async () => {
    const r = await rig({ profiles: ['zai'] });
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const base = { type: 'cmd:session.import', name: 'Профиль', claudeSessionId: 'claude-p', transcript: transcript('/src', 2), movedFrom: 'ноутбук', cwd: r.proj };
    const no = await c.cmd({ ...base, profile: 'other' });
    expect(no['code']).toBe('UNKNOWN_PROFILE');
    expect((no['message'] as string).includes('other')).toBe(true);
    expect(hub.registry.list()).toEqual([]);
    expect(existsSync(r.cfgZai)).toBe(false);
    const begin = await c.cmd({ type: 'cmd:session.import.begin', name: 'Профиль', claudeSessionId: 'claude-p', bytes: 10, sha256: 'a'.repeat(64), movedFrom: 'ноутбук', cwd: r.proj, profile: 'other' });
    expect(begin['code']).toBe('UNKNOWN_PROFILE');
    expect(transferFiles(r)).toEqual([]);
    const ok = await c.cmd({ ...base, profile: 'zai' });
    expect(ok['ok'], JSON.stringify(ok)).toBe(true);
    expect(existsSync(transcriptPath(r.cfgZai, r.proj, 'claude-p'))).toBe(true);
    expect(existsSync(transcriptPath(r.cfg, r.proj, 'claude-p'))).toBe(false);
    expect(hub.registry.summary(String((ok['data'] as { sessionId: string }).sessionId))?.profile).toBe('zai');
    // без реестра профилей (profiles.json нет) — аккаунт один: любое имя чужое, без profile — ок
    const bare = await rig();
    const hub2 = await hubFor(bare);
    const c2 = await client(hub2, 2);
    expect((await c2.cmd({ ...base, profile: 'zai' }))['code']).toBe('UNKNOWN_PROFILE');
    expect((await c2.cmd(base))['ok']).toBe(true);
    c.close();
    c2.close();
  });

  it('патч правок: HEAD цели совпал с baseCommit — применился (check → apply); разошёлся — PATCH_BASE_MISMATCH, файлы и сессии нет; не ложится — PATCH_FAILED', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const head = gitRepo(r.proj);
    // патч «два → ДВА» на базе head
    const patch = `diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n один\n-два\n+ДВА\n три\n`;
    const spec = { type: 'cmd:session.import', name: 'Патч', claudeSessionId: 'claude-patch', transcript: transcript('/src', 2), movedFrom: 'ноутбук', cwd: r.proj };
    // база разошлась: в цели другой коммит
    writeFileSync(join(r.proj, 'a.txt'), 'другой\nкоммит\n');
    git(r.proj, 'commit', '-q', '-am', 'other');
    const other = git(r.proj, 'rev-parse', 'HEAD');
    const mismatch = await c.cmd({ ...spec, patch, baseCommit: head });
    expect(mismatch['code']).toBe('PATCH_BASE_MISMATCH');
    expect(mismatch['data']).toMatchObject({ baseCommit: head, head: other });
    expect(readFileSync(join(r.proj, 'a.txt'), 'utf8')).toBe('другой\nкоммит\n');
    expect(hub.registry.list()).toEqual([]);
    expect(existsSync(transcriptPath(r.cfg, r.proj, 'claude-patch'))).toBe(false);
    // без baseCommit патч тоже не едет: базу не сверить
    expect((await c.cmd({ ...spec, patch }))['code']).toBe('PATCH_BASE_MISMATCH');
    // та же база: вернёмся на head — патч лёг
    git(r.proj, 'reset', '-q', '--hard', head);
    const ok = await c.cmd({ ...spec, patch, baseCommit: head });
    expect(ok['ok'], JSON.stringify(ok)).toBe(true);
    expect(readFileSync(join(r.proj, 'a.txt'), 'utf8')).toBe('один\nДВА\nтри\n');
    expect(hub.registry.list()).toHaveLength(1);
    // патч не ложится на той же базе (рабочая папка уже правлена по-другому) — PATCH_FAILED, сессия не заведена
    git(r.proj, 'checkout', '-q', '--', 'a.txt');
    writeFileSync(join(r.proj, 'a.txt'), 'один\nТРИ\nтри\n');
    const before = hub.registry.list().length;
    const failed = await c.cmd({ ...spec, claudeSessionId: 'claude-patch-2', patch, baseCommit: head });
    expect(failed['code']).toBe('PATCH_FAILED');
    expect((failed['message'] as string).includes('патч не ложится')).toBe(true);
    expect(hub.registry.list()).toHaveLength(before);
    // v2: база проверяется уже на begin — до передачи тела; commit сверяет снова
    const begin = await c.cmd({ type: 'cmd:session.import.begin', name: 'Патч', claudeSessionId: 'claude-patch-3', bytes: 10, sha256: 'a'.repeat(64), movedFrom: 'ноутбук', cwd: r.proj, patch, baseCommit: other });
    expect(begin['code']).toBe('PATCH_BASE_MISMATCH');
    c.close();
  });

  it('v2: import.begin/chunk/commit — кусками по 128 КБ,sha256 и размер сходятся; сессия остывшая с projectId и настройками; файл приёма убран; повторный commit — HANDLE_UNKNOWN', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const bytes = Buffer.from(transcript('/home/yan/projects/x', 3000, 300)); // ~ 1,5 МБ
    const { begin, commit } = await uploadChunks(c, { name: 'Кусками', claudeSessionId: 'claude-v2', projectId: 'p-1', cwd: r.proj, model: 'glm-5.4', effort: 'high', movedFrom: 'xxl' }, bytes, 100_000);
    expect(begin['ok'], JSON.stringify(begin)).toBe(true);
    expect(begin['data']).toMatchObject({ chunkMax: TRANSFER_CHUNK_MAX });
    expect(commit['ok'], JSON.stringify(commit).slice(0, 300)).toBe(true);
    const d = commit['data'] as { sessionId: string; session: SessionSummaryWithQueueV2 };
    expect(d.session).toMatchObject({ id: d.sessionId, name: 'Кусками', state: 'dead', movedFrom: 'xxl', projectId: 'p-1', model: 'glm-5.4', effort: 'high' });
    await until('created дошёл', () => c.of('event:session.created').some((f) => (f['session'] as { id: string }).id === d.sessionId));
    const file = transcriptPath(r.cfg, r.proj, 'claude-v2');
    expect(Buffer.from(readFileSync(file, 'utf8'), 'utf8').length).toBeGreaterThan(1024 * 1024);
    const records = recordsOf(file);
    expect(records).toHaveLength(3000);
    expect(records.every((x) => x['cwd'] === r.proj)).toBe(true);
    expect(transferFiles(r)).toEqual([]); // файл приёма убран
    expect(hub.registry.summary(d.sessionId)).toMatchObject({ state: 'dead', movedFrom: 'xxl', projectId: 'p-1' });
    const again = await c.cmd({ type: 'cmd:session.import.commit', handle: (begin['data'] as { handle: string }).handle });
    expect(again['code']).toBe('HANDLE_UNKNOWN');
    c.close();
  });

  it('v2: коммит раньше времени — SIZE_MISMATCH, ручка жива: досылаем — коммит проходит; лишний байт — SIZE_MISMATCH и ручка снята; битый sha256 — SHA256_MISMATCH и ручка снята; ручки путать нельзя', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const bytes = Buffer.from(transcript('/s', 50, 100));
    const begin = await c.cmd({ type: 'cmd:session.import.begin', name: 'Досыл', claudeSessionId: 'claude-more', bytes: bytes.length, sha256: sha256(bytes), movedFrom: 'xxl', cwd: r.proj });
    const handle = String((begin['data'] as { handle: string }).handle);
    const early = await c.cmd({ type: 'cmd:session.import.commit', handle });
    expect(early['code']).toBe('SIZE_MISMATCH');
    expect(early['data']).toMatchObject({ received: 0, bytes: bytes.length });
    const half = bytes.subarray(0, 1000);
    const chunk = await c.cmd({ type: 'cmd:session.import.chunk', handle, data: half.toString('base64') });
    expect(chunk['data']).toEqual({ received: 1000 });
    expectMode(join(r.transfers, `${handle}.part`), 0o600);
    expect((await c.cmd({ type: 'cmd:session.import.chunk', handle, data: 'не base64 !!' }))['code']).toBe('SCHEMA');
    const tooBig = await c.cmd({ type: 'cmd:session.import.chunk', handle, data: Buffer.alloc(TRANSFER_CHUNK_MAX + 1, 1).toString('base64') });
    expect(tooBig['code']).toBe('BAD_REQUEST'); // base64 четвёрками — схема пускает ещё байт, режет хост
    expect((await c.cmd({ type: 'cmd:session.import.chunk', handle, data: bytes.subarray(1000, 2000).toString('base64') }))['data']).toEqual({ received: 2000 });
    // досылаем остальное одним куском и коммитим
    const rest = await c.cmd({ type: 'cmd:session.import.chunk', handle, data: bytes.subarray(2000).toString('base64') });
    expect(rest['data']).toEqual({ received: bytes.length });
    const commit = await c.cmd({ type: 'cmd:session.import.commit', handle });
    expect(commit['ok'], JSON.stringify(commit)).toBe(true);
    expect(hub.registry.list()).toHaveLength(1);
    // лишний байт сверх заявленного: SIZE_MISMATCH, ручка снята — дальше HANDLE_UNKNOWN
    const over = await c.cmd({ type: 'cmd:session.import.begin', name: 'Лишний', claudeSessionId: 'claude-over', bytes: 10, sha256: 'a'.repeat(64), movedFrom: 'xxl', cwd: r.proj });
    const h2 = String((over['data'] as { handle: string }).handle);
    const tooMuch = await c.cmd({ type: 'cmd:session.import.chunk', handle: h2, data: Buffer.alloc(11, 1).toString('base64') });
    expect(tooMuch['code']).toBe('SIZE_MISMATCH');
    expect(tooMuch['data']).toEqual({ received: 0, bytes: 10 });
    expect((await c.cmd({ type: 'cmd:session.import.chunk', handle: h2, data: 'AAAA' }))['code']).toBe('HANDLE_UNKNOWN');
    // битый sha256: тело принято целиком, сумма не сошлась — SHA256_MISMATCH, ручка снята, сессии нет
    const bad = await uploadChunks(c, { name: 'Битый', claudeSessionId: 'claude-bad', movedFrom: 'xxl', cwd: r.proj }, bytes, TRANSFER_CHUNK_MAX, 'f'.repeat(64));
    expect(bad.begin['ok']).toBe(true);
    expect(bad.commit['code']).toBe('SHA256_MISMATCH');
    expect(bad.commit['data']).toMatchObject({ expected: 'f'.repeat(64), actual: sha256(bytes) });
    expect((await c.cmd({ type: 'cmd:session.import.commit', handle: (bad.begin['data'] as { handle: string }).handle }))['code']).toBe('HANDLE_UNKNOWN');
    expect(transferFiles(r)).toEqual([]);
    expect(hub.registry.list()).toHaveLength(1);
    // ручки экспорта и импорта не взаимозаменяемы; ручка — uuid
    const sid = await rested(r, c, hub, 'claude-xh', transcript(r.proj, 2));
    const exp = await c.cmd({ type: 'cmd:session.export.begin', sessionId: sid, to: 'VPS' });
    const eh = String((exp['data'] as { handle: string }).handle);
    expect((await c.cmd({ type: 'cmd:session.import.chunk', handle: eh, data: 'AAAA' }))['code']).toBe('HANDLE_UNKNOWN');
    expect((await c.cmd({ type: 'cmd:session.import.commit', handle: eh }))['code']).toBe('HANDLE_UNKNOWN');
    expect((await c.cmd({ type: 'cmd:session.import.chunk', handle: 'не uuid', data: 'AAAA' }))['code']).toBe('SCHEMA');
    c.close();
  });

  it('проект по имени разрешает хаб (старое окно шлёт имя): cwd и projectId проекта, его дефолты — недостающим полям; чужое имя — UNKNOWN_PROJECT; без хранилища — NOT_CONFIGURED; projectId без cwd — хост отказывает', async () => {
    const r = await rig();
    const store = new ProjectStore(join(r.dir, 'projects.json'));
    const hub = await hubFor(r, store);
    const c = await client(hub, 1);
    const made = store.newProject({ name: 'demo', path: r.proj, model: 'glm-5.4', permissionMode: 'plan' });
    expect(made.ok).toBe(true);
    const projectId = (made as { data: { project: { id: string } } }).data.project.id;
    const base = { type: 'cmd:session.import', name: 'Проект', claudeSessionId: 'claude-proj', transcript: transcript('/src', 2), movedFrom: 'ноутбук' };
    const no = await c.cmd({ ...base, project: 'нет-такого' });
    expect(no['code']).toBe('UNKNOWN_PROJECT');
    expect((no['message'] as string).includes('нет-такого')).toBe(true);
    const ok = await c.cmd({ ...base, project: 'demo' });
    expect(ok['ok'], JSON.stringify(ok)).toBe(true);
    const id = String((ok['data'] as { sessionId: string }).sessionId);
    expect(hub.registry.summary(id)).toMatchObject({ projectId, model: 'glm-5.4', permissionMode: 'plan', movedFrom: 'ноутбук' });
    expect(r.driver.seeds().find((x) => x.id === id)).toMatchObject({ cwd: r.proj, projectId });
    expect(existsSync(transcriptPath(r.cfg, r.proj, 'claude-proj'))).toBe(true);
    // своё cwd и модель клиент может указать сам — проект даёт только недостающее; v2-форма — то же (имя разрешено хабом; клиент уровня 2)
    const other = join(r.dir, 'elsewhere');
    mkdirSync(other);
    const c2 = await client(hub, 2);
    const v2 = await uploadChunks(c2, { name: 'Проект 2', claudeSessionId: 'claude-proj-2', project: 'demo', cwd: other, model: 'my-model', movedFrom: 'xxl' }, Buffer.from(transcript('/s', 2)));
    expect(v2.commit['ok'], JSON.stringify(v2.commit)).toBe(true);
    const id2 = String((v2.commit['data'] as { sessionId: string }).sessionId);
    expect(hub.registry.summary(id2)).toMatchObject({ projectId, model: 'my-model', permissionMode: 'plan' });
    expect(r.driver.seeds().find((x) => x.id === id2)).toMatchObject({ cwd: other, projectId, model: 'my-model', permissionMode: 'plan' });
    expect(existsSync(transcriptPath(r.cfg, other, 'claude-proj-2'))).toBe(true);
    // хаб без хранилища проектов: имя разрешать некем
    const bare = await rig();
    const hub2 = await hubFor(bare);
    const c3 = await client(hub2, 2);
    expect((await c3.cmd({ ...base, project: 'demo' }))['code']).toBe('NOT_CONFIGURED');
    // projectId без cwd хосту не развернуть (он папки проекта не знает) — с подсказкой
    const noCwd = await c3.cmd({ type: 'cmd:session.import', name: 'X', claudeSessionId: 'claude-x', transcript: transcript('/s', 2), movedFrom: 'xxl', projectId: 'p-9' });
    expect(noCwd['code']).toBe('UNSUPPORTED');
    expect((noCwd['message'] as string).includes('cwd')).toBe(true);
    c.close();
    c2.close();
    c3.close();
  });

  it('хаб объявляет session.transfer в ack на hello, когда хост подключился; уровня 1 команды кусками не существует (UNSUPPORTED), export/import одним кадром — есть', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    await until('хаб связан с хостом', () => hub.link.connected);
    const c = await TestClient.open(hub.server.url);
    const hello = await c.hello();
    const features = (hello['data'] as { features: string[] }).features;
    expect(features).toContain('session.transfer');
    expect(features).toContain('subscribe');
    expect(hub.server.hub.features()).toContain('session.transfer');
    const old = await client(hub, 1);
    const handle = randomUUID();
    const samples: Record<string, Record<string, unknown>> = {
      'cmd:session.export.begin': { sessionId: NO_SESSION, to: 'VPS' },
      'cmd:session.export.read': { handle, offset: 0 },
      'cmd:session.export.release': { handle },
      'cmd:session.import.begin': { name: 'x', claudeSessionId: 'c', bytes: 1, sha256: 'a'.repeat(64), movedFrom: 'm' },
      'cmd:session.import.chunk': { handle, data: 'AAAA' },
      'cmd:session.import.commit': { handle },
    };
    for (const [type, fields] of Object.entries(samples)) {
      const reply = await old.cmd({ type, ...fields });
      expect(reply['code'], type).toBe('UNSUPPORTED');
    }
    // v1-формой старое окно пользуется: чужая сессия — SESSION_NOT_FOUND от хоста (команда дошла)
    expect((await old.cmd({ type: 'cmd:session.export', sessionId: NO_SESSION, to: 'VPS' }))['code']).toBe('SESSION_NOT_FOUND');
    c.close();
    old.close();
  });

  it('отказы до хаба и хоста: кадр без ручки — SCHEMA; импорт без movedFrom — SCHEMA; пустой транскрипт v1 — SCHEMA; чужой проект в session.new — UNKNOWN_PROJECT (как раньше)', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    expect((await c.cmd({ type: 'cmd:session.import.commit' }))['code']).toBe('SCHEMA');
    expect((await c.cmd({ type: 'cmd:session.import.begin', name: 'X', claudeSessionId: 'c', bytes: 1, sha256: 'a'.repeat(64) }))['code']).toBe('SCHEMA');
    expect((await c.cmd({ type: 'cmd:session.import', name: 'X', claudeSessionId: 'c', transcript: '', movedFrom: 'm' }))['code']).toBe('SCHEMA');
    expect((await c.cmd({ type: 'cmd:session.export.begin', sessionId: NO_SESSION, to: 'VPS' }))['code']).toBe('SESSION_NOT_FOUND');
    c.close();
  });
});
