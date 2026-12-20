// Рантайм Codex (стори H1.2): один процесс `codex app-server` на аккаунт — папка аккаунта и есть CODEX_HOME (config.toml,
// auth.json, нити). Нить — не процесс: вторая сессия того же аккаунта открывается в нём же. Счётчик ссылок: пока у
// процесса есть живые нити, он не гаснет; отпущена последняя — через idleMs процесс закрывается. Простой дольше idleMs
// с живыми нитями (ходов нет) — тоже гаснет, его сессии получают dead: сообщение поднимет их через thread/resume
// (приложение А.5). Смерть процесса — dead во всех его нитях. Уведомления роутятся по threadId: процесс один, нитей много.

import { CodexClient, resolveCodexBin } from './client.js';
import { HarnessBus } from '@perimeter/engine';
import type { PermissionAnswer } from '@perimeter/engine';
import { askAnswerOf, askCancelledOf, CODEX_ASK_METHODS, codexInput, mapCodexNotification, permissionAskOf, type NoteParams, type ThreadItem } from './mapping.js';
import type { HarnessInput, HarnessRuntime, HarnessRuntimes, HarnessSession } from '@perimeter/engine';
import type { RpcExit } from '../rpc.js';

/** Простой процесса app-server: без нитей или без ходов — гасим (как idle-reaping у Claude; память процесса — R1). */
export const CODEX_RUNTIME_IDLE_MS = 10 * 60_000;

export interface CodexRuntimeOptions {
  /** CODEX_HOME — папка аккаунта; должна существовать (создаёт сборка аккаунта) */
  codexHome: string;
  /** бинарь; по умолчанию resolveCodexBin() — PERIMETER_CODEX_BIN, пакет из зависимостей, codex из PATH */
  bin?: string[];
  /** добавка к окружению процесса (поверх окружения supervisor'а) */
  env?: Record<string, string>;
  /** таймаут запросов app-server, мс (в ядре — 30 с) */
  timeoutMs?: number;
  /** простой до гашения, мс (по умолчанию 10 минут); 0 — не гаснуть */
  idleMs?: number;
  /** строка stderr процесса (без \n); по умолчанию — журнал supervisor'а с префиксом [codex] */
  onStderr?: (line: string) => void;
  /** процесс умер сам (не закрыт нами) */
  onExit?: (info: RpcExit) => void;
}

/** Рантаймы Codex по аккаунтам: профиль → процесс. Аккаунт без папки — рантайма нет. */
export interface CodexRuntimesDeps {
  /** CODEX_HOME аккаунта; undefined — у аккаунта нет папки Codex (рантайм не заводится) */
  codexHome: (profile: string | undefined) => string | undefined;
  bin?: CodexRuntimeOptions['bin'];
  env?: CodexRuntimeOptions['env'];
  timeoutMs?: CodexRuntimeOptions['timeoutMs'];
  idleMs?: CodexRuntimeOptions['idleMs'];
  onStderr?: CodexRuntimeOptions['onStderr'];
  onExit?: CodexRuntimeOptions['onExit'];
}

interface Thread {
  threadId: string;
  session: HarnessSession;
  bus: HarnessBus;
  /** реплики, ждущие начала хода (среди хода — следующим ходом; подмешивание steer — H1.4) */
  inbox: HarnessInput[];
  /** turn/start отправлен, turn/completed ещё не пришёл */
  turnActive: boolean;
  turnId: string | null;
  turnWaiters: Array<() => void>;
  pumping: Promise<void> | null;
  closed: boolean;
  /** элементы нити по id (item/started, item/completed): правки для карточки fileChange — из элемента */
  items: Map<string, ThreadItem>;
}

/** Запрос сервера, ждущий ответа человека (карточка, Э3-6): settle — Codex получает результат, fail — ошибка -32603 (нить умерла, Codex сам закрыл запрос). */
interface Ask { h: Thread; method: string; decisions: string[]; settle: (r: unknown) => void; fail: (e: Error) => void }

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): NoteParams | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as NoteParams) : undefined);

function why(e: RpcExit): string {
  if (e.reason === 'spawn') return `не запустился: ${e.detail ?? 'ошибка запуска'}`;
  if (e.signal) return `сигнал ${e.signal}`;
  return `код ${e.code ?? '—'}`;
}

export class CodexRuntime implements HarnessRuntime {
  private client: CodexClient | null = null;
  private connecting: Promise<CodexClient> | null = null;
  private readonly threads = new Map<string, Thread>();
  /** запросы сервера → клиенту, ждущие ответа человека: requestId (id на проводе) → карточка */
  private readonly asks = new Map<string, Ask>();
  /** сессия → нить: release(session) должен знать, какую отпускают */
  private readonly handles = new WeakMap<HarnessSession, Thread>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** CODEX_HOME процесса — папка аккаунта. */
  readonly codexHome: string;
  private readonly idleMs: number;
  private readonly onStderr: (line: string) => void;

  constructor(private readonly opts: CodexRuntimeOptions) {
    this.codexHome = opts.codexHome;
    this.idleMs = opts.idleMs ?? CODEX_RUNTIME_IDLE_MS;
    this.onStderr = opts.onStderr ?? ((line) => console.log(`[codex] ${line}`));
  }

  /** pid процесса (тесты смерти); нет процесса — undefined. */
  get pid(): number | undefined { return this.client?.pid; }
  get alive(): boolean { return this.client !== null && !this.client.dead; }
  /** живые нити: открытые и ещё не отпущенные сессии (счётчик ссылок) */
  get threadCount(): number { return this.threads.size; }

  /** Открыть нить: новая (thread/start) или возобновление (nativeId → thread/resume). До рукопожатия процесс один на аккаунт. */
  async open(ctx: Parameters<HarnessRuntime['open']>[0]): Promise<HarnessSession> {
    const client = await this.connect();
    const model = ctx.spawn.model;
    const r = await client.request<{ thread?: unknown }>(
      ctx.nativeId !== undefined ? 'thread/resume' : 'thread/start',
      ctx.nativeId !== undefined
        ? { threadId: ctx.nativeId, ...(model !== undefined ? { model } : {}) }
        : { cwd: ctx.cwd, ...(model !== undefined ? { model } : {}) },
    );
    const threadId = str(obj(r?.thread)?.['id']);
    if (!threadId) throw new Error(`${ctx.nativeId !== undefined ? 'thread/resume' : 'thread/start'}: Codex не вернул id нити`);
    // одна нить — один handle в процессе: второй (resume живой нити) перезаписал бы первый, и его сессия потеряла бы события
    if (this.threads.has(threadId)) throw new Error(`нить ${threadId} уже открыта в этом процессе`);
    const threadModel = str(obj(r?.thread)?.['model']) ?? model ?? '';
    const h: Thread = { threadId, session: null as unknown as HarnessSession, bus: new HarnessBus(), inbox: [], turnActive: false, turnId: null, turnWaiters: [], pumping: null, closed: false, items: new Map() };
    h.session = this.sessionOf(h);
    this.threads.set(threadId, h);
    this.handles.set(h.session, h);
    // паспорт — сразу при открытии, до первого хода (у Claude init ленивый, приходит с первым ходом): id нити едет
    // в claudeSessionId, инструменты и MCP — пустые (заполнит H2.9)
    h.bus.push({ type: 'ready', nativeId: threadId, ...(threadModel ? { model: threadModel } : {}) });
    h.bus.push({ type: 'init', nativeId: threadId, model: threadModel, tools: [], mcpServers: [] });
    this.touch();
    return h.session;
  }

  /** Отпустить нить (движок остановлен): счётчик ссылок; последняя — процесс гаснет по простою. Чужой или уже отпущенная — ничего. */
  async release(session?: HarnessSession): Promise<void> {
    const h = session ? this.handles.get(session) : undefined;
    if (h) this.drop(h);
  }

  /** Закрыть процесс: его нитям — dead. Причина — в текст события (остановка supervisor'а, простой). */
  async shutdown(reason: string): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.client = null;
    this.connecting = null;
    this.clearIdle();
    for (const h of [...this.threads.values()]) {
      this.failAsks(h, 'процесс codex закрыт');
      h.bus.push({ type: 'dead', reason: `процесс codex закрыт: ${reason}` });
      h.bus.close();
    }
    this.threads.clear();
    await client.close().catch(() => undefined);
  }

  // ─── внутреннее ──────────────────────────────────────────────────────────

  /** Живой клиент, при необходимости — новый процесс и рукопожатие (одно на процесс: вторая нить ждёт того же). */
  private connect(): Promise<CodexClient> {
    if (this.client && !this.client.dead && this.connecting) return this.connecting;
    const client = new CodexClient({
      codexHome: this.opts.codexHome,
      ...(this.opts.bin !== undefined ? { bin: this.opts.bin } : {}),
      ...(this.opts.env !== undefined ? { env: this.opts.env } : {}),
      ...(this.opts.timeoutMs !== undefined ? { timeoutMs: this.opts.timeoutMs } : {}),
      onNotification: (method, params) => this.dispatch(method, params),
      onStderr: (line) => this.onStderr(line),
      onExit: (info) => this.onDead(client, info),
    });
    // запросы сервера → клиенту — карточками (Э3-6): команда, правка, вопрос; Codex сам закрыл запрос — карточку гасим
    for (const m of CODEX_ASK_METHODS) client.onRequest(m, (params, req) => this.onAsk(m, params, String(req.id)));
    client.onNotification('serverRequest/resolved', (p) => this.onResolved(String(p['requestId'])));
    this.client = client;
    this.connecting = client.connect().then(() => client, (err: unknown) => {
      if (this.client === client) { this.client = null; this.connecting = null; }
      throw err;
    });
    return this.connecting;
  }

  /** Процесс умер сам: все его нити получают dead (менеджер переведёт сессии в dead), ссылки сняты. */
  private onDead(client: CodexClient, info: RpcExit): void {
    if (this.client !== client) return; // закрыт нами или уже заменён
    this.client = null;
    this.connecting = null;
    this.clearIdle();
    const reason = `процесс codex app-server умер (${why(info)})`;
    for (const h of [...this.threads.values()]) {
      this.failAsks(h, 'процесс codex умер');
      h.bus.push({ type: 'dead', reason });
      h.bus.close();
    }
    this.threads.clear();
    try { this.opts.onExit?.(info); } catch { /* слушатель упал — не наше дело */ }
  }

  private dispatch(method: string, params: unknown): void {
    const p = obj(params) ?? {};
    const h = this.threadOf(p);
    if (!h) return; // нить чужая (другой клиент этого CODEX_HOME) или без threadId — не наше
    // элементы нити помним по id: правки для карточки fileChange приходят item/started раньше запроса
    const item = this.itemOfItem(p['item']);
    if (item && typeof item['id'] === 'string') {
      if (method === 'item/completed') h.items.delete(item['id']); else if (method === 'item/started') h.items.set(item['id'], item);
    }
    const turnId = str(p['turnId']) ?? str(obj(p['turn'])?.['id']);
    if (turnId) h.turnId = turnId;
    if (method === 'turn/completed') {
      h.turnActive = false;
      for (const w of h.turnWaiters.splice(0)) w();
    }
    try {
      for (const ev of mapCodexNotification(method, p)) h.bus.push(ev);
    } catch (err) {
      h.bus.push({ type: 'error', code: 'MAP_FAILED', message: `уведомление Codex не разобрано: ${String(err).slice(0, 300)}` });
    }
    if (turnId !== undefined || method === 'turn/started') this.touch(); // идёт ход — простоя нет
  }

  private threadOf(p: NoteParams): Thread | undefined {
    const byThread = str(p['threadId']);
    if (byThread !== undefined) return this.threads.get(byThread);
    const byTurn = str(p['turnId']);
    return byTurn === undefined ? undefined : [...this.threads.values()].find((h) => h.turnId === byTurn);
  }

  /** Запрос сервера (карточка): обещание живёт, пока человек не ответил (respondPermission) или карточку не погасили. */
  private onAsk(method: string, params: unknown, requestId: string): Promise<unknown> {
    const p = obj(params) ?? {};
    const h = this.threadOf(p);
    if (!h || h.closed) return Promise.reject(new Error(`нить ${String(p['threadId'] ?? '—')} не открыта в этом процессе`));
    if (this.asks.has(requestId)) return Promise.reject(new Error(`запрос ${requestId} уже висит`));
    const { request, decisions } = permissionAskOf(method, p, h.items);
    return new Promise<unknown>((resolve, reject) => {
      const ask: Ask = { h, method, decisions, settle: resolve, fail: reject };
      this.asks.set(requestId, ask);
      h.bus.push({
        type: 'permission.ask', requestId, request,
        // карточка погашена без ответа человека (таймаут UI, остановка движка): Codex получает отказ
        cancel: () => { if (this.asks.delete(requestId)) resolve(askCancelledOf(method, decisions)); },
      });
    });
  }

  /** Codex сам закрыл запрос (serverRequest/resolved): карточку гасим, обещание запроса — ошибкой (как у поддельного). */
  private onResolved(requestId: string): void {
    const a = this.asks.get(requestId);
    if (!a) return;
    this.asks.delete(requestId);
    a.fail(new Error('запрос закрыт сервером'));
    if (!a.h.closed) a.h.bus.push({ type: 'permission.expire', requestId, reason: 'Codex закрыл запрос' });
  }

  /** Нить уходит (смерть процесса, закрытие): ждущие ответы запросы — ошибкой, иначе Codex ждал бы вечно. */
  private failAsks(h: Thread, why: string): void {
    for (const [id, a] of [...this.asks]) if (a.h === h) { this.asks.delete(id); a.fail(new Error(why)); }
  }

  private itemOfItem(v: unknown): ThreadItem | undefined {
    const o = obj(v);
    return o && typeof o['type'] === 'string' ? (o as ThreadItem) : undefined;
  }

  private sessionOf(h: Thread): HarnessSession {
    const self = this;
    return {
      events: { [Symbol.asyncIterator]() { return h.bus.iterator(); } },
      // синхронно, как движок ждёт: реплика в ящик и ход уходит сразу (или следующим ходом, если идёт этот)
      send: (x: HarnessInput) => {
        if (h.closed) throw new Error('нить закрыта');
        h.inbox.push(x);
        void self.pump(h);
      },
      interrupt: async () => {
        const client = self.client;
        if (!client || !h.turnActive) return;
        try { await client.request('turn/interrupt', { threadId: h.threadId, ...(h.turnId ? { turnId: h.turnId } : {}) }); } catch { /* хода уже нет или процесс умер */ }
      },
      // ответ на карточку (Э3-6): вариант харнеса или форма Claude → решение Codex; чужой/закрытый запрос — false
      respondPermission: (requestId: string, answer: PermissionAnswer): boolean => {
        const a = self.asks.get(requestId);
        if (!a || a.h !== h) return false;
        self.asks.delete(requestId);
        a.settle(askAnswerOf(a.method, answer, a.decisions));
        return true;
      },
      // отписка: последний подписчик — нить выгружается самим Codex по своему простою
      close: async () => {
        if (h.closed) return;
        h.closed = true;
        h.inbox = [];
        self.failAsks(h, 'нить закрыта');
        const client = self.client;
        if (client && !client.dead) await client.request('thread/unsubscribe', { threadId: h.threadId }, 5000).catch(() => undefined);
        self.drop(h);
        h.bus.close();
      },
    };
  }

  /** Реплики → ходи: по одному turn/start, пока идёт предыдущий — реплика ждёт в ящике. */
  private pump(h: Thread): Promise<void> {
    return h.pumping ??= (async () => {
      try {
        while (h.inbox.length > 0 && !h.closed) {
          if (h.turnActive) {
            await new Promise<void>((resolve) => h.turnWaiters.push(resolve));
            continue;
          }
          const x = h.inbox.shift()!;
          const client = this.client;
          if (!client) break;
          h.turnActive = true;
          try {
            const r = await client.request<{ turn?: unknown }>('turn/start', { threadId: h.threadId, input: codexInput(x.text, x.images) });
            const turnId = str(obj(r?.turn)?.['id']);
            if (turnId) h.turnId = turnId;
            this.touch();
          } catch (err) {
            h.turnActive = false;
            // ход не начался (или процесс умер в момент отправки): сессия не должна висеть в «работает» — итог с ошибкой
            const message = String((err as Error)?.message ?? err);
            if (!h.closed) h.bus.push({ type: 'turn.end', status: 'failed', error: { message, code: (err as { code?: unknown })?.code === 'dead' ? 'DEAD' : 'TURN_START' }, result: message });
          }
        }
      } finally {
        h.pumping = null;
      }
    })();
  }

  /** Нить отпущена: счётчик ссылок; последняя — таймер простоя до гашения процесса. */
  private drop(h: Thread): void {
    this.threads.delete(h.threadId);
    this.handles.delete(h.session);
    for (const w of h.turnWaiters.splice(0)) w();
    if (this.threads.size === 0) this.touch(); // последняя отпущена — простой до гашения отсчитывается с этого момента
  }

  /** Активность (открытие нити, ход): простой до гашения отсчитывается заново. */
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

/** Рантаймы Codex по аккаунтам (harness/runtimes: один CodexRuntime на профиль). */
export class CodexRuntimes implements HarnessRuntimes {
  private readonly byProfile = new Map<string, CodexRuntime>();

  constructor(private readonly deps: CodexRuntimesDeps) {}

  get(harness: string, profile: string | undefined): HarnessRuntime | undefined {
    if (harness !== 'codex') return undefined;
    const home = this.deps.codexHome(profile);
    if (home === undefined) return undefined;
    const key = profile ?? '';
    let r = this.byProfile.get(key);
    if (!r || r.codexHome !== home) {
      r = new CodexRuntime({
        codexHome: home,
        ...(this.deps.bin !== undefined ? { bin: this.deps.bin } : { bin: resolveCodexBin() }),
        ...(this.deps.env !== undefined ? { env: this.deps.env } : {}),
        ...(this.deps.timeoutMs !== undefined ? { timeoutMs: this.deps.timeoutMs } : {}),
        ...(this.deps.idleMs !== undefined ? { idleMs: this.deps.idleMs } : {}),
        ...(this.deps.onStderr !== undefined ? { onStderr: this.deps.onStderr } : {}),
        ...(this.deps.onExit !== undefined ? { onExit: this.deps.onExit } : {}),
      });
      this.byProfile.set(key, r);
    }
    return r;
  }

  /** Рантайм профиля напрямую (демо, тесты: pid, число нитей). */
  forProfile(profile: string | undefined): CodexRuntime | undefined { return this.byProfile.get(profile ?? ''); }

  /** Число живых процессов app-server (окружение: отдельный лимит — один на аккаунт). */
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
