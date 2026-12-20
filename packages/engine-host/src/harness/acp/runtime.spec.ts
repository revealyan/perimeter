// Рантайм ACP (Э3-6: карточки разрешений — в бете H2.4 не сделана, respondPermission был `() => false`): session/request_permission
// → карточка с вариантами агента (команда — с kind command, правка — с дифом из content.diff), ответ человека → {outcome: {selected}},
// отмена запроса агентом (session/cancel → $/cancel_request) — карточка гаснет. Что реально ушло — по журналу поддельного.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { HarnessEvent, HarnessSession } from '@perimeter/engine';
import { AcpRuntimes, AcpRuntime } from './runtime.js';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'fake-acp-agent.mjs');
const BIN = [process.execPath, FAKE];
const dirs: string[] = [];
const runtimes: AcpRuntimes[] = [];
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
type J = { dir: 'in' | 'out'; kind: string; method?: string; result?: unknown };
function journal(home: string): J[] {
  const file = join(home, 'fake-journal.jsonl');
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (!text.endsWith('\n')) lines.pop();
  return lines.filter(Boolean).map((l) => JSON.parse(l) as J);
}
const answers = (home: string) => journal(home).filter((e) => e.dir === 'in' && e.kind === 'response' && e.method === 'session/request_permission');

function fake(opts: { idleMs?: number } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'rt-acp-'));
  dirs.push(home);
  const rs = new AcpRuntimes({ bin: BIN, env: () => ({ FAKE_ACP_HOME: home, FAKE_ACP_TICK_MS: '5' }), idleMs: opts.idleMs, onStderr: () => undefined });
  runtimes.push(rs);
  return { home, rs, r: rs.get('gemini', 'gemini') as AcpRuntime };
}
const open = (r: AcpRuntime, cwd: string, nativeId?: string) =>
  r.open({ profile: 'gemini', cwd, ...(nativeId !== undefined ? { nativeId } : {}), spawn: { profile: 'gemini', cwd, harness: 'gemini' } });
function collect(session: HarnessSession): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  void (async () => { for await (const ev of session.events) out.push(ev); })().catch(() => undefined);
  return out;
}
type Ask = Extract<HarnessEvent, { type: 'permission.ask' }>;
const askOf = (evs: HarnessEvent[]): Ask | undefined => evs.find((e): e is Ask => e.type === 'permission.ask');

describe('карточки разрешений ACP (Э3-6)', () => {
  it('«разреш»: session/request_permission → карточка команды с вариантами агента; вариант allow_always → {outcome: {selected}}, инструмент выполнен, ход end_turn', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    const evs = collect(a);
    a.send({ text: 'Нужно разрешение на удаление dist' });
    await waitFor(() => askOf(evs) !== undefined);
    const ask = askOf(evs)!;
    expect(ask.request).toMatchObject({ kind: 'command', toolName: 'run_shell_command', input: { command: 'rm -rf dist' } });
    expect(ask.request.options?.map((o) => [o.id, o.label])).toEqual([['allow_once', 'Разрешить'], ['allow_always', 'Всегда разрешать'], ['reject_once', 'Отклонить'], ['reject_always', 'Всегда отклонять']]);
    await sleep(100);
    expect(evs.some((e) => e.type === 'turn.end')).toBe(false);
    expect(a.respondPermission('чужой', { decision: 'allow_once' })).toBe(false);
    expect(a.respondPermission(ask.requestId, { decision: 'allow_always' })).toBe(true);
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    expect(answers(f.home)[0]?.result).toEqual({ outcome: { selected: { optionId: 'allow_always' } } });
    expect(evs.find((e) => e.type === 'tool.result')).toMatchObject({ result: { output: 'removed 2 files', exitCode: 0 } });
    expect(evs.find((e) => e.type === 'turn.end')).toMatchObject({ status: 'completed' });
    await f.r.release(a);
  });

  it('«диф»: карточка правки с дифом из content.diff; форма Claude (allow) → первый allow-вариант агента (allow_once)', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    const evs = collect(a);
    a.send({ text: 'Покажи диф правки greet' });
    await waitFor(() => askOf(evs) !== undefined);
    const ask = askOf(evs)!;
    expect(ask.request).toMatchObject({ kind: 'file_change', toolName: 'write_file' });
    expect(ask.request.diffs?.[0]?.path).toBe('src/app.ts');
    expect(ask.request.diffs?.[0]?.diff).toContain('+export function greet');
    expect(a.respondPermission(ask.requestId, { behavior: 'allow' })).toBe(true);
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    expect(answers(f.home)[0]?.result).toEqual({ outcome: { selected: { optionId: 'allow_once' } } });
    await f.r.release(a);
  });

  it('session/cancel среди ожидания: агент шлёт $/cancel_request — карточка гаснет (permission.expire), ответить нельзя; ход «остановлен»', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    const evs = collect(a);
    a.send({ text: 'Нужно разрешение, потом отмена' });
    await waitFor(() => askOf(evs) !== undefined);
    const ask = askOf(evs)!;
    await a.interrupt();
    await waitFor(() => evs.some((e) => e.type === 'permission.expire'));
    expect(evs.find((e) => e.type === 'permission.expire')).toMatchObject({ requestId: ask.requestId });
    expect(a.respondPermission(ask.requestId, { decision: 'allow_once' })).toBe(false);
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    expect(evs.find((e) => e.type === 'turn.end')).toMatchObject({ status: 'interrupted' });
    await f.r.release(a);
  });

  it('карточка, погашенная без ответа (cancel): агент получает отказ reject_once; вариант, которого нет в options агента, — первым отказным/разрешающим', async () => {
    const f = fake({ idleMs: 0 });
    const a = await open(f.r, f.home);
    const evs = collect(a);
    a.send({ text: 'разреш' });
    await waitFor(() => askOf(evs) !== undefined);
    askOf(evs)!.cancel('таймаут карточки в UI');
    await waitFor(() => evs.some((e) => e.type === 'turn.end'));
    expect(answers(f.home)[0]?.result).toEqual({ outcome: { selected: { optionId: 'reject_once' } } });
    const b = await open(f.r, f.home);
    const evs2 = collect(b);
    b.send({ text: 'снова разреш' });
    await waitFor(() => askOf(evs2) !== undefined);
    expect(b.respondPermission(askOf(evs2)!.requestId, { decision: 'нет-такого-варианта' })).toBe(true);
    await waitFor(() => evs2.some((e) => e.type === 'turn.end'));
    expect(answers(f.home).at(-1)?.result).toEqual({ outcome: { selected: { optionId: 'allow_once' } } });
    await f.r.release(a);
    await f.r.release(b);
  });
});
