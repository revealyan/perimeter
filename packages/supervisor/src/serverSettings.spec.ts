// Настройки сервера «сколько живут сессии» (22.12): хранилище server-settings.json (0600, атомарно, файл важнее env) и
// SessionManager.setIdleTimeout на ходу — таймеры спокойных сессий пересчитываются от момента простоя (укоротили —
// перестоявшая гасится сразу; удлинили — ждёт; 0 — выключено), занятых не касается.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectMode } from '../../../test/fs.js';
import { SessionManager, type SessionCreateOptions } from './session/manager.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { ServerSettingsStore, assertIdleTimeout } from './serverSettings.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.useRealTimers(); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'srv-settings-')); dirs.push(d); return d; };

describe('ServerSettingsStore: файл важнее env, 0600, атомарно', () => {
  it('без файла — умолчание из конструктора (env службы) в памяти; set меняет и возвращает копию', () => {
    const s = new ServerSettingsStore(undefined, { idleTimeoutMs: 15 * 60_000 }, () => undefined);
    expect(s.get()).toEqual({ idleTimeoutMs: 900_000 });
    expect(s.set({ idleTimeoutMs: 5 * 60_000 })).toEqual({ idleTimeoutMs: 300_000 });
    expect(s.get()).toEqual({ idleTimeoutMs: 300_000 });
    const a = s.get(); a.idleTimeoutMs = 1;
    expect(s.get().idleTimeoutMs).toBe(300_000); // копия, не ссылка
    // пустая правка ничего не меняет; поля теплоты (v2) бета не читает и не пишет
    expect(s.set({})).toEqual({ idleTimeoutMs: 300_000 });
    expect(s.set({ warmIdleMs: 1000 })).toEqual({ idleTimeoutMs: 300_000 });
  });

  it('файл есть — его значение важнее умолчания; битый или не той формы — умолчание и строка в журнал, без падения', () => {
    const dir = tmp();
    const file = join(dir, 'server-settings.json');
    writeFileSync(file, JSON.stringify({ idleTimeoutMs: 7 * 60_000 }, null, 2));
    const fromFile = new ServerSettingsStore(file, { idleTimeoutMs: 15 * 60_000 }, () => undefined);
    expect(fromFile.get()).toEqual({ idleTimeoutMs: 420_000 });
    // в файле — лишние поля теплоты (писал хост v2): бета берёт только простой
    writeFileSync(file, JSON.stringify({ idleTimeoutMs: 0, warmIdleMs: 600_000, warmMinFreeMb: 300 }));
    expect(new ServerSettingsStore(file, { idleTimeoutMs: 15 * 60_000 }, () => undefined).get()).toEqual({ idleTimeoutMs: 0 });
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    writeFileSync(file, '{ не json');
    expect(new ServerSettingsStore(file, { idleTimeoutMs: 15 * 60_000 }, log).get()).toEqual({ idleTimeoutMs: 900_000 });
    writeFileSync(file, JSON.stringify({ idleTimeoutMs: -5 }));
    expect(new ServerSettingsStore(file, { idleTimeoutMs: 15 * 60_000 }, log).get()).toEqual({ idleTimeoutMs: 900_000 });
    writeFileSync(file, JSON.stringify({ something: 'else' }));
    expect(new ServerSettingsStore(file, { idleTimeoutMs: 15 * 60_000 }, log).get()).toEqual({ idleTimeoutMs: 900_000 });
    expect(lines.length).toBe(3);
    for (const l of lines) expect(l).toContain('[settings]');
    // умолчание вне диапазона — ошибка словами (env службы задали криво)
    expect(() => new ServerSettingsStore(file, { idleTimeoutMs: -1 }, log)).toThrow(RangeError);
  });

  it('set пишет файл: папка создаётся, права 0600, после записи временного файла не остаётся, повторное чтение — то же', () => {
    const dir = tmp();
    const file = join(dir, 'nested', 'server-settings.json');
    const s = new ServerSettingsStore(file, { idleTimeoutMs: 15 * 60_000 }, () => undefined);
    expect(existsSync(file)).toBe(false); // до первой правки файла нет: умолчание — env
    s.set({ idleTimeoutMs: 2 * 60 * 60_000 });
    expect(existsSync(file)).toBe(true);
    expectMode(file, 0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ idleTimeoutMs: 7_200_000 });
    expect(new ServerSettingsStore(file, { idleTimeoutMs: 0 }, () => undefined).get()).toEqual({ idleTimeoutMs: 7_200_000 });
    // уже существующий файл с другими правами — chmod 0600 после rename
    const other = join(dir, 'other.json');
    writeFileSync(other, '{}', { mode: 0o644 });
    new ServerSettingsStore(other, { idleTimeoutMs: 0 }, () => undefined).set({ idleTimeoutMs: 1000 });
    expectMode(other, 0o600); // chmod 0600 после rename
  });

  it('диапазон: 0…24 ч целыми мс; иначе RangeError', () => {
    for (const v of [0, 1, 86_400_000]) expect(assertIdleTimeout(v)).toBe(v);
    for (const v of [-1, 86_400_001, 1.5, '5', null, undefined, NaN, Infinity]) expect(() => assertIdleTimeout(v), String(v)).toThrow(RangeError);
    const s = new ServerSettingsStore(undefined, { idleTimeoutMs: 0 }, () => undefined);
    expect(() => s.set({ idleTimeoutMs: 86_400_001 })).toThrow(RangeError);
    expect(s.get()).toEqual({ idleTimeoutMs: 0 }); // отказ ничего не испортил
  });
});

/** Фабрика-мок: процесс поднялся (onReady), init; на каждую реплику — итог хода (сессия возвращается в idle); живёт до остановки. */
function livingFactory(started: () => void, stopped: () => void): NonNullable<SessionCreateOptions['factory']> {
  return (input: AsyncIterable<SdkUserInput>, _hooks: EngineHooks) => {
    started();
    const received: SdkUserInput[] = [];
    let closed = false;
    void (async () => { for await (const x of input) received.push(x); })().catch(() => undefined);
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
      close: async () => { closed = true; stopped(); },
    };
  };
}

describe('SessionManager.setIdleTimeout: таймеры простоя на ходу', () => {
  const mk = (idleTimeoutMs: number) => {
    const started: number[] = [];
    const stopped: number[] = [];
    const m = new SessionManager(idleTimeoutMs);
    const factory = livingFactory(() => started.push(Date.now()), () => stopped.push(Date.now()));
    const open = () => { const id = m.create({ name: 'с', cwd: '/tmp/x', factory }); return id; };
    return { m, started, stopped, open };
  };
  const waitState = async (m: SessionManager, id: string, state: string, ms = 4000) => {
    const end = Date.now() + ms;
    while (m.get(id)?.state !== state) { if (Date.now() > end) throw new Error(`не дождался состояния ${state}: ${m.get(id)?.state}`); await sleep(10); }
  };

  it('простой 60 с: сессия жива; укоротили до 300 мс — уже простаивающая гасится сразу (без ещё одного полного срока), сообщение будит', async () => {
    const { m, open, started } = mk(60_000);
    const id = open();
    await waitState(m, id, 'idle');
    expect(m.idleTimeout).toBe(60_000);
    await sleep(150);
    m.setIdleTimeout(300);
    expect(m.idleTimeout).toBe(300);
    await waitState(m, id, 'dead'); // 300 мс с момента, как успокоилась, — осталось ~150 мс, не 300
    expect(started.length).toBe(1);
    // сообщение будит: respawn тем же пределом простоя
    m.send(id, 'привет');
    await waitState(m, id, 'idle');
    expect(started.length).toBe(2);
    await waitState(m, id, 'dead');
  });

  it('удлинили — таймер ждёт дальше с нового момента отсчёта не сбиваясь; 0 — выключить: спокойные живут', async () => {
    const { m, open } = mk(300);
    const id = open();
    await waitState(m, id, 'idle');
    await sleep(100);
    m.setIdleTimeout(60_000); // прошло 100 мс из 300 — теперь ждём до 60 с с момента простоя: жива
    await sleep(400);
    expect(m.get(id)?.state).toBe('idle');
    m.setIdleTimeout(0);
    expect(m.idleTimeout).toBe(0);
    await sleep(400);
    expect(m.get(id)?.state).toBe('idle'); // выключено — никогда
    // снова короткий: перестояла и его — гасится сразу
    m.setIdleTimeout(200);
    await waitState(m, id, 'dead');
  });

  it('вне диапазона — RangeError и ничего не меняется; мёртвую (без процесса) не трогает; новый короткий предел — сразу', async () => {
    const { m, open } = mk(60_000);
    const id = open();
    await waitState(m, id, 'idle');
    expect(() => m.setIdleTimeout(-1)).toThrow(RangeError);
    expect(() => m.setIdleTimeout(86_400_001)).toThrow(RangeError);
    expect(() => m.setIdleTimeout(1.5)).toThrow(RangeError);
    expect(m.idleTimeout).toBe(60_000);
    await waitState(m, id, 'idle');
    expect(m.get(id)?.state).toBe('idle');
    m.setIdleTimeout(120);
    await waitState(m, id, 'dead');
    expect(() => m.setIdleTimeout(86_400_000)).not.toThrow(); // верхняя граница — валидна
  });
});
