// Реплики, отправленные во время хода («в очереди»): Claude Code подмешивает их в следующий запрос к модели.

/** Реплика в очереди — как её держит supervisor (event:session.queue, hello). */
export interface QueueItem { id: string; text: string; images?: string[]; ts: number; sent: boolean }

type Item = { id: string; kind: string; data: Record<string, unknown>; ts?: number };

/** Реплика ещё ждёт, пока агент её возьмёт (лента держит такие внизу, под строкой активности). */
export const isQueued = (it: Item): boolean => it.kind === 'user' && it.data['queued'] === true;

/**
 * Снять пометку «в очереди» и перевезти реплики туда, где агент их прочитал. Пока ждали, агент успел написать
 * что-то по старому запросу — реплика должна стоять под этим ответом, а не над ним (владелец 26.11): во время хода
 * это конец ленты. Если же после реплики ход уже закончился и пошли следующие (клиент узнал о взятии поздно —
 * рестарт supervisor'а, обрыв), она встаёт в конец того хода: за итогом, перед следующим. Иначе реплика
 * оказывалась внизу под чужими ответами и выглядела ожидающей (30.11: «в очереди всё ещё висит»).
 */
function take(s: { items: Item[] }, taken: Item[]): void {
  for (const it of taken) {
    delete it.data['queued'];
    delete it.data['queuedArmed'];
    delete it.data['queuedAck'];
    it.data['taken'] = true; // агент прочитал — не «реплика, на которую ход упал»
  }
  const rest = s.items.filter((it) => !taken.includes(it));
  for (const it of [...taken].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))) {
    const ts = it.ts ?? 0;
    // граница следующего хода: итог хода (встаёт ЗА ним), реплика человека или строка сжатия (перед ними)
    const i = rest.findIndex((x) => (x.ts ?? 0) > ts && (x.kind === 'turn' || x.kind === 'compact' || (x.kind === 'user' && !isQueued(x))));
    if (i < 0) rest.push(it);
    else rest.splice(rest[i]!.kind === 'turn' ? i + 1 : i, 0, it);
  }
  s.items.length = 0;
  s.items.push(...rest);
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
 *
 * Сервер уже знает реплику (была в одном из его кадров очереди или в ответе на отправку — queuedAck) — верим сразу.
 * Ложное срабатывание грозит только от более старого кадра, пришедшего после локальной отправки, — его бьёт льгота
 * 5 с для ещё не подтверждённых реплик. А вот подтверждённую реплику ждать было нельзя: агент берёт её через
 * секунду (Esc → interrupt → Claude Code сразу берёт следующую из очереди), кадр «очередь пуста» приходил в первые
 * 5 с, игнорировался, и «в очереди» висело на реплике весь ответ (владелец 01.12).
 */
export function applyServerQueue(s: { items: Item[]; queue?: QueueItem[] }, queue: QueueItem[]): void {
  const byId = new Map(queue.map((q) => [q.id, q]));
  const now = Date.now();
  const taken = s.items.filter((it) => isQueued(it) && !byId.has(it.id) && (it.data['queuedAck'] === true || now - (it.ts ?? 0) > GRACE_MS));
  if (taken.length > 0) take(s, taken);
  for (const q of queue) {
    const it = s.items.find((x) => x.id === q.id);
    if (it) { it.data['queued'] = true; it.data['queuedSent'] = q.sent; it.data['queuedAck'] = true; }
    else s.items.push({ id: q.id, kind: 'user', data: { text: q.text, ...(q.images && q.images.length ? { images: [...q.images] } : {}), queued: true, queuedSent: q.sent, queuedAck: true }, ts: q.ts });
  }
  s.queue = queue;
}

/**
 * Ответ supervisor'а на отправку: реплика в его очереди — так и держим (applyServerQueue); нет — сервер её в очередь
 * не ставил: ход уже закончился, пока клиент ещё считал его идущим. Реплика ушла агенту напрямую — это начало
 * нового хода, а не подмешанная реплика: снимаем «в очереди» на месте, переставлять вниз не нужно.
 */
export function confirmSent(s: { items: Item[]; queue?: QueueItem[] }, tag: string, queue: QueueItem[]): void {
  const it = s.items.find((x) => x.id === tag);
  if (it && isQueued(it) && !queue.some((q) => q.id === tag)) {
    delete it.data['queued'];
    delete it.data['queuedSent'];
    delete it.data['queuedArmed'];
  }
  applyServerQueue(s, queue);
}
