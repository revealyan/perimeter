// Переход к элементу ленты из поиска (Э3-7a, «переход к месту»): пульт открывает сессию и встаёт на элемент —
// реплику, ответ или шаг. Снапшот даёт только хвост ленты: элемента старше хвоста в модели нет, поэтому его подгружают
// страницами истории (cmd:feed.page) — после каждой страницы поиск повторяется; история кончилась, а элемента нет
// (удалён, сжат, другая версия) — сессия просто открыта.
import { useEffect } from 'react';
import type { Console } from '../app/Console';

/** Атрибут элемента ленты: у строки, карточки шагов и строки шага — тот же id, что в item.id хаба. */
export const FEED_ID = 'data-feed-id';
/** Класс подсветки найденного элемента — снимается через JUMP_FLASH_MS. */
export const JUMP_FLASH_MS = 2500;

/** Элемент ленты в DOM по id элемента хаба. */
export function feedElement(itemId: string): HTMLElement | null {
  return document.querySelector(`[${FEED_ID}="${CSS.escape(itemId)}"]`);
}

/** Промотать к элементу и подсветить; false — элемента в DOM нет. */
export function scrollToItem(itemId: string): boolean {
  const el = feedElement(itemId);
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('jump-flash');
  setTimeout(() => el.classList.remove('jump-flash'), JUMP_FLASH_MS);
  return true;
}

/**
 * Пока в пульте есть переход (c.jump) и открыта его сессия: элемент в ленте — встать на него и снять переход;
 * нет — подгрузить страницу истории; signal (длина ленты) меняется после каждой страницы — эффект идёт заново.
 * Пока снапшот не применён — ждём (лента ещё не вся, «нет элемента» ничего не значит).
 */
export function useItemJump(c: Console, sessionId: string | null, signal: number): void {
  const { jump, source, clearJump } = c;
  // готовность снапшота — тоже зависимость: применился или не удался — эффект идёт заново (лента при этом могла не вырасти)
  const ready = source !== null && sessionId !== null ? source.isReady(sessionId) : false;
  useEffect(() => {
    if (!jump || !sessionId || jump.sessionId !== sessionId) return;
    if (!source || !source.isReady(sessionId)) return;
    if (scrollToItem(jump.itemId)) { clearJump(); return; }
    if (!source.hasOlder(sessionId)) { clearJump(); return; }
    void source.loadOlder(sessionId).catch(() => clearJump());
    // signal — зависимость повтора: страница пришла → ищем элемент снова
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, sessionId, signal, ready, source, clearJump]);
}
