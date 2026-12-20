// Рантайм Codex против поддельного app-server (стори H1.2): процесс один на аккаунт, счётчик ссылок, простой → гашение,
// смерть → dead всем нитям, возобновление нити — и менеджер на рантайме (liveCount, stop → release, respawn, restore).
// Что реально ушло на провод — по журналу поддельного (fake-journal.jsonl в CODEX_HOME).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { RpcError } from '../rpc.js';
import { SessionEngine, type EventDraft, type HarnessEvent, type HarnessRuntime, type HarnessSession } from '@perimeter/engine';
import { CodexRuntimes, CodexRuntime } from './runtime.js';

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

describe('движок на рантайме (в бете эти два сценария шли через SessionManager; в хосте движков — SessionEngine напрямую)', () => {
  /** Движок на рантайме: кадры и состояния — как их выводит драйвер хоста (init до хода → idle, реплика → working, итог → idle, dead по ENGINE_EXIT). */
  function engineOn(r: HarnessRuntime, o: { nativeId?: string } = {}):
    { engine: SessionEngine; frames: EventDraft[]; state: () => string | undefined; stop: () => Promise<void> } {
    const frames: EventDraft[] = [];
    let state: string | undefined;
    const engine = new SessionEngine({
      runtime: r,
      onEvent: (e) => {
        frames.push(e);
        if (e.type === 'event:session.init' && state === 'initializing') state = 'idle';
        else if ((e.type === 'event:message.assistant' || e.type === 'event:stream.delta') && state === 'idle') state = 'working';
        else if (e.type === 'event:turn.result') state = 'idle';
        else if (e.type === 'event:error' && (e.code === 'ENGINE_EXIT' || e.code === 'ENGINE_CRASH')) state = 'dead';
      },
      onReady: () => { if (state === 'initializing') state = 'idle'; },
      ...(o.nativeId !== undefined ? { spawn: { profile: 'codex', cwd: f0.home, claudeSessionId: o.nativeId } } : { spawn: { profile: 'codex', cwd: f0.home } }),
    });
    state = 'initializing';
    void engine.start().catch(() => undefined);
    return { engine, frames, state: () => state, stop: () => engine.stop() };
  }
  let f0: ReturnType<typeof fake>;

  it('открытие нити: init до хода с id нити; ход → рабочий, итог → idle; stop → отписка и release; повторное открытие — thread/resume того же id', async () => {
    f0 = fake({ idleMs: 0 });
    const a = engineOn(f0.r);
    await waitFor(() => a.frames.some((e) => e.type === 'event:session.init'));
    const init = a.frames.find((e) => e.type === 'event:session.init') as Extract<EventDraft, { type: 'event:session.init' }>;
    expect(a.state()).toBe('idle');
    expect(init.claudeSessionId).toEqual(expect.any(String));
    expect(f0.r.threadCount).toBe(1);
    a.engine.send('Сделай обзор папки');
    await waitFor(() => a.state() === 'working');
    await waitFor(() => a.frames.some((e) => e.type === 'event:turn.result'));
    expect(a.state()).toBe('idle');
    expect(a.frames.filter((e) => e.type === 'event:message.assistant').map((e) => (e as { block: { type: string } }).block.type)).toContain('tool_use');
    const native = init.claudeSessionId!;
    await a.stop();
    expect(sent(f0.home, 'thread/unsubscribe').some((e) => (e.params as Params)['threadId'] === native)).toBe(true);
    expect(f0.r.threadCount).toBe(0);
    // остывшая возрождается: движок открывает ту же нить — thread/resume с сохранённым id, реплика уходит после открытия
    const b = engineOn(f0.r, { nativeId: native });
    b.engine.send('Ещё раз обзор');
    await waitFor(() => b.frames.filter((e) => e.type === 'event:turn.result').length === 1);
    expect(sent(f0.home, 'thread/resume').some((e) => (e.params as Params)['threadId'] === native)).toBe(true);
    expect((b.frames.find((e) => e.type === 'event:session.init') as { claudeSessionId?: string }).claudeSessionId).toBe(native);
    await b.stop();
  });

  it('смерть процесса рантайма — движок видит ENGINE_EXIT один раз и гасится; новое открытие — новый процесс и thread/resume', async () => {
    f0 = fake();
    const a = engineOn(f0.r);
    await waitFor(() => a.frames.some((e) => e.type === 'event:session.init'));
    const native = (a.frames.find((e) => e.type === 'event:session.init') as { claudeSessionId: string }).claudeSessionId;
    process.kill(f0.r.pid!, 'SIGKILL');
    await waitFor(() => a.state() === 'dead');
    await waitFor(() => !a.engine.isRunning);
    expect(a.frames.filter((e) => e.type === 'event:error').map((e) => (e as { code: string }).code)).toEqual(['ENGINE_EXIT']);
    // «после рестарта»: остывшая сессия открывается по сохранённому id — рантайм поднимает новый процесс и делает thread/resume
    const b = engineOn(f0.r, { nativeId: native });
    b.engine.send('Обзор после рестарта');
    await waitFor(() => b.frames.some((e) => e.type === 'event:turn.result'));
    expect(sent(f0.home, 'thread/resume')).toHaveLength(1);
    expect(sent(f0.home, 'initialize')).toHaveLength(2);
    await b.stop();
  });
});

// ─── Э3-6: карточки разрешений (в бете — H1.3 не сделана: рантайм отвечал на запросы сервера -32601) ───
describe('карточки разрешений Codex (Э3-6)', () => {
  const askOf = (evs: HarnessEvent[]) => evs.find((e) => e.type === 'permission.ask') as Extract<HarnessEvent, { type: 'permission.ask' }> | undefined;
  const results = (home: string, method: string) => journal(home).filter((e) => e.dir === 'in' && e.kind === 'response' && e.method === method);

  it('«разреш»: item/commandExecution/requestApproval → карточка команды с вариантами Codex; ответ acceptForSession уходит как есть, ход доходит до конца', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 1);
    const evs = collect(a);
    a.send({ text: 'Нужно разрешение на удаление dist' });
    await waitFor(() => askOf(evs) !== undefined);
    const ask = askOf(evs)!;
    expect(ask.request).toMatchObject({ kind: 'command', toolName: 'shell', title: 'Команда удаляет файлы', input: { command: 'rm -rf dist' } });
    expect(ask.request.options?.map((o) => [o.id, o.label])).toEqual([['accept', 'Разрешить'], ['acceptForSession', 'До конца сессии'], ['decline', 'Отклонить']]);
    // до ответа карточка висит: хода-итога нет
    await sleep(150);
    expect(evs.some((e) => e.type === 'turn.end')).toBe(false);
    expect(a.respondPermission('чужой', { decision: 'accept' })).toBe(false);
    expect(a.respondPermission(ask.requestId, { decision: 'acceptForSession' })).toBe(true);
    expect(a.respondPermission(ask.requestId, { decision: 'accept' })).toBe(false); // уже отвечено
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    expect(results(f.home, 'item/commandExecution/requestApproval')[0]?.result).toEqual({ decision: 'acceptForSession' });
    // инструмент выполнен (элемент completed), текст о успехе, итог хода успешный
    expect(types(evs)).toContain('tool.result');
    expect(evs.find((e) => e.type === 'turn.end')).toMatchObject({ status: 'completed' });
    await f.r.release(a);
  });

  it('«правк»: карточка правки с дифом из элемента fileChange; форма Claude (allow без варианта) → Codex получает accept', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 1);
    const evs = collect(a);
    a.send({ text: 'Нужна правка greet' });
    await waitFor(() => askOf(evs) !== undefined);
    const ask = askOf(evs)!;
    expect(ask.request).toMatchObject({ kind: 'file_change', toolName: 'apply_patch', input: { grantRoot: f.home, changes: 1 } });
    expect(ask.request.diffs?.[0]?.path).toBe('src/app.ts');
    expect(ask.request.diffs?.[0]?.diff).toContain('@@ -10,7 +10,7 @@');
    expect(a.respondPermission(ask.requestId, { behavior: 'allow' })).toBe(true);
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    expect(results(f.home, 'item/fileChange/requestApproval')[0]?.result).toEqual({ decision: 'accept' });
    await f.r.release(a);
  });

  it('«вопрос»: item/tool/requestUserInput → карточка вопроса с id вопросов и таймаутом; answers уходят Codex', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 1);
    const evs = collect(a);
    a.send({ text: 'Задай вопрос про файлы' });
    await waitFor(() => askOf(evs) !== undefined);
    const ask = askOf(evs)!;
    expect(ask.request).toMatchObject({ kind: 'question', toolName: 'requestUserInput', timeoutMs: 60_000 });
    expect(ask.request.questions).toMatchObject([{ id: 'q1', question: 'Какие файлы включить в обзор?', header: 'Файлы', options: [{ label: 'Только src' }, { label: 'Всё' }] }]);
    expect(a.respondPermission(ask.requestId, { decision: 'answered', answers: { q1: 'Всё' } })).toBe(true);
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    expect(results(f.home, 'item/tool/requestUserInput')[0]?.result).toEqual({ answers: { q1: 'Всё' } });
    await f.r.release(a);
  });

  it('«закрыл»: Codex сам шлёт serverRequest/resolved — permission.expire, ответить уже нельзя, ход завершается; погашенная движком карточка (cancel) → Codex получает decline', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 1);
    const evs = collect(a);
    a.send({ text: 'Команду закрыл сам сервер' });
    await waitFor(() => evs.some((e) => e.type === 'permission.expire'));
    const ask = askOf(evs)!;
    expect(evs.find((e) => e.type === 'permission.expire')).toMatchObject({ requestId: ask.requestId, reason: 'Codex закрыл запрос' });
    expect(a.respondPermission(ask.requestId, { decision: 'accept' })).toBe(false);
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    // карточка, погашенная без ответа человека (таймаут UI, остановка движка): адаптер отвечает отказом
    const b = await open(f.r, f.home);
    await waitFor(() => sent(f.home, 'thread/start').length === 2);
    const evs2 = collect(b);
    b.send({ text: 'разреш' });
    await waitFor(() => askOf(evs2) !== undefined);
    askOf(evs2)!.cancel('таймаут карточки в UI');
    await waitFor(() => evs2.some((e) => e.type === 'turn.end'));
    const declined = results(f.home, 'item/commandExecution/requestApproval').filter((e) => (e.result as { decision?: string })?.decision === 'decline');
    expect(declined).toHaveLength(1);
    expect(evs2.find((e) => e.type === 'turn.end')).toMatchObject({ status: 'completed' });
    await f.r.release(a);
    await f.r.release(b);
  });
});
