// Рантайм ACP (стори H2.2): один процесс агента на аккаунт (`gemini --acp`), сессии — внутри него: session/new по
// сессии Perimeter, все в одном процессе (gemini-cli-recon.md: «процесс один на все сессии»). Родной id сессии —
// sessionId ACP, едет в claudeSessionId. Счётчик ссылок как у Codex (H1.2): пока у процесса есть живые сессии, он не
// гаснет; отпущена последняя — через idleMs закрыт; простой дольше idleMs с живыми сессиями (ходов нет) — тоже гаснет,
// его сессии получают dead: сообщение поднимет их через session/load. Смерть процесса — dead во всех его сессиях.
// Ход — session/prompt, один на сессию за раз (второй агент отвергнет: реплика среди хода ждёт в ящике и уходит следующей;
// очередь с «убрать» — H2.5). Остановка — session/cancel. Уведомления роутятся по sessionId.

import { AcpClient, ACP_AGENT_ARGS, type AcpPromptBlock } from './client.js';
import { HarnessBus } from '../bus.js';
import { acpInput, acpSessionOptions, AcpStreamMapper, turnEndOf } from './mapping.js';
import type { HarnessEvent, HarnessInput, HarnessRuntime, HarnessRuntimes, HarnessSession } from '../types.js';
import { RpcError, type RpcExit } from '../rpc.js';
import { splitCmd } from '../../accounts.js';

/** Простой процесса агента: без сессий или без ходов — гасим (как у Codex; память процесса — R2). */
export const ACP_RUNTIME_IDLE_MS = 10 * 60_000;

/**
 * Бинарь Gemini: PERIMETER_GEMINI_BIN (можно «node путь/к/скрипту» — для тестов и стенда, как PERIMETER_CLAUDE_BIN),
 * иначе `gemini` из PATH. Платформенный пакет появится с установщиком (H2.10).
 */
export function resolveGeminiBin(env: NodeJS.ProcessEnv = process.env): string[] {
  const own = env['PERIMETER_GEMINI_BIN'];
  if (own && own.trim()) return splitCmd(own.trim());
  return ['gemini'];
}

export interface AcpRuntimeOptions {
  /** бинарь агента; по умолчанию resolveGeminiBin() */
  bin?: string[];
  /** аргументы после бинаря; по умолчанию ['--acp'] */
  args?: string[];
  cwd?: string;
  /** добавка к окружению процесса (поверх окружения supervisor'а): у Gemini нет своей переменной папки — изоляция аккаунта через HOME */
  env?: Record<string, string>;
  /** таймаут запросов агенту, мс (в ядре — 30 с); ход (prompt) — всегда без таймаута */
  timeoutMs?: number;
  /** простой до гашения, мс (по умолчанию 10 минут); 0 — не гаситься */
  idleMs?: number;
  /** строка stderr процесса (без \n); по умолчанию — журнал supervisor'а с префиксом [gemini] */
  onStderr?: (line: string) => void;
  /** процесс умер сам (не закрыт нами) */
  onExit?: (info: RpcExit) => void;
}

interface Seat {
  /** sessionId ACP — он же claudeSessionId сессии Perimeter */
  sessionId: string;
  session: HarnessSession;
  bus: HarnessBus;
  mapper: AcpStreamMapper;
  /** реплики, ждущие конца хода (среди хода — следующим ходом) */
  inbox: HarnessInput[];
  /** session/prompt отправлен, ответ ещё не пришёл */
  promptActive: boolean;
  turnWaiters: Array<() => void>;
  pumping: Promise<void> | null;
  /** накопленная стоимость сессии по usage_update (схема ACP: cost накопленный) — на начало и сейчас, отсюда стоимость хода */
  costAtStart: number | undefined;
  costNow: number | undefined;
  startedAt: number;
  closed: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

function why(e: RpcExit): string {
  if (e.reason === 'spawn') return `не запустился: ${e.detail ?? 'ошибка запуска'}`;
  if (e.signal) return `сигнал ${e.signal}`;
  return `код ${e.code ?? '—'}`;
}

export class AcpRuntime implements HarnessRuntime {
  private client: AcpClient | null = null;
  private connecting: Promise<AcpClient> | null = null;
  private readonly seats = new Map<string, Seat>();
  /** сессия → место: release(session) должен знать, какое отпускают */
  private readonly handles = new WeakMap<HarnessSession, Seat>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleMs: number;
  private readonly onStderr: (line: string) => void;

  constructor(private readonly opts: AcpRuntimeOptions) {
    this.idleMs = opts.idleMs ?? ACP_RUNTIME_IDLE_MS;
    this.onStderr = opts.onStderr ?? ((line) => console.log(`[gemini] ${line}`));
  }

  /** pid процесса (тесты смерти); нет процесса — undefined. */
  get pid(): number | undefined { return this.client?.pid; }
  get alive(): boolean { return this.client !== null && !this.client.dead; }
  /** живые сессии: открытые и ещё не отпущенные (счётчик ссылок) */
  get sessionCount(): number { return this.seats.size; }

  /** Открыть сессию: новая (session/new) или возобновление (nativeId → session/load). До рукопожатия процесс один на аккаунт. */
  async open(ctx: Parameters<HarnessRuntime['open']>[0]): Promise<HarnessSession> {
    const client = await this.connect();
    const resuming = ctx.nativeId !== undefined;
    const r: Record<string, unknown> = resuming
      ? await client.loadSession({ sessionId: ctx.nativeId!, cwd: ctx.cwd })
      : await client.newSession({ cwd: ctx.cwd });
    const sessionId = ctx.nativeId ?? str(obj(r)?.['sessionId']);
    if (!sessionId) throw new Error('session/new: агент не вернул sessionId');
    // одна сессия — одно место в процессе: второй (load живой) перезаписал бы первый, и его сессия потеряла бы события
    if (this.seats.has(sessionId)) throw new Error(`сессия ${sessionId} уже открыта в этом процессе`);
    const o = acpSessionOptions(r);
    const model = o.model ?? ctx.spawn.model ?? '';
    const h: Seat = { sessionId, session: null as unknown as HarnessSession, bus: new HarnessBus(), mapper: new AcpStreamMapper(), inbox: [], promptActive: false, turnWaiters: [], pumping: null, costAtStart: undefined, costNow: undefined, startedAt: 0, closed: false };
    h.session = this.sessionOf(h);
    this.seats.set(sessionId, h);
    this.handles.set(h.session, h);
    // паспорт — сразу при открытии, до первого хода: id сессии едет в claudeSessionId, режимы агента — в кадр;
    // инструменты и MCP — пустые (заполнит H2.9)
    h.bus.push({ type: 'ready', nativeId: sessionId, ...(model ? { model } : {}), ...(o.modes ? { modes: o.modes } : {}) });
    h.bus.push({ type: 'init', nativeId: sessionId, model, permissionMode: o.modeId ?? 'default', tools: [], mcpServers: [], ...(o.modes ? { modes: o.modes } : {}) });
    this.touch();
    return h.session;
  }

  /** Отпустить сессию (движок остановлен): счётчик ссылок; последняя — процесс гаснет по простою. Чужая или уже отпущенная — ничего. */
  async release(session?: HarnessSession): Promise<void> {
    const h = session ? this.handles.get(session) : undefined;
    if (h) this.drop(h);
  }

  /** Закрыть процесс: его сессиям — dead. Причина — в текст события (остановка supervisor'а, простой). */
  async shutdown(reason: string): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.client = null;
    this.connecting = null;
    this.clearIdle();
    for (const h of [...this.seats.values()]) {
      h.bus.push({ type: 'dead', reason: `процесс агента закрыт: ${reason}` });
      h.bus.close();
    }
    this.seats.clear();
    await client.close().catch(() => undefined);
  }

  // ─── внутреннее ──────────────────────────────────────────────────────────

  /** Живой клиент, при необходимости — новый процесс и рукопожатие (одно на процесс: вторая сессия ждёт того же). */
  private connect(): Promise<AcpClient> {
    if (this.client && !this.client.dead && this.connecting) return this.connecting;
    const client = new AcpClient({
      ...(this.opts.bin !== undefined ? { bin: this.opts.bin } : {}),
      ...(this.opts.args !== undefined ? { args: this.opts.args } : { args: ACP_AGENT_ARGS }),
      ...(this.opts.cwd !== undefined ? { cwd: this.opts.cwd } : {}),
      ...(this.opts.env !== undefined ? { env: this.opts.env } : {}),
      ...(this.opts.timeoutMs !== undefined ? { timeoutMs: this.opts.timeoutMs } : {}),
      onNotification: (method, params) => this.dispatch(method, params),
      onStderr: (line) => this.onStderr(line),
      onExit: (info) => this.onDead(client, info),
    });
    this.client = client;
    this.connecting = client.connect().then(() => client, (err: unknown) => {
      if (this.client === client) { this.client = null; this.connecting = null; }
      throw err;
    });
    return this.connecting;
  }

  /** Процесс умер сам: все его сессии получают dead (менеджер переведёт их в dead), ссылки сняты. */
  private onDead(client: AcpClient, info: RpcExit): void {
    if (this.client !== client) return; // закрыт нами или уже заменён
    this.client = null;
    this.connecting = null;
    this.clearIdle();
    const reason = `процесс агента умер (${why(info)})`;
    for (const h of [...this.seats.values()]) {
      h.bus.push({ type: 'dead', reason });
      h.bus.close();
    }
    this.seats.clear();
    try { this.opts.onExit?.(info); } catch { /* слушатель упал — не наше дело */ }
  }

  private dispatch(method: string, params: unknown): void {
    // запросы агента → клиенту (session/request_permission) — карточки H2.4; прочее — не наше
    if (method !== 'session/update') return;
    const p = obj(params) ?? {};
    const h = this.seats.get(str(p['sessionId']) ?? '');
    if (!h) return; // сессия чужая (другой клиент этого аккаунта) — не наше
    const u = obj(p['update']);
    if (!u) return;
    try {
      for (const ev of h.mapper.push(u)) {
        if (ev.type === 'usage' && ev.costUsd !== undefined) h.costNow = ev.costUsd;
        h.bus.push(ev);
      }
    } catch (err) {
      h.bus.push({ type: 'error', code: 'MAP_FAILED', message: `обновление ACP не разобрано: ${String(err).slice(0, 300)}` });
    }
    if (h.promptActive) this.touch(); // идёт ход — простоя нет
  }

  private sessionOf(h: Seat): HarnessSession {
    const self = this;
    return {
      events: { [Symbol.asyncIterator]() { return h.bus.iterator(); } },
      // синхронно, как движок ждёт: реплика в ящик и ход уходит сразу (или следующим ходом, если идёт этот)
      send: (x: HarnessInput) => {
        if (h.closed) throw new Error('сессия закрыта');
        h.inbox.push(x);
        void self.pump(h);
      },
      interrupt: async () => {
        const client = self.client;
        if (!client || !h.promptActive) return;
        // ответа не ждём: cancel уже ушёл на провод (запись синхронная), а агент может ответить на промпт раньше, чем
        // на сам cancel — менеджер должен успеть поставить «остановлено» до итога хода, как у Claude
        void client.cancel(h.sessionId).catch(() => undefined);
      },
      // карточки request_permission — H2.4
      respondPermission: () => false,
      // идущий ход отменяем: иначе агент держит промпт, и возобновление (session/load) этой сессии упрётся в него
      close: async () => {
        if (h.closed) return;
        h.closed = true;
        h.inbox = [];
        const client = self.client;
        if (client && !client.dead && h.promptActive) void client.cancel(h.sessionId).catch(() => undefined);
        self.drop(h);
        h.bus.close();
      },
    };
  }

  /** Реплики → ходы: по одному session/prompt, пока идёт предыдущий — реплика ждёт в ящике. */
  private pump(h: Seat): Promise<void> {
    return h.pumping ??= (async () => {
      try {
        while (h.inbox.length > 0 && !h.closed) {
          if (h.promptActive) {
            await new Promise<void>((resolve) => h.turnWaiters.push(resolve));
            continue;
          }
          const x = h.inbox.shift()!;
          const client = this.client;
          if (!client) break;
          h.promptActive = true;
          h.startedAt = Date.now();
          h.costAtStart = h.costNow;
          this.touch();
          try {
            const prompt: AcpPromptBlock[] = acpInput(x.text, x.images);
            const r = await client.prompt(h.sessionId, prompt);
            // всё, что агент успел сказать последним сообщением, — блоком до итога; вызовы без итога — закрыть, если ход оборвался
            const stopReason = str(obj(r)?.['stopReason']);
            const cost = this.turnCost(h);
            const end = turnEndOf(stopReason, { ...(cost !== undefined ? { costUsd: cost } : {}), durationMs: Date.now() - h.startedAt });
            const cut = stopReason === 'cancelled' ? h.mapper.closeOpenTools() : end.type === 'turn.end' && end.error ? h.mapper.closeOpenTools(end.error.message) : [];
            if (!h.closed) { for (const ev of [...h.mapper.flush(), ...cut]) h.bus.push(ev); h.bus.push(end); }
          } catch (err) {
            // ход не начался или процесс умер в момент отправки: сессия не должна висеть в «работает» — итог с ошибкой
            if (!h.closed) {
              for (const ev of [...h.mapper.flush(), ...h.mapper.closeOpenTools('ход не завершился: процесс агента прервал его')]) h.bus.push(ev);
              const e = err instanceof RpcError ? err : undefined;
              const message = String((err as Error)?.message ?? err);
              h.bus.push({ type: 'turn.end', status: 'failed', error: { message, code: e?.code === 'dead' ? 'DEAD' : 'PROMPT' }, result: message });
            }
          } finally {
            h.promptActive = false;
            for (const w of h.turnWaiters.splice(0)) w();
          }
        }
      } finally {
        h.pumping = null;
      }
    })();
  }

  /** Стоимость хода: накопленная стоимость сессии минус та, что была на старте хода (схема ACP: cost за сессию). */
  private turnCost(h: Seat): number | undefined {
    if (h.costNow === undefined) return undefined;
    if (h.costAtStart === undefined || h.costNow < h.costAtStart) return h.costNow;
    const d = h.costNow - h.costAtStart;
    return d > 0 ? d : undefined;
  }

  /** Сессия отпущена: счётчик ссылок; последняя — таймер простоя до гашения процесса. */
  private drop(h: Seat): void {
    this.seats.delete(h.sessionId);
    this.handles.delete(h.session);
    for (const w of h.turnWaiters.splice(0)) w();
    if (this.seats.size === 0) this.touch(); // последняя отпущена — простой до гашения отсчитывается с этого момента
  }

  /** Активность (открытие сессии, ход): простой до гашения отсчитывается заново. */
  private touch(): void {
    this.clearIdle();
    if (this.idleMs <= 0) return;
    this.idleTimer = setTimeout(() => { void this.shutdown('простой без ходов'); }, this.idleMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
  }
}

export interface AcpRuntimesDeps {
  /** какие харнесы обслуживает (по умолчанию gemini); свои агенты acp:<id> — срез 6 */
  harnesses?: string[];
  bin?: AcpRuntimeOptions['bin'];
  /**
   * окружение процесса аккаунта (по профилю): у Gemini нет своей переменной папки (как CODEX_HOME) — данные и вход
   * в ~/.gemini, изоляция аккаунтов только через HOME (H2.7)
   */
  env?: (profile: string | undefined) => Record<string, string> | undefined;
  timeoutMs?: AcpRuntimeOptions['timeoutMs'];
  idleMs?: AcpRuntimeOptions['idleMs'];
  onStderr?: AcpRuntimeOptions['onStderr'];
  onExit?: AcpRuntimeOptions['onExit'];
}

/** Рантаймы ACP по аккаунтам (harness/runtimes: один процесс агента на профиль). */
export class AcpRuntimes implements HarnessRuntimes {
  private readonly byProfile = new Map<string, AcpRuntime>();
  private readonly harnesses: string[];

  constructor(private readonly deps: AcpRuntimesDeps) {
    this.harnesses = deps.harnesses ?? ['gemini'];
  }

  get(harness: string, profile: string | undefined): HarnessRuntime | undefined {
    if (!this.harnesses.includes(harness)) return undefined;
    const key = profile ?? '';
    let r = this.byProfile.get(key);
    if (!r) {
      const env = this.deps.env?.(profile);
      r = new AcpRuntime({
        ...(this.deps.bin !== undefined ? { bin: this.deps.bin } : { bin: resolveGeminiBin() }),
        ...(this.deps.timeoutMs !== undefined ? { timeoutMs: this.deps.timeoutMs } : {}),
        ...(this.deps.idleMs !== undefined ? { idleMs: this.deps.idleMs } : {}),
        ...(this.deps.onStderr !== undefined ? { onStderr: this.deps.onStderr } : {}),
        ...(this.deps.onExit !== undefined ? { onExit: this.deps.onExit } : {}),
        ...(env ? { env } : {}),
      });
      this.byProfile.set(key, r);
    }
    return r;
  }

  /** Рантайм профиля напрямую (демо, тесты: pid, число сессий). */
  forProfile(profile: string | undefined): AcpRuntime | undefined { return this.byProfile.get(profile ?? ''); }

  /** Число живых процессов агентов (окружение: отдельный лимит — один на аккаунт). */
  liveCount(): number {
    let n = 0;
    for (const r of this.byProfile.values()) if (r.alive) n++;
    return n;
  }

  /** Остановить все процессы (остановка supervisor'а). */
  async stop(): Promise<void> {
    const all = [...this.byProfile.values()];
    this.byProfile.clear();
    for (const r of all) await r.shutdown("остановка supervisor'а").catch(() => undefined);
  }
}
