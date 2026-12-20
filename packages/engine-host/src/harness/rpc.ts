// Общее ядро JSON-RPC по stdio для харнесов «процесс-сервер» (Codex app-server, ACP-агенты): процесс, JSONL (строка —
// сообщение), корреляция id, уведомления, запросы сервера → клиенту (реестр обработчиков по методу), таймауты, смерть
// процесса — все ожидающие отвергаются (dead). Про харнес ядро не знает: рукопожатие и методы — в клиентах
// (harness/codex/client.ts, harness/acp/client.ts). Заголовок jsonrpc необязателен: Codex его опускает, ACP — нет.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';

export type RpcId = string | number;

/** timeout — нет ответа за время; dead — процесс умер или не запустился; rpc — сервер ответил ошибкой;
 *  not_ready — клиент зовёт до рукопожатия (бросают клиенты, не ядро). */
export type RpcErrorCode = 'timeout' | 'dead' | 'rpc' | 'not_ready';

export class RpcError extends Error {
  constructor(readonly code: RpcErrorCode, message: string, readonly rpcCode?: number, readonly data?: unknown) {
    super(message);
    this.name = 'RpcError';
  }
}

/** Сообщение на проводе. */
export interface RpcMessage {
  jsonrpc?: '2.0';
  id?: RpcId | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** Обработчик запроса сервера → клиенту: результат уйдёт обратно как result; исключение — ошибка -32603. */
export type RpcHandler = (params: unknown, req: { id: RpcId; method: string }) => unknown | Promise<unknown>;

export interface RpcExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** сам вышел | не запустился (spawn) | закрыт нами через close() */
  reason: 'exit' | 'spawn' | 'closed';
  /** текст ошибки запуска — в сообщение dead */
  detail?: string;
}

export interface RpcOptions {
  /** команда процесса: бинарь и аргументы (`codex app-server`) */
  command: string[];
  cwd?: string;
  /** окружение процесса; undefined — как у supervisor'а */
  env?: NodeJS.ProcessEnv;
  /** таймаут запроса по умолчанию, мс (по умолчанию 30 с; ≤ 0 — без таймаута) */
  timeoutMs?: number;
  /** писать "jsonrpc":"2.0" в исходящие (ACP требует; Codex — нет) */
  jsonrpcHeader?: boolean;
  /** уведомление от сервера (сообщение без id) */
  onNotification?: (method: string, params: unknown) => void;
  /** строка stderr процесса (без \n) */
  onStderr?: (line: string) => void;
  /** процесс умер (после того как stdio закрылись) */
  onExit?: (info: RpcExit) => void;
}

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: RpcError) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

function why(e: RpcExit): string {
  if (e.reason === 'spawn') return `не запустился: ${e.detail ?? 'ошибка запуска'}`;
  if (e.reason === 'closed') return 'закрыт клиентом';
  if (e.signal) return `сигнал ${e.signal}`;
  return `код ${e.code ?? '—'}`;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** хвост stderr, который держим в памяти (для текста ошибки запуска) */
const STDERR_KEEP = 200;

export class JsonRpcStdio {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly header: { jsonrpc?: '2.0' };
  private readonly pending = new Map<RpcId, Pending>();
  private readonly handlers = new Map<string, RpcHandler>();
  private readonly stderrLines: string[] = [];
  private nextId = 0;
  private spawnError: string | undefined;
  private closing = false;
  private exitInfo: RpcExit | null = null;
  private resolveExited: (e: RpcExit) => void = () => undefined;

  /** процесс умер (код, сигнал, причина) — одно обещание на процесс */
  readonly exited: Promise<RpcExit>;

  constructor(readonly opts: RpcOptions) {
    const [file, ...args] = opts.command;
    if (!file) throw new Error('JsonRpcStdio: команда не задана');
    this.header = opts.jsonrpcHeader ? { jsonrpc: '2.0' } : {};
    this.exited = new Promise<RpcExit>((r) => { this.resolveExited = r; });
    this.child = spawn(file, args, {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
    });
    // readline сам клеит UTF-8 через границы кусков; \r\n — один конец строки
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on('line', (l) => this.onLine(l));
    createInterface({ input: this.child.stderr, crlfDelay: Infinity }).on('line', (l) => this.onStderr(l));
    // ошибки потоков без слушателя роняют supervisor: stdin EPIPE — процесс умер, дальше закроется сам
    this.child.stdin.on('error', () => undefined);
    this.child.stdout.on('error', () => undefined);
    this.child.stderr.on('error', () => undefined);
    this.child.on('error', (e) => {
      this.spawnError = String((e as Error).message ?? e);
      // после ошибки запуска close обычно приходит следом; если нет — не висеть
      setTimeout(() => this.onDead({ code: null, signal: null, reason: 'spawn', detail: this.spawnError }), 500).unref?.();
    });
    // close, не exit: stdio дочитаны — ответы, успевшие в трубу, не теряются
    this.child.on('close', (code, signal) => this.onDead({ code, signal, reason: this.closing ? 'closed' : 'exit', detail: this.spawnError }));
  }

  get pid(): number | undefined { return this.child.pid; }
  get alive(): boolean { return this.exitInfo === null; }
  get exit(): RpcExit | null { return this.exitInfo; }

  /** Последние строки stderr процесса (диагностика запуска) — не больше n. */
  stderrTail(n = 20): string[] { return this.stderrLines.slice(-n); }

  /** Запрос к серверу; ответ коррелируется по id. Мёртвый процесс — сразу dead. */
  request<T = unknown>(method: string, params?: unknown, timeoutMs: number = this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS): Promise<T> {
    if (this.exitInfo) return Promise.reject(new RpcError('dead', `${method}: процесс мёртв (${why(this.exitInfo)})`));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError('timeout', `${method}: нет ответа за ${Math.round(timeoutMs / 1000)} с`));
      }, timeoutMs) : null;
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      if (!this.write({ ...this.header, id, method, ...(params !== undefined ? { params } : {}) })) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(new RpcError('dead', `${method}: процесс мёртв (${why(this.exitInfo ?? { code: null, signal: null, reason: 'exit' })})`));
      }
    });
  }

  /** Уведомление серверу (без id, ответа нет). Мёртвому процессу — пропускаем. */
  notify(method: string, params?: unknown): void {
    this.write({ ...this.header, method, ...(params !== undefined ? { params } : {}) });
  }

  /** Обработчик запроса сервера → клиенту (Codex: requestApproval, requestUserInput). Возвращает отписку. */
  onRequest(method: string, handler: RpcHandler): () => void {
    this.handlers.set(method, handler);
    return () => { if (this.handlers.get(method) === handler) this.handlers.delete(method); };
  }

  /** Сигнал процессу (тесты смерти, добивание). */
  kill(signal: NodeJS.Signals = 'SIGTERM'): void {
    if (!this.exitInfo) { try { this.child.kill(signal); } catch { /* уже вышел */ } }
  }

  /** Закрыть: SIGTERM, не вышел за 3 с — SIGKILL; ждёт close. */
  async close(): Promise<void> {
    if (this.exitInfo) return;
    this.closing = true;
    this.kill('SIGTERM');
    const killer = setTimeout(() => this.kill('SIGKILL'), 3000);
    await this.exited;
    clearTimeout(killer);
  }

  private write(msg: RpcMessage): boolean {
    if (this.exitInfo) return false;
    try { this.child.stdin.write(`${JSON.stringify(msg)}\n`); return true; } catch { return false; }
  }

  private onLine(line: string): void {
    const s = line.trim();
    if (!s) return;
    let msg: RpcMessage;
    try { msg = JSON.parse(s) as RpcMessage; } catch { return; } // чужая строка (не JSON) — пропускаем
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (typeof msg.method === 'string') {
      if (msg.id !== undefined && msg.id !== null) this.onServerRequest(msg.id, msg.method, msg.params);
      else {
        try { this.opts.onNotification?.(msg.method, msg.params); } catch { /* слушатель упал — не наше дело */ }
      }
      return;
    }
    if (msg.id !== undefined && msg.id !== null) this.onResponse(msg.id, msg.result, msg.error);
    // ни метода, ни id — не наше, пропускаем
  }

  private onResponse(id: RpcId, result: unknown, error: RpcMessage['error']): void {
    const p = this.pending.get(id);
    if (!p) return; // ответ на отменённый таймаутом запрос или чужой id
    this.pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    if (error && typeof error === 'object') p.reject(new RpcError('rpc', `${p.method}: ${error.message} (${error.code})`, error.code, error.data));
    else p.resolve(result);
  }

  private onServerRequest(id: RpcId, method: string, params: unknown): void {
    const reply = (body: RpcMessage) => { this.write({ ...this.header, id, ...body }); };
    const handler = this.handlers.get(method);
    if (!handler) { reply({ error: { code: -32601, message: `Method not found: ${method}` } }); return; }
    Promise.resolve().then(() => handler(params, { id, method })).then(
      (result) => reply({ result: result === undefined ? null : result }),
      (err) => reply({ error: { code: -32603, message: String((err as Error)?.message ?? err) } }),
    );
  }

  private onStderr(line: string): void {
    const s = line.replace(/\r$/, '');
    this.stderrLines.push(s);
    if (this.stderrLines.length > STDERR_KEEP) this.stderrLines.splice(0, this.stderrLines.length - STDERR_KEEP);
    try { this.opts.onStderr?.(s); } catch { /* слушатель упал — не наше дело */ }
  }

  private onDead(info: RpcExit): void {
    if (this.exitInfo) return;
    // после ошибки запуска close приходит с кодом -errno: причина — «не запустился», а не «код -2»
    if (info.reason === 'exit' && this.spawnError) info = { ...info, reason: 'spawn' };
    this.exitInfo = info;
    const dead = (method: string) => new RpcError('dead', `${method}: процесс мёртв (${why(info)})`);
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(dead(p.method));
      this.pending.delete(id);
    }
    this.resolveExited(info);
    try { this.opts.onExit?.(info); } catch { /* слушатель упал — не наше дело */ }
  }
}
