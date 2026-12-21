// Делегирование в пульте (этап 3.5, ЭП-2 «паритет с бетой»): чистые функции над элементами ленты хаба — карточка
// вызова delegate_to_agent (воркер, аккаунт, задача, живой статус по сессии воркера) и итог воркера — внутренней
// репликой родителю (packages/engine-host/src/delegate.ts · workerDoneText: «[воркер «…» · аккаунт · N с · ходов K ·
// сессия id]» + текст + сводка правок с веткой). Режимы разрешений и подписи — как в бете (SessionPickers · MODES).
import type { FeedDelegate, FeedWorkerResult, SessionRow } from '../data/types';

/** Инструмент делегирования в ленте родителя — имя, каким его даёт Claude Code (mcp__<сервер>__<инструмент>). */
export const DELEGATE_TOOL = 'mcp__perimeter__delegate_to_agent';
/** Возможность хоста в ack на hello (packages/engine-host/src/driver.ts · DELEGATE_FEATURE): делегирование включено — раздел «Субагенты» и карточки делегирования. */
export const DELEGATE_FEATURE = 'delegate';

/** Режимы разрешений воркера — те, что принимает cmd:delegate.settings.set (DELEGATE_MODES хоста), подписи как в бете. */
export const DELEGATE_MODES: ReadonlyArray<[string, string, string]> = [
  ['default', 'Спрашивать', 'каждое действие — с разрешения'],
  ['acceptEdits', 'Правки без спроса', 'файлы правит сам, команды — с разрешения'],
  ['plan', 'План', 'только читает и предлагает план'],
  ['auto', 'Авто', 'классификатор решает сам; на шлюзах может отказывать в действиях — тогда «Правки без спроса»'],
  ['dontAsk', 'Не спрашивать', 'опасное — не делает само, остальное — без вопросов'],
  ['bypassPermissions', 'Без ограничений', 'никаких вопросов вообще — опасно: rm -rf и push пройдут молча'],
];
export const modeLabel = (id: string | null | undefined): string => DELEGATE_MODES.find(([k]) => k === id)?.[1] ?? (id ?? '—');

const asObj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Аргументы вызова: имя воркера (нет — «сабагент», как его назовёт хост), аккаунт (нет — как у родителя), задача — первая строка не длиннее 120 знаков для строки шага. */
export function delegateArgsOf(input: unknown): { name: string; account?: string; prompt: string } {
  const i = asObj(input) ?? {};
  const prompt = str(i['prompt']);
  const account = str(i['account']).trim();
  return { name: str(i['name']).trim() || 'сабагент', prompt, ...(account ? { account } : {}) };
}

/** Текст результата MCP-инструмента (CallToolResult: content-блоки) или строки — для разворота и для id воркера. */
export function contentText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (Array.isArray(result)) return result.map((b) => str(asObj(b)?.['text'])).filter(Boolean).join('\n\n');
  const r = asObj(result);
  if (r && Array.isArray(r['content'])) return contentText(r['content']);
  return '';
}

/** id сессии воркера из слов инструмента («… — сессия <id>.» в tool_result, «· сессия <id>» в шапке итога); нет — undefined. */
export function delegateWorkerId(text: string): string | undefined {
  const m = /сессия ([0-9a-f-]{36})/i.exec(text);
  return m && UUID.test(m[1]!) ? m[1]! : undefined;
}

/**
 * Живая фаза воркера карточки: по статусу вызова, строке воркера в списке (состояние его сессии) и тому, пришёл ли
 * его итог в ленту. Вызов идёт — воркера ещё нет (starting); отказ хоста — refused; воркера нет в списке (удалён) —
 * по итогу: answered или idle. Остановленный человеком ход хост тоже закрывает итогом (пустой текст — как в бете):
 * строка воркера помнит «interrupted» — карточка честно говорит «остановлен», а не «ответил».
 */
export function delegatePhase(status: FeedDelegate['status'], worker: SessionRow | undefined, answered: boolean): FeedDelegate['phase'] {
  if (status === 'running') return 'starting';
  if (status === 'error') return 'refused';
  if (answered) return worker?.hubState === 'interrupted' ? 'stopped' : 'answered';
  if (!worker) return 'idle';
  switch (worker.hubState) {
    case 'error': case 'dead': return 'down';
    case 'creating': case 'initializing': case 'working': return 'running';
    case 'waiting_permission': case 'waiting_input': return 'waiting';
    case 'interrupted': return 'stopped';
    default: return 'idle';
  }
}

/** Подпись фазы в карточке; сессия воркера удалена без итога — «удалён». */
export function phaseLabel(phase: FeedDelegate['phase'], gone = false): string {
  switch (phase) {
    case 'starting': return 'запускает…';
    case 'refused': return 'не запущен';
    case 'running': return 'идёт';
    case 'waiting': return 'ждёт разрешения';
    case 'answered': return 'ответил';
    case 'stopped': return 'остановлен';
    case 'idle': return gone ? 'удалён' : 'спокоен';
    case 'down': return 'упал';
  }
}

/** Воркер, которого можно остановить («Стоп»): идёт или ждёт разрешения. */
export const canStop = (phase: FeedDelegate['phase']): boolean => phase === 'running' || phase === 'waiting';

/**
 * Итог воркера из внутренней реплики родителю (workerDoneText хоста):
 * `[воркер «<имя>» · <аккаунт> · <N> с · ходов <K> · сессия <id>]` + текст итога (+ строка «Правки воркера: …»).
 * Аккаунт может содержать « · » («z.ai · GLM — zai») — хвост разбираем справа. Не формат воркера — null.
 */
export function parseWorkerResult(text: string): Omit<FeedWorkerResult, 'kind' | 'id'> | null {
  const m = /^\[воркер «(.+?)» · (.+)\](?:\n([\s\S]*))?$/.exec(text);
  if (!m) return null;
  const parts = m[2]!.split(' · ');
  let workerId: string | undefined;
  let turns: number | undefined;
  let secs: number | undefined;
  const last = parts.at(-1) ?? '';
  if (/^сессия [0-9a-f-]{36}$/i.test(last)) { workerId = delegateWorkerId(last); parts.pop(); }
  if (/^ходов \d+$/.test(parts.at(-1) ?? '')) turns = Number(parts.pop()!.slice(6));
  if (/^\d+ с$/.test(parts.at(-1) ?? '')) secs = Number(parts.pop()!.slice(0, -2));
  const account = parts.join(' · ');
  let body = m[3] ?? '';
  let changes: FeedWorkerResult['changes'];
  const ci = body.lastIndexOf('\nПравки воркера: ');
  if (ci >= 0) {
    const summary = body.slice(ci + 1);
    body = body.slice(0, ci);
    changes = { summary, ...(branchOf(summary) ? { branch: branchOf(summary) } : {}) };
  }
  return {
    name: m[1]!, account, ...(secs !== undefined ? { secs } : {}), ...(turns !== undefined ? { turns } : {}),
    ...(workerId !== undefined ? { workerId } : {}), text: body, ...(changes ? { changes } : {}),
    ...(/^(воркер упал: |воркер остановлен до завершения хода)/.test(body) ? { failed: true } : {}),
    ...(/^Воркер работает дольше обычного/.test(body) ? { pending: true } : {}),
  };
}

/** Ветка воркера из сводки правок («… в ветке perimeter/w-abc12345 — забрать в проект: git merge …»). */
export function branchOf(summary: string): string | undefined {
  return /в ветке (\S+)/.exec(summary)?.[1];
}

/** Шапка итога воркера: «Итог воркера «ремонт» · z.ai · 42 с · ходов 3». */
export function workerResultTitle(r: Pick<FeedWorkerResult, 'name' | 'account' | 'secs' | 'turns'>): string {
  const parts = [r.account, r.secs !== undefined ? `${r.secs} с` : '', r.turns !== undefined ? `ходов ${r.turns}` : ''].filter(Boolean);
  return `Итог воркера «${r.name}»${parts.length ? ` · ${parts.join(' · ')}` : ''}`;
}

/** Аккаунт воркера подписью: имя профиля → displayName профиля («name»), незнакомое — как есть. */
export function accountLabel(account: string | undefined, profiles: ReadonlyArray<{ name: string; displayName?: string }>): string {
  if (!account) return 'как у родителя';
  const p = profiles.find((x) => x.name === account);
  return p?.displayName ?? account;
}
