// Адаптер Claude (стори H0.2): фабрика QueryLike (Agent SDK) + хуки движка → HarnessSession. Движок сессии
// больше не знает про SDK: он читает события отсюда, а всё специфичное Claude (стриминговый вход, canUseTool,
// control-методы Query) остаётся здесь.

import { randomUUID } from 'node:crypto';
import type { Question } from '@perimeter/protocol';
import { AsyncQueue } from '../../session/asyncQueue.js';
import type { EngineHooks } from '../../session/engine.js';
import { outputTokensEnv } from '../../session/outputTokens.js';
import type { PermissionResult, QueryLike, SdkUserInput } from '../../session/types.js';
import { toSdkUserInput } from './input.js';
import { mapSdkMsg, newMapState } from './mapping.js';
import { HarnessBus } from '../bus.js';
import type { ClaudeFlags, HarnessInput, HarnessSession, PermissionAnswer } from '../types.js';

export type ClaudeFactory = (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks) => QueryLike;

export function wrapQuery(factory: ClaudeFactory): HarnessSession {
  const input = new AsyncQueue<SdkUserInput>();
  const bus = new HarnessBus();
  const state = newMapState();
  /** незакрытые запросы canUseTool: ответ человека (respondPermission) или cancel() снимают промис */
  const pending = new Map<string, PendingAsk>();

  const query = factory(input.iterator(), {
    // signal — отмена запроса со стороны SDK (interrupt/отмена хода): карточка в UI больше не нужна
    canUseTool: (toolName, toolInput, o) => ask(toolName, toolInput, o?.signal),
  });
  // процесс поднялся и ответил на initialize; system/init без ввода CLI не шлёт — разбуженная заранее сессия
  // узнаёт, что готова к отправке, только отсюда (движок зовёт onReady по событию ready)
  if (query.initializationResult) {
    void query.initializationResult().then(() => bus.push({ type: 'ready' }), () => undefined);
  }

  let pumping: Promise<void> | null = null;
  /** Читать SDK, пока тот не закроется: конец потока — конец событий (движок видит ENGINE_EXIT), упал — ошибка. */
  const pump = (): Promise<void> => pumping ??= (async () => {
    try {
      for await (const msg of query) {
        // ошибка маппинга одного сообщения (новая форма в другой версии CLI) не должна рвать цикл:
        // выход из for-await закрыл бы живой процесс и уронил сессию в dead
        try {
          for (const ev of mapSdkMsg(msg, state)) bus.push(ev);
        } catch (err) {
          bus.push({ type: 'error', code: 'MAP_FAILED', message: `сообщение SDK не разобрано: ${String(err).slice(0, 300)}` });
        }
      }
      bus.close();
    } catch (err) {
      bus.fail(err);
    }
  })();

  const settle = (requestId: string, res: PermissionResult): boolean => {
    const p = pending.get(requestId);
    if (!p) return false;
    pending.delete(requestId);
    p.unlisten?.();
    p.resolve(res);
    return true;
  };

  function ask(toolName: string, toolInput: unknown, signal?: AbortSignal): Promise<PermissionResult> {
    if (signal?.aborted) return Promise.resolve({ behavior: 'deny', message: 'запрос отменён до показа' });
    const requestId = randomUUID();
    const questions = toolName === 'AskUserQuestion' ? (toolInput as { questions?: unknown } | null)?.questions : undefined;
    return new Promise<PermissionResult>((resolve) => {
      // SDK отменил запрос (interrupt/отмена хода): карточку гасим событием, а промис снимаем отказом
      const onAbort = () => {
        if (settle(requestId, { behavior: 'deny', message: 'запрос отменён claude' })) {
          bus.push({ type: 'permission.expire', requestId, reason: 'запрос отменён (interrupt)' });
        }
      };
      pending.set(requestId, { resolve, unlisten: signal ? () => signal.removeEventListener('abort', onAbort) : null });
      signal?.addEventListener('abort', onAbort, { once: true });
      bus.push({
        type: 'permission.ask', requestId,
        request: { kind: 'tool', toolName, input: toolInput, ...(Array.isArray(questions) ? { questions: questions as Question[] } : {}) },
        // карточка погашена без ответа человека (таймаут в UI, остановка движка) — SDK получает отказ
        cancel: (message) => { settle(requestId, { behavior: 'deny', message }); },
      });
    });
  }

  return {
    events: {
      [Symbol.asyncIterator]() { void pump(); return bus.iterator(); },
    },
    send: (x: HarnessInput) => { input.push(toSdkUserInput(x.text, x.images)); },
    interrupt: async () => { await query.interrupt(); },
    respondPermission: (requestId, answer) => settle(requestId, toPermissionResult(answer)),
    ...(query.setModel ? { setModel: async (m: string) => { await query.setModel!(m); } } : {}),
    ...(query.setPermissionMode ? { setMode: async (m: unknown) => { await query.setPermissionMode!(m as string); } } : {}),
    ...(query.applyFlagSettings ? { applyFlags: async (f: ClaudeFlags) => {
      // ключи шлём всегда парой: по документации SDK effortLevel без ключа ultracode выключает ultracode
      await query.applyFlagSettings!({
        effortLevel: f.effortLevel,
        ultracode: f.ultracode,
        // лимит ответа меняется вместе с усилием (настройка аккаунта «на xhigh и выше»)
        ...(f.outputTokens !== undefined ? { env: outputTokensEnv(f.outputTokens) } : {}),
      });
    } } : {}),
    ...(query.getContextUsage ? { context: () => query.getContextUsage!('summary') } : {}),
    close: async () => {
      input.close();
      try { await query.close?.(); } catch { /* процесс мог уже уйти */ }
      // событие, которое харнес успел выдать до остановки, должно дойти до движка, пока менеджер ещё считает
      // его текущим (иначе кадр потеряется или приедет уже после dead): между SDK и движком два шага
      // (насос → шина), поэтому уступаем макротаск — все микрозадачи конвейера доходят
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

interface PendingAsk { resolve: (r: PermissionResult) => void; unlisten: (() => void) | null }

/** Нейтральный ответ → PermissionResult (контракт canUseTool). У Claude вариантов нет: «allow» — разрешить, остальное — отказ. */
function toPermissionResult(answer: PermissionAnswer): PermissionResult {
  if ('decision' in answer) {
    return answer.decision === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: 'отклонено в UI' };
  }
  return answer.behavior === 'allow'
    ? {
        behavior: 'allow',
        ...(answer.updatedInput !== undefined ? { updatedInput: answer.updatedInput } : {}),
        ...(answer.updatedPermissions !== undefined ? { updatedPermissions: answer.updatedPermissions } : {}),
      }
    : { behavior: 'deny', message: 'отклонено в UI' };
}
