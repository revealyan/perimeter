// Теплота по памяти, не по таймеру (scope-v1 §2, принцип 6): гасим, только когда памяти не хватает, и только
// сессии в простое не меньше N минут; занятые (ход, карточка, вопрос, сжатие) не гасим никогда — их сюда не
// предлагают. Вес — RSS процесса движка: тяжелее M МБ — кандидаты (вес неизвестен — годится), тяжелее — первыми,
// при равном весе — тот, кто дольше простаивает, взвесить не удалось — за ними. Подсказку «подгружается» рисует окно; подробный статус — страница
// в настройках (срез 4).
export interface WarmthCandidate {
  id: string;
  /** настоящий id сессии харнеса — по нему ищется процесс (вес); до system/init его нет */
  claudeSessionId?: string;
  /** сколько сессия простаивает, мс */
  idleForMs: number;
  /** RSS процесса движка, байт; undefined — вес неизвестен (не Linux, процесс не найден) */
  weightBytes?: number;
}

export interface WarmthOptions {
  /** N: простой, после которого сессию можно погасить, мс */
  idleMs: number;
  /** гасить, пока свободно меньше этого, байт */
  minFreeBytes: number;
  /** M: легче этого — не кандидат, когда вес известен, байт; нет — вес не смотрим */
  minWeightBytes?: number;
  /** как часто смотреть на память, мс (по умолчанию 30 000) */
  checkMs?: number;
  freeMem: () => number;
  weightOf: (candidate: WarmthCandidate) => number | undefined;
}

/**
 * Кого гасить и в каком порядке: простоявшие не меньше N и тяжелее M (вес неизвестен — годится). Известный вес —
 * первыми, от тяжёлого к лёгкому; при равном весе — кто дольше простаивает; взвесить не удалось — за ними, тоже
 * по давности простоя (гасить заведомо тяжёлое выгоднее, чем неизвестно что).
 */
export function pickForEviction(candidates: WarmthCandidate[], o: Pick<WarmthOptions, 'idleMs' | 'minWeightBytes'>): string[] {
  const byIdle = (a: WarmthCandidate, b: WarmthCandidate) => b.idleForMs - a.idleForMs;
  const known = candidates.filter((c) => c.weightBytes !== undefined).sort((a, b) => (b.weightBytes! - a.weightBytes!) || byIdle(a, b));
  const unknown = candidates.filter((c) => c.weightBytes === undefined).sort(byIdle);
  return [...known, ...unknown]
    .filter((c) => c.idleForMs >= o.idleMs)
    .filter((c) => c.weightBytes === undefined || o.minWeightBytes === undefined || c.weightBytes >= o.minWeightBytes)
    .map((c) => c.id);
}

/**
 * Один шаг политики: пока свободно меньше порога — гасить по одному из списка (он пересобирается: за время остановки
 * сессия могла стать занятой). Возвращает погашенных. Память после остановки освобождается не сразу — порог
 * проверяем перед каждым следующим, а не после последнего.
 */
export async function evictUntilFree(candidates: () => WarmthCandidate[], o: WarmthOptions, stop: (id: string) => Promise<void>): Promise<string[]> {
  const evicted: string[] = [];
  while (o.freeMem() < o.minFreeBytes) {
    const next = pickForEviction(candidates(), o)[0];
    if (next === undefined) break;
    await stop(next);
    evicted.push(next);
  }
  return evicted;
}
