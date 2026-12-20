// Engine — обёртка над одной сессией харнеса (нейтральный движок, стори H0.2).
// Отвечает только за маппинг HarnessEvent → черновики кадров протокола, карточки разрешений (таймаут, отмена)
// и флаг прерывания; seq/шапку навешивает менеджер, состояния выводит тоже менеджер. Кто крутит сессию
// (Claude Code, Codex, ACP-агент) — решает адаптер: движок получает готовую HarnessSession и про SDK не знает.

import type { Event } from '@perimeter/protocol';
import type { ClaudeFlags, HarnessEvent, HarnessInput, HarnessRuntime, HarnessSession, PermissionAnswer } from '../harness/types.js';
import { wrapQuery } from '../harness/claude/adapter.js';
import type { SpawnInfo } from './types.js';
import type { PermissionResult, QueryLike, SdkUserInput } from './types.js';

/** Omit, распределяющийся по юниону (иначе теряются ключи вариантов). */
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** Черновик события: без шапки (v/ts/sessionId/seq). */
export type EventDraft = DistributiveOmit<Event, 'v' | 'ts' | 'sessionId' | 'seq'>;

export interface EngineHooks {
  /** signal — отмена запроса со стороны SDK (control_cancel_request, например при interrupt) */
  canUseTool: (toolName: string, input: unknown, opts?: { signal?: AbortSignal }) => Promise<PermissionResult>;
}

interface EngineCommon {
  onEvent: (e: EventDraft) => void;
  /** Таймаут карточки разрешения; 0 = без таймаута. */
  permissionTimeoutMs?: number;
  /**
   * Текст thinking-блока с его подписью: Claude Code пишет thinking в транскрипт без текста,
   * supervisor хранит его сам (ThinkingStore) — лента после ресинка из транскрипта не теряет размышления.
   */
  onThinking?: (signature: string, text: string) => void;
  /** лимиты подписки (rate_limit_event Claude Code) — supervisor копит их по аккаунту (usage) */
  onRateLimit?: (info: unknown) => void;
  /** процесс поднялся и готов принять сообщение (initialize отвечен) — без хода, раньше system/init */
  onReady?: () => void;
}

/**
 * Кто открывает сессию — одно из двух: фабрика запроса (Claude и моки: получает вход-очередь и хуки, возвращает Query)
 * или рантайм на аккаунт (Codex и ACP, H1.2: процесс один на аккаунт, нити по одной на сессии; параметры сессии —
 * профиль, cwd, модель и родной id для возобновления нити).
 */
export type EngineOptions = EngineCommon & (
  | { factory: (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks) => QueryLike; runtime?: undefined; spawn?: undefined }
  | { runtime: HarnessRuntime; spawn?: SpawnInfo & { claudeSessionId?: string }; factory?: undefined }
);

/** Вариант харнеса — отказ: decline / reject / cancel / deny в id (Codex: decline; ACP: reject_once, reject_always); ответы на вопросы — не отказ. */
export function isDenyDecision(decision: string | undefined): boolean {
  return decision !== undefined && /^(decline|reject|cancel|deny|denied|no)[_-]?.*/i.test(decision);
}

interface PendingCard {
  /** карточка погашена без ответа человека — харнес получает отказ с этим текстом */
  cancel: (message: string) => void;
  timer: NodeJS.Timeout | undefined;
}

export class SessionEngine {
  private opts: EngineOptions;
  private session: HarnessSession | null = null;
  private pending = new Map<string, PendingCard>();
  private running = false;
  /** stop() уже вызван: конец потока — ожидаемый, не ошибка для UI */
  private stopping = false;
  /** человек попросил остановить ход (Esc): ближайший итог с ошибкой — это стоп, а не падение */
  private interruptAsked = false;
  /** реплики, присланные, пока рантайм открывал нить: уходят агенту сразу после открытия */
  private pendingInput: HarnessInput[] = [];
  /** рантайм умер и сам сказал об этом (dead): конец потока следом — не отдельная ошибка */
  private deadSeen = false;

  constructor(opts: EngineOptions) {
    this.opts = opts;
  }

  get isRunning(): boolean { return this.running; }

  /** Запуск: создаёт очередь и процесс, крутит цикл событий харнеса. */
  async start(): Promise<void> {
    if (this.running) throw new Error('движок уже запущен');
    this.running = true;
    try {
      let session: HarnessSession;
      if (this.opts.runtime) {
        const runtime = this.opts.runtime;
        const spawn = this.opts.spawn ?? {};
        // открытие нити (процесс, рукопожатие, thread/start) — асинхронное: всё это время сессия initializing,
        // присланные реплики ждут в pendingInput. Не открылась — ENGINE_CRASH, менеджер гасит сессию в dead
        session = await runtime.open({
          profile: spawn.profile ?? '',
          cwd: spawn.cwd ?? process.cwd(),
          ...(spawn.claudeSessionId !== undefined ? { nativeId: spawn.claudeSessionId } : {}),
          spawn,
        });
        if (this.stopping) {
          // остановили, пока открывалась: нить и ссылку на процесс сразу отпускаем
          await session.close().catch(() => undefined);
          await runtime.release(session).catch(() => undefined);
          return;
        }
        this.session = session;
        const waiting = this.pendingInput;
        this.pendingInput = [];
        for (const x of waiting) session.send(x);
      } else {
        session = wrapQuery(this.opts.factory);
        this.session = session;
      }
      for await (const ev of session.events) {
        // ошибка на одном событии (упавший хук, незнакомая форма) не должна рвать цикл:
        // выход из for-await закрыл бы живой процесс и уронил сессию в dead
        try {
          this.handle(ev);
        } catch (err) {
          this.emit({ type: 'event:error', code: 'MAP_FAILED', message: `событие харнеса не разобрано: ${String(err).slice(0, 300)}` });
        }
      }
      // поток харнеса завершился = процесс claude ушёл (в стриминговом режиме он живёт вечно);
      // после осознанного stop() (idle-reaping, смена профиля, cmd:session.stop) это не ошибка, после dead — уже сказано
      if (!this.stopping && !this.deadSeen) this.emit({ type: 'event:error', code: 'ENGINE_EXIT', message: 'поток claude завершился' });
    } catch (err) {
      if (!this.stopping) this.emit({ type: 'event:error', code: 'ENGINE_CRASH', message: String(err) });
    } finally {
      this.running = false;
      this.settleAllPending('движок остановлен');
    }
  }

  /** Отправка сообщения пользователя (стриминговый вход — работает и среди хода). */
  send(text: string, images?: string[]): void {
    const input: HarnessInput = { text, ...(images !== undefined ? { images } : {}) };
    if (this.session) this.session.send(input);
    else if (this.opts.runtime && this.running) this.pendingInput.push(input); // нить ещё открывается
    else throw new Error('движок не запущен');
    // новый ход: прежний «стоп» к нему не относится (если итог прерванного хода уже прошёл мимо)
    this.interruptAsked = false;
  }

  async interrupt(): Promise<void> {
    this.interruptAsked = true;
    await this.session?.interrupt();
  }

  /** Смена модели на лету (SDK setModel); false — метод недоступен. */
  async setModel(model: string): Promise<boolean> {
    if (!this.session?.setModel) return false;
    await this.session.setModel(model);
    return true;
  }

  /** Смена режима разрешений на лету. */
  async setPermissionMode(mode: string): Promise<boolean> {
    if (!this.session?.setMode) return false;
    await this.session.setMode(mode);
    return true;
  }

  /**
   * Усилие и ultracode на лету (SDK applyFlagSettings). Ключи шлём всегда парой: по документации SDK
   * effortLevel без ключа ultracode выключает ultracode. effortLevel null — усилие по умолчанию модели.
   */
  async applyFlags(flags: ClaudeFlags): Promise<boolean> {
    if (!this.session?.applyFlags) return false;
    await this.session.applyFlags(flags);
    return true;
  }

  /** Снимок контекста (SDK getContextUsage); null — недоступно. */
  async context(): Promise<unknown | null> {
    if (!this.session?.context) return null;
    return this.session.context();
  }

  /**
   * Ответ на карточку разрешения (Claude: allow/deny с правками ввода и правилами); false = запроса нет (таймаутнут/
   * чужой/отменён харнесом).
   */
  respondPermission(requestId: string, behavior: 'allow' | 'deny', updatedInput?: unknown, updatedPermissions?: unknown): boolean;
  /**
   * Ответ вариантом харнеса (Э3-6: Codex accept/acceptForSession/decline, ACP allow_once…; вопросы — answers): решение
   * уходит адаптеру как есть, в ленту — permission.result с behavior: разрешающий вариант → allow, прочий → deny.
   */
  respondPermission(requestId: string, answer: PermissionAnswer): boolean;
  respondPermission(requestId: string, answer: PermissionAnswer | 'allow' | 'deny', updatedInput?: unknown, updatedPermissions?: unknown): boolean {
    const p = this.pending.get(requestId);
    const s = this.session;
    if (!p || !s) return false;
    // форма Claude приходила behavior-строкой (перегрузка выше): собираем в тот же объект, что и раньше
    const typed: PermissionAnswer = typeof answer === 'string'
      ? { behavior: answer, ...(updatedInput !== undefined ? { updatedInput } : {}), ...(updatedPermissions !== undefined ? { updatedPermissions } : {}) }
      : answer;
    // харнес уже снял запрос (отмена со стороны SDK), событие погашения ещё в пути: ответу некуда идти,
    // карточку погасит оно
    if (!s.respondPermission(requestId, typed)) return false;
    this.pending.delete(requestId);
    if (p.timer) clearTimeout(p.timer);
    const behavior = 'behavior' in typed ? typed.behavior : isDenyDecision(typed.decision) ? 'deny' : 'allow';
    this.emit({
      type: 'event:permission.result', requestId, behavior,
      ...(behavior === 'deny' ? { reason: 'пользователь отклонил' } : {}),
    });
    return true;
  }

  /** Мягкая остановка: погасить карточки, закрыть ввод, дождаться выхода. */
  async stop(): Promise<void> {
    this.stopping = true;
    // карточки гасим синхронно, пока движок ещё текущий у менеджера (кадры permission.result дойдут до UI)
    this.settleAllPending('движок остановлен');
    this.pendingInput = [];
    const session = this.session;
    try { await session?.close(); } catch { /* процесс мог уже уйти */ }
    // нить отпущена (отписка) — и ссылка на процесс: последняя — рантайм гаснет по простою
    if (session && this.opts.runtime) { try { await this.opts.runtime.release(session); } catch { /* процесс мог уже уйти */ } }
  }

  // ─── внутреннее ──────────────────────────────────────────────────────────

  private emit(e: EventDraft): void { this.opts.onEvent(e); }

  /** Харнес спрашивает разрешения: карточка в UI, таймаут — отказ с нашей стороны. Добавки харнесов (Э3-6) — чем спросил, варианты, правки, сколько ждёт. */
  private askCard(ev: Extract<HarnessEvent, { type: 'permission.ask' }>): void {
    const requestId = ev.requestId;
    this.emit({
      type: 'event:permission.request',
      requestId,
      toolName: ev.request.toolName,
      input: ev.request.input,
      ...(ev.request.questions ? { questions: ev.request.questions } : {}),
      // kind 'tool' — умолчание карточки (у Claude адаптер ставит его всегда): в кадре его нет, как раньше
      ...(ev.request.kind !== undefined && ev.request.kind !== 'tool' ? { kind: ev.request.kind } : {}),
      ...(ev.request.title !== undefined ? { title: ev.request.title } : {}),
      ...(ev.request.options ? { options: ev.request.options } : {}),
      ...(ev.request.diffs ? { diffs: ev.request.diffs } : {}),
      ...(ev.request.timeoutMs !== undefined ? { timeoutMs: ev.request.timeoutMs } : {}),
    });
    const p: PendingCard = { cancel: ev.cancel, timer: undefined };
    const timeout = this.opts.permissionTimeoutMs ?? 0;
    if (timeout > 0) p.timer = setTimeout(() => this.cancelCard(requestId, 'таймаут карточки в UI', 'таймаут'), timeout);
    this.pending.set(requestId, p);
  }

  /** Погасить одну карточку без ответа человека (таймаут в UI): харнес получает отказ. */
  private cancelCard(requestId: string, message: string, reason: string): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    if (p.timer) clearTimeout(p.timer);
    p.cancel(message);
    this.emit({ type: 'event:permission.result', requestId, behavior: 'timeout', reason });
  }

  /** Харнес сам закрыл запрос (SDK отменил canUseTool при interrupt): карточку гасим, отвечать уже некуда. */
  private expireCard(requestId: string, reason: string): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    if (p.timer) clearTimeout(p.timer);
    this.emit({ type: 'event:permission.result', requestId, behavior: 'timeout', reason });
  }

  private settleAllPending(reason: string): void {
    for (const [requestId, p] of [...this.pending]) {
      this.pending.delete(requestId);
      if (p.timer) clearTimeout(p.timer);
      p.cancel(reason);
      this.emit({ type: 'event:permission.result', requestId, behavior: 'timeout', reason });
    }
  }

  /** Событие харнеса → кадр протокола или хук supervisor'а. */
  private handle(ev: HarnessEvent): void {
    switch (ev.type) {
      case 'ready':
        this.opts.onReady?.();
        return;
      case 'thinking':
        this.opts.onThinking?.(ev.signature, ev.text);
        return;
      case 'limits':
        this.opts.onRateLimit?.(ev.windows);
        return;
      case 'init':
        this.emit({
          type: 'event:session.init',
          tools: ev.tools ?? [],
          mcpServers: ev.mcpServers ?? [],
          model: ev.model ?? '',
          permissionMode: ev.permissionMode ?? 'default',
          ...(ev.nativeId ? { claudeSessionId: ev.nativeId } : {}),
          ...(ev.slashCommands ? { slashCommands: ev.slashCommands } : {}),
          ...(ev.agents ? { agents: ev.agents } : {}),
          ...(ev.skills ? { skills: ev.skills } : {}),
          ...(ev.modes ? { modes: ev.modes } : {}),
        });
        return;
      case 'delta':
        this.emit({
          type: 'event:stream.delta',
          kind: ev.kind === 'tool_input' ? 'input_json' : ev.kind,
          delta: ev.delta,
          ...(ev.tool !== undefined ? { tool: ev.tool } : {}),
        });
        return;
      case 'assistant':
        this.emit({ type: 'event:message.assistant', messageId: ev.messageId, block: ev.block, parentToolUseId: null });
        return;
      case 'tool.result':
        this.emit({
          type: 'event:message.user',
          toolUseId: ev.toolUseId,
          isError: ev.isError,
          ...(ev.result !== undefined ? { result: ev.result } : {}),
        });
        return;
      case 'permission.ask':
        this.askCard(ev);
        return;
      case 'permission.expire':
        this.expireCard(ev.requestId, ev.reason);
        return;
      case 'subagent':
        if (ev.phase === 'start') this.emit({ type: 'event:subagent.start', parentToolUseId: ev.parentToolUseId });
        else if (ev.phase === 'stop') this.emit({ type: 'event:subagent.stop', parentToolUseId: ev.parentToolUseId });
        else this.emit({ type: 'event:subagent.message', parentToolUseId: ev.parentToolUseId, kind: ev.kind ?? 'text' });
        return;
      case 'retry':
        this.emit({ type: 'event:api.retry', attempt: ev.attempt, maxRetries: ev.maxRetries, delayMs: ev.delayMs, status: ev.status, error: ev.error });
        return;
      case 'compact':
        this.emit({
          type: 'event:context.compact',
          phase: ev.phase,
          ...(ev.trigger !== undefined ? { trigger: ev.trigger } : {}),
          ...(ev.preTokens !== undefined ? { preTokens: ev.preTokens } : {}),
          ...(ev.postTokens !== undefined ? { postTokens: ev.postTokens } : {}),
          ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
          ...(ev.error !== undefined ? { error: ev.error } : {}),
          ...(ev.summary !== undefined ? { summary: ev.summary } : {}),
        });
        return;
      case 'turn.end': {
        // Esc человека: SDK закрывает ход как error_during_execution + is_error — для UI это не ошибка, а стоп
        const failed = ev.status === 'failed';
        const stopped = ev.status === 'interrupted' || (this.interruptAsked && failed);
        this.interruptAsked = false;
        this.emit({
          type: 'event:turn.result',
          // окно судит об успехе хода по subtype 'success' (Claude так пишет); у нейтральных харнесов (Codex) — 'completed'
          subtype: ev.subtype ?? (ev.status === 'completed' ? 'success' : ev.status),
          ...(ev.result !== undefined ? { result: ev.result } : {}),
          ...(stopped ? { interrupted: true } : {}),
          ...(failed ? { isError: true } : {}),
          ...(ev.apiErrorStatus !== undefined ? { apiErrorStatus: ev.apiErrorStatus } : {}),
          ...(ev.costUsd !== undefined ? { totalCostUsd: ev.costUsd } : {}),
          ...(ev.usage ? { usage: ev.usage } : {}),
          ...(ev.modelUsage ? { modelUsage: ev.modelUsage } : {}),
          ...(ev.numTurns !== undefined ? { numTurns: ev.numTurns } : {}),
          ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
          ...(ev.permissionDenials !== undefined ? { permissionDenials: ev.permissionDenials } : {}),
          ...(ev.stopReason !== undefined ? { stopReason: ev.stopReason } : {}),
        });
        return;
      }
      case 'error':
        this.emit({ type: 'event:error', code: ev.code, message: ev.message });
        return;
      case 'dead':
        // рантайм харнеса умер — та же реакция менеджера, что на ушедший процесс claude; шина следом закроется
        this.deadSeen = true;
        this.emit({ type: 'event:error', code: 'ENGINE_EXIT', message: ev.reason });
        return;
      case 'usage':
        // контекст по данным харнеса (ACP usage_update — H2.2; Codex tokenUsage — H1.6): токены окна и стоимость
        this.emit({
          type: 'event:session.usage',
          ...(ev.used !== undefined ? { used: ev.used } : {}),
          ...(ev.size !== undefined ? { size: ev.size } : {}),
          ...(ev.costUsd !== undefined ? { costUsd: ev.costUsd } : {}),
        });
        return;
      case 'turn.start':
      case 'tool.output':
      case 'plan':
      case 'diff':
      case 'child':
      case 'notice':
      case 'queue.taken':
        // кадры для них — срезы 1–2 (H1.4, H1.6, H1.10): протокол пока их не знает
        return;
    }
  }
}
