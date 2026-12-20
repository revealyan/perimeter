// Уведомления пульта (Э3-7c): подписка на сигналы источника (LiveSource.onSignal — итог хода, карточка разрешения,
// смерть движка) → правила lib/notify.ts → тост пульта (showToast) и уведомление ОС: в приложении — окну по мосту
// (perimeter:notify), вне приложения — Notification API браузера. Подписка одна на источник; настройки, открытая сессия,
// фокус и скрытность читаются на момент сигнала (host — ref консоли).
import { useEffect, type RefObject } from 'react';
import type { LiveSource } from '../data/live';
import { inAppWindow, notifyBridge } from '../lib/bridge';
import { browserNotify, createNotifier, type Decision, type NotifyPrefs } from '../lib/notify';

/** Что хуку нужно от консоли — на момент сигнала. */
export interface NotifierHost {
  prefs: NotifyPrefs;
  /** открытая сессия пульта; null — раздел сайдбара */
  openSessionId: string | null;
  /** тост пульта: текст, иконка, «Открыть» к чужой сессии */
  toast(d: Decision): void;
}

/** Фокус и скрытность страницы — на момент сигнала (без DOM — как «не перед глазами»). */
export const pageAttention = (): { hidden: boolean; focused: boolean } =>
  typeof document === 'undefined' ? { hidden: false, focused: false } : { hidden: document.hidden, focused: document.hasFocus() };

/** Последний ответ агента сессии по ленте источника (лента не открыта — undefined): первые слова для «ход завершён». */
export const lastAgentText = (source: LiveSource, sessionId: string): string | undefined => {
  const feed = source.feed(sessionId);
  for (let i = feed.length - 1; i >= 0; i--) { const it = feed[i]!; if (it.kind === 'agent') return it.md ?? it.paragraphs.map((p) => p.map((x) => (typeof x === 'string' ? x : x.code)).join('')).join('\n'); }
  return undefined;
};

export function useNotifier(source: LiveSource | null, host: RefObject<NotifierHost>): void {
  useEffect(() => {
    if (!source) return;
    const n = createNotifier({
      prefs: () => host.current.prefs,
      ctx: () => ({
        ...pageAttention(),
        openSessionId: host.current.openSessionId,
        nameOf: (id) => source.sessions.find((s) => s.id === id)?.name ?? 'сессия',
        resultText: (id) => lastAgentText(source, id),
      }),
      toast: (d) => host.current.toast(d),
      inApp: inAppWindow,
      appNotify: async (title, body) => (await notifyBridge(title, body))?.ok === true,
      browserNotify,
    });
    return source.onSignal((s) => { void n.handle(s); });
  }, [source, host]);
}
