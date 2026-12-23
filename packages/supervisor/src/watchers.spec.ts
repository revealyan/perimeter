// Сторожа релизов (23.12, просьба владельца: «всё делаем в v1»): поддельный API GitHub — локальный http-сервер с ответами
// runs/jobs/annotations/release (настоящий fetch ходит в него по baseUrl). Идёт → завершился успехом → internal-реплика с
// ассетами; провал → джобы, шаги, аннотации с Expected/Received; mac не выдан; рестарт supervisor'а — продолжил по файлу;
// stop; удалённая сессия — молча; 403/429 — отступил до сброса; idempotent; час не дождался.
import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { expectMode, rmTmp, tmpDir } from '../../../test/fs.js';
import type { ReleaseWatch } from '@perimeter/protocol';
import { SessionManager, type SessionCreateOptions } from './session/manager.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import {
  DEFAULT_REPO, ReleaseWatchers, WATCH_LIMIT, WATCH_MAX_MS, WATCH_POLL_MS_MANY,
  clipText, fmtSize, releaseRepo, releaseUrl, repoOfUrl,
} from './watchers.js';
import type { WatchFetchResponse } from './watchers.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const REPO = DEFAULT_REPO;
const sha = 'a'.repeat(40);

// ─── поддельный API GitHub ────────────────────────────────────────────────────

interface Call { path: string; headers: Record<string, string> }

/** Ответы по маршрутам; статус/заголовки списка прогонов — переключаются тестом (403/429). */
class FakeGithub {
  calls: Call[] = [];
  runs: unknown = { workflow_runs: [] };
  runsStatus = 200;
  runsHeaders: Record<string, string> = {};
  jobs: unknown = { jobs: [] };
  /** аннотации по id джоба; статус — иначе 200 */
  annotations: Record<number, { status: number; body: unknown }> = {};
  release: { status: number; body: unknown } = { status: 200, body: { assets: [] } };
  private server: Server | null = null;
  baseUrl = '';

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const path = req.url ?? '/';
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v)]));
      this.calls.push({ path, headers });
      const send = (status: number, body: unknown, extra: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...extra });
        res.end(JSON.stringify(body));
      };
      if (path.startsWith(`/repos/${REPO}/actions/workflows/release.yml/runs`)) return send(this.runsStatus, this.runs, this.runsHeaders);
      const jobs = /\/actions\/runs\/(\d+)\/jobs/.exec(path);
      if (jobs) return send(200, this.jobs);
      const ann = /\/check-runs\/(\d+)\/annotations/.exec(path);
      if (ann) {
        const a = this.annotations[Number(ann[1])];
        return a ? send(a.status, a.body) : send(200, []);
      }
      if (path.startsWith(`/repos/${REPO}/releases/tags/`)) return send(this.release.status, this.release.body);
      return send(404, { message: 'Not Found' });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const addr = this.server.address();
    if (typeof addr !== 'object' || addr === null) throw new Error('нет адреса');
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => { this.server?.close(() => resolve()); });
  }
  paths(): string[] { return this.calls.map((c) => c.path.replace(/^\/repos\/[^/]+\/[^/]+/, '')); }
}

const run = (status: string, conclusion: string | null, startedIso: string, over: Record<string, unknown> = {}) => ({
  id: 48351236265, head_branch: 'v0.3.37', head_sha: sha, name: 'release', status, conclusion, created_at: startedIso, run_started_at: startedIso, ...over,
});
const job = (id: number, name: string, conclusion: string | null, steps: Array<[string, string]> = []) => ({
  id, name, status: 'completed', conclusion, started_at: '2026-12-23T10:00:00Z', completed_at: '2026-12-23T10:12:00Z',
  steps: steps.map(([n, c], i) => ({ name: n, status: 'completed', conclusion: c, number: i + 1 })),
});
const annotation = (level: string, message: string, path = 'packages/supervisor/src/x.spec.ts', line = 12, extra: Record<string, unknown> = {}) => ({ annotation_level: level, message, title: null, path, start_line: line, raw_details: null, ...extra });

// ─── сессии с фабрикой-шпионом ────────────────────────────────────────────────

/** Фабрика: init, на каждую реплику — итог хода; тексты реплик — в inputs (по content). */
function livingFactory(inputs: string[]): NonNullable<SessionCreateOptions['factory']> {
  return (input: AsyncIterable<SdkUserInput>, _hooks: EngineHooks) => {
    const received: SdkUserInput[] = [];
    let closed = false;
    void (async () => { for await (const x of input) { received.push(x); const c = x.message.content; inputs.push(typeof c === 'string' ? c : JSON.stringify(c)); } })().catch(() => undefined);
    return {
      [Symbol.asyncIterator]: async function* () {
        yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
        let n = 0;
        while (!closed) {
          while (received.length <= n) { if (closed) return; await sleep(5); }
          n++;
          yield { type: 'result', subtype: 'success', total_cost_usd: 0, num_turns: 1, duration_ms: 1 } as SdkMsg;
        }
      },
      interrupt: async () => undefined,
      close: async () => { closed = true; },
    };
  };
}

const cleanups: Array<() => Promise<void>> = [];
const dirs: string[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); for (const d of dirs.splice(0)) await rmTmp(d); });

function setup(gh: FakeGithub, opts: { file?: string; now?: () => number } = {}) {
  const manager = new SessionManager(0);
  const events: Array<{ type: string; watch?: ReleaseWatch }> = [];
  const logs: string[] = [];
  const watchers = new ReleaseWatchers({
    manager, repo: REPO, baseUrl: gh.baseUrl, autoPoll: false, log: (l) => logs.push(l), onChange: (w) => events.push({ type: 'watch', watch: w }),
    ...(opts.file ? { file: opts.file } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  cleanups.push(async () => { watchers.stopAll(); await Promise.all(manager.list().map((s) => manager.stop(s.id))); });
  return { manager, watchers, events, logs };
}

async function newSession(manager: SessionManager, name = 'разработка') {
  const inputs: string[] = [];
  const sid = manager.create({ name, cwd: process.cwd(), factory: livingFactory(inputs) });
  for (let i = 0; i < 100 && manager.get(sid)?.state !== 'idle'; i++) await sleep(10);
  return { sid, inputs };
}

/** Кадры менеджера (подписка до действий): ищем internal-кадр event:message.user. */
function managerEvents(manager: SessionManager): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  manager.subscribe((e) => out.push(e as unknown as Record<string, unknown>));
  return out;
}

describe('ReleaseWatchers: опрос API и реплика в сессию', () => {
  it('идёт → завершён успехом: реплика «собран: windows ✓ mac ✓, ассеты с размерами» + ссылка; кадр event:message.user internal с release; последовательность запросов runs → jobs → release', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, watchers, events, logs } = setup(gh);
    const { sid, inputs } = await newSession(manager);
    const frames = managerEvents(manager);
    gh.runs = { workflow_runs: [run('in_progress', null, new Date(Date.now() - 12 * 60_000).toISOString())] };
    const r = watchers.start('v0.3.37', sid, sha);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.watch.state).toBe('queued');
    await watchers.pollNow('v0.3.37');
    const running = watchers.get('v0.3.37');
    expect(running).toMatchObject({ state: 'running', runId: 48351236265, sessionId: sid, sha });
    expect(running?.detail).toMatch(/^идёт 1\d мин$/);
    expect(inputs).toEqual([]); // идёт — реплики нет
    // завершился: windows/mac/release success → ассеты
    gh.runs = { workflow_runs: [run('completed', 'success', '2026-12-23T10:00:00Z')] };
    gh.jobs = { jobs: [job(1, 'windows', 'success', [['npm test', 'success']]), job(2, 'mac', 'success'), job(3, 'release', 'success'), job(4, 'npm', 'failure')] };
    gh.release = { status: 200, body: { tag_name: 'v0.3.37', assets: [
      { name: 'perimeter-setup-0.3.37.exe', size: 100_831_232 }, { name: 'latest.yml', size: 348 }, { name: 'perimeter-0.3.37-arm64.dmg', size: 113_456_128 },
    ] } };
    await watchers.pollNow('v0.3.37');
    expect(watchers.get('v0.3.37')).toBeUndefined(); // сторож снят
    expect(inputs.length).toBe(1);
    const text = inputs[0]!;
    expect(text).toContain('[сторож · релиз v0.3.37 · собран]');
    expect(text).toContain('v0.3.37 собран: windows ✓ mac ✓');
    expect(text).toContain('ассеты: perimeter-setup-0.3.37.exe · 96,2 МБ; latest.yml · 348 Б; perimeter-0.3.37-arm64.dmg · 108 МБ');
    expect(text).toContain(releaseUrl(REPO, 'v0.3.37'));
    expect(text).not.toContain('раннер');
    expect(text).toContain('также: npm: failure'); // релиз собран, а побочный джоб упал — строкой
    // поток сессии: internal-кадр с текстом и release-пометкой — окно показывает записью
    const internal = frames.find((f) => f['type'] === 'event:message.user' && f['internal'] === true);
    expect(internal).toMatchObject({ sessionId: sid, text, release: { tag: 'v0.3.37', ok: true } });
    expect(typeof internal?.['seq']).toBe('number');
    // события сторожа: поставлен → идёт → собран; журнал — словами
    expect(events.map((e) => e.watch?.state)).toEqual(['queued', 'running', 'success']);
    expect(logs.some((l) => l.includes('v0.3.37: собран — итог в сессию «разработка»'))).toBe(true);
    // запросы: runs ×2 (пока шёл, потом завершён), jobs, аннотации упавшего npm, release — и ничего лишнего
    expect(gh.paths()).toEqual([
      '/actions/workflows/release.yml/runs?branch=v0.3.37&per_page=20',
      '/actions/workflows/release.yml/runs?branch=v0.3.37&per_page=20',
      '/actions/runs/48351236265/jobs?per_page=50',
      '/check-runs/4/annotations?per_page=50',
      '/releases/tags/v0.3.37',
    ]);
    expect(gh.calls[0]!.headers['user-agent']).toBe('perimeter-supervisor');
    expect(gh.calls[0]!.headers['authorization']).toBeUndefined();
  });

  it('провал: windows упал на npm test — джобы словами, шаг, аннотации (до 10, сперва failure, с Expected/Received), mac: раннер не выдан словами; ссылка на прогон', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, watchers } = setup(gh);
    const { sid, inputs } = await newSession(manager);
    gh.runs = { workflow_runs: [run('completed', 'failure', '2026-12-23T10:00:00Z')] };
    gh.jobs = { jobs: [
      job(1, 'windows', 'failure', [['checkout', 'success'], ['npm ci', 'success'], ['npm test', 'failure'], ['typecheck', 'skipped']]),
      job(2, 'mac', 'cancelled', []),
      job(3, 'release', 'skipped'),
    ] };
    gh.annotations[1] = { status: 200, body: [
      annotation('notice', 'итог::тестов 2472, упало 42'),
      annotation('failure', 'тест «очередь переживает закрытие окна» — AssertionError: expected [ 1 ] to equal [] ⏎⏎ БЛОК: FAIL packages/supervisor/src/wss.spec.ts ⏎ Expected: [] ⏎ Received: [ { text: \'привет\' } ]'),
      annotation('warning', 'Deprecation warning'),
      ...Array.from({ length: 12 }, (_, i) => annotation('failure', `ещё провал ${i + 1} — Expected: 1, Received: 2`)),
    ] };
    gh.annotations[2] = { status: 200, body: [annotation('warning', 'The job was not acquired by Runner of type hosted even after multiple attempts', '', 0), annotation('warning', 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times', '', 0)] };
    watchers.start('v0.3.37', sid);
    await watchers.pollNow('v0.3.37');
    expect(inputs.length).toBe(1);
    const text = inputs[0]!;
    expect(text.startsWith('[сторож · релиз v0.3.37 · провал]\n')).toBe(true);
    expect(text).toContain('v0.3.37: failure · windows: failure · mac: раннер не выдан · release: skipped');
    expect(text).toContain('windows — шаг: npm test');
    expect(text).not.toContain('mac — шаг'); // мак без шагов — раннер не выдан, строкой выше
    expect(text).toContain('аннотации (10):');
    // сперва failure, не notice/warning; каждая — с джобом, файлом:строкой
    const lines = text.split('\n');
    const annStart = lines.indexOf('аннотации (10):');
    expect(lines[annStart + 1]).toContain('- windows · packages/supervisor/src/x.spec.ts:12: тест «очередь переживает закрытие окна» — AssertionError: expected [ 1 ] to equal []');
    expect(lines[annStart + 1]).toContain('Expected: [] ⏎ Received:');
    expect(lines.slice(annStart + 1, annStart + 11).every((l) => l.startsWith('- windows'))).toBe(true);
    expect(lines.some((l) => l.includes('The job was not acquired by Runner'))).toBe(false); // аннотации мак-джоба не в счёт: его итог — словами
    expect(text).toContain(`аннотации и логи: https://github.com/${REPO}/actions/runs/48351236265`);
    // аннотаций уже 10 после первого упавшего джоба — второй не спрашиваем (лимит)
    expect(gh.paths().filter((p) => p.includes('/annotations'))).toEqual(['/check-runs/1/annotations?per_page=50']);
    expect(gh.paths().some((p) => p.startsWith('/releases/tags/'))).toBe(false); // провал — ассеты не спрашиваем
    expect(watchers.list()).toEqual([]);
  });

  it('mac не выдан, но windows и release собрались: «собран: windows ✓ mac: раннер не выдан» + подсказка Re-run failed jobs; ассеты есть', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, watchers } = setup(gh);
    const { sid, inputs } = await newSession(manager);
    gh.runs = { workflow_runs: [run('completed', 'failure', '2026-12-23T10:00:00Z')] };
    gh.jobs = { jobs: [job(1, 'windows', 'success'), job(2, 'mac', 'cancelled'), job(3, 'release', 'success'), job(4, 'npm', 'success')] };
    gh.annotations[2] = { status: 200, body: [annotation('warning', 'The job was not acquired by Runner of type hosted even after multiple attempts', '', 0)] };
    gh.release = { status: 200, body: { assets: [{ name: 'perimeter-setup-0.3.18.exe', size: 100_000_000 }, { name: 'SHA256SUMS.txt', size: 200 }] } };
    watchers.start('v0.3.37', sid);
    await watchers.pollNow('v0.3.37');
    const text = inputs[0]!;
    expect(text.startsWith('[сторож · релиз v0.3.37 · собран]')).toBe(true);
    expect(text).toContain('v0.3.37 собран: windows ✓ mac: раннер не выдан');
    expect(text).toContain('ассеты: perimeter-setup-0.3.18.exe · 95,4 МБ; SHA256SUMS.txt · 200 Б');
    expect(text).toContain('«Re-run failed jobs»');
    expect(watchers.get('v0.3.37')).toBeUndefined();
  });

  it('мак отменён без единого шага и без аннотаций — тоже «раннер не выдан»; release не виден в API — словами', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, watchers } = setup(gh);
    const { sid, inputs } = await newSession(manager);
    gh.runs = { workflow_runs: [run('completed', 'failure', '2026-12-23T10:00:00Z')] };
    gh.jobs = { jobs: [job(1, 'windows', 'success'), job(2, 'mac', 'cancelled'), job(3, 'release', 'success')] };
    gh.release = { status: 404, body: { message: 'Not Found' } };
    watchers.start('v0.3.37', sid);
    await watchers.pollNow('v0.3.37');
    const text = inputs[0]!;
    expect(text).toContain('windows ✓ mac: раннер не выдан');
    expect(text).toContain('ассеты: релиз в API ещё не виден — страница обновится через минуту');
  });

  it('прогона ещё нет → «queued»; через час — реплика «не увидел прогона», сторож снят', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    let now = 1_794_200_000_000;
    const { manager, watchers, events } = setup(gh, { now: () => now });
    const { sid, inputs } = await newSession(manager);
    watchers.start('v0.3.37', sid);
    await watchers.pollNow('v0.3.37');
    expect(watchers.get('v0.3.37')).toMatchObject({ state: 'queued', detail: 'прогона ещё нет' });
    expect(inputs).toEqual([]);
    now += WATCH_MAX_MS + 1;
    await watchers.pollNow('v0.3.37');
    expect(inputs[0]).toContain('за час не увидел прогона release.yml по тегу v0.3.37');
    expect(events.at(-1)?.watch?.state).toBe('not-found');
    expect(watchers.list()).toEqual([]);
  });

  it('sha не совпал — run чужого коммита не берём', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, watchers } = setup(gh);
    const { sid, inputs } = await newSession(manager);
    gh.runs = { workflow_runs: [run('completed', 'success', '2026-12-23T10:00:00Z', { head_sha: 'b'.repeat(40) })] };
    watchers.start('v0.3.37', sid, sha);
    await watchers.pollNow('v0.3.37');
    expect(watchers.get('v0.3.37')).toMatchObject({ state: 'queued' });
    expect(inputs).toEqual([]);
  });
});

describe('ReleaseWatchers: жизнь сторожа', () => {
  it('idempotent: тот же тег той же сессии — тот же сторож (existing), чужая сессия — WATCH_EXISTS; list; stop снимает и реплика не приходит', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, watchers, events } = setup(gh);
    const a = await newSession(manager, 'первая');
    const b = await newSession(manager, 'вторая');
    gh.runs = { workflow_runs: [] };
    const first = watchers.start('v0.3.37', a.sid);
    expect(first.ok).toBe(true);
    const again = watchers.start('v0.3.37', a.sid);
    expect(again).toMatchObject({ ok: true, existing: true });
    if (first.ok && again.ok) expect(again.watch.id).toBe(first.watch.id);
    expect(watchers.start('v0.3.37', b.sid)).toMatchObject({ ok: false, code: 'WATCH_EXISTS', error: expect.stringContaining('сессия «первая»') });
    expect(watchers.start('v0.3.38', '00000000-0000-4000-8000-000000000000')).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    expect(watchers.list().map((w) => w.tag)).toEqual(['v0.3.37']);
    // интервал: один сторож — 60 с, несколько — 90 с (лимит 60 запросов/час без токена)
    expect(watchers.intervalMs()).toBe(60_000);
    // предел
    for (let i = 0; i < WATCH_LIMIT - 1; i++) expect(watchers.start(`v0.3.4${i}`, a.sid).ok).toBe(true);
    expect(watchers.start('v0.3.50', a.sid)).toMatchObject({ ok: false, code: 'WATCH_LIMIT' });
    expect(watchers.intervalMs()).toBe(WATCH_POLL_MS_MANY);
    // stop: событие stopped, из списка ушёл; завершение прогона после stop — реплики нет
    const stopped = watchers.stop('v0.3.37');
    expect(stopped).toMatchObject({ tag: 'v0.3.37', state: 'stopped' });
    expect(watchers.stop('v0.3.37')).toBeNull();
    expect(events.at(-1)?.watch?.state).toBe('stopped');
    expect(watchers.list().some((w) => w.tag === 'v0.3.37')).toBe(false);
    gh.runs = { workflow_runs: [run('completed', 'success', '2026-12-23T10:00:00Z')] };
    await watchers.pollNow('v0.3.37');
    expect(a.inputs).toEqual([]);
    expect(gh.calls.length).toBe(0); // ничего не опрашивали
  });

  it('сессия удалена — сторож заканчивает молча: итог в журнал, API не тратим', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, watchers, logs, events } = setup(gh);
    const { sid } = await newSession(manager);
    watchers.start('v0.3.37', sid);
    await manager.stop(sid);
    expect(manager.deleteSession(sid)).toBe('ok');
    await watchers.pollNow('v0.3.37');
    expect(gh.calls.length).toBe(0);
    expect(watchers.list()).toEqual([]);
    expect(logs.some((l) => l.includes('v0.3.37: сессия удалена'))).toBe(true);
    expect(events.at(-1)?.watch?.state).toBe('stopped');
  });

  it('сессию удалили, пока прогон шёл: следующий опрос заканчивает сторожа молча — API дальше не тратим, реплики нет', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, watchers, logs, events } = setup(gh);
    const { sid, inputs } = await newSession(manager);
    gh.runs = { workflow_runs: [run('in_progress', null, '2026-12-23T10:00:00Z')] };
    watchers.start('v0.3.37', sid);
    await watchers.pollNow('v0.3.37');
    expect(watchers.get('v0.3.37')?.state).toBe('running');
    expect(gh.calls.length).toBe(1);
    await manager.stop(sid);
    manager.deleteSession(sid);
    await watchers.pollNow('v0.3.37');
    expect(gh.calls.length).toBe(1); // итог прогона не спрашивали: вручить некому
    expect(watchers.list()).toEqual([]);
    expect(inputs).toEqual([]);
    expect(logs.some((l) => l.includes('v0.3.37: сессия удалена'))).toBe(true);
    expect(events.at(-1)?.watch?.state).toBe('stopped');
  });

  it('рестарт supervisor: сторож в файле (0600), новый процесс продолжает — та же сессия получает итог', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const dir = tmpDir('watch-'); dirs.push(dir);
    const file = join(dir, 'watchers.json');
    gh.runs = { workflow_runs: [run('in_progress', null, '2026-12-23T10:00:00Z')] };
    const first = setup(gh, { file });
    const { sid, inputs } = await newSession(first.manager);
    first.watchers.start('v0.3.37', sid, sha);
    await first.watchers.pollNow('v0.3.37');
    first.watchers.stopAll();
    expect(existsSync(file)).toBe(true);
    expectMode(file, 0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, watches: [{ id: expect.any(String), tag: 'v0.3.37', sessionId: sid, sha, createdAt: expect.any(Number), runId: 48351236265 }] });
    // «новый процесс»: тот же менеджер (сессии восстановлены из реестра), сторожа — из файла
    const logs2: string[] = [];
    const second = new ReleaseWatchers({ manager: first.manager, repo: REPO, baseUrl: gh.baseUrl, file, autoPoll: false, log: (l) => logs2.push(l) });
    cleanups.push(async () => second.stopAll());
    expect(second.resume()).toBe(1);
    expect(second.list()).toMatchObject([{ tag: 'v0.3.37', sessionId: sid, sha, runId: 48351236265, state: 'queued', detail: 'после рестарта supervisor — продолжаю' }]);
    expect(logs2.some((l) => l.includes('после рестарта продолжаю: v0.3.37'))).toBe(true);
    gh.runs = { workflow_runs: [run('completed', 'success', '2026-12-23T10:00:00Z')] };
    gh.jobs = { jobs: [job(1, 'windows', 'success'), job(2, 'mac', 'success'), job(3, 'release', 'success')] };
    gh.release = { status: 200, body: { assets: [{ name: 'latest.yml', size: 348 }] } };
    await second.pollNow('v0.3.37');
    expect(second.list()).toEqual([]);
    expect(inputs[0]).toContain('[сторож · релиз v0.3.37 · собран]');
    // файл перезаписан пустым
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, watches: [] });
  });

  it('битый файл — строка в журнал, сторожей нет; несколько сторожей — интервал 90 с', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const dir = tmpDir('watch-'); dirs.push(dir);
    const file = join(dir, 'watchers.json');
    writeFileSync(file, '{ не json');
    const { watchers, logs } = setup(gh, { file });
    expect(watchers.resume()).toBe(0);
    expect(logs.some((l) => l.includes('не прочитан'))).toBe(true);
    expect(watchers.list()).toEqual([]);
    expect(WATCH_POLL_MS_MANY).toBeGreaterThan(60_000);
  });
});

describe('ReleaseWatchers: лимит API', () => {
  it('403 rate limit → state rate-limited с retryAt из x-ratelimit-reset, до него API не трогаем; после — опросил и завершил', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    let now = 1_794_200_000_000;
    const { manager, watchers, events, logs } = setup(gh, { now: () => now });
    const { sid, inputs } = await newSession(manager);
    gh.runsStatus = 403;
    gh.runs = { message: 'API rate limit exceeded for 1.2.3.4.' };
    gh.runsHeaders = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(now / 1000) + 1800) };
    watchers.start('v0.3.37', sid);
    await watchers.pollNow('v0.3.37');
    const w = watchers.get('v0.3.37');
    expect(w).toMatchObject({ state: 'rate-limited' });
    expect(w?.retryAt).toBe(now + 1800_000 + 2000);
    expect(w?.detail).toMatch(/^лимит API — до \d\d:\d\d$/);
    expect(logs.some((l) => l.includes('лимит API (HTTP 403') && l.includes('отступил'))).toBe(true);
    expect(events.at(-1)?.watch?.state).toBe('rate-limited');
    expect(inputs).toEqual([]);
    // до сброса — не опрашиваем
    now += 60_000;
    await watchers.pollNow('v0.3.37');
    expect(gh.calls.length).toBe(1);
    // после сброса — нормальный опрос
    gh.runsStatus = 200;
    gh.runs = { workflow_runs: [run('completed', 'success', '2026-12-23T10:00:00Z')] };
    gh.jobs = { jobs: [job(1, 'windows', 'success'), job(2, 'mac', 'success'), job(3, 'release', 'success')] };
    gh.release = { status: 200, body: { assets: [] } };
    now += 1_800_000;
    await watchers.pollNow('v0.3.37');
    expect(gh.calls.length).toBe(4);
    expect(inputs[0]).toContain('собран');
    expect(watchers.list()).toEqual([]);
  });

  it('429 с retry-after → отступ на столько; 403 без лимита (запрет) — обычный отказ, повтор через интервал; 5xx — то же', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    let now = 1_794_200_000_000;
    const { manager, watchers, logs } = setup(gh, { now: () => now });
    const { sid } = await newSession(manager);
    gh.runsStatus = 429;
    gh.runsHeaders = { 'retry-after': '120' };
    watchers.start('v0.3.37', sid);
    await watchers.pollNow('v0.3.37');
    expect(watchers.get('v0.3.37')).toMatchObject({ state: 'rate-limited', retryAt: now + 120_000 });
    now += 120_000;
    gh.runsStatus = 403; // не лимит: remaining не 0, текст не про rate limit
    gh.runsHeaders = { 'x-ratelimit-remaining': '42' };
    gh.runs = { message: 'Resource not accessible' };
    await watchers.pollNow('v0.3.37');
    expect(watchers.get('v0.3.37')).toMatchObject({ state: 'rate-limited', detail: 'API: API 403' });
    expect(logs.some((l) => l.includes('v0.3.37: API 403 — повторю через опрос'))).toBe(true);
    now += 1000;
    gh.runsStatus = 502;
    await watchers.pollNow('v0.3.37');
    expect(watchers.get('v0.3.37')?.detail).toBe('API: API 502');
    expect(watchers.list().length).toBe(1);
  });

  it('аннотации 403 (нужна авторизация) — итог без них, со словами; токен — в заголовок, не в журнал', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, logs } = setup(gh);
    const watchers = new ReleaseWatchers({ manager, repo: REPO, baseUrl: gh.baseUrl, autoPoll: false, token: 'ghp_TESTTOKEN', log: (l) => logs.push(l) });
    cleanups.push(async () => watchers.stopAll());
    const { sid, inputs } = await newSession(manager);
    gh.runs = { workflow_runs: [run('completed', 'failure', '2026-12-23T10:00:00Z')] };
    gh.jobs = { jobs: [job(1, 'windows', 'failure', [['npm test', 'failure']])] };
    gh.annotations[1] = { status: 403, body: { message: 'Requires authentication' } };
    watchers.start('v0.3.37', sid);
    await watchers.pollNow('v0.3.37');
    const text = inputs[0]!;
    expect(text).toContain('v0.3.37: failure · windows: failure');
    expect(text).toContain('аннотации: API не отдал (403 — нужна авторизация)');
    expect(gh.calls[0]!.headers['authorization']).toBe('Bearer ghp_TESTTOKEN');
    expect(logs.join('\n')).not.toContain('ghp_TESTTOKEN');
    // токен вне печатного ASCII заголовок не примет — опрос без токена, строка в журнал (без самого значения)
    const bad = new ReleaseWatchers({ manager, repo: REPO, baseUrl: gh.baseUrl, autoPoll: false, token: 'токен-с-кириллицей', log: (l) => logs.push(l) });
    cleanups.push(async () => bad.stopAll());
    expect(logs.some((l) => l.includes('GITHUB_TOKEN не печатаемых символов'))).toBe(true);
    expect(logs.join('\n')).not.toContain('кириллицей');
  });
});

describe('watchers: утилиты', () => {
  it('repoOfUrl / releaseRepo / releaseUrl / fmtSize / clipText', () => {
    expect(repoOfUrl('git+https://github.com/revealyan/perimeter.git')).toBe('revealyan/perimeter');
    expect(repoOfUrl('https://github.com/revealyan/perimeter')).toBe('revealyan/perimeter');
    expect(repoOfUrl('ssh://git@github.com/revealyan/perimeter.git')).toBe('revealyan/perimeter');
    expect(repoOfUrl('revealyan/perimeter')).toBe('revealyan/perimeter');
    expect(repoOfUrl(undefined)).toBeNull();
    expect(repoOfUrl('https://gitlab.com/x/y')).toBeNull();
    expect(releaseRepo()).toBe(DEFAULT_REPO);
    expect(releaseRepo('/нет/такого/файла.json')).toBe(DEFAULT_REPO);
    expect(releaseRepo(new URL('../../../apps/desktop/package.json', import.meta.url).pathname)).toBe('revealyan/perimeter');
    expect(releaseUrl('a/b', 'v1.2.3')).toBe('https://github.com/a/b/releases/tag/v1.2.3');
    expect(fmtSize(348)).toBe('348 Б');
    expect(fmtSize(48_000)).toBe('47 КБ');
    expect(fmtSize(100_831_232)).toBe('96,2 МБ');
    expect(fmtSize(113_456_128)).toBe('108 МБ');      // от 100 МБ — целое
    expect(fmtSize(120 * 1024 * 1024)).toBe('120 МБ');
    expect(fmtSize(3 * 1024 ** 3)).toBe('3 ГБ');
    expect(fmtSize(1.5 * 1024 ** 3)).toBe('1,5 ГБ');
    expect(fmtSize(100_663_296)).toBe('96 МБ');   // целое — без «,0»
    expect(clipText('  abc  ', 10)).toBe('abc');
    expect(clipText('abcdef', 3)).toBe('abc…[обрезано, всего 6 знаков]');
  });

  it('в наборе тестов настоящий API не опрашивается: сторож без baseUrl опрашивать нельзя — отказ словами в журнал, без сети (PERIMETER_WATCH_LIVE=1 — живой прогон)', async () => {
    const gh = new FakeGithub();
    await gh.start();
    cleanups.push(() => gh.stop());
    const { manager, logs } = setup(gh);
    const { sid } = await newSession(manager);
    const live = new ReleaseWatchers({ manager, repo: REPO, autoPoll: false, log: (l) => logs.push(l) });
    cleanups.push(async () => live.stopAll());
    live.start('v0.3.37', sid);
    await live.pollNow('v0.3.37');
    expect(gh.calls.length).toBe(0);
    expect(live.get('v0.3.37')?.state).toBe('queued');
    expect(logs.at(-1)).toContain('v0.3.37: тесты не опрашивают настоящий API GitHub');
    expect(live.get('v0.3.37')?.detail).toContain('API: тесты не опрашивают настоящий API');
  });

  it('fetchImpl подменяется напрямую (без сети): заголовки GitHub, ответ 200 разбирается как JSON', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, headers: init.headers });
      const body = JSON.stringify({ workflow_runs: [] });
      return {
        status: 200, text: async () => body, json: async () => JSON.parse(body),
        headers: { get: (n: string) => (n.toLowerCase() === 'x-ratelimit-remaining' ? '59' : null) },
      } satisfies WatchFetchResponse;
    };
    const manager = new SessionManager(0);
    const inputs: string[] = [];
    const sid = manager.create({ name: 's', cwd: process.cwd(), factory: livingFactory(inputs) });
    for (let i = 0; i < 100 && manager.get(sid)?.state !== 'idle'; i++) await sleep(10);
    const watchers = new ReleaseWatchers({ manager, repo: 'o/r', baseUrl: 'http://fake.invalid', fetchImpl, autoPoll: false, log: () => undefined });
    cleanups.push(async () => { watchers.stopAll(); await manager.stop(sid); });
    watchers.start('v1.0.0', sid);
    await watchers.pollNow('v1.0.0');
    expect(seen[0]!.url).toBe('http://fake.invalid/repos/o/r/actions/workflows/release.yml/runs?branch=v1.0.0&per_page=20');
    expect(seen[0]!.headers['Accept']).toBe('application/vnd.github+json');
    expect(seen[0]!.headers['X-GitHub-Api-Version']).toBe('2022-11-28');
    expect(watchers.get('v1.0.0')?.state).toBe('queued');
  });
});
