// Клиент `codex app-server` — JSON-RPC по stdio на ядре harness/rpc.ts. Здесь только то, что знает про Codex: запуск
// процесса, CODEX_HOME, рукопожатие initialize → initialized и его шлюз (до рукопожатия любой запрос — ошибка).
// Имена методов и полей — research/codex-recon.md; нити, ходы и маппинг — runtime.ts и mapping.ts (следующие стори).

import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { splitCmd } from '../../accounts.js';
import { SUPERVISOR_VERSION } from '../../version.js';
import { JsonRpcStdio, RpcError, type RpcExit, type RpcHandler } from '../rpc.js';

/** Аргументы запуска: `codex app-server` — stdio, JSONL. */
export const CODEX_APP_SERVER_ARGS = ['app-server'];
/** Имя клиента в initialize: OpenAI ведёт список клиентов для compliance-логов — своё имя. */
export const CODEX_CLIENT_NAME = 'perimeter';

/** Бинарь в платформенном пакете лежит в vendor/<тройка>/codex — тройку не угадываем, ищем по имени. */
function findCodexBinary(vendorDir: string, exe: string): string | null {
  if (!existsSync(vendorDir)) return null;
  try {
    for (const e of readdirSync(vendorDir, { recursive: true, withFileTypes: true })) {
      if (e.isFile() && e.name === exe) return join(e.parentPath, e.name);
    }
  } catch { /* не читается — как нет */ }
  return null;
}

/**
 * Бинарь Codex: PERIMETER_CODEX_BIN (можно «node путь/к/скрипту» — для тестов и стенда, как PERIMETER_CLAUDE_BIN),
 * иначе платформенный пакет @openai/codex-<os>-<arch> из зависимостей, иначе `codex` из PATH.
 */
export function resolveCodexBin(env: NodeJS.ProcessEnv = process.env): string[] {
  const own = env['PERIMETER_CODEX_BIN'];
  if (own && own.trim()) return splitCmd(own.trim());
  const req = createRequire(import.meta.url);
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex';
  try {
    const found = findCodexBinary(join(dirname(req.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`)), 'vendor'), exe);
    if (found) return [found];
  } catch { /* пакета нет — дальше */ }
  return ['codex'];
}

/** `codex --version` → первая строка («codex-cli 0.174.0»); не запустился, упал или не ответил — null. */
export function codexVersion(bin: string[] = resolveCodexBin(), timeoutMs = 10_000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin[0]!, [...bin.slice(1), '--version'], { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      const line = (String(stdout ?? '').trim() || String(stderr ?? '').trim()).split(/\r?\n/)[0]?.trim();
      resolve(err || !line ? null : line);
    });
  });
}

/** «codex-cli 0.174.0» → «0.174.0»; нет — null. */
export function codexVersionNumber(s: string): string | null {
  return /(\d+\.\d+(?:\.\d+)?)/.exec(s)?.[1] ?? null;
}

export interface CodexClientOptions {
  /** бинарь; по умолчанию resolveCodexBin() */
  bin?: string[];
  /** CODEX_HOME — папка аккаунта (config.toml, auth.json, нити); должна существовать */
  codexHome: string;
  cwd?: string;
  /** добавка к окружению процесса (поверх окружения supervisor'а) */
  env?: Record<string, string>;
  /** таймаут запроса по умолчанию, мс (в ядре — 30 с) */
  timeoutMs?: number;
  /** все уведомления сервера (уведомление — сообщение без id); подписка по методу — onNotification */
  onNotification?: (method: string, params: unknown) => void;
  onStderr?: (line: string) => void;
  onExit?: (info: RpcExit) => void;
}

type NoteHandler = (params: Record<string, unknown>) => void;

export class CodexClient {
  readonly rpc: JsonRpcStdio;
  private initialized = false;
  private handshake: Promise<unknown> | null = null;
  private readonly notes = new Map<string, Set<NoteHandler>>();

  constructor(private readonly opts: CodexClientOptions) {
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env, CODEX_HOME: opts.codexHome };
    this.rpc = new JsonRpcStdio({
      command: [...(opts.bin ?? resolveCodexBin()), ...CODEX_APP_SERVER_ARGS],
      // Codex заголовок jsonrpc на проводе опускает — не пишем
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      env,
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      onNotification: (method, params) => this.dispatch(method, params),
      ...(opts.onStderr ? { onStderr: opts.onStderr } : {}),
      ...(opts.onExit ? { onExit: opts.onExit } : {}),
    });
  }

  get pid(): number | undefined { return this.rpc.pid; }
  /** процесс умер (сам, убит, не запустился) */
  get dead(): boolean { return !this.rpc.alive; }
  /** рукопожатие прошло (после initialize; ответ мог прийти, а процесс — уже умереть: тогда запросы дают dead) */
  get ready(): boolean { return this.initialized; }

  /** Рукопожатие: initialize → ответ → уведомление initialized. Повторный вызов — то же обещание: один процесс, одно рукопожатие. */
  connect(): Promise<unknown> {
    this.handshake ??= this.doConnect();
    return this.handshake;
  }

  private async doConnect(): Promise<unknown> {
    const result = await this.rpc.request('initialize', {
      clientInfo: { name: CODEX_CLIENT_NAME, version: SUPERVISOR_VERSION },
      capabilities: { experimentalApi: true }, // иначе экспериментальные методы и поля закрыты
    });
    this.rpc.notify('initialized');
    this.initialized = true;
    return result; // форма ответа — на настоящем бинарнике (R1)
  }

  /** Запрос к серверу; до рукопожатия — not_ready. */
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.initialized) return Promise.reject(new RpcError('not_ready', `${method}: Codex не инициализирован — сначала connect()`));
    return this.rpc.request<T>(method, params, timeoutMs);
  }

  /** Уведомление серверу; до рукопожатия — not_ready. */
  notify(method: string, params?: unknown): void {
    if (!this.initialized) throw new RpcError('not_ready', `${method}: Codex не инициализирован — сначала connect()`);
    this.rpc.notify(method, params);
  }

  /** Запрос сервера → клиенту (requestApproval, requestUserInput): обработчик по методу; возвращает отписку. */
  onRequest(method: string, handler: RpcHandler): () => void { return this.rpc.onRequest(method, handler); }

  /** Подписка на уведомления по методу; возвращает отписку. */
  onNotification(method: string, handler: NoteHandler): () => void {
    const set = this.notes.get(method) ?? new Set<NoteHandler>();
    set.add(handler);
    this.notes.set(method, set);
    return () => { set.delete(handler); if (set.size === 0) this.notes.delete(method); };
  }

  /** Последние строки stderr процесса (диагностика запуска). */
  stderrTail(n = 20): string[] { return this.rpc.stderrTail(n); }

  /** Закрыть процесс (SIGTERM, через 3 с — SIGKILL); ждёт close. */
  close(): Promise<void> { return this.rpc.close(); }

  private dispatch(method: string, params: unknown): void {
    try { this.opts.onNotification?.(method, params); } catch { /* слушатель упал — не наше дело */ }
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
    for (const h of this.notes.get(method) ?? []) { try { h(p); } catch { /* слушатель упал */ } }
  }
}
