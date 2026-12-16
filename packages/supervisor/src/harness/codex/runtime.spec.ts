// Рантайм Codex против поддельного app-server (стори H1.2): процесс один на аккаунт, счётчик ссылок, простой → гашение,
// смерть → dead всем нитям, возобновление нити — и менеджер на рантайме (liveCount, stop → release, respawn, restore).
// Что реально ушло на провод — по журналу поддельного (fake-journal.jsonl в CODEX_HOME).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { RpcError } from '../rpc.js';
import type { HarnessEvent, HarnessSession } from '../types.js';
import { CodexRuntimes, CodexRuntime } from './runtime.js';
import { SessionManager, type SessionCreateOptions } from '../../session/manager.js';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'fake-codex-app-server.mjs');
const BIN = [process.execPath, FAKE];
/** Убитый снаружи SIGKILL процесс: на POSIX — сигнал, на Windows — код 1 (TerminateProcess; сигналов там нет). */
const KILLED_WHY = process.platform === 'win32' ? 'код 1' : 'сигнал SIGKILL';
const dirs: string[] = [];
const runtimes: CodexRuntimes[] = [];
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop().catch(() => undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('не дождались');
    await sleep(10);
  }
}

type Params = Record<string, unknown>;
type J = { ts: number; dir: 'in' | 'out'; kind: string; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: unknown };
/** Журнал поддельного; последняя строка без \n — ещё пишется, не читаем. */
function journal(home: string): J[] {
  const file = join(home, 'fake-journal.jsonl');
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (!text.endsWith('\n')) lines.pop();
  return lines.filter(Boolean).map((l) => JSON.parse(l) as J);
}
const sent = (home: string, method: string) => journal(home).filter((e) => e.dir === 'in' && e.method === method);

/** Рантайм на свежем CODEX_HOME; temps — темп поддельного. */
function fake(opts: { idleMs?: number; bin?: string[]; onStderr?: (l: string) => void; onExit?: (i: unknown) => void; env?: Record<string, string>; timeoutMs?: number } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'rt-codex-'));
  dirs.push(home);
  const rs = new CodexRuntimes({
    codexHome: (p) => (p === 'codex' || p === undefined ? home : undefined),
    bin: opts.bin ?? BIN, idleMs: opts.idleMs, onExit: opts.onExit as never, timeoutMs: opts.timeoutMs,
    // stderr процесса — в журнал supervisor'а ([codex] …); в тестах собираем, а не печатаем
    onStderr: opts.onStderr ?? (() => undefined),
    env: { FAKE_CODEX_TICK_MS: '5', FAKE_CODEX_LONG_MS: '300', FAKE_CODEX_RESOLVE_MS: '80', ...opts.env },
  });
  runtimes.push(rs);
  const r = rs.get('codex', 'codex') as CodexRuntime;
  return { home, rs, r };
}

/** Собрать события сессии в массив (читатель идёт, пока шина не закроется). */
function collect(session: HarnessSession): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  void (async () => { for await (const ev of session.events) out.push(ev); })().catch(() => undefined);
  return out;
}
const open = (r: CodexRuntime, cwd: string, nativeId?: string, model?: string) =>
  r.open({ profile: 'codex', cwd, ...(nativeId !== undefined ? { nativeId } : {}), spawn: { ...(model !== undefined ? { model } : {}), harness: 'codex', profile: 'codex', cwd } });
const types = (evs: HarnessEvent[]) => evs.map((e) => e.type);
/** событие dead нити (ready и init идут раньше) */
const deadOf = (evs: HarnessEvent[]) => evs.find((e) => e.type === 'dead');

describe('процесс один на аккаунт', () => {
  it('две нити — один процесс и одно рукопожатие; init сразу, до хода, с id нити; отпущены обе — процесс гаснет по простою', async () => {
    const f = fake({ idleMs: 120 });
    const a = await open(f.r, f.home);
    const b = await open(f.r, f.home, undefined, 'gpt-5-codex-max');
    expect(f.rs.liveCount()).toBe(1);
    expect(f.r.threadCount).toBe(2);
    await waitFor(() => sent(f.home, 'thread/start').length === 2);
    expect(journal(f.home).filter((e) => e.dir === 'in' && e.method === 'initialize')).toHaveLength(1);
    expect(sent(f.home, 'thread/start').map((e) => (e.params as Params)['model'])).toEqual([undefined, 'gpt-5-codex-max']);
    const ea = collect(a);
    const eb = collect(b);
    await waitFor(() => ea.length >= 2 && eb.length >= 2);
    expect(types(ea.slice(0, 2))).toEqual(['ready', 'init']);
    expect(ea[1]).toMatchObject({ type: 'init', model: 'gpt-5-codex', tools: [], mcpServers: [] });
    expect((ea[1] as { nativeId?: string }).nativeId).toMatch(/^[0-9a-f-]{36}$/);
    expect((eb[1] as { nativeId?: string }).nativeId).not.toBe((ea[1] as { nativeId: string }).nativeId);
    expect(f.r.alive).toBe(true);
    await f.r.release(a);
    await sleep(60);
    expect(f.r.alive).toBe(true); // одна нить ещё держит
    expect(f.r.threadCount).toBe(1);
    await f.r.release(b);
    expect(f.r.threadCount).toBe(0);
    await waitFor(() => !f.r.alive);
    await f.r.release(b); // повторно — молча
    expect(f.r.threadCount).toBe(0);
  });

  it('не запустился — open отвергается dead с текстом запуска; stderr процесса — строками в onStderr', async () => {
    const stderr: string[] = [];
    const f = fake({ bin: ['/нет/такого/codex'], onStderr: (l) => stderr.push(l) });
    const e = await open(f.r, f.home).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RpcError);
    expect((e as RpcError).code).toBe('dead');
    expect((e as RpcError).message).toMatch(/initialize: процесс мёртв \(не запустился/);
    expect(f.r.alive).toBe(false);
    const ok = fake({ onStderr: (l) => stderr.push(l) });
    await open(ok.r, ok.home);
    await waitFor(() => stderr.some((l) => l.includes(`CODEX_HOME=${ok.home}`)));
  });
});

describe('ход', () => {
  it('send → turn/start с input (картинка — image {url}); события текста, размышлений, shell, итог; реплика среди хода — следующим ходом; interrupt', async () => {
    // «долго» — ход на минуту, как в wss-acp: с 300 мс на медленном раннере ход завершался сам раньше, чем доходил
    // interrupt (16.12, release-v2 pre.6: 'completed' вместо 'interrupted'), а прерываем его мы сами
    const f = fake({ env: { FAKE_CODEX_LONG_MS: '60000' } });
    const a = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 1);
    const evs = collect(a);
    a.send({ text: 'Сделай обзор папки', images: ['data:image/png;base64,AA=='] });
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    const start = sent(f.home, 'turn/start')[0]!;
    expect(start.params).toMatchObject({ input: [{ type: 'text', text: 'Сделай обзор папки' }, { type: 'image', url: 'data:image/png;base64,AA==' }] });
    expect((start.params as Params)['threadId']).toBe((evs[1] as { nativeId: string }).nativeId);
    // размышление сводкой → текст → команда с результатом → текст → итог хода
    expect(types(evs).filter((t) => ['assistant', 'tool.result', 'turn.end'].includes(t)))
      .toEqual(['assistant', 'assistant', 'assistant', 'tool.result', 'assistant', 'turn.end']);
    expect(evs.filter((e) => e.type === 'delta' && e.kind === 'text').length).toBeGreaterThan(0);
    expect(evs.filter((e) => e.type === 'delta' && e.kind === 'thinking').length).toBeGreaterThan(0);
    const tool = evs.find((e) => e.type === 'assistant' && e.block.type === 'tool_use');
    expect(tool).toMatchObject({ block: { type: 'tool_use', name: 'shell', input: { command: 'ls -la', cwd: f.home } } });
    expect(evs.find((e) => e.type === 'tool.result')).toMatchObject({ result: { exitCode: 0 } });
    expect(evs.at(-1)).toMatchObject({ type: 'turn.end', status: 'completed' });

    // реплика среди хода не подмешивается (steer — H1.4), а уходит следующим ходом — после turn/completed первого
    a.send({ text: 'Долго что-то делай' });
    await waitFor(() => sent(f.home, 'turn/start').length === 2);
    a.send({ text: 'Ещё обзор' });
    await sleep(80);
    expect(sent(f.home, 'turn/start')).toHaveLength(2); // ход идёт — реплика ждёт
    await a.interrupt();
    await waitFor(() => sent(f.home, 'turn/start').length === 3);
    const j = journal(f.home);
    const first = j.findIndex((e) => e.dir === 'in' && e.method === 'turn/start');
    const second = j.findIndex((e, i) => i > first && e.dir === 'in' && e.method === 'turn/start');
    const third = j.findIndex((e, i) => i > second && e.dir === 'in' && e.method === 'turn/start');
    const interrupted = j.findIndex((e, i) => i > second && e.method === 'turn/completed' && e.dir === 'out');
    const interruptAt = j.findIndex((e) => e.dir === 'in' && e.method === 'turn/interrupt');
    expect(interruptAt).toBeGreaterThan(second);
    expect(interrupted).toBeGreaterThan(interruptAt);
    expect(third).toBeGreaterThan(interrupted);
    expect(evs.filter((e) => e.type === 'turn.end').map((e) => (e as { status: string }).status)).toEqual(['completed', 'interrupted']);
    await waitFor(() => evs.filter((e) => e.type === 'turn.end').length === 3);
  });

  it('ход не начался (сервер не ответил на turn/start) — итог с ошибкой, а не вечное «работает»; карточки не отвечаются (H1.3)', async () => {
    // поддельный не отвечает на turn/start вовсе (FAKE_CODEX_HANG): таймаут запроса — ход закрывается ошибкой у нас
    const f = fake({ env: { FAKE_CODEX_HANG: 'turn/start' }, timeoutMs: 300 });
    const a = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 1);
    const evs = collect(a);
    await waitFor(() => evs.length >= 2);
    expect(a.respondPermission('x', { behavior: 'deny' })).toBe(false);
    a.send({ text: 'упс' });
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    expect(evs.find((e) => e.type === 'turn.end')).toMatchObject({ type: 'turn.end', status: 'failed', error: { code: 'TURN_START' } });
    expect(evs.find((e) => e.type === 'turn.end')!.type === 'turn.end' && evs.find((e) => e.type === 'turn.end')!.result).toMatch(/нет ответа/);
    // следующая реплика — новый ход: ящик не застрял
    expect(f.r.threadCount).toBe(1);
  });

  it('нить, открытая в этом процессе, второй раз не открывается: одноимённый handle не должен терять события первой сессии', async () => {
    const f = fake();
    const a = await open(f.r, f.home);
    const ea = collect(a);
    await waitFor(() => ea.length >= 2);
    const id = (ea[1] as { nativeId: string }).nativeId;
    const e = await open(f.r, f.home, id).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toMatch(/уже открыта/);
    expect(f.r.threadCount).toBe(1);
    // первая сессия жива: её ход проходит
    a.send({ text: 'Обзор' });
    await waitFor(() => ea.some((x) => x.type === 'turn.end'));
  });
});

describe('смерть и простой', () => {
  it('смерть процесса — все нити получают dead; release мёртвых — молча; следующий open поднимает новый процесс', async () => {
    const exits: unknown[] = [];
    const f = fake({ onExit: (i) => exits.push(i) });
    const a = await open(f.r, f.home);
    const b = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 2);
    const ea = collect(a);
    const eb = collect(b);
    const pid = f.r.pid!;
    process.kill(pid, 'SIGKILL');
    await waitFor(() => deadOf(ea) !== undefined && deadOf(eb) !== undefined && f.r.alive === false);
    expect(deadOf(ea)).toMatchObject({ type: 'dead', reason: expect.stringContaining(KILLED_WHY) });
    expect(deadOf(eb)).toMatchObject({ type: 'dead', reason: expect.stringContaining(KILLED_WHY) });
    expect(types(ea).slice(0, 2)).toEqual(['ready', 'init']); // паспорт был — dead пришёл следом, не вместо
    expect(f.r.threadCount).toBe(0);
    expect(exits).toHaveLength(1);
    await f.r.release(a);
    const c = await open(f.r, f.home); // новый процесс, новое рукопожатие
    await waitFor(() => journal(f.home).filter((e) => e.dir === 'in' && e.method === 'initialize').length === 2);
    expect(f.r.pid).not.toBe(pid);
    await c.close();
  });

  it('простой с живыми нитями (ходов нет дольше idleMs) — процесс гаснет, нити получают dead', async () => {
    const f = fake({ idleMs: 150 });
    const a = await open(f.r, f.home);
    const b = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 2);
    const ea = collect(a);
    const eb = collect(b);
    await waitFor(() => deadOf(ea) !== undefined && deadOf(eb) !== undefined);
    expect(deadOf(ea)).toMatchObject({ type: 'dead', reason: /простой/ });
    expect(deadOf(eb)).toMatchObject({ type: 'dead', reason: /простой/ });
    expect(f.r.alive).toBe(false);
    // отпущенные мёртвыми нитями ссылки — ничего не ломают
    await f.r.release(a);
    await f.r.release(b);
  });

  it('idleMs: 0 — не гаснет, пока живы нити; shutdown — нити dead и процесс закрыт', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 1);
    const ea = collect(a);
    await sleep(120);
    expect(f.r.alive).toBe(true);
    await f.r.shutdown('тест');
    await waitFor(() => deadOf(ea) !== undefined);
    expect(deadOf(ea)).toMatchObject({ type: 'dead', reason: /тест/ });
    await waitFor(() => !f.r.alive);
  });
});

describe('возобновление', () => {
  it('open с nativeId → thread/resume той же нити, init с тем же id; после смерти процесса — resume в новом процессе', async () => {
    const f = fake();
    const a = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 1);
    const ea = collect(a);
    await waitFor(() => ea.length >= 2);
    const id = (ea[1] as { nativeId: string }).nativeId;
    await a.close();
    expect(sent(f.home, 'thread/unsubscribe')).toHaveLength(1);
    expect(f.r.threadCount).toBe(0);
    const b = await open(f.r, f.home, id, 'gpt-5-codex');
    const eb = collect(b);
    await waitFor(() => eb.length >= 2);
    expect(sent(f.home, 'thread/resume')[0]!.params).toMatchObject({ threadId: id, model: 'gpt-5-codex' });
    expect((eb[1] as { nativeId: string }).nativeId).toBe(id);
    process.kill(f.r.pid!, 'SIGKILL');
    await waitFor(() => f.r.alive === false);
    const c = await open(f.r, f.home, id);
    const ec = collect(c);
    await waitFor(() => ec.length >= 2);
    expect(sent(f.home, 'thread/resume')).toHaveLength(2);
    expect((ec[1] as { nativeId: string }).nativeId).toBe(id);
    expect(journal(f.home).filter((e) => e.dir === 'in' && e.method === 'initialize')).toHaveLength(2);
  });
});

describe('менеджер на рантайме', () => {
  const queryThrow = () => { throw new Error('сессия на рантайме — фабрика не нужна'); };

  it('create с runtime: provider codex, init до хода, liveCount не считает, stop → отписка и release, respawn → thread/resume', async () => {
    const f = fake({ idleMs: 0 });
    const manager = new SessionManager(0, { maxLive: 1 });
    const frames: Array<{ sessionId?: string; type: string; [k: string]: unknown }> = [];
    manager.subscribe((e) => frames.push(e));
    const sid = manager.create({ name: 'codex', profile: 'codex', cwd: f.home, harness: 'codex', runtime: f.r, factory: queryThrow } as SessionCreateOptions);
    await waitFor(() => frames.some((e) => e.type === 'event:session.init'));
    expect(manager.get(sid)).toMatchObject({ state: 'idle', provider: 'codex', harness: 'codex', claudeSessionId: expect.any(String) });
    expect(manager.snapshot()[0]).toMatchObject({ provider: 'codex', harness: 'codex', claudeSessionId: expect.any(String) });
    // рантаймная сессия не занимает слот процесса claude (maxLive 1) и не выбирается на выселение
    expect(manager.liveCount()).toBe(0);
    const other = manager.create({ name: 'claude', cwd: f.home, factory: () => ({ [Symbol.asyncIterator]: () => (async function* () { await sleep(2000); })(), interrupt: async () => undefined }) });
    expect(manager.liveCount()).toBe(1);
    expect(manager.wake(other)).toBe('alive');
    // ход и остановка: сообщение → рабочий ход → idle; stop — отписка нити и ссылка на процесс
    manager.send(sid, 'Сделай обзор папки');
    expect(manager.get(sid)?.state).toBe('working');
    await waitFor(() => frames.some((e) => e.sessionId === sid && e.type === 'event:turn.result'));
    expect(manager.get(sid)?.state).toBe('idle');
    expect(frames.filter((e) => e.sessionId === sid && e.type === 'event:message.assistant').map((e) => (e['block'] as { type: string }).type)).toContain('tool_use');
    const native = manager.get(sid)!.claudeSessionId!;
    await manager.stop(sid);
    expect(manager.get(sid)?.state).toBe('dead');
    expect(sent(f.home, 'thread/unsubscribe').some((e) => (e.params as Params)['threadId'] === native)).toBe(true);
    expect(f.r.threadCount).toBe(0);
    // мёртвая будится сообщением: respawn → thread/resume, реплика — после открытия нити
    manager.send(sid, 'Ещё раз обзор');
    await waitFor(() => frames.filter((e) => e.sessionId === sid && e.type === 'event:turn.result').length === 2);
    expect(sent(f.home, 'thread/resume').some((e) => (e.params as Params)['threadId'] === native)).toBe(true);
    expect(manager.get(sid)).toMatchObject({ state: 'idle', claudeSessionId: native });
    void manager.stop(other);
  });

  it('смерть процесса рантайма — сессия dead, ENGINE_EXIT один; restore после рестарта — рантайм по хуку runtimeFor', async () => {
    const f = fake();
    const manager = new SessionManager();
    const frames: Array<{ sessionId?: string; type: string; [k: string]: unknown }> = [];
    manager.subscribe((e) => frames.push(e));
    const sid = manager.create({ name: 'codex', profile: 'codex', cwd: f.home, harness: 'codex', runtime: f.r, factory: queryThrow } as SessionCreateOptions);
    await waitFor(() => frames.some((e) => e.type === 'event:session.init'));
    process.kill(f.r.pid!, 'SIGKILL');
    await waitFor(() => manager.get(sid)?.state === 'dead');
    await sleep(50);
    expect(frames.filter((e) => e.type === 'event:error').map((e) => e['code'])).toEqual(['ENGINE_EXIT']);
    // «рестарт»: новый менеджер, запись из snapshot, рантайм — только по хуку (opts.runtime теряется)
    const saved = manager.snapshot();
    const again = new SessionManager();
    const frames2: Array<{ sessionId?: string; type: string; [k: string]: unknown }> = [];
    again.subscribe((e) => frames2.push(e));
    again.runtimeFor = (h, p) => (h === 'codex' ? f.r : undefined);
    again.restore(saved, undefined);
    expect(again.liveCount()).toBe(0);
    again.send(saved[0]!.id, 'Обзор после рестарта');
    await waitFor(() => frames2.some((e) => e.type === 'event:turn.result'));
    expect(again.get(saved[0]!.id)).toMatchObject({ state: 'idle', provider: 'codex', harness: 'codex' });
    expect(sent(f.home, 'thread/resume')).toHaveLength(1);
    await again.stop(saved[0]!.id);
  });
});
