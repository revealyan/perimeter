// Клиент ACP (Agent Client Protocol) — JSON-RPC 2.0 по stdio на ядре harness/rpc.ts: одна дверь для Gemini
// (`gemini --acp`, H2.2) и своих агентов (срез 6). Здесь только протокол: рукопожатие initialize, сессия и ход
// (session/new, session/load, session/prompt, session/cancel), auth_required, запросы агента → клиенту и их отмена.
// Жизненный цикл сессии в менеджере и маппинг уведомлений — runtime.ts и mapping.ts (следующие стори). Имена методов
// и полей — research/acp-recon.md; без зависимости от @agentclientprotocol/sdk: zod-схемы — только на читаемые поля,
// незнакомые ключи проходят как есть (агентов много, схема у каждого своя).

import { z } from 'zod';
import { SUPERVISOR_VERSION } from '../../version.js';
import { JsonRpcStdio, RpcError, type RpcExit, type RpcHandler, type RpcId } from '../rpc.js';

/** Объект «читаю названное, остальное пропускаю»: незнакомые ключи не отбрасываются и не роняют разбор. */
const loose = <T extends z.ZodRawShape>(shape: T) => z.object(shape).passthrough();

/** PROTOCOL_VERSION схемы ACP. */
export const ACP_PROTOCOL_VERSION = 1;
/** Аргументы агента после бинаря: `gemini --acp`; свой агент приносит свои (H6.1). */
export const ACP_AGENT_ARGS = ['--acp'];
export const ACP_CLIENT_NAME = 'perimeter';
/** Код ошибки ACP: агенту нужен вход (authenticate) — им отвечает session/new и session/load. */
export const ACP_AUTH_REQUIRED = -32000;
/** Уведомление об отмене запроса — шлёт любая сторона; нам его присылают, когда агент отзывает свой запрос к клиенту. */
export const ACP_CANCEL_METHOD = '$/cancel_request';
/**
 * Объявляем только то, что поддерживаем, — а это ничего: ни fs, ни terminal, ни elicitation (файлы агент читает сам,
 * терминал у него свой, вопросы — карточками разрешений, H2.4). Пустой объект, а не {fs: {readTextFile: false}}: агент,
 * который проверит «if (clientCapabilities.fs)», по объекту с false решил бы, что fs есть.
 */
export const ACP_CLIENT_CAPABILITIES: Record<string, never> = {};
/**
 * Запросы агента → клиенту, на которые у нас нет обработчика: Perimeter их не объявлял, пришлёт — получит от ядра
 * -32601 Method not found, это и есть «не поддерживаю» по JSON-RPC (бросающий обработчик дал бы -32603, internal).
 * session/request_permission сюда не входит — его обработчик ставит H2.4 через onRequest.
 */
export const ACP_UNSUPPORTED_CLIENT_METHODS = [
  'fs/read_text_file', 'fs/write_text_file',
  'terminal/create', 'terminal/kill', 'terminal/output', 'terminal/wait_for_exit', 'terminal/release',
  'elicitation/create',
] as const;

// ─── схемы ответов (только читаемые поля) ───────────────────────────────────

/** initialize → {protocolVersion, agentInfo {name, version}, authMethods, agentCapabilities}. */
export const acpInitializeResultSchema = loose({
  protocolVersion: z.number(),
  agentInfo: loose({ name: z.string(), version: z.string().optional() }).optional(),
  authMethods: z.array(loose({ id: z.string(), name: z.string().optional(), description: z.string().optional() })).optional(),
  agentCapabilities: loose({
    loadSession: z.boolean().optional(),
    promptCapabilities: loose({ image: z.boolean().optional(), audio: z.boolean().optional(), embeddedContext: z.boolean().optional() }).optional(),
    mcpCapabilities: loose({ http: z.boolean().optional(), sse: z.boolean().optional() }).optional(),
    sessionCapabilities: loose({
      list: z.boolean().optional(), resume: z.boolean().optional(), close: z.boolean().optional(), delete: z.boolean().optional(),
      systemPrompt: z.boolean().optional(), additionalDirectories: z.boolean().optional(),
    }).optional(),
  }).optional(),
});
export type AcpInitializeResult = z.infer<typeof acpInitializeResultSchema>;

/** session/new → {sessionId, configOptions?, modes?, models?}: режимы и модели читают следующие стори, здесь — как есть. */
export const acpNewSessionResultSchema = loose({ sessionId: z.string() });
export type AcpNewSessionResult = z.infer<typeof acpNewSessionResultSchema>;

/** stopReason схемы: end_turn | max_tokens | max_turn_requests | refusal | cancelled; читаем строкой — у чужого агента может быть новая причина. */
export const acpPromptResultSchema = loose({ stopReason: z.string() });
export type AcpPromptResult = z.infer<typeof acpPromptResultSchema>;

/** Блок промпта: текст ({type: 'text', text}), картинка ({type: 'image', …}) — форму картинки покажет бинарник (R2). */
export type AcpPromptBlock = Record<string, unknown>;

export interface AcpNewSessionParams {
  cwd: string;
  mcpServers?: unknown[];
  additionalDirectories?: string[];
  systemPrompt?: string;
}
export interface AcpLoadSessionParams {
  sessionId: string;
  cwd: string;
  mcpServers?: unknown[];
}

function parse<T>(method: string, schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  throw new RpcError('rpc', `${method}: ответ агента не разобран (${issue?.path.join('.') ?? '?'}: ${issue?.message ?? '?'})`);
}

/** Агент ответил auth_required: нужен authenticate(methodId, _meta), способы — в connect().authMethods. */
export function isAuthRequired(e: unknown): e is RpcError {
  return e instanceof RpcError && e.rpcCode === ACP_AUTH_REQUIRED;
}

// ─── клиент ──────────────────────────────────────────────────────────────────

export interface AcpClientOptions {
  /** бинарь агента; по умолчанию gemini (PERIMETER_GEMINI_BIN — в рантайме, H2.2) */
  bin?: string[];
  /** аргументы после бинаря; по умолчанию ['--acp'] */
  args?: string[];
  cwd?: string;
  /** добавка к окружению процесса (поверх окружения supervisor'а) */
  env?: Record<string, string>;
  /** таймаут запроса по умолчанию, мс (в ядре — 30 с); ход (prompt) — всегда без таймаута */
  timeoutMs?: number;
  /** все уведомления агента (сообщение без id); подписка по методу — onNotification */
  onNotification?: (method: string, params: unknown) => void;
  onStderr?: (line: string) => void;
  onExit?: (info: RpcExit) => void;
}

type NoteHandler = (params: Record<string, unknown>) => void;

/** Контекст запроса агента → клиенту: signal гаснет, когда агент отменил запрос ($/cancel_request) — карточку пора закрыть. */
export interface AcpRequestContext {
  id: RpcId;
  method: string;
  signal: AbortSignal;
}
export type AcpRequestHandler = (params: unknown, ctx: AcpRequestContext) => unknown | Promise<unknown>;

/** Сколько «отменённых впрок» id помним: отмена, пришедшая одним куском с запросом, достигает клиента раньше вызова обработчика. */
const CANCELLED_KEEP = 100;

export class AcpClient {
  readonly rpc: JsonRpcStdio;
  private initialized = false;
  private handshake: Promise<AcpInitializeResult> | null = null;
  private readonly notes = new Map<string, Set<NoteHandler>>();
  private readonly incoming = new Map<RpcId, AbortController>();
  private readonly cancelled = new Set<RpcId>();

  constructor(private readonly opts: AcpClientOptions) {
    this.rpc = new JsonRpcStdio({
      command: [...(opts.bin ?? ['gemini']), ...(opts.args ?? ACP_AGENT_ARGS)],
      jsonrpcHeader: true, // ACP — строгий JSON-RPC 2.0, в отличие от Codex
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.env !== undefined ? { env: { ...process.env, ...opts.env } } : {}),
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      onNotification: (method, params) => this.dispatch(method, params),
      ...(opts.onStderr ? { onStderr: opts.onStderr } : {}),
      ...(opts.onExit ? { onExit: opts.onExit } : {}),
    });
  }

  get pid(): number | undefined { return this.rpc.pid; }
  /** процесс умер (сам, убит, не запустился) */
  get dead(): boolean { return !this.rpc.alive; }
  /** рукопожатие прошло (процесс мог уже умереть — тогда запросы дают dead) */
  get ready(): boolean { return this.initialized; }

  /** Рукопожатие: initialize {protocolVersion, clientInfo, clientCapabilities} → ответ агента. Один процесс — одно рукопожатие. */
  connect(): Promise<AcpInitializeResult> {
    this.handshake ??= this.doConnect();
    return this.handshake;
  }

  private async doConnect(): Promise<AcpInitializeResult> {
    const raw = await this.rpc.request('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientInfo: { name: ACP_CLIENT_NAME, version: SUPERVISOR_VERSION },
      clientCapabilities: ACP_CLIENT_CAPABILITIES,
    });
    const result = parse('initialize', acpInitializeResultSchema, raw);
    this.initialized = true;
    return result;
  }

  /** Запрос агенту; до рукопожатия — not_ready. */
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.initialized) return Promise.reject(new RpcError('not_ready', `${method}: агент не инициализирован — сначала connect()`));
    return this.rpc.request<T>(method, params, timeoutMs);
  }

  /** Уведомление агенту; до рукопожатия — not_ready. */
  notify(method: string, params?: unknown): void {
    if (!this.initialized) throw new RpcError('not_ready', `${method}: агент не инициализирован — сначала connect()`);
    this.rpc.notify(method, params);
  }

  /** session/new {cwd, mcpServers} → {sessionId, …}; без входа — auth_required (isAuthRequired). */
  async newSession(params: AcpNewSessionParams): Promise<AcpNewSessionResult> {
    return parse('session/new', acpNewSessionResultSchema, await this.request('session/new', { ...params, mcpServers: params.mcpServers ?? [] }));
  }

  /** session/load: возобновление сессии после рестарта — агент возвращает режимы и опции, историю отдаёт наш журнал (H0.4). */
  loadSession(params: AcpLoadSessionParams): Promise<Record<string, unknown>> {
    return this.request('session/load', { ...params, mcpServers: params.mcpServers ?? [] });
  }

  /** Ход: session/prompt {sessionId, prompt} → {stopReason}. Без таймаута — ход идёт сколько идёт; смерть процесса — dead. */
  async prompt(sessionId: string, prompt: AcpPromptBlock[], timeoutMs = 0): Promise<AcpPromptResult> {
    return parse('session/prompt', acpPromptResultSchema, await this.request('session/prompt', { sessionId, prompt }, timeoutMs));
  }

  /** Остановить ход: идущий промпт ответит stopReason cancelled, свои запросы агент отзывает сам ($/cancel_request). */
  cancel(sessionId: string): Promise<unknown> {
    return this.request('session/cancel', { sessionId });
  }

  /** authenticate {methodId, _meta}: ключ и шлюз живут в памяти процесса агента. */
  authenticate(methodId: string, meta?: Record<string, unknown>): Promise<unknown> {
    return this.request('authenticate', meta === undefined ? { methodId } : { methodId, _meta: meta });
  }

  /**
   * Запрос агента → клиенту (session/request_permission): обработчик по методу; результат уйдёт обратно как result,
   * исключение — ошибка -32603. Запрос, отменённый агентом, гасит обработчику signal. Возвращает отписку.
   */
  onRequest(method: string, handler: AcpRequestHandler): () => void {
    const wrapped: RpcHandler = (params, req) => {
      const ac = new AbortController();
      this.incoming.set(req.id, ac);
      // отмена пришла одним куском с запросом — обработчик ещё не вызван, гасим сразу
      if (this.cancelled.delete(req.id)) this.abort(ac);
      return Promise.resolve()
        .then(() => handler(params, { id: req.id, method: req.method, signal: ac.signal }))
        .finally(() => { this.incoming.delete(req.id); });
    };
    return this.rpc.onRequest(method, wrapped);
  }

  /** Подписка на уведомления агента по методу (session/update, $/cancel_request…); возвращает отписку. */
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

  private abort(ac: AbortController): void {
    try { ac.abort(new Error('агент отменил запрос')); } catch { /* уже погашен */ }
  }

  /** $/cancel_request {requestId}: обработчику этого запроса — abort; чужой id — запомнить впрок. */
  private cancelIncoming(params: unknown): void {
    const id = (params && typeof params === 'object' ? (params as { requestId?: unknown }).requestId : undefined);
    if (id === undefined || id === null) return;
    const ac = this.incoming.get(id as RpcId);
    if (ac) {
      this.incoming.delete(id as RpcId);
      this.abort(ac);
      return;
    }
    this.cancelled.add(id as RpcId);
    if (this.cancelled.size > CANCELLED_KEEP) this.cancelled.delete(this.cancelled.values().next().value as RpcId);
  }

  private dispatch(method: string, params: unknown): void {
    if (method === ACP_CANCEL_METHOD) { try { this.cancelIncoming(params); } catch { /* битые params — не наше дело */ } }
    try { this.opts.onNotification?.(method, params); } catch { /* слушатель упал — не наше дело */ }
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
    for (const h of this.notes.get(method) ?? []) { try { h(p); } catch { /* слушатель упал */ } }
  }
}
