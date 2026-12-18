// Перенос сессии между серверами (этап 2, Э2-7): чистая механика поверх lib/client.ts — состояния экрана здесь
// нет, только кадры, прогресс и ошибки словами. Источник отдаёт транскрипт кусками через ручку (cmd:session.export.begin
// → read → release), цель принимает кусками (cmd:session.import.begin → chunk → commit); пульт — курьер: прочитал
// кусок с источника → отправил тот же кусок цели, в памяти один кусок (≤ 128 КБ), транскрипт — до 1 ГиБ. Кадры —
// packages/protocol/src/frames.v2.ts; семантика и коды — packages/engine-host/README.md («Перенос сессий между
// серверами»). Источник помечает сессию «переехала → <цель>» уже на export.begin, поэтому отказы цели после этого
// — словами «сессия на источнике в архиве, перенесите ещё раз»; патч правок — только на ту же базу: PATCH_BASE_MISMATCH
// — не провал, а повтор без патча и предупреждение (сессия перенесена, правки — нет).
import { TRANSFER_CHUNK_MAX, type EffortLevel, type ExportMeta, type SessionSummaryV2 } from '@perimeter/protocol';
import { ClientError, type ClientFrame } from './client';

export type TransferCmd = (frame: ClientFrame, o?: { timeoutMs?: number }) => Promise<ClientFrame>;

/** Одна сторона переноса: команды хаба (как HubClient.cmd), возможности из ack на hello, право администратора (локальному соединению — все) и метка среды. */
export interface TransferSide {
  name: string;
  features: readonly string[];
  admin: boolean;
  cmd: TransferCmd;
}

/** Что заводится на цели сверх слов источника: проект (id на цели; «Без проекта» — не слать), профиль — только по выбору (на цели может не быть), модель — по выбору (нет на цели — не слать, цель возьмёт дефолт проекта/аккаунта). */
export interface TransferTargetSpec { projectId?: string; profile?: string; model?: string; permissionMode?: string; effort?: string }

export interface TransferProgress {
  /** export — начало на источнике (копия файла); read — прочитан кусок; write — цель приняла кусок; commit — цель заводит сессию */
  phase: 'export' | 'read' | 'write' | 'commit';
  /** байт прошло из total */
  bytes: number;
  total: number;
}

export interface TransferResult {
  /** id сессии на цели (новый) */
  sessionId: string;
  /** сводка с цели: остывшая (dead) с movedFrom */
  session: SessionSummaryV2;
  bytes: number;
  /** словами: правки не поехали (ветки разошлись / тяжёлые / не легли), новые файлы вне git */
  warnings: string[];
  /** перенос пришлось повторить без патча правок */
  withoutPatch: boolean;
}

/** Отказ переноса — уже словами (по коду и стороне); code — код хаба/хоста или свой, detail — что сказал сервер. */
export class TransferError extends Error {
  constructor(readonly code: string, message: string, readonly side: 'from' | 'to' | null = null, readonly detail = '') {
    super(message);
    this.name = 'TransferError';
  }
}

/** Начало экспорта копирует файл (до 1 ГиБ), commit на цели переписывает транскрипт и кладёт патч — им минуты; куски — обычная команда с запасом. */
export const TRANSFER_BEGIN_TIMEOUT_MS = 10 * 60_000;
export const TRANSFER_CHUNK_TIMEOUT_MS = 60_000;
/** Возможность сервера (ack на hello), без которой перенос невозможен — объявляет хост (host.attach.features). */
export const TRANSFER_FEATURE = 'session.transfer';

/** Сколько прошло: «256 КБ», «1,4 МБ», «0 байт». */
export function bytesText(n: number): string {
  if (n < 1024) return `${n} байт`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} КБ`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} ГБ`;
}

/** Строка прогресса: этап словами с именами сред и байты. */
export function transferProgressText(p: TransferProgress, from: string, to: string): string {
  const part = p.total > 0 ? ` · ${bytesText(Math.min(p.bytes, p.total))} из ${bytesText(p.total)}` : '';
  switch (p.phase) {
    case 'export': return `Готовлю на «${from}»…`;
    case 'read': return `Читаю с «${from}»${part}`;
    case 'write': return p.bytes >= p.total ? `Пишу на «${to}» · ${bytesText(p.total)}` : `Пишу на «${to}»${part}`;
    case 'commit': return `Завожу сессию на «${to}»…`;
  }
}

/** Байтов в base64-куске без декодирования: паддинг «=» байтов не несёт. */
export const bytesOfBase64 = (b64: string): number => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);

const dataOf = (f: ClientFrame | null | undefined): Record<string, unknown> => (f && typeof f === 'object' && f['data'] && typeof f['data'] === 'object' ? (f['data'] as Record<string, unknown>) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);
const cap = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** Падежи стороны для фраз: «источник «X»», «на источнике», «с источником», «ответ источника»; цель — женского рода. */
const FORMS = {
  from: { nom: 'источник', on: 'на источнике', with: 'с источником', gen: 'источника' },
  to: { nom: 'цель', on: 'на цели', with: 'с целью', gen: 'цели' },
} as const;
type SideKind = 'from' | 'to';
const who = (side: TransferSide, k: SideKind, f: keyof typeof FORMS['from']): string => `${FORMS[k][f]} «${side.name}»`;

/** Отказ словами: коды хаба/хоста — по семантике беты (README хоста), транспорт — по коду клиента (TIMEOUT, CLOSED, blocked). */
export function transferWords(code: string, raw: string, side: TransferSide, k: SideKind): string {
  const msg = raw.replace(/^[A-Z_]+: /, '').trim();
  const tail = msg && !msg.endsWith('.') ? `${msg}.` : msg;
  switch (code) {
    case 'SESSION_BUSY': return 'Сессия работает — дождитесь конца хода и перенесите снова.';
    case 'SESSION_NOT_FOUND': return 'Сессии больше нет на источнике — обновите список.';
    case 'EMPTY_SESSION': return 'У сессии ещё нет истории — переносить нечего.';
    case 'NO_TRANSCRIPT': return `Транскрипт сессии не читается ${who(side, k, 'on')}${msg ? `: ${tail}` : '.'}`;
    case 'LIMIT': return `Слишком много одновременных переносов ${who(side, k, 'on')} — повторите через минуту.`;
    case 'UNKNOWN_PROJECT': return `Такого проекта нет ${who(side, k, 'on')} — выберите другой или создайте его заранее в «Проектах» той среды.`;
    case 'UNKNOWN_PROFILE': return `Такого профиля нет ${who(side, k, 'on')} — выберите другой или оставьте профиль по умолчанию.`;
    case 'PATCH_BASE_MISMATCH': return 'Ветки разошлись: база правок источника не совпала с HEAD цели.';
    case 'PATCH_FAILED': return `Патч правок не лёг ${who(side, k, 'on')}${msg ? `: ${tail}` : '.'}`;
    case 'SIZE_MISMATCH': return `Транскрипт пришёл ${who(side, k, 'on')} не целиком (размер не сошёлся) — повторите перенос.`;
    case 'SHA256_MISMATCH': return `Транскрипт пришёл ${who(side, k, 'on')} битым (контрольная сумма не сошлась) — повторите перенос.`;
    case 'HANDLE_UNKNOWN': case 'HANDLE_EXPIRED': return 'Ручка переноса истекла (60 минут) или уже отпущена — повторите перенос.';
    case 'IMPORT_FAILED': return `${cap(who(side, k, 'nom'))} не приняла сессию${msg ? `: ${tail}` : '.'}`;
    case 'UNSUPPORTED': return `${cap(who(side, k, 'nom'))} не умеет перенос сессий кусками (старая версия Perimeter v2).`;
    case 'UNAUTHORIZED': return `Нет права администратора ${who(side, k, 'on')} — перенос доступен окну приложения.`;
    case 'TIMEOUT': return `${cap(who(side, k, 'nom'))} не ответил${k === 'to' ? 'а' : ''} вовремя — связь медленная. Попробуйте ещё раз.`;
    case 'CLOSED': return `Соединение ${who(side, k, 'with')} оборвалось — попробуйте ещё раз.`;
    case 'no-key': case 'unauthorized': case 'revoked': case 'pair-failed': return `Соединения ${who(side, k, 'with')} нет — устройство не спарено или ключ не принят.`;
    default: return msg || `Ошибка переноса (${code}).`;
  }
}

/** Любая ошибка переноса — словами (для тоста и формы): TransferError уже словами, отмена — «отменён», прочее — как есть. */
export function transferErrorText(e: unknown): string {
  if (e instanceof TransferError) return e.message;
  if (e instanceof Error && e.name === 'AbortError') return 'Перенос отменён.';
  return String((e as Error)?.message ?? e);
}

class Aborted extends TransferError {
  constructor() { super('ABORTED', 'Перенос отменён — сессия на источнике осталась в архиве с пометкой «переехала»; её можно перенести снова.'); }
}
const throwIfAborted = (signal?: AbortSignal): void => { if (signal?.aborted) throw new Aborted(); };

/** Команда, которую можно прервать отменой: промис команды при этом не ждём (ответ придёт и уйдёт в никуда), отказ команды погашен. */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) { p.catch(() => undefined); reject(new Aborted()); return; }
    const onAbort = (): void => reject(new Aborted());
    signal.addEventListener('abort', onAbort, { once: true });
    p.then((v) => { signal.removeEventListener('abort', onAbort); resolve(v); }, (e: unknown) => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
}

/** Шаг переноса: отказ стороны (ok: false, транспорт) — TransferError словами с этой стороной; отмена — сразу, не дожидаясь ответа. */
async function step<T>(side: TransferSide, k: SideKind, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await abortable(fn(), signal);
  } catch (e) {
    if (e instanceof TransferError) throw e;
    if (e instanceof ClientError) throw new TransferError(e.code, transferWords(e.code, e.message, side, k), k, e.message.replace(/^[A-Z_]+: /, '').trim());
    const msg = String((e as Error)?.message ?? e);
    throw new TransferError('ERROR', `Не получилось ${k === 'from' ? `прочитать с ${who(side, k, 'gen')}` : `отправить на ${who(side, k, 'gen')}`}: ${msg}${msg.endsWith('.') ? '' : '.'}`, k, msg);
  }
}

/** Обе стороны до первого кадра: возможность session.transfer и право admin — иначе сессия источника уйдёт в архив без цели. */
function requireTransfer(side: TransferSide, k: SideKind): void {
  if (!side.features.includes(TRANSFER_FEATURE)) throw new TransferError('NO_TRANSFER', `${cap(who(side, k, 'nom'))} не умеет перенос сессий (Perimeter v2 старой версии).`, k);
  if (!side.admin) throw new TransferError('NO_ADMIN', `Нужно право администратора ${who(side, k, 'on')} — перенос доступен из окна приложения.`, k);
}

/**
 * Перенести сессию: export.begin (источник копирует транскрипт под ручку и архивирует сессию с пометкой «переехала →
 * to.name») → кусками read → chunk, пока не eof → commit (цель заводит остывшую сессию с movedFrom = from.name) →
 * release. Правки источника едут патчем только на ту же базу; PATCH_BASE_MISMATCH / PATCH_FAILED на цели — повтор без
 * патча и предупреждение. Отмена (signal) и любой провал — release на источнике (файл ручки не висит до таймаута).
 */
export async function transferSession(o: { from: TransferSide; to: TransferSide; sessionId: string; target: TransferTargetSpec; onProgress?: (p: TransferProgress) => void; signal?: AbortSignal }): Promise<TransferResult> {
  const { from, to } = o;
  const progress = (phase: TransferProgress['phase'], bytes: number, total: number): void => o.onProgress?.({ phase, bytes, total });
  requireTransfer(from, 'from');
  requireTransfer(to, 'to');
  throwIfAborted(o.signal);

  progress('export', 0, 0);
  const begin = dataOf(await step(from, 'from', () => from.cmd({ type: 'cmd:session.export.begin', sessionId: o.sessionId, to: to.name }, { timeoutMs: TRANSFER_BEGIN_TIMEOUT_MS }), o.signal));
  const handle = str(begin['handle']);
  const bytes = int(begin['bytes']);
  const sha256 = str(begin['sha256']);
  const meta = (begin['meta'] ?? {}) as Partial<ExportMeta>;
  if (!handle || bytes === undefined || bytes === 0 || !sha256 || typeof meta.name !== 'string' || meta.name === '' || typeof meta.claudeSessionId !== 'string') {
    throw new TransferError('BAD_REPLY', `Ответ ${who(from, 'from', 'gen')} не той формы: нет ручки, размера, суммы или слов сессии`, 'from');
  }
  // сессия источника с этого момента архивная: ручку отпускаем при любом исходе
  const srcChunk = Math.max(1, Math.min(int(begin['chunkMax']) ?? TRANSFER_CHUNK_MAX, TRANSFER_CHUNK_MAX));
  const patch = str(begin['patch']);
  const headCommit = str(begin['headCommit']) ?? null;
  const untracked = Array.isArray(begin['untracked']) ? (begin['untracked'] as unknown[]).filter((x): x is string => typeof x === 'string' && x !== '') : [];
  const warnings: string[] = [];
  if (begin['patchOmitted'] === true) warnings.push('Незакоммиченные правки тяжелее 12 МиБ — не поехали.');
  if (untracked.length > 0) warnings.push(`Новые файлы вне git не поехали (патчем их не возят): ${untracked.slice(0, 5).join(', ')}${untracked.length > 5 ? ` и ещё ${untracked.length - 5}` : ''}.`);
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    await from.cmd({ type: 'cmd:session.export.release', handle }).catch(() => undefined);
  };

  /** Цель: import.begin словами источника (проект, профиль, модель — по выбору в диалоге) → куски → commit. withPatch — везти правки источника. */
  const run = async (withPatch: boolean): Promise<{ sessionId: string; session: SessionSummaryV2 }> => {
    const spec: ClientFrame = {
      type: 'cmd:session.import.begin',
      name: meta.name, claudeSessionId: meta.claudeSessionId, bytes, sha256,
      ...(o.target.projectId !== undefined ? { projectId: o.target.projectId } : {}),
      ...(o.target.model !== undefined ? { model: o.target.model } : {}),
      ...(o.target.profile !== undefined ? { profile: o.target.profile } : {}),
      // режим и усилие — настройки харнеса, действуют на любом сервере: выбор в диалоге, иначе — источника
      ...(o.target.permissionMode !== undefined ? { permissionMode: o.target.permissionMode } : str(meta.permissionMode) !== undefined ? { permissionMode: meta.permissionMode } : {}),
      ...(o.target.effort !== undefined ? { effort: o.target.effort as EffortLevel } : meta.effort !== undefined ? { effort: meta.effort } : {}),
      ...(meta.ultracode === true ? { ultracode: true } : {}),
      ...(withPatch && patch !== undefined ? { patch, ...(headCommit !== null ? { baseCommit: headCommit } : {}) } : {}),
      ...(untracked.length > 0 ? { untracked } : {}),
      movedFrom: from.name,
    };
    const ib = dataOf(await step(to, 'to', () => to.cmd(spec, { timeoutMs: TRANSFER_BEGIN_TIMEOUT_MS }), o.signal));
    const importHandle = str(ib['handle']);
    if (!importHandle) throw new TransferError('BAD_REPLY', `Ответ ${who(to, 'to', 'gen')} не той формы: нет ручки приёма`, 'to');
    const len = Math.max(1, Math.min(srcChunk, int(ib['chunkMax']) ?? TRANSFER_CHUNK_MAX));
    let offset = 0;
    while (offset < bytes) {
      throwIfAborted(o.signal);
      const piece = dataOf(await step(from, 'from', () => from.cmd({ type: 'cmd:session.export.read', handle, offset, length: Math.min(len, bytes - offset) }, { timeoutMs: TRANSFER_CHUNK_TIMEOUT_MS }), o.signal));
      const data = str(piece['data']);
      if (!data) throw new TransferError('BAD_REPLY', `Источник отдал пустой кусок на ${bytesText(offset)} из ${bytesText(bytes)}`, 'from');
      const got = bytesOfBase64(data);
      progress('read', offset + got, bytes);
      const r = dataOf(await step(to, 'to', () => to.cmd({ type: 'cmd:session.import.chunk', handle: importHandle, data }, { timeoutMs: TRANSFER_CHUNK_TIMEOUT_MS }), o.signal));
      const received = int(r['received']);
      if (received === undefined || received > bytes) throw new TransferError('BAD_REPLY', `Ответ ${who(to, 'to', 'gen')} не той формы: нет счётчика принятых байт`, 'to');
      if (received !== offset + got) throw new TransferError('SIZE_MISMATCH', `Цель приняла ${bytesText(received)} из ${bytesText(offset + got)} отправленных — повторите перенос.`, 'to');
      offset = received;
      progress('write', offset, bytes);
      if (piece['eof'] === true) break;
    }
    if (offset !== bytes) throw new TransferError('SIZE_MISMATCH', `Источник отдал ${bytesText(offset)} из ${bytesText(bytes)} — файл изменился во время переноса. Повторите.`, 'from');
    progress('commit', bytes, bytes);
    throwIfAborted(o.signal);
    const commit = dataOf(await step(to, 'to', () => to.cmd({ type: 'cmd:session.import.commit', handle: importHandle }, { timeoutMs: TRANSFER_BEGIN_TIMEOUT_MS }), o.signal));
    const sessionId = str(commit['sessionId']);
    const session = commit['session'];
    if (!sessionId || !session || typeof session !== 'object') throw new TransferError('BAD_REPLY', `Ответ ${who(to, 'to', 'gen')} не той формы: нет перенесённой сессии`, 'to');
    return { sessionId, session: session as SessionSummaryV2 };
  };

  try {
    let res: { sessionId: string; session: SessionSummaryV2 };
    let withoutPatch = false;
    try {
      res = await run(true);
    } catch (e) {
      if (patch === undefined || !(e instanceof TransferError) || (e.code !== 'PATCH_BASE_MISMATCH' && e.code !== 'PATCH_FAILED')) throw e;
      // сессия важнее правок: ещё раз без патча, а о правках — предупреждением в итоге
      withoutPatch = true;
      warnings.unshift(e.code === 'PATCH_BASE_MISMATCH'
        ? 'Ветки разошлись (HEAD цели не совпал с базой правок источника): незакоммиченные правки не перенесены, сессия — перенесена.'
        : `Незакоммиченные правки не перенесены (${e.detail || 'патч не лёг на файлы цели'}), сессия — перенесена.`);
      throwIfAborted(o.signal);
      res = await run(false);
    }
    await release();
    return { ...res, bytes, warnings, withoutPatch };
  } catch (e) {
    await release();
    throw e;
  }
}
