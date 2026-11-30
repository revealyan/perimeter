// Реплики, отправленные во время хода («в очереди»): Claude Code подмешивает их в следующий запрос к модели.

/** Реплика в очереди — как её держит supervisor (event:session.queue, hello). */
export interface QueueItem { id: string; text: string; images?: string[]; ts: number; sent: boolean }

type Item = { id: string; kind: string; data: Record<string, unknown>; ts?: number };

/** Реплика ещё ждёт, пока агент её возьмёт (лента держит такие внизу, под строкой активности). */
export const isQueued = (it: Item): boolean => it.kind === 'user' && it.data['queued'] === true;

/** Снять пометку «в очереди» и перевезти реплики в конец ленты — туда, где агент их прочитал. */
function take(s: { items: Item[] }, taken: Item[]): void {
  for (const it of taken) {
    delete it.data['queued'];
    delete it.data['queuedArmed'];
  }
  const rest = s.items.filter((it) => !taken.includes(it));
  s.items.length = 0;
  s.items.push(...rest, ...taken);
}

/**
 * Реплики «в очереди» агент взял. Claude Code подмешивает их в следующий запрос к модели — после результата
 * инструмента: ответ агента после этого (armedOnly) снимает пометку; конец хода — снимает все.
 * Взятые переезжают в конец ленты — туда, где агент их прочитал (перед его ответом): пока ждали, агент успел
 * написать что-то по старому запросу, и в ленте реплика стояла бы над ответом, который её не видел (владелец 26.11).
 *
 * Репликами, которые знает очередь сервера, распоряжается сервер (event:session.queue): старший supervisor без
 * очереди — считаем по эвристике.
 */
export function clearQueued(s: { items: Item[]; queue?: QueueItem[] }, armedOnly: boolean): void {
  const owned = new Set((s.queue ?? []).map((q) => q.id));
  const taken: Item[] = [];
  for (const it of s.items) {
    if (!isQueued(it) || owned.has(it.id)) continue;
    if (armedOnly && it.data['queuedArmed'] !== true) continue;
    taken.push(it);
  }
  if (taken.length > 0) take(s, taken);
}

/** Свежую локальную реплику (ещё не доехал ответ сервера) не считаем взятой из-за older-кадра очереди. */
const GRACE_MS = 5000;

/**
 * Очередь с сервера → лента: реплики очереди стоят внизу «в очереди» (после закрытия окна лента собрана заново —
 * реплики возвращаются); локальные «в очереди», которых в очереди больше нет, агент взял — пометка снимается.
 */
export function applyServerQueue(s: { items: Item[]; queue?: QueueItem[] }, queue: QueueItem[]): void {
  const byId = new Map(queue.map((q) => [q.id, q]));
  const taken = s.items.filter((it) => isQueued(it) && !byId.has(it.id) && Date.now() - (it.ts ?? 0) > GRACE_MS);
  if (taken.length > 0) take(s, taken);
  for (const q of queue) {
    const it = s.items.find((x) => x.id === q.id);
    if (it) { it.data['queued'] = true; it.data['queuedSent'] = q.sent; }
    else s.items.push({ id: q.id, kind: 'user', data: { text: q.text, ...(q.images && q.images.length ? { images: [...q.images] } : {}), queued: true, queuedSent: q.sent }, ts: q.ts });
  }
  s.queue = queue;
}
