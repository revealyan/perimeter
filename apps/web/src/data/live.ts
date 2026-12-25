// Источник живых данных пульта (срез 2, шаг 3, часть 2): сводки хаба → строки списка сессий, элементы ленты хаба →
// записи пульта, команды пульта → команды хаба. Поверх транспорта (lib/client.ts) — сам сокет не держит; состояние
// пульта (открытая сессия, карточки) — не его дело, он только хранит то, что пришло, и уведомляет подписчиков.
// Формы кадров — docs/design/v2/protocol-v2.md §5–§7; типы элементов — @perimeter/protocol.
// Проекты среды (этап 2, Э2-5): список — cmd:project.list при подключении и event:projects; сессии группируются по
// projectId сводки; создание/переименование/удаление, inspect, storage — методами источника (права проверяет хаб).
// После обрыва соединения список перечитывается сам: готовность клиента вернулась с новым поколением — снова start().
// Панели (этап 3, Э3-1): файлы, git, порты, нагрузка — исполняет хост движков (кадры v1 беты); источник только
// вызывает команды и разбирает ответы (lib/panels.ts), права — по таблице протокола (чтение).
// Терминал (Э3-2) — панель с потоком: termOpen/termAttach/termInput/termResize/termClose/termList — команды хосту,
// события event:term.output/exit (seq 0, без sessionId — мимо потока сессий) разносятся подписчикам onTerm(termId)
// прямо в xterm карточки, минуя состояние React; пришедшее до подписки — копится и отдаётся при onTerm.
// Браузер (Э3-3) — та же схема: rbOpen/Attach/Ack/Navigate/Input/Resize/Close/List, события event:rb.frame/state/exit —
// подписчикам onRb(rbId) (кадр — прямо в <img> карточки, без рендера), пришедшее до подписки копится (последний кадр).
// Уведомления (Э3-7c): сигналы хаба (итог хода, карточка разрешения, смерть движка — protocol-v2 §4.2, всем без подписки)
// уходят подписчикам onSignal (lib/notify.ts решает: тост, уведомление ОС) мимо состояния React; пришедшие до подписки
// копятся и отдаются первому.
// Аккаунты (этап 3.5, ЭП-4): список с полными сведениями хоста — cmd:profile.list (реестр) + cmd:profile.models по каждому
// (profileInfo: ключ …ABCD, вход, лимиты, модели), дальше ведётся event:profiles; команды cmd:profile.add/update/remove/check,
// login.start/code/cancel, token.start/take, models, usage — методами источника (права — по таблице протокола: чтение
// моделей и лимитов — read, остальное — admin); лимиты — cmd:profile.usage и event:usage; ходы входа — event:profile.login
// по loginId (диалог «Подписка Claude» ждёт их через loginOf). Ключ уходит только в кадре команды — в состоянии не остаётся.
// MCP (этап 3.5, ЭП-5): общий список среды — cmd:mcp.shared (check — статусы, до минуты; без проверки известные статусы
// не затираются) и event:mcp (перечитать); команды add/remove/toggle/shared.add/shared.remove/preset/catalog.search/login.start —
// методами источника; значения заголовков и переменных — только в кадре, в состоянии не остаются.
// Лента (Э3-5, принцип «лента не тормозит»): элементы сессии — неизменяемые (дельта — новый объект элемента), по
// порядку рождения с индексом по id; feed(sessionId) — записи пульта из кэша, пока версия ленты (feedStamp) не
// изменилась — та же ссылка массива,React не перерисовывает соседние блоки; записи кэшируются по экземпляру элемента
// (изменился один — пересоздалась одна запись). Уведомление подписчиков говорит, что изменилось: список строк или
// ленты каких сессий — чужой поток открытую ленту не трогает. История — страницами (cmd:feed.page) кверху по курсору
// снапшота; обрезанное до превью — кусками cmd:feed.item (feedPart); очередь реплик — по статусу элемента user.
import { delegateSettingsSchema, deviceListDataSchema, devicePairDataSchema, rbInputSchema, SERVER_SETTINGS_FEATURE, type DelegateSettings, type DeviceInfo, type DevicePairData, type DeviceRight, type EventDevicePair, type FeedItem as HubItem, type FeedItemOf, type ProjectInfoFrame, type QueuedMessageV2, type RbInput, type SearchData, type SearchKind as HubSearchKind, type ServerSettings, type ServerSettingsPatch, type SessionSummaryV2, type UsageInfo } from '@perimeter/protocol';
import type { ClientFrame, ClientState, HelloDevice, HubClient, ModelInfo, PoolStats, ProfileInfo, ServerInfo, HarnessInfo } from '../lib/client';
import { ClientError, parseServerSettings } from '../lib/client';
import { ACCOUNTS_FEATURE, parseKeyCheck, parseLoginEvent, parseProfileList, parseProfileOf, parseUsage, parseUsageData, type AddDraft, type KeyCheck, type KeyDraft, type LoginEvent, type ProfilePatch } from '../lib/accounts';
import { MCP_FEATURE, parseMcpCatalog, parseMcpPreset, parseMcpServers, parseMcpShared, parseResults, type McpCatalogEntry, type McpConfig, type McpServer, type McpShared, type McpSharedResult } from '../lib/mcp';
import { KEYS_FEATURE, parseCreatedKey, parseGithubCheck, parseServerKeys, type GithubCheck, type ServerKey } from '../lib/keys';
import { keepKnownStatuses } from '../lib/mcpStatus';
import type { TransferSide } from '../lib/transfer';
import type { DiffLine, Env, FeedDelegate, FeedItem as ConsoleItem, FeedPermission, FeedStep, FeedSteps, FeedText, FeedWorkerResult, SessionRow, SessionState as RowState } from './types';
import { parseProject, parseProjects, parseStorage, type CreateData, type CreateQuery, type InspectData, type InspectQuery, type ScanData, type StorageInfo } from '../lib/projects';
import { parseSearch, SEARCH_FEATURE } from '../lib/search';
import { FS_READ_MAX_BYTES, parseFsList, parseFsRead, parseGitStatus, parsePorts, parseRbEvent, parseRbInfo, parseRbList, parseSysStats, parseTermAttach, parseTermEvent, parseTermInfo, parseTermList, type FsList, type FsRead, type GitStatus, type ListenPort, type RbEvent, type RbInfo, type SysStats, type TermAttached, type TermEvent, type TermInfo } from '../lib/panels';
import { signalOf, type Signal } from '../lib/notify';
import { rich } from '../lib/rich';
import { paragraphsOf } from '../lib/markdown';
import { diffOf, previewText, sec, stepResult, stepResultText, stepTarget, toolLabel } from '../lib/steps';
import { contentText, delegateArgsOf, delegatePhase, delegateWorkerId, DELEGATE_FEATURE, DELEGATE_TOOL, parseWorkerResult } from '../lib/delegate';
import type { Token } from '../lib/markdown';

type Transport = Pick<HubClient, 'cmd' | 'subscribe' | 'unsubscribe' | 'lastSeq'> & Partial<Pick<HubClient, 'state' | 'onState' | 'rights' | 'device' | 'features' | 'server' | 'pool' | 'models' | 'defaultModel' | 'profiles' | 'harnesses' | 'settings'>>;

/** Клон git может идти минутами — создание проекта ждёт дольше обычной команды (хаб даёт клону 10 минут). */
export const PROJECT_CREATE_TIMEOUT_MS = 11 * 60_000;
/** Список не получен при готовом соединении (таймаут) — повтор с паузой, не больше стольких раз. */
const START_RETRIES = 5;
/** События терминала, пришедшие раньше подписки onTerm (ответ open/attach ещё не разобран): копим не больше стольких. */
const TERM_EARLY_MAX = 64;
/** События браузера, пришедшие раньше подписки onRb: кадры тяжёлые — держим последний, state — последний, exit — всегда. */
const RB_EARLY_MAX = 8;
/** Сигналы уведомлений, пришедшие раньше подписки onSignal (пульт монтируется раньше хаба — редко): копим и отдаём первому. */
const SIGNAL_EARLY_MAX = 32;
/** Печать копится в элементе до превью текста (16 КБ, как режет проектор) — дальше дельты глотаются, блок придёт элементом. */
const DELTA_TEXT_MAX = 16 * 1024;
/** Живой вывод команды (хвост) — столько строк держим в элементе. */
const OUTPUT_TAIL = 4000;
/** Страница истории — максимум по протоколу. */
const PAGE_LIMIT = 200;

/** Как пульт вошёл: локальное соединение (туннель, стенд) — все права; снаружи — по ключу устройства или никак. */
export type AccessState = 'local' | 'connecting' | 'ready' | 'offline' | 'no-key' | 'unauthorized' | 'revoked';

/** Состояние сессии хаба → значок строки списка. */
const ROW_STATE: Record<string, RowState> = {
  creating: 'load', initializing: 'load', idle: 'idle', working: 'run', waiting_permission: 'wait', waiting_input: 'wait',
  interrupted: 'idle', error: 'idle', dead: 'idle',
};

const paragraphs = (text: string): InlineParas => rich(...text.split(/\n{2,}/).map((p) => p.trim()).filter((p) => p !== ''));
type InlineParas = ReturnType<typeof rich>;

/** Карточка разрешения с её id запроса — ответ уйдёт по нему. */
export interface PendingPermission extends FeedPermission { requestId: string }

/** Абзацы текста агента: пустые строки между абзацами; в ленте пульта абзац — массив частей. */
export { paragraphs };

/** Что изменилось в источнике: строки списка и/или ленты перечисленных сессий (пусто — только состояние соединения). */
export interface Change { rows: boolean; feeds: string[] }

type ToolItem = FeedItemOf<'tool'>;

/** Кэш записей по экземпляру элемента: изменился элемент (новый объект) — пересоздаётся его запись, соседи — те же ссылки. */
interface QueueBind { id: string; sent: boolean }
const textCache = new WeakMap<object, { rec: ConsoleItem; endTs?: number; queueId?: string; queueSent?: boolean }>();
const stepsCache = new WeakMap<object, { first: ToolItem; count: number; rec: FeedSteps }>();
const otherCache = new WeakMap<object, ConsoleItem>();

/** Карточка делегирования (ЭП-2) — по экземпляру элемента и живому состоянию воркера: изменилась только фаза — пересоздалась одна запись. */
const delegateCache = new WeakMap<object, { key: string; rec: FeedDelegate }>();
/**
 * Вызов delegate_to_agent → карточка делегирования (вне группы шагов): воркер, аккаунт, задача, текст результата и
 * живая фаза воркера — по его строке в списке (состояние сессии) и тому, пришёл ли его итог в ленту. id воркера —
 * из слов результата («… — сессия <id>»): вызов идёт или отказ — воркера нет.
 */
function delegateOf(it: ToolItem, worker: SessionRow | undefined, answered: boolean): FeedDelegate {
  const status = it.data.status;
  const result = contentText(it.data.result);
  const workerId = status === 'done' ? delegateWorkerId(result) : undefined;
  const phase = delegatePhase(status, worker, answered);
  const key = `${status}:${workerId ?? ''}:${worker?.hubState ?? ''}:${answered}`;
  const hit = delegateCache.get(it);
  if (hit && hit.key === key) return hit.rec;
  const args = delegateArgsOf(it.data.input);
  const rec: FeedDelegate = {
    kind: 'delegate', id: it.id, name: args.name, prompt: args.prompt, status, phase,
    ...(args.account !== undefined ? { account: args.account } : {}), ...(result !== '' ? { result } : {}),
    ...(workerId !== undefined ? { workerId, ...(worker === undefined ? { gone: true } : {}) } : {}),
  };
  delegateCache.set(it, { key, rec });
  return rec;
}

/** Запись служебного элемента (ход, ошибка, сжатие, notice) — по экземпляру элемента, как у текста. */
function cachedRec(it: HubItem, make: () => ConsoleItem): ConsoleItem {
  const hit = otherCache.get(it);
  if (hit) return hit;
  const rec = make();
  otherCache.set(it, rec);
  return rec;
}

type TextItem = Extract<HubItem, { kind: 'user' | 'text' | 'thinking' }>;
function textRec(it: TextItem, endTs: number | undefined, queue: QueueBind | undefined): ConsoleItem {
  const hit = textCache.get(it);
  if (hit && hit.endTs === endTs && hit.queueId === queue?.id && hit.queueSent === queue?.sent) return hit.rec;
  const text = String(it.data.text);
  const base = { id: it.id, md: text, paragraphs: paragraphsOf(text), truncated: it.data.truncated === true ? true : undefined, typing: undefined };
  let rec: ConsoleItem;
  if (it.kind === 'user') {
    rec = { kind: 'you', ...base, images: it.data.images, status: it.data.status === 'queued' ? 'queued' : 'sent', queueId: queue?.id, queueSent: queue?.sent };
  } else if (it.kind === 'thinking') {
    rec = { kind: 'think', ...base, durationMs: endTs !== undefined && it.ts > 0 && endTs > it.ts ? endTs - it.ts : undefined };
  } else rec = { kind: 'agent', ...base };
  const clean = (r: ConsoleItem): ConsoleItem => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)) as ConsoleItem;
  rec = clean(rec);
  textCache.set(it, { rec, endTs, queueId: queue?.id, queueSent: queue?.sent });
  return rec;
}

function stepOf(it: ToolItem): FeedStep {
  const d = it.data;
  const edit = d.edit;
  // ввод вызова ещё печатается (дельты input_json): заготовка шага с именем инструмента — «Запись · готовит… · идёт»
  const preparing = typeof d.input === 'object' && d.input !== null && (d.input as { preparing?: true }).preparing === true;
  const input = preparing ? undefined : d.input;
  const status = d.status;
  const res: FeedStep['res'] = [];
  if (edit) {
    if (edit.added) res.push([`+${edit.added}`, 'add']);
    if (edit.removed) res.push([`−${edit.removed}`, 'del']);
  }
  if (!edit || status !== 'done') res.push(...stepResult(d.tool, input, d.result, status, d.durationMs));
  const view = preparing ? {} : stepResultText(d.tool, d.result, d.output, status, status === 'error');
  return {
    tool: toolLabel(d.tool), target: preparing ? 'готовит ввод…' : stepTarget(d.tool, input, d.title), res, status, itemId: it.id, durationMs: d.durationMs,
    // сырой вызов (Э3-7b: план сессии из TaskCreate/TaskUpdate) — ссылки на превью с провода, без копий
    call: { tool: d.tool, input, result: d.result },
    ...(edit && !edit.truncated ? { diff: diffOf(edit.hunks) } : {}),
    ...(d.output ? { output: d.output } : {}),
    ...(view.text !== undefined ? { result: view.text } : view.image ? { result: view.image } : {}),
    ...(d.full?.length ? { full: d.full } : {}),
  };
}

/** Краткий итог вызова словами — для тестов и подписи. */
export const stepSummary = (it: ToolItem): FeedStep => stepOf(it);

/** Подряд идущие вызовы инструментов — одна карточка шагов (как в макете: шаги свёрнуты в группу). */
function stepsCard(items: ToolItem[]): FeedSteps {
  const last = items[items.length - 1]!;
  const hit = stepsCache.get(last);
  if (hit && hit.first === items[0] && hit.count === items.length) return hit.rec;
  const steps = items.map(stepOf);
  const added = items.reduce((n, i) => n + (i.data.edit?.added ?? 0), 0);
  const removed = items.reduce((n, i) => n + (i.data.edit?.removed ?? 0), 0);
  const files = new Set(items.flatMap((i) => (i.data.edit ? [i.data.edit.path] : []))).size;
  const ms = items.reduce((n, i) => n + (i.data.durationMs ?? 0), 0);
  const running = items.some((i) => i.data.status === 'running');
  const meta = [files ? `${files} файл${files === 1 ? '' : files < 5 ? 'а' : 'ов'}` : '', ms ? sec(ms) : '', running ? `выполняется${items.filter((i) => i.data.status === 'running').length > 1 ? ` ${items.filter((i) => i.data.status === 'running').length}` : ''}` : ''].filter(Boolean).join(' · ');
  const rec: FeedSteps = { kind: 'steps', id: items[0]!.id, title: `${steps.length} шаг${steps.length === 1 ? '' : steps.length < 5 ? 'а' : 'ов'}`, meta: meta ? `· ${meta}` : '', added, removed, steps, ...(running ? { running: true } : {}) };
  stepsCache.set(last, { first: items[0]!, count: items.length, rec });
  return rec;
}

/** «965 149 → 965K», «17 826 → 17,8K», «1 200 000 → 1,2M». */
export function shortTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',').replace(',0', '')}M`;
  if (n >= 100_000) return `${Math.round(n / 1000)}K`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace('.', ',').replace(',0', '')}K`;
  return String(n);
}
const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}`;

/** Запись о сжатии контекста (элемент compact хаба): заголовок, цифры, изложение. */
export function compactOf(it: FeedItemOf<'compact'>): ConsoleItem {
  const d = it.data;
  const summary = typeof d.summary === 'string' && d.summary.trim() !== '' ? d.summary : undefined;
  if (d.phase === 'failed') return { kind: 'compact', id: it.id, title: 'Сжатие контекста не вышло', meta: '', failed: true, error: d.error, ...(summary ? { summary } : {}) };
  const pre = d.preTokens; const post = d.postTokens;
  const parts: string[] = [];
  if (pre !== undefined && post !== undefined) { parts.push(`${shortTokens(pre)} → ${shortTokens(post)}`); if (pre > 0 && post < pre) parts.push(`минус ${Math.round((1 - post / pre) * 100)}%`); }
  else if (pre !== undefined) parts.push(`было ${shortTokens(pre)}`);
  else if (post !== undefined) parts.push(`стало ${shortTokens(post)}`);
  if (d.durationMs !== undefined && d.durationMs >= 1000) parts.push(clock(d.durationMs));
  return { kind: 'compact', id: it.id, title: d.trigger === 'auto' ? 'Контекст сжат сам — подошёл к окну автокомпакта' : 'Контекст сжат', meta: parts.join(' · '), failed: false, ...(summary ? { summary } : {}) };
}

/** Ошибка хода словами: текст движка; известные подтипы — по-русски. */
export function turnErrorText(d: FeedItemOf<'turn'>['data']): string {
  if (d.error && d.error.trim() !== '') return d.error.trim();
  switch (d.subtype) {
    case 'error_during_execution': return 'Ход сломался посреди выполнения';
    case 'error_max_turns': return 'Ход упёрся в лимит шагов';
    case 'error_max_structured_output_retries': return 'Модель не смогла дать структурный ответ';
    default: return d.subtype ? `Ход закончился с ошибкой (${d.subtype})` : 'Ход закончился ошибкой';
  }
}

export interface FeedOpts {
  pending?: PendingPermission[];
  typing?: boolean;
  queueOf?: (item: HubItem) => QueueBind | undefined;
  /** живые данные (ЭП-2): строка воркера делегирования по id его сессии — живой статус карточки делегирования */
  workerOf?: (workerId: string) => SessionRow | undefined;
}
/**
 * Сессии воркеров, чей итог уже в ленте (internal-реплики с «сессия <id>» и текстом или правками): карточка вызова
 * говорит «ответил». Пустой итог (ход воркера остановили — хост закрывает его репликой без текста, как в бета) не
 * считается ответом: карточка говорит «остановлен» / «спокоен» по состоянию воркера.
 */
function answeredWorkers(items: HubItem[]): Set<string> {
  const done = new Set<string>();
  for (const it of items) {
    if (it.kind !== 'user' || it.data.internal !== true) continue;
    const r = parseWorkerResult(String(it.data.text));
    if (r?.workerId !== undefined && (r.text.trim() !== '' || r.changes !== undefined)) done.add(r.workerId);
  }
  return done;
}

/**
 * Элементы ленты хаба (по порядку рождения) → записи пульта. Печать (дельты) приходит элементом text/thinking с
 * неполным текстом (v = 0); последняя такая запись помечается «печатает», пока ход идёт. Реплика в очереди
 * (status queued) стоит внизу ленты с пометкой, взята агентом — в потоке на своём месте; снятая не рисуется.
 * Служебное (решения по карточкам, субагенты, итоги хода, «сессия готова») — записями notice (видны в Verbose);
 * остановленный ход — тихой строкой stop; ошибка — error словами; сжатие контекста — compact.
 */
export function toConsoleItems(items: HubItem[], o: FeedOpts = {}): ConsoleItem[] {
  const out: ConsoleItem[] = [];
  const queued: ConsoleItem[] = [];
  let tools: ToolItem[] = [];
  const flush = (): void => { if (tools.length) { out.push(stepsCard(tools)); tools = []; } };
  const answered = answeredWorkers(items);
  for (let k = 0; k < items.length; k++) {
    const it = items[k]!;
    // вызов делегирования (ЭП-2) — своя карточка, не в группе шагов; воркер — по id из результата вызова
    if (it.kind === 'tool') {
      if (it.data.tool === DELEGATE_TOOL) {
        flush();
        const workerId = it.data.status === 'done' ? delegateWorkerId(contentText(it.data.result)) : undefined;
        out.push(delegateOf(it, workerId !== undefined ? o.workerOf?.(workerId) : undefined, workerId !== undefined && answered.has(workerId)));
      } else tools.push(it);
      continue;
    }
    flush();
    // следующий элемент: по его времени — сколько длилось размышление
    const next = items[k + 1];
    const endTs = next !== undefined && next.ts > it.ts ? next.ts : undefined;
    if (it.kind === 'user') {
      if (it.data.internal === true) {
        // итог воркера родителю (ЭП-2): не реплика человека — отдельным элементом «Итог воркера»; не формат воркера — скрыто
        const r = parseWorkerResult(String(it.data.text));
        if (r) out.push(cachedRec(it, (): FeedWorkerResult => ({ kind: 'worker-result', id: it.id, ...r })));
        continue;
      }
      if (it.data.status === 'dropped') continue;
      const rec = textRec(it, endTs, o.queueOf?.(it));
      if (it.data.status === 'queued') queued.push(rec); else out.push(rec);
    } else if (it.kind === 'text' || it.kind === 'thinking') out.push(textRec(it, endTs, undefined));
    else if (it.kind === 'compact') out.push(cachedRec(it, () => compactOf(it)));
    else if (it.kind === 'turn') {
      if (it.data.interrupted === true) out.push(cachedRec(it, () => ({ kind: 'stop', id: it.id })));
      else if (it.data.isError === true) out.push(cachedRec(it, () => ({ kind: 'error', id: it.id, text: turnErrorText(it.data), ...(it.data.subtype ? { code: it.data.subtype } : {}) })));
      else {
        const parts = [it.data.durationMs !== undefined ? sec(it.data.durationMs) : '', it.data.numTurns !== undefined ? `${it.data.numTurns} шаг${it.data.numTurns === 1 ? '' : it.data.numTurns < 5 ? 'а' : 'ов'}` : '', it.data.costUsd !== undefined ? `$${it.data.costUsd.toFixed(2).replace(/\.?0+$/, '')}` : ''].filter(Boolean).join(' · ');
        if (parts) out.push(cachedRec(it, () => ({ kind: 'notice', id: it.id, text: `Итог хода · ${parts}` })));
      }
    } else if (it.kind === 'error') out.push(cachedRec(it, () => ({ kind: 'error', id: it.id, text: it.data.text, code: it.data.code })));
    else if (it.kind === 'notice') out.push(cachedRec(it, () => ({ kind: 'notice', id: it.id, text: it.data.text })));
    else if (it.kind === 'permission') {
      const b = it.data.behavior;
      out.push(cachedRec(it, () => ({ kind: 'notice', id: it.id, text: `${b === 'allow' ? 'разрешено' : b === 'deny' ? 'отклонено' : 'без ответа'}${it.data.toolName ? ` · ${it.data.toolName}` : ''}${it.data.reason ? ` · ${it.data.reason}` : ''}` })));
    } else if (it.kind === 'subagent') out.push(cachedRec(it, () => ({ kind: 'notice', id: it.id, text: it.data.phase === 'start' ? `субагент${it.data.agentType ? ` ${it.data.agentType}` : ''} запущен` : 'субагент закончил' })));
  }
  flush();
  out.push(...queued);
  if (o.typing) {
    const last = out.at(-1);
    if (last && (last.kind === 'agent' || last.kind === 'think')) out[out.length - 1] = { ...last, typing: true } as ConsoleItem;
  }
  if (o.pending?.length) out.push(...o.pending);
  return out;
}

/** Строки диффа без подсветки — для тестов и снимков. */
export const diffLines = diffOf;
export type { Token };

function rowOf(s: SessionSummaryV2, env: Env): SessionRow {
  const state = ROW_STATE[s.state] ?? 'idle';
  const model = [s.profile, s.model].filter((x): x is string => typeof x === 'string' && x !== '').join(' · ');
  return {
    // проект — id из сводки хаба; имя подставляет список проектов (сайдбар), проекта с таким id нет — «Без проекта»/id
    id: s.id, name: s.name, env, model: model || 'по умолчанию', time: '', state, project: s.projectId ?? null,
    ...(state === 'wait' ? { urgent: true } : {}),
    // переносы (Э2-7): архив с пометкой «переехала → …» на источнике, подпись «из …» на цели; настройки — как есть
    ...(s.archived === true ? { archived: true } : {}),
    ...(s.movedTo !== undefined ? { movedTo: s.movedTo } : {}),
    ...(s.movedFrom !== undefined ? { movedFrom: s.movedFrom } : {}),
    ...(s.model !== undefined ? { modelId: s.model } : {}),
    ...(s.profile !== undefined ? { profileId: s.profile } : {}),
    ...(s.permissionMode !== undefined ? { permissionMode: s.permissionMode } : {}),
    ...(s.effort !== undefined ? { effort: s.effort } : {}),
    ...(s.harness !== undefined && s.harness !== 'claude' ? { harness: s.harness } : {}),
    // воркер делегирования (ЭП-2): родитель, инструмент, своя ветка; состояние хаба как есть — карточка делегирования различает «упал» и «остановлен»
    ...(s.parentSessionId !== undefined ? { parent: s.parentSessionId } : {}),
    ...(s.agentOf !== undefined ? { agentOf: s.agentOf } : {}),
    hubState: s.state,
  };
}

const EMPTY_FEED: ConsoleItem[] = [];
const EMPTY_ACCOUNTS: ProfileInfo[] = [];

/** Лента одной сессии в источнике. */
interface FeedState {
  /** элементы по порядку рождения (как отдаёт хаб), новые версии — на месте */
  items: HubItem[];
  index: Map<string, number>;
  /** курсор более старшей страницы (снапшот и cmd:feed.page); null — история кончилась */
  next: string | null;
  /** страница читается — повторный запрос не дублируется */
  loading: Promise<unknown> | null;
  /** версия ленты: растёт на любое изменение элементов, карточек и печати — по ней кэш записей */
  stamp: number;
  cache: ConsoleItem[] | null;
  cacheStamp: number;
  /** снапшот применён (или не удался): до этого лента ещё не вся — переход к элементу из поиска ждёт */
  ready: boolean;
}

/** Живой источник: кадры хаба приходят в ingest(), пульт читает sessions и feed() и слушает изменения. */
export class LiveSource {
  readonly env: Env;
  /** вход по ключу устройства (пульт открыт с публичного адреса), не доверие транспорта */
  readonly keyed: boolean;
  private readonly pairs = new Map<string, EventDevicePair['pair']>();
  private rows = new Map<string, SessionRow>();
  /** ленты открытых сессий: элементы по порядку рождения, индекс по id, курсор старших страниц, версия и кэш записей */
  private readonly feeds = new Map<string, FeedState>();
  private readonly cards = new Map<string, Map<string, PendingPermission>>();
  /** очередь реплик сессии — из event:session.queue: по записи реплику в ленте можно убрать из очереди */
  private readonly queues = new Map<string, QueuedMessageV2[]>();
  private readonly listeners = new Set<(change: Change) => void>();
  /** что изменилось с прошлого уведомления: строки списка / ленты каких сессий */
  private touched: Change = { rows: false, feeds: [] };
  private rowsCache: SessionRow[] | null = null;
  private sending = 0;
  private readonly opened = new Set<string>();
  /** подписчики потока терминалов: termId → слушатели (карточка «Терминал») */
  private readonly termFans = new Map<string, Set<(ev: TermEvent) => void>>();
  /** вывод терминала до подписки — отдаётся первому onTerm(termId) */
  private readonly termEarly = new Map<string, TermEvent[]>();
  /** подписчики потока браузеров: rbId → слушатели (карточка «Браузер») */
  private readonly rbFans = new Map<string, Set<(ev: RbEvent) => void>>();
  /** события браузера до подписки — отдаются первому onRb(rbId) */
  private readonly rbEarly = new Map<string, RbEvent[]>();
  /** подписчики сигналов уведомлений (Э3-7c: итог хода, карточка, смерть движка — хук useNotifier) */
  private readonly signalFans = new Set<(s: Signal) => void>();
  /** сигналы до подписки onSignal — отдаются первому */
  private signalEarly: Signal[] = [];
  /** аккаунты (ЭП-4): полные сведения хоста (event:profiles, cmd:profile.models) поверх записей реестра; null — ещё не читали */
  private accountList: ProfileInfo[] | null = null;
  /** последние известные лимиты по аккаунту (cmd:profile.usage, event:usage); заметка источника — когда окон нет */
  private readonly usageMap = new Map<string, UsageInfo>();
  private readonly usageNotes = new Map<string, string>();
  /** ходы входа (event:profile.login): последнее событие по loginId — его ждёт диалог «Подписка Claude» (loginOf) */
  private readonly loginMap = new Map<string, LoginEvent>();
  /** MCP (ЭП-5): общий список среды (cmd:mcp.shared); null — раздел ещё не открывали. Версия растёт на каждый список и event:mcp */
  private mcpState: McpShared | null = null;
  private mcpVersion = 0;
  /** открытые ключи пользователя службы (Н3, cmd:keys.list): null — ещё не читали */
  private keysCache: ServerKey[] | null = null;
  private keysVersion = 0;
  private projectList: ProjectInfoFrame[] = [];
  /** харнесы сервера после cmd:harness.probe (Э3-6); null — только из ack */
  private harnessList: readonly HarnessInfo[] | null = null;
  /** настройки хоста «сколько живут сессии» (22.12): из ack hello, свежее — cmd:server.settings(.set); null — не читали */
  private settingsState: ServerSettings | null = null;
  private storage: StorageInfo | undefined;
  private notifyQueued = false;
  private loadedFlag = false;
  /** список читается — повторный start() возвращает тот же промис (подписка на состояние и явный вызов не дублируют команды) */
  private loading: Promise<void> | null = null;
  /** поколение соединения, для которого список получен: готовность с новым поколением — перечитать */
  private generation = -1;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly client: Transport, o: { env?: Env; keyed?: boolean } = {}) {
    this.env = o.env ?? 'vps';
    this.keyed = o.keyed === true;
    // состояние соединения — тоже изменение: экран входа перерисовывается без своего таймера; переподключение
    // (готовность вернулась с новым поколением — обрыв, или webview открылся раньше хаба) — список перечитывается
    this.client.onState?.(() => this.onState());
  }

  /** Список строк — та же ссылка, пока строки не менялись (пульт не перерисовывает список на чужие ленты). */
  get sessions(): SessionRow[] { return this.rowsCache ??= [...this.rows.values()]; }
  /** Список сессий получен от хаба хоть раз: до этого пустой список — не «сессии нет», а «ещё не знаем». */
  get loaded(): boolean { return this.loadedFlag; }
  /** Проекты среды из cmd:project.list / event:projects; имя проекта сессии — отсюда. */
  get projects(): readonly ProjectInfoFrame[] { return this.projectList; }
  /** Хранилище проектов (корень, есть ли папка, свободно) — из cmd:project.scan / cmd:storage.set; до этого — undefined. */
  get storageInfo(): StorageInfo | undefined { return this.storage; }
  isOpen(sessionId: string): boolean { return this.opened.has(sessionId); }

  /* ─── вход: как соединились и что можно ─── */

  /** Состояние входа — строка: для подписки снаружу (useSyncExternalStore) значение стабильно, пока не сменится. */
  get access(): AccessState {
    const s: ClientState | undefined = this.client.state;
    // локальное (туннель, стенд): права все, но пока хаб не отвечает (webview раньше хаба, обрыв) — честно не «на связи»
    if (!this.keyed) {
      if (!s) return 'local';
      if (s.ready) return 'local';
      return s.generation === 0 ? 'connecting' : 'offline';
    }
    if (!s) return 'connecting';
    if (s.blocked === 'no-key') return 'no-key';
    if (s.blocked === 'revoked') return 'revoked';
    if (s.blocked === 'unauthorized' || s.blocked === 'pair-failed') return 'unauthorized';
    if (s.ready) return 'ready';
    return s.generation === 0 ? 'connecting' : 'offline';
  }

  /** Своё устройство — из ack на hello: имя и права (для строки «как вошёл» и списка устройств). */
  get device(): HelloDevice | undefined { return this.client.device; }
  /** Сервер — версия и время в работе из event:hello; до рукопожатия — undefined. */
  get server(): ServerInfo | undefined { return this.client.server; }
  /** Пул тёплых процессов хоста из ack на hello (ЭП-6): «Общие» показывают строку и освежают командой sysStats(); нет пула — undefined. */
  get pool(): PoolStats | undefined { return this.client.pool; }
  /** Хост исполняет cmd:server.settings (22.12: возможность в ack) — «Общие» показывают блок «Сколько живут сессии»; старый хост — строки нет. */
  get canServerSettings(): boolean { return this.features.includes(SERVER_SETTINGS_FEATURE); }
  /** Настройки «сколько живут сессии»: последний ответ (ack hello, cmd:server.settings, правка); до рукопожатия и у старого хоста — undefined. */
  get serverSettings(): ServerSettings | undefined { return this.settingsState ?? this.client.settings; }
  /** Перечитать настройки хоста (cmd:server.settings; право read). */
  async loadServerSettings(): Promise<ServerSettings> {
    const r = await this.client.cmd({ type: 'cmd:server.settings' });
    const s = parseServerSettings((r['data'] as { settings?: unknown } | undefined)?.settings);
    if (!s) throw new ClientError('SCHEMA', 'сервер ответил не настройками');
    this.settingsState = s;
    this.notify();
    return s;
  }
  /** Править настройки хоста (переданные поля; право admin — иначе ClientError UNAUTHORIZED); ответ сервера — истина. */
  async setServerSettings(patch: ServerSettingsPatch): Promise<ServerSettings> {
    const r = await this.client.cmd({ type: 'cmd:server.settings.set', ...patch });
    const s = parseServerSettings((r['data'] as { settings?: unknown } | undefined)?.settings);
    if (!s) throw new ClientError('SCHEMA', 'сервер ответил не настройками');
    this.settingsState = s;
    this.notify();
    return s;
  }
  /** Модели аккаунта сервера (из ack на hello): что предложить для новой сессии; пусто — выбора нет. */
  get models(): readonly ModelInfo[] { return this.client.models ?? []; }
  /** Модель по умолчанию (id), если клиент не выбрал. */
  get defaultModel(): string | undefined { return this.client.defaultModel; }
  /** Профили аккаунтов сервера (несколько аккаунтов): пусто — аккаунт один; после event:profiles / accountList() — свежий список хоста (ЭП-4). */
  get profiles(): readonly ProfileInfo[] { return this.accountList ?? this.client.profiles ?? []; }
  /** Харнесы сервера (Э3-6): из ack на hello или последнего probeHarnesses(); пусто — сервер их не отдал. */
  get harnesses(): readonly HarnessInfo[] { return this.harnessList ?? this.client.harnesses ?? []; }
  /** Спросить харнесы заново (cmd:harness.probe: версии бинарников на месте) — выбор в новой сессии; отказа — не ценой списка. */
  async probeHarnesses(): Promise<readonly HarnessInfo[]> {
    const r = await this.client.cmd({ type: 'cmd:harness.probe' });
    const list = Array.isArray((r['data'] as { harnesses?: unknown } | undefined)?.harnesses) ? ((r['data'] as { harnesses: HarnessInfo[] }).harnesses) : [];
    this.harnessList = list;
    this.notify();
    return list;
  }
  /** Возможности сервера из ack на hello: `device.auth` — вход по ключу включён. */
  get features(): readonly string[] { return this.client.features ?? []; }
  /** Сервер умеет поиск по сессиям (Э3-7a: возможность `search` в ack); нет — экран поиска честно говорит об этом. */
  get canSearch(): boolean { return this.features.includes(SEARCH_FEATURE); }
  /** Хост с делегированием (ЭП-2: возможность `delegate` в ack): воркеры в списке, карточки делегирования, раздел «Субагенты». */
  get canDelegate(): boolean { return this.features.includes(DELEGATE_FEATURE); }
  /** Хост управляет аккаунтами (ЭП-4: возможность `accounts` в ack): раздел «Аккаунты и модели», правки профилей из окна. */
  get canAccounts(): boolean { return this.features.includes(ACCOUNTS_FEATURE); }
  /** Аккаунты сервера с полными сведениями хоста (ЭП-4) — та же ссылка, пока список не менялся; до accountList() / event:profiles — пусто. */
  get accounts(): readonly ProfileInfo[] { return this.accountList ?? EMPTY_ACCOUNTS; }
  /** Лимиты аккаунта — последние известные (cmd:profile.usage, event:usage); undefined — ещё не спрашивали или источника нет (usageNoteOf). */
  usageOf(profile: string): UsageInfo | undefined { return this.usageMap.get(profile); }
  /** Заметка источника лимитов, когда окон нет («появятся после первого хода», «z.ai не ответил»). */
  usageNoteOf(profile: string): string | undefined { return this.usageNotes.get(profile); }
  /** Последнее событие хода входа (event:profile.login) по loginId — та же ссылка, пока нового не было. */
  loginOf(loginId: string): LoginEvent | undefined { return this.loginMap.get(loginId); }
  /** Хост управляет MCP-серверами аккаунтов (ЭП-5: возможность `mcp` в ack): раздел «MCP». */
  get canMcp(): boolean { return this.features.includes(MCP_FEATURE); }
  /** Сервер отдаёт открытые SSH-ключи пользователя службы (Н3: возможность `keys` в ack — бета всегда, хост v2 — ЭП-7): раздел «Ключи GitHub». */
  get canKeys(): boolean { return this.features.includes(KEYS_FEATURE); }
  /** Открытые ключи пользователя службы — последние прочитанные (loadKeys); null — ещё не читали. */
  get keys(): readonly ServerKey[] | null { return this.keysCache; }
  /** Версия списка ключей: растёт на каждое чтение — раздел перерисовывается по ней. */
  get keysStamp(): number { return this.keysVersion; }
  /** Общий список MCP (cmd:mcp.shared): та же ссылка, пока не менялся; null — ещё не читали. */
  get mcp(): McpShared | null { return this.mcpState; }
  /** Версия MCP-состояния: растёт на каждый список и на event:mcp — раздел перерисовывается по ней. */
  get mcpStamp(): number { return this.mcpVersion; }
  /** Поколение соединения (растёт на каждом переподключении): подписки терминалов после обрыва — заново (attach). */
  get connGeneration(): number { return this.client.state?.generation ?? 0; }

  /** Есть ли право у этого соединения: локальному — все, устройству — его. */
  can = (right: DeviceRight): boolean => {
    if (!this.keyed) return true;
    const rights = this.client.rights;
    return rights !== undefined && rights.has(right);
  };

  /** Сторона переноса «отсюда» (Э2-7, lib/transfer.ts): команды этого хаба, возможности из ack, право admin, метка среды. */
  transferSide(name: string): TransferSide {
    return { name, features: this.features, admin: this.can('admin'), cmd: (f, o) => this.client.cmd(f, o) };
  }

  /**
   * Лента открытой сессии в записях пульта — та же ссылка массива, пока версия ленты (feedStamp) не изменилась:
   * React (useSyncExternalStore) сравнивает по ссылке и не перерисовывает ленту на чужой поток. Записи — из кэша
   * по элементу: изменился один элемент — пересоздалась одна запись. Чужую сессию не открывали — пусто.
   */
  feed(sessionId: string): ConsoleItem[] {
    const st = this.feeds.get(sessionId);
    // снапшот для useSyncExternalStore обязан быть стабилен между изменениями: пустая лента — одна и та же
    if (!st) return EMPTY_FEED;
    if (st.cache && st.cacheStamp === st.stamp) return st.cache;
    const queue = this.queues.get(sessionId);
    const pending = [...(this.cards.get(sessionId)?.values() ?? [])];
    st.cache = toConsoleItems(st.items, { pending, typing: this.rows.get(sessionId)?.state === 'run', ...(queue?.length ? { queueOf: (it) => this.queueOf(sessionId, it) } : {}), workerOf: (id) => this.rows.get(id) });
    st.cacheStamp = st.stamp;
    return st.cache;
  }

  /** Версия ленты: меняется, когда feed() вернул бы другое. */
  feedStamp(sessionId: string): number { return this.feeds.get(sessionId)?.stamp ?? 0; }
  /** Есть ли более старая история (курсор снапшота/страницы). */
  hasOlder(sessionId: string): boolean { return this.feeds.get(sessionId)?.next != null; }
  /** Снапшот сессии применён (или не удался): до этого неизвестно, вся ли лента в модели — переход к элементу ждёт. */
  isReady(sessionId: string): boolean { return this.feeds.get(sessionId)?.ready === true; }
  /** Число элементов в модели (для стенда). */
  feedSize(sessionId: string): number { return this.feeds.get(sessionId)?.items.length ?? 0; }

  /**
   * Реплика в очереди ↔ запись очереди хаба: по превью текста, первая несвязанная. sent: false — реплика ждёт
   * запуска сессии (убрать можно), true — уже у движка, агент прочитает на следующем шаге (убрать нельзя).
   */
  private queueOf(sessionId: string, it: HubItem): QueueBind | undefined {
    if (it.kind !== 'user' || it.data.status !== 'queued') return undefined;
    const q = this.queues.get(sessionId) ?? [];
    const text = String(it.data.text);
    const hit = q.find((x) => text.startsWith(x.text) || x.text.startsWith(text));
    return hit ? { id: hit.id, sent: hit.sent === true } : undefined;
  }

  /** Вставить или заменить элемент (по версии: старая не затирает); позиция — по порядку рождения. */
  private upsert(st: FeedState, item: HubItem): boolean {
    const at = st.index.get(item.id);
    if (at !== undefined) {
      const cur = st.items[at]!;
      if ((item.v ?? 0) <= cur.v) return false;
      st.items[at] = item;
      return true;
    }
    const n = st.items.length;
    let pos: number;
    if (n === 0 || item.seq >= st.items[n - 1]!.seq) pos = n;
    else if (item.seq < st.items[0]!.seq) pos = 0;
    else { pos = n - 1; while (pos > 0 && st.items[pos - 1]!.seq > item.seq) pos--; }
    if (pos === n) st.items.push(item); else st.items.splice(pos, 0, item);
    for (let i = pos; i < st.items.length; i++) st.index.set(st.items[i]!.id, i);
    return true;
  }

  private touch(sessionId: string): void {
    const st = this.feeds.get(sessionId);
    if (st) st.stamp++;
    if (!this.touched.feeds.includes(sessionId)) this.touched.feeds.push(sessionId);
  }

  /**
   * Остановленный ход (Esc): хаб шлёт interrupted, затем idle по итоге хода (событием состояния и сводкой) — строка
   * помнит «interrupted» до следующего рабочего состояния: карточка делегирования (ЭП-2) различает «остановлен» и «спокоен».
   */
  private withStopped(prev: SessionRow | undefined, next: SessionRow): SessionRow {
    return prev?.hubState === 'interrupted' && next.hubState === 'idle' ? { ...next, hubState: 'interrupted' } : next;
  }

  /** Лента родителя воркера (ЭП-2): карточка делегирования зависит от состояния воркера — меняется вместе с ним. */
  private touchParent(parentId: string | undefined): void {
    if (parentId !== undefined && this.feeds.has(parentId)) this.touch(parentId);
  }

  private state(sessionId: string): FeedState {
    let st = this.feeds.get(sessionId);
    if (!st) { st = { items: [], index: new Map(), next: null, loading: null, stamp: 0, cache: null, cacheStamp: -1, ready: false }; this.feeds.set(sessionId, st); }
    return st;
  }

  /**
   * Более старая страница истории (cmd:feed.page по курсору) — кверху ленты; повторный вызов, пока читает, — тот же
   * промис. Курсор null — читать нечего.
   */
  async loadOlder(sessionId: string): Promise<number> {
    const st = this.feeds.get(sessionId);
    if (!st || st.next === null) return 0;
    if (st.loading) return st.loading.then(() => 0);
    const before = st.next;
    const run = (async () => {
      const r = await this.client.cmd({ type: 'cmd:feed.page', sessionId, before, limit: PAGE_LIMIT });
      const d = r['data'] as { items?: HubItem[]; next?: string | null } | undefined;
      let added = 0;
      for (const it of d?.items ?? []) if (this.upsert(st, it)) added++;
      // курсор двигается даже при пустой странице — иначе загрузка не кончится
      st.next = d?.next ?? null;
      this.touch(sessionId);
      this.notify();
      return added;
    })().finally(() => { st.loading = null; });
    st.loading = run;
    return run;
  }

  /** Часть элемента целиком (обрезанное до превью: text / input / result / output / diff) — кусками cmd:feed.item. */
  async feedPart(sessionId: string, itemId: string, part: 'text' | 'input' | 'result' | 'output' | 'diff'): Promise<string> {
    let out = '';
    let offset = 0;
    for (let guard = 0; guard < 256; guard++) {
      const r = await this.client.cmd({ type: 'cmd:feed.item', sessionId, itemId, part, offset });
      const d = r['data'] as { chunk?: string; eof?: boolean } | undefined;
      if (typeof d?.chunk !== 'string') break;
      out += d.chunk;
      offset += d.chunk.length;
      if (d.eof || d.chunk === '') break;
    }
    return out;
  }

  /** Убрать реплику из очереди (ещё не взятую агентом); карточка хаба снимет реплику — элемент станет «снята». */
  async unqueue(sessionId: string, queueId: string): Promise<void> { await this.client.cmd({ type: 'cmd:session.unqueue', sessionId, queueId }); }

  /** Состояние соединения изменилось: переподключение (готовность с новым поколением) — список перечитать; иначе — только уведомить. */
  private onState(): void {
    const s = this.client.state;
    if (s && s.ready && s.generation !== this.generation) { void this.start().catch(() => undefined); return; }
    this.notify();
  }

  /**
   * Списки сессий и проектов — у хаба; дальше ведутся событиями (created / updated / state / deleted / projects).
   * Повторный вызов, пока читает, — тот же промис. Отказ при готовом соединении (таймаут) — повтор с паузой;
   * при оборванном — повторит переподключение (onState); вызывающему промис всё равно отклоняется.
   */
  async start(): Promise<void> {
    if (this.loading) return this.loading;
    const run = this.load()
      .catch((e: unknown) => { this.scheduleRetry(); throw e; })
      .finally(() => { this.loading = null; });
    this.loading = run;
    return run;
  }

  private async load(): Promise<void> {
    // проекты — не ценой списка сессий: отказ project.list (старый хаб, право) оставляет прошлый список проектов;
    // харнесы — только когда сервер объявил возможность (иначе старый хаб ответил бы UNSUPPORTED)
    const [sessions, projects, harnesses] = await Promise.all([
      this.client.cmd({ type: 'cmd:session.list' }),
      this.client.cmd({ type: 'cmd:project.list' }).catch(() => null),
      (this.client.features ?? []).includes('harness') ? this.client.cmd({ type: 'cmd:harness.probe' }).catch(() => null) : Promise.resolve(null),
    ]);
    const hlist = harnesses ? ((harnesses as { data?: { harnesses?: unknown } }).data)?.harnesses : undefined;
    if (Array.isArray(hlist)) this.harnessList = hlist as HarnessInfo[];
    // список — целиком с сервера: удалённые, пока связи не было, уходят
    const rows = new Map<string, SessionRow>();
    for (const s of (sessions['data'] as { sessions?: SessionSummaryV2[] } | undefined)?.sessions ?? []) rows.set(s.id, rowOf(s, this.env));
    this.rows = rows;
    this.rowsCache = null;
    if (projects) this.projectList = parseProjects((projects['data'] as { projects?: unknown } | undefined)?.projects);
    this.generation = this.client.state?.generation ?? this.generation;
    this.loadedFlag = true;
    this.retries = 0;
    if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.notify();
    // аккаунты (ЭП-4): с полными сведениями хоста — пока связи не было, список мог измениться; не ценой списка сессий
    if (this.canAccounts) void this.loadAccounts().catch(() => undefined);
  }

  /** Список не получен, а соединение готово — повтор; не готово — перечитает переподключение. */
  private scheduleRetry(): void {
    if (!this.client.state?.ready || this.retries >= START_RETRIES || this.retryTimer !== null) return;
    const ms = 2000 * ++this.retries;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.start().catch(() => undefined); }, ms);
  }

  /**
   * Открыть сессию: подписка с курсором (догон или снапшот — решает сервер), затем лента целиком снапшотом —
   * догон с курсором несёт только новое, а после обрыва соединения или позднего открытия прежних элементов у
   * источника нет. Живое идёт следом; версии элементов растут — поздний снапшот ничего не затирает.
   */
  async open(sessionId: string): Promise<void> {
    await this.client.subscribe(sessionId);
    this.opened.add(sessionId);
    const st = this.state(sessionId);
    try {
      const snap = await this.client.cmd({ type: 'cmd:snapshot.get', sessionId });
      const d = snap['data'] as { items?: HubItem[]; next?: string | null; partial?: { itemId: string; kind: 'text' | 'thinking' | 'input_json'; text: string; truncated?: boolean } | null } | undefined;
      for (const item of d?.items ?? []) this.upsert(st, item);
      if (st.next === null) st.next = d?.next ?? null;
      // текущая печать на момент снапшота: элемент с её id и накопленным текстом — дельты продолжат его
      const p = d?.partial;
      if (p && !st.index.has(p.itemId)) {
        this.upsert(st, { id: p.itemId, v: 0, seq: Number.MAX_SAFE_INTEGER - 1, ts: 0, kind: p.kind === 'thinking' ? 'thinking' : 'text', data: { text: p.text, truncated: p.truncated === true } } as unknown as HubItem);
      }
    } finally {
      // снапшот применён или не удался (сессии нет): ждущие ленту — переход к элементу из поиска — больше не ждут
      st.ready = true;
      this.touch(sessionId);
      this.notify();
    }
  }

  async close(sessionId: string): Promise<void> {
    if (!this.opened.delete(sessionId)) return;
    await this.client.unsubscribe(sessionId);
  }

  /* ─── устройства и спаривание (настройки → «Доступ») ─── */

  /** Список устройств из реестра хаба: у этого соединения стоит current. */
  async devices(): Promise<DeviceInfo[]> {
    const r = await this.client.cmd({ type: 'cmd:device.list' });
    return deviceListDataSchema.parse(r['data']).devices;
  }
  async revokeDevice(deviceId: string): Promise<void> { await this.client.cmd({ type: 'cmd:device.revoke', deviceId }); }
  /** Завести талон: ссылка для QR и код сверки. */
  async startPairing(name?: string): Promise<DevicePairData> {
    const r = await this.client.cmd({ type: 'cmd:device.pair.start', ...(name ? { name } : {}) });
    return devicePairDataSchema.parse(r['data']);
  }
  async confirmPairing(pairId: string, rights?: DeviceRight[]): Promise<DeviceInfo> {
    const r = await this.client.cmd({ type: 'cmd:device.pair.confirm', pairId, ...(rights ? { rights } : {}) });
    const device = (r['data'] as { device?: DeviceInfo } | undefined)?.device;
    if (!device) throw new Error('хаб не вернул устройство');
    return device;
  }
  async cancelPairing(pairId: string): Promise<void> { await this.client.cmd({ type: 'cmd:device.pair.cancel', pairId }); }
  /** Последнее событие талона: заведён, устройство присоединилось, подтверждено, отменено. */
  pairing(pairId: string): EventDevicePair['pair'] | undefined { return this.pairs.get(pairId); }

  /* ─── «Ключи GitHub» (Н3: открытые SSH-ключи пользователя службы — cmd:keys.*, право admin по таблице протокола; чтение — тоже admin) ─── */

  /** Открытые ключи пользователя службы (cmd:keys.list → { keys }; первым — тот, что пойдёт в GitHub): список — в источник, раздел читает его. */
  async loadKeys(): Promise<ServerKey[]> {
    const r = await this.client.cmd({ type: 'cmd:keys.list' });
    this.keysCache = parseServerKeys((r['data'] as { keys?: unknown } | undefined)?.['keys']);
    this.keysVersion++;
    this.notify();
    return this.keysCache;
  }
  /** Новый ключ ed25519 (cmd:keys.create → { key }): ~/.ssh/id_ed25519, занят — id_ed25519_perimeter; список — заново. */
  async keysCreate(): Promise<ServerKey> {
    const r = await this.client.cmd({ type: 'cmd:keys.create' }, { timeoutMs: 40_000 });
    const key = parseCreatedKey((r['data'] as { key?: unknown } | undefined)?.['key']);
    if (!key) throw new Error('сервер не вернул ключ');
    void this.loadKeys().catch(() => undefined);
    return key;
  }
  /** Пускает ли GitHub (ssh -T git@github.com с сервера; cmd:keys.check — до 45 с). */
  async keysCheck(): Promise<GithubCheck> {
    return parseGithubCheck((await this.client.cmd({ type: 'cmd:keys.check' }, { timeoutMs: 60_000 }))['data']);
  }

  /* ─── субагенты (ЭП-2: профили с флагом delegate, настройки делегирования — право admin по таблице протокола) ─── */

  /** Профили аккаунтов сервера с флагом delegate (cmd:profile.list); отказ или пусто — профили из ack на hello. */
  async profileList(): Promise<ProfileInfo[]> {
    try {
      const r = await this.client.cmd({ type: 'cmd:profile.list' });
      const list = (r['data'] as { profiles?: unknown } | undefined)?.profiles;
      return Array.isArray(list) ? (list as ProfileInfo[]) : [];
    } catch {
      return [...this.profiles];
    }
  }
  /** Настройки сабагентов (cmd:delegate.settings): аккаунт и режим по умолчанию; null — как у родителя. */
  async delegateSettings(): Promise<DelegateSettings> {
    const r = await this.client.cmd({ type: 'cmd:delegate.settings' });
    return delegateSettingsSchema.parse(r['data']);
  }
  /** Изменить настройки сабагентов (переданные поля; null — «как у родителя»); отказ — ClientError (BAD_MODE, UNAUTHORIZED). */
  async setDelegateSettings(patch: { account?: string | null; mode?: string | null }): Promise<DelegateSettings> {
    const r = await this.client.cmd({ type: 'cmd:delegate.settings.set', ...patch });
    return delegateSettingsSchema.parse(r['data']);
  }

  /* ─── аккаунты (ЭП-4: cmd:profile.* — исполняет хост; чтение моделей/лимитов — право read, остальное — admin) ─── */

  /**
   * Аккаунты с полными сведениями хоста: имена — из реестра хаба (cmd:profile.list), по каждому — cmd:profile.models без
   * refresh (хост отдаёт profileInfo: ключ …ABCD, вход, источник лимитов, модели, флаги); отказ хоста или возможности
   * `accounts` нет — запись реестра как есть. Дальше список ведётся event:profiles. Отказ profile.list — профили из ack.
   */
  async loadAccounts(): Promise<ProfileInfo[]> {
    let base: ProfileInfo[];
    try {
      const r = await this.client.cmd({ type: 'cmd:profile.list' });
      base = parseProfileList((r['data'] as { profiles?: unknown } | undefined)?.profiles);
    } catch {
      base = [...this.profiles];
    }
    const full = this.canAccounts ? await Promise.all(base.map(async (p) => {
      try { const r = await this.client.cmd({ type: 'cmd:profile.models', profile: p.name }); return parseProfileOf(r['data']) ?? p; }
      catch { return p; }
    })) : base;
    this.setAccounts(full);
    return full;
  }
  private setAccounts(list: ProfileInfo[]): void {
    this.accountList = list;
    this.notify();
  }
  /**
   * Сведения одного аккаунта из ответа хоста — в список (нового — в конец). Поверх того, что уже известно: event:profiles
   * от хоста (например, модели после добавления) может прийти раньше ответа на команду — тогда в ответе моделей ещё нет,
   * а приславшее их событие свежее; поля, которые правка сняла (null), убираются явно (cleared).
   */
  private mergeAccount(p: ProfileInfo, cleared: ReadonlySet<string> = new Set(), replace = false): void {
    const cur = this.accountList;
    const base = cur?.find((x) => x.name === p.name);
    const next = (replace ? { ...p } : { ...base, ...p }) as ProfileInfo;
    for (const k of cleared) delete (next as unknown as Record<string, unknown>)[k];
    if (!cur) { this.setAccounts([next]); return; }
    this.setAccounts(base ? cur.map((x) => (x.name === p.name ? next : x)) : [...cur, next]);
  }

  /** Новый аккаунт на ключе (cmd:profile.add → { profile }): ключ уходит только в кадре команды, в состоянии источника не остаётся. */
  async profileAdd(d: AddDraft): Promise<ProfileInfo> {
    const r = await this.client.cmd({
      type: 'cmd:profile.add', name: d.name, template: d.template, apiKey: d.apiKey,
      ...(d.displayName !== undefined && d.displayName !== '' ? { displayName: d.displayName } : {}),
      ...(d.baseUrl !== undefined && d.baseUrl !== '' ? { baseUrl: d.baseUrl } : {}),
    });
    const p = parseProfileOf(r['data']);
    if (!p) throw new Error('хост не вернул аккаунт');
    this.mergeAccount(p);
    // хост сразу после add спрашивает модели у провайдера (event:profiles с ними может опередить ответ) — сверим сведения
    // с хостом ещё раз, не задерживая ответ: список станет свежим следующим кадром
    void this.profileModels(d.name).catch(() => undefined);
    return p;
  }
  /** Правка профиля (cmd:profile.update → { profile, restarted?, busy? }): флаги, модель, лимит ответа, окно; apiKey — новый ключ (только запись), restarted/busy — сколько сессий аккаунта перезапущено. */
  async profileUpdate(name: string, patch: ProfilePatch): Promise<{ profile: ProfileInfo; restarted?: number; busy?: number }> {
    const { apiKey, ...rest } = patch;
    const r = await this.client.cmd({ type: 'cmd:profile.update', profile: name, ...rest, ...(apiKey !== undefined ? { apiKey } : {}) });
    const d = r['data'] as { profile?: unknown; restarted?: unknown; busy?: unknown } | undefined;
    const p = parseProfileOf(d);
    if (!p) throw new Error('хост не вернул аккаунт');
    this.mergeAccount(p, new Set(Object.entries(rest).filter(([, v]) => v === null).map(([k]) => k)));
    return { profile: p, ...(typeof d?.restarted === 'number' ? { restarted: d.restarted } : {}), ...(typeof d?.busy === 'number' ? { busy: d.busy } : {}) };
  }
  /** Убрать аккаунт (cmd:profile.remove → { removed, folder }): с сессиями — PROFILE_IN_USE; список придёт event:profiles. */
  async profileRemove(name: string): Promise<{ removed: string; folder: boolean }> {
    const r = await this.client.cmd({ type: 'cmd:profile.remove', profile: name });
    const d = r['data'] as { removed?: unknown; folder?: unknown } | undefined;
    return { removed: typeof d?.removed === 'string' ? d.removed : name, folder: d?.folder === true };
  }
  /** Проверить ключ мини-запросом (cmd:profile.check → { ok, ms, status?, message? }): существующий аккаунт или черновик шаблона. */
  async profileCheck(q: { profile: string } | KeyDraft): Promise<KeyCheck> {
    const f: ClientFrame = 'profile' in q
      ? { type: 'cmd:profile.check', profile: q.profile }
      : { type: 'cmd:profile.check', template: q.template, apiKey: q.apiKey, ...(q.baseUrl !== undefined && q.baseUrl !== '' ? { baseUrl: q.baseUrl } : {}), ...(q.model !== undefined ? { model: q.model } : {}) };
    return parseKeyCheck((await this.client.cmd(f))['data']);
  }
  /** Вход в подписку Claude на сервере (cmd:profile.login.start → { loginId, url?, rbId? }): существующий аккаунт (profile) или новый (name / подпись; иначе имя из почты); ход — loginOf(loginId). */
  async loginStart(o: { profile?: string; name?: string; displayName?: string } = {}): Promise<{ loginId: string; url?: string; rbId?: string }> {
    const r = await this.client.cmd({
      type: 'cmd:profile.login.start', width: 1100, height: 720,
      ...(o.profile !== undefined ? { profile: o.profile } : {}), ...(o.name !== undefined ? { name: o.name } : {}), ...(o.displayName !== undefined ? { displayName: o.displayName } : {}),
    });
    const d = r['data'] as { loginId?: unknown; url?: unknown; rbId?: unknown } | undefined;
    const loginId = typeof d?.loginId === 'string' ? d.loginId : '';
    if (!loginId) throw new Error('хост не начал вход');
    return { loginId, ...(typeof d?.url === 'string' ? { url: d.url } : {}), ...(typeof d?.rbId === 'string' ? { rbId: d.rbId } : {}) };
  }
  /** Код со страницы Anthropic руками (запасной путь) — cmd:profile.login.code; отказ — LOGIN_FAILED. */
  async loginCode(loginId: string, code: string): Promise<void> { await this.client.cmd({ type: 'cmd:profile.login.code', loginId, code }); }
  /** Прервать вход (cmd:profile.login.cancel): процесс и вкладка закрываются, аккаунт не создаётся. */
  async loginCancel(loginId: string): Promise<void> { await this.client.cmd({ type: 'cmd:profile.login.cancel', loginId }); }
  /** Выпуск токена подписки на сервере (cmd:profile.token.start → { loginId, url? }): страницу входа открывает кнопка в окне; код руками — loginCode; токен — tokenTake. */
  async tokenStart(): Promise<{ loginId: string; url?: string }> {
    const r = await this.client.cmd({ type: 'cmd:profile.token.start' });
    const d = r['data'] as { loginId?: unknown; url?: unknown } | undefined;
    const loginId = typeof d?.loginId === 'string' ? d.loginId : '';
    if (!loginId) throw new Error('хост не начал выпуск токена');
    return { loginId, ...(typeof d?.url === 'string' ? { url: d.url } : {}) };
  }
  /** Забрать выпущенный токен (cmd:profile.token.take → { token }) — один раз; не готов — NO_TOKEN. Токен — только в ответе, в состоянии не хранится. */
  async tokenTake(loginId: string): Promise<string> {
    const r = await this.client.cmd({ type: 'cmd:profile.token.take', loginId });
    const t = (r['data'] as { token?: unknown } | undefined)?.token;
    if (typeof t !== 'string' || t === '') throw new Error('хост не вернул токен');
    return t;
  }
  /** Модели аккаунта (cmd:profile.models → { profile }): refresh — спросить у провайдера / Claude Code заново (MODELS_FAILED); свежие сведения — в список. */
  async profileModels(name: string, refresh = false): Promise<ProfileInfo> {
    const r = await this.client.cmd({ type: 'cmd:profile.models', profile: name, ...(refresh ? { refresh: true } : {}) });
    const p = parseProfileOf(r['data']);
    if (!p) throw new Error('хост не вернул модели');
    this.mergeAccount(p, new Set(), true); // ответ — самые свежие сведения целиком
    return p;
  }
  /** Лимиты аккаунта (cmd:profile.usage → { usage, note? }): refresh — спросить источник заново; источника нет — usage null с заметкой. Запомнит и пришлёт событием. */
  async profileUsage(name: string, refresh = false): Promise<{ usage: UsageInfo | null; note?: string }> {
    const r = await this.client.cmd({ type: 'cmd:profile.usage', profile: name, ...(refresh ? { refresh: true } : {}) });
    const d = parseUsageData(r['data']);
    if (d.usage) { this.usageMap.set(name, d.usage); this.usageNotes.delete(name); } else if (d.note) this.usageNotes.set(name, d.note);
    this.notify();
    return d;
  }

  /* ─── MCP (ЭП-5: cmd:mcp.* — исполняет хост; право admin по таблице протокола; секреты — только в кадре) ─── */

  /**
   * Общий список среды (cmd:mcp.shared): check — статусы (`claude mcp list` у каждой цели, до минуты); без проверки
   * статусы «unknown» — известные не затираем (иначе список моргает после каждого действия). Читается при входе в раздел,
   * после действий и по event:mcp (здесь или из другого окна).
   */
  async loadMcp(check = false): Promise<McpShared> {
    const r = await this.client.cmd({ type: 'cmd:mcp.shared', ...(check ? { check: true } : {}) }, { timeoutMs: check ? 190_000 : 40_000 });
    const next = parseMcpShared(r['data']);
    this.mcpState = check ? next : keepKnownStatuses(this.mcpState, next);
    this.mcpVersion++;
    this.notify();
    return this.mcpState;
  }
  /** Серверы аккаунта со статусами (cmd:mcp.list → { servers }): `claude mcp list` проверяет каждый — до минуты. */
  async mcpListOf(profile: string): Promise<McpServer[]> {
    return parseMcpServers((await this.client.cmd({ type: 'cmd:mcp.list', profile }, { timeoutMs: 130_000 }))['data']);
  }
  /** Добавить сервер аккаунту (cmd:mcp.add → { servers }): значения заголовков и переменных уходят только в кадре. */
  async mcpAdd(profile: string, name: string, config: McpConfig): Promise<McpServer[]> {
    return parseMcpServers((await this.client.cmd({ type: 'cmd:mcp.add', profile, name, config }, { timeoutMs: 130_000 }))['data']);
  }
  /** Убрать сервер у аккаунта (cmd:mcp.remove → { servers }). */
  async mcpRemove(profile: string, name: string): Promise<McpServer[]> {
    return parseMcpServers((await this.client.cmd({ type: 'cmd:mcp.remove', profile, name }, { timeoutMs: 130_000 }))['data']);
  }
  /** Включить/выключить общий сервер у аккаунта (cmd:mcp.toggle): копия остаётся, у аккаунта — из неё; список — заново без проверки. */
  async mcpToggle(profile: string, name: string, on: boolean): Promise<void> {
    await this.client.cmd({ type: 'cmd:mcp.toggle', profile, name, on }, { timeoutMs: 130_000 });
    void this.loadMcp(false).catch(() => undefined);
  }
  /** Добавить сервер всем аккаунтам (или перечисленным) и в общий список (cmd:mcp.shared.add → { results }). */
  async mcpSharedAdd(name: string, config: McpConfig, profiles?: string[]): Promise<McpSharedResult[]> {
    const r = await this.client.cmd({ type: 'cmd:mcp.shared.add', name, config, ...(profiles ? { profiles } : {}) }, { timeoutMs: 310_000 });
    void this.loadMcp(false).catch(() => undefined);
    return parseResults((r['data'] as { results?: unknown } | undefined)?.['results'] ?? r['data']);
  }
  /** Удалить сервер у всех аккаунтов и из общего списка (cmd:mcp.shared.remove → { results }). */
  async mcpSharedRemove(name: string): Promise<McpSharedResult[]> {
    const r = await this.client.cmd({ type: 'cmd:mcp.shared.remove', name }, { timeoutMs: 310_000 });
    void this.loadMcp(false).catch(() => undefined);
    return parseResults((r['data'] as { results?: unknown } | undefined)?.['results'] ?? r['data']);
  }
  /** Стандартный набор z.ai всем аккаунтам — недостающие (cmd:mcp.preset → { added, results }). */
  async mcpPreset(): Promise<{ added: string[]; results: Record<string, McpSharedResult[]> }> {
    const r = await this.client.cmd({ type: 'cmd:mcp.preset', preset: 'zai' }, { timeoutMs: 310_000 });
    void this.loadMcp(false).catch(() => undefined);
    return parseMcpPreset(r['data']);
  }
  /** Поиск в каталоге MCP (cmd:mcp.catalog.search → { entries, skipped }): официальный реестр, до 30 записей. */
  async mcpCatalogSearch(query: string): Promise<{ entries: McpCatalogEntry[]; skipped: number }> {
    return parseMcpCatalog((await this.client.cmd({ type: 'cmd:mcp.catalog.search', query }, { timeoutMs: 50_000 }))['data']);
  }
  /** Вход OAuth в MCP-сервер на сервере (cmd:mcp.login.start → { loginId, url?, rbId? }): вкладка браузера на сервере, ход — loginOf. */
  async mcpLoginStart(profile: string, name: string): Promise<{ loginId: string; url?: string; rbId?: string }> {
    const r = await this.client.cmd({ type: 'cmd:mcp.login.start', profile, name, width: 1100, height: 720 }, { timeoutMs: 70_000 });
    const d = r['data'] as { loginId?: unknown; url?: unknown; rbId?: unknown } | undefined;
    const loginId = typeof d?.loginId === 'string' ? d.loginId : '';
    if (!loginId) throw new Error('хост не начал вход');
    return { loginId, ...(typeof d?.url === 'string' ? { url: d.url } : {}), ...(typeof d?.rbId === 'string' ? { rbId: d.rbId } : {}) };
  }

  /** Каждый кадр сервера (не ответ) из транспорта — сюда. */
  ingest(f: ClientFrame): void {
    const type = String(f['type']);
    const sessionId = typeof f['sessionId'] === 'string' ? f['sessionId'] : '';
    // сигналы уведомлений (Э3-7c) — подписчикам onSignal мимо состояния: итог хода, карточка, смерть движка
    if (type === 'event:turn.result' || type === 'event:permission.request' || type === 'event:error') {
      const signal = signalOf(f);
      if (signal) this.signal(signal);
    }
    switch (type) {
      case 'event:session.created':
      case 'event:session.updated': {
        const s = f['session'] as SessionSummaryV2 | undefined;
        if (s) { this.rows.set(s.id, this.withStopped(this.rows.get(s.id), rowOf(s, this.env))); this.touchParent(s.parentSessionId); }
        this.touched.rows = true;
        this.rowsCache = null;
        break;
      }
      case 'event:session.state': {
        const row = this.rows.get(sessionId);
        if (row && typeof f['state'] === 'string') {
          const state = ROW_STATE[f['state']] ?? 'idle';
          const next: SessionRow = { ...row, state, hubState: f['state'], ...(state === 'wait' ? { urgent: true } : {}) };
          if (state !== 'wait') delete next.urgent;
          this.rows.set(sessionId, this.withStopped(row, next));
          this.touched.rows = true;
          this.rowsCache = null;
          // состояние хода меняет пометку «печатает» у последней записи — лента тоже изменилась
          this.touch(sessionId);
          // воркер изменил состояние — карточка делегирования в ленте родителя (ЭП-2) живая: пересчитать
          this.touchParent(row.parent);
        }
        break;
      }
      case 'event:session.queue': {
        // очередь реплик: превью и метки; по ним реплика в ленте узнаёт свою запись (чтобы убраться из очереди)
        const q = f['queue'];
        if (Array.isArray(q)) {
          this.queues.set(sessionId, q.filter((x): x is QueuedMessageV2 => typeof x === 'object' && x !== null && typeof (x as { id?: unknown }).id === 'string'));
          this.touch(sessionId);
        }
        break;
      }
      case 'event:session.deleted': {
        this.touchParent(this.rows.get(sessionId)?.parent);
        this.rows.delete(sessionId);
        this.rowsCache = null;
        this.touched.rows = true;
        this.feeds.delete(sessionId);
        this.cards.delete(sessionId);
        this.queues.delete(sessionId);
        break;
      }
      case 'event:feed.item': {
        const item = f['item'] as HubItem | undefined;
        if (!item) return;
        // у элемента версия только растёт: поздний догон не затирает живое
        if (this.upsert(this.state(sessionId), item)) this.touch(sessionId);
        break;
      }
      case 'event:feed.delta': {
        // печать: дельты клеятся к элементу с его id (новый объект — соседние записи не пересоздаются), готовый блок
        // придёт элементом с версией ≥ 1; ввод вызова (input_json) — заготовка шага «готовит Write…» с именем
        // инструмента; живой вывод команды (output) — хвост в элементе вызова
        const seq = typeof f['seq'] === 'number' ? f['seq'] : 0;
        const st = this.state(sessionId);
        for (const p of (f['parts'] as Array<{ itemId: string; kind: string; delta: string; tool?: string }> | undefined) ?? []) {
          const at = st.index.get(p.itemId);
          const cur = at !== undefined ? st.items[at] : undefined;
          if (p.kind === 'input_json') {
            if (cur) continue; // вызов уже родился элементом
            this.upsert(st, { id: p.itemId, v: 0, seq, ts: 0, kind: 'tool', data: { callId: p.itemId, tool: p.tool ?? '…', status: 'running', input: { preparing: true } } } as unknown as HubItem);
            continue;
          }
          if (p.kind === 'output') {
            // живой вывод — только идущему вызову (готовому результат приклеит элемент с новой версией)
            if (!cur || cur.kind !== 'tool' || cur.data.status !== 'running') continue;
            const tail = String(cur.data.output ?? '') + p.delta;
            st.items[at!] = { ...cur, data: { ...cur.data, output: tail.length > OUTPUT_TAIL ? tail.slice(-OUTPUT_TAIL) : tail } } as HubItem;
            continue;
          }
          if (cur && cur.v > 0) continue; // блок уже дописан — дельты к нему опоздали
          const kind = p.kind === 'thinking' ? 'thinking' : 'text';
          if (cur && cur.kind !== kind) continue;
          if (cur) {
            const text = String(cur.data.text);
            st.items[at!] = text.length >= DELTA_TEXT_MAX ? cur : { ...cur, data: { ...cur.data, text: text.length + p.delta.length > DELTA_TEXT_MAX ? text + p.delta.slice(0, DELTA_TEXT_MAX - text.length) : text + p.delta, truncated: text.length + p.delta.length >= DELTA_TEXT_MAX ? true : cur.data.truncated } } as HubItem;
          } else {
            this.upsert(st, { id: p.itemId, v: 0, seq, ts: 0, kind, data: { text: p.delta.slice(0, DELTA_TEXT_MAX), truncated: p.delta.length >= DELTA_TEXT_MAX } } as unknown as HubItem);
          }
        }
        this.touch(sessionId);
        break;
      }
      case 'event:permission.request': {
        const requestId = String(f['requestId'] ?? '');
        const toolName = String(f['toolName'] ?? '');
        const input = (f['input'] ?? {}) as Record<string, unknown>;
        const command = typeof input['command'] === 'string' ? input['command'] : typeof input['file_path'] === 'string' ? String(input['file_path']) : '';
        const options = Array.isArray(f['options']) ? (f['options'] as unknown[]).map((o) => (typeof o === 'object' && o !== null ? o as Record<string, unknown> : {})).filter((o) => typeof o['id'] === 'string' && typeof o['label'] === 'string').map((o) => ({ id: String(o['id']), label: String(o['label']), ...(typeof o['description'] === 'string' ? { description: o['description'] } : {}) })) : undefined;
        const diffs = Array.isArray(f['diffs']) ? (f['diffs'] as unknown[]).map((d) => (typeof d === 'object' && d !== null ? d as Record<string, unknown> : {})).filter((d) => typeof d['path'] === 'string' && typeof d['diff'] === 'string').map((d) => ({ path: String(d['path']), diff: String(d['diff']) })) : undefined;
        const questions = Array.isArray(f['questions']) ? (f['questions'] as unknown[]).map((q) => (typeof q === 'object' && q !== null ? q as Record<string, unknown> : {})).filter((q) => typeof q['question'] === 'string').map((q) => ({
          ...(typeof q['id'] === 'string' ? { id: String(q['id']) } : {}),
          ...(typeof q['header'] === 'string' ? { header: String(q['header']) } : {}),
          question: String(q['question']),
          ...(Array.isArray(q['options']) ? { options: (q['options'] as unknown[]).map((o) => (typeof o === 'object' && o !== null ? o as Record<string, unknown> : {})).filter((o) => typeof o['label'] === 'string').map((o) => ({ label: String(o['label']), ...(typeof o['description'] === 'string' ? { description: o['description'] } : {}) })) } : {}),
        })) : undefined;
        // харнес (Э3-6): заголовок и варианты — от Codex / ACP-агента; у Claude — как раньше
        const harnessKind = typeof f['kind'] === 'string' && f['kind'] !== 'tool' ? f['kind'] : undefined;
        const header = typeof f['title'] === 'string' ? f['title'] : undefined;
        const card: PendingPermission = {
          kind: 'permission', requestId,
          title: questions ? 'Вопрос агента' : harnessKind === 'file_change' || toolName === 'Edit' || toolName === 'Write' ? 'Разрешить правку?' : harnessKind === 'network' ? 'Разрешить доступ в сеть?' : 'Разрешить команду?',
          tag: toolName, when: '', command: command || JSON.stringify(input).slice(0, 200), why: header ?? '', at: typeof f['ts'] === 'number' ? f['ts'] : Date.now(),
          ...(harnessKind !== undefined ? { harnessKind } : {}), ...(header !== undefined ? { header } : {}),
          ...(options !== undefined && options.length > 0 ? { options } : {}),
          ...(diffs !== undefined && diffs.length > 0 ? { diffs } : {}), ...(questions !== undefined && questions.length > 0 ? { questions } : {}),
          ...(typeof f['timeoutMs'] === 'number' ? { timeoutMs: f['timeoutMs'] } : {}),
        };
        const map = this.cards.get(sessionId) ?? new Map<string, PendingPermission>();
        map.set(requestId, card);
        this.cards.set(sessionId, map);
        this.state(sessionId);
        this.touch(sessionId);
        break;
      }
      case 'event:permission.result':
        this.cards.get(sessionId)?.delete(String(f['requestId'] ?? ''));
        this.touch(sessionId);
        break;
      case 'event:device.pair': {
        const pair = f['pair'] as EventDevicePair['pair'] | undefined;
        if (!pair) return;
        this.pairs.set(pair.pairId, pair);
        break;
      }
      // аккаунты (ЭП-4): изменения (правка, модели, вход) — полный список от хоста; лимиты — по аккаунту; ход входа — по loginId
      case 'event:profiles':
        this.accountList = parseProfileList(f['profiles']);
        break;
      case 'event:usage': {
        const u = parseUsage(f['usage']);
        const name = typeof f['profile'] === 'string' ? f['profile'] : '';
        if (u && name !== '') { this.usageMap.set(name, u); this.usageNotes.delete(name); }
        break;
      }
      case 'event:profile.login': {
        const ev = parseLoginEvent(f);
        if (!ev) return;
        this.loginMap.set(ev.loginId, ev);
        break;
      }
      // MCP изменились (здесь или из другого окна): список — заново без проверки (по файлам, быстро), статусы — известные
      case 'event:mcp': {
        this.mcpVersion++;
        if (this.mcpState !== null) void this.loadMcp(false).catch(() => undefined);
        break;
      }
      case 'event:projects':
        // полный список — всем при любом изменении (создан, переименован, удалён; и из другого окна пульта)
        this.projectList = parseProjects(f['projects']);
        break;
      case 'event:term.output':
      case 'event:term.exit': {
        // поток терминала — не состояние React: прямо подписчикам (xterm карточки), рендер не вызывает
        const ev = parseTermEvent(f);
        if (!ev) return;
        const fans = this.termFans.get(ev.termId);
        if (fans?.size) { for (const fn of fans) fn(ev); return; }
        if (ev.type === 'exit') { this.termEarly.delete(ev.termId); return; }
        const early = this.termEarly.get(ev.termId) ?? [];
        if (early.length < TERM_EARLY_MAX) early.push(ev);
        this.termEarly.set(ev.termId, early);
        return;
      }
      case 'event:rb.frame':
      case 'event:rb.state':
      case 'event:rb.exit': {
        // поток браузера — не состояние React: кадр прямо в <img> карточки, рендер не вызывает
        const ev = parseRbEvent(f);
        if (!ev) return;
        const fans = this.rbFans.get(ev.rbId);
        if (fans?.size) { for (const fn of fans) fn(ev); return; }
        if (ev.type === 'exit') { this.rbEarly.delete(ev.rbId); return; }
        // до подписки: кадр и state — только последние (старые кадры показывать нечего), exit — всегда
        const early = (this.rbEarly.get(ev.rbId) ?? []).filter((x) => x.type !== ev.type);
        if (early.length < RB_EARLY_MAX) early.push(ev);
        this.rbEarly.set(ev.rbId, early);
        return;
      }
      default:
        return;
    }
    this.notify();
  }

  /* ─── терминал (Э3-2: исполняет хост, право — по таблице протокола; поток — onTerm) ─── */

  /** Открыть терминал в папке сессии (cwd — подпапка относительно cwd сессии): снаряд хоста, подписчик — это соединение. */
  async termOpen(sessionId: string, cols: number, rows: number, cwd?: string): Promise<TermInfo> {
    const r = await this.client.cmd({ type: 'cmd:term.open', sessionId, cols, rows, ...(cwd !== undefined ? { cwd } : {}) });
    const t = parseTermInfo(r['data']);
    if (!t) throw new Error('хаб не вернул терминал');
    return t;
  }
  /** Подключиться к открытому терминалу (второе окно, после обрыва): scrollback — всё, что было до подписки. */
  async termAttach(sessionId: string, termId: string): Promise<TermAttached> {
    const r = await this.client.cmd({ type: 'cmd:term.attach', sessionId, termId });
    return parseTermAttach(r['data']);
  }
  /** Терминалы сессии на хосте (закрываемые не видны). */
  async termList(sessionId: string): Promise<TermInfo[]> {
    const r = await this.client.cmd({ type: 'cmd:term.list', sessionId });
    return parseTermList(r['data']);
  }
  async termInput(sessionId: string, termId: string, data: string): Promise<void> { await this.client.cmd({ type: 'cmd:term.input', sessionId, termId, data }); }
  async termResize(sessionId: string, termId: string, cols: number, rows: number): Promise<void> { await this.client.cmd({ type: 'cmd:term.resize', sessionId, termId, cols, rows }); }
  /** Закрыть терминал (убить снаряд): подписчики получат exit. */
  async termClose(sessionId: string, termId: string): Promise<void> { await this.client.cmd({ type: 'cmd:term.close', sessionId, termId }); }
  /**
   * Подписаться на поток терминала: вывод и выход процесса. Пришедшее до подписки (пока ехал ответ open/attach) —
   * первым делом. Возвращает отписку.
   */
  onTerm(termId: string, fn: (ev: TermEvent) => void): () => void {
    let set = this.termFans.get(termId);
    if (!set) { set = new Set(); this.termFans.set(termId, set); }
    set.add(fn);
    const early = this.termEarly.get(termId);
    if (early) { this.termEarly.delete(termId); for (const ev of early) fn(ev); }
    return () => { const s = this.termFans.get(termId); s?.delete(fn); if (s?.size === 0) this.termFans.delete(termId); };
  }

  /* ─── браузер (Э3-3: исполняет хост — Chromium на машине сервера; право — admin по таблице протокола; поток — onRb) ─── */

  /** Открыть браузер на сервере (вкладка Chromium): подписчик — это соединение; ackFrames — кадры по подтверждению (rbAck). */
  async rbOpen(o: { url?: string; width: number; height: number; quality?: number; ackFrames?: boolean }): Promise<RbInfo> {
    const r = await this.client.cmd({ type: 'cmd:rb.open', width: o.width, height: o.height, ...(o.url !== undefined ? { url: o.url } : {}), ...(o.quality !== undefined ? { quality: o.quality } : {}), ...(o.ackFrames ? { ackFrames: true } : {}) });
    const b = parseRbInfo(r['data']);
    if (!b) throw new Error('хаб не вернул браузер');
    return b;
  }
  /** Подключиться к открытому браузеру (второе окно, после обрыва): последний кадр придёт сразу. */
  async rbAttach(rbId: string, ackFrames = true): Promise<RbInfo> {
    const r = await this.client.cmd({ type: 'cmd:rb.attach', rbId, ...(ackFrames ? { ackFrames: true } : {}) });
    const b = parseRbInfo(r['data']);
    if (!b) throw new Error('хаб не вернул браузер');
    return b;
  }
  /** Открытые браузеры на сервере (закрываемые не видны). */
  async rbList(): Promise<RbInfo[]> {
    const r = await this.client.cmd({ type: 'cmd:rb.list' });
    return parseRbList(r['data']);
  }
  /** Кадр показан — отпускает следующий (для подписки с ackFrames). Ответ хаба не ждём — нечего. */
  rbAck(rbId: string): Promise<void> { return this.client.cmd({ type: 'cmd:rb.ack', rbId }).then(() => undefined, () => undefined); }
  /** Перейти по адресу (схему допишет сервер; чужие схемы — отказ RB_BAD_URL) или назад/вперёд/обновить/стоп. */
  async rbNavigate(rbId: string, q: { url?: string; action?: 'back' | 'forward' | 'reload' | 'stop' }): Promise<void> {
    await this.client.cmd({ type: 'cmd:rb.navigate', rbId, ...(q.url !== undefined ? { url: q.url } : {}), ...(q.action !== undefined ? { action: q.action } : {}) });
  }
  /** Ввод мыши/клавиатуры (координаты — в пикселях кадра; формы — rbInputSchema протокола). */
  async rbInput(rbId: string, input: RbInput): Promise<void> { await this.client.cmd({ type: 'cmd:rb.input', rbId, input: rbInputSchema.parse(input) }); }
  /** Размер окна браузера на сервере (320–2560 × 240–1600 — за пределами хост откажет). */
  async rbResize(rbId: string, width: number, height: number): Promise<void> { await this.client.cmd({ type: 'cmd:rb.resize', rbId, width, height }); }
  /** Закрыть браузер (вкладка и процесс, если она одна): подписчики получат rb.exit. */
  async rbClose(rbId: string): Promise<void> { await this.client.cmd({ type: 'cmd:rb.close', rbId }); }
  /**
   * Подписаться на поток браузера: кадры, состояние страницы, закрытие. Пришедшее до подписки (пока ехал ответ
   * open/attach: последний кадр и state) — первым делом. Возвращает отписку.
   */
  onRb(rbId: string, fn: (ev: RbEvent) => void): () => void {
    let set = this.rbFans.get(rbId);
    if (!set) { set = new Set(); this.rbFans.set(rbId, set); }
    set.add(fn);
    const early = this.rbEarly.get(rbId);
    if (early) { this.rbEarly.delete(rbId); for (const ev of early) fn(ev); }
    return () => { const s = this.rbFans.get(rbId); s?.delete(fn); if (s?.size === 0) this.rbFans.delete(rbId); };
  }

  /* ─── уведомления (Э3-7c: сигналы хаба — итог хода, карточка разрешения, смерть движка; решение — lib/notify.ts) ─── */

  /**
   * Подписаться на сигналы уведомлений: приходят всем (protocol-v2 §4.2), без подписки на ленту. Пришедшие до подписки
   * (пульт монтировался раньше хаба) — первым делом. Возвращает отписку.
   */
  onSignal(fn: (s: Signal) => void): () => void {
    this.signalFans.add(fn);
    const early = this.signalEarly;
    this.signalEarly = [];
    for (const s of early) fn(s);
    return () => { this.signalFans.delete(fn); };
  }

  private signal(s: Signal): void {
    if (this.signalFans.size) { for (const fn of this.signalFans) fn(s); return; }
    if (this.signalEarly.length < SIGNAL_EARLY_MAX) this.signalEarly.push(s);
  }

  /* ─── проекты (настройки → «Проекты», новая сессия) ─── */

  /** Что станет с папкой — превью (cmd:project.inspect); без побочных эффектов. */
  async inspectProject(q: InspectQuery): Promise<InspectData> {
    const r = await this.client.cmd({ type: 'cmd:project.inspect', ...q });
    return r['data'] as InspectData;
  }
  /** Создать проект (пустая папка / клон / готовая папка); клон — до 10 минут. Отказ — ClientError с кодом беты. */
  async createProject(q: CreateQuery): Promise<CreateData> {
    const r = await this.client.cmd({ type: 'cmd:project.create', ...q }, { timeoutMs: PROJECT_CREATE_TIMEOUT_MS });
    const d = r['data'] as { project?: unknown; action?: unknown; path?: unknown } | undefined;
    return { project: parseProject(d?.project), action: (d?.action as CreateData['action']) ?? 'created', path: String(d?.path ?? '') };
  }
  /** Обзор для экрана: хранилище, у каждого проекта — есть ли папка, git; папки хранилища без проекта. */
  async scanProjects(): Promise<ScanData> {
    const r = await this.client.cmd({ type: 'cmd:project.scan' });
    const d = r['data'] as { storage?: unknown; projects?: unknown; orphans?: unknown } | undefined;
    const storage = parseStorage(d?.storage);
    this.storage = storage;
    return { storage, projects: Array.isArray(d?.projects) ? (d['projects'] as ScanData['projects']) : [], orphans: Array.isArray(d?.orphans) ? (d['orphans'] as string[]) : [] };
  }
  /** Создать пропавшую папку проекта. */
  async mkdirProject(projectId: string): Promise<ProjectInfoFrame> {
    const r = await this.client.cmd({ type: 'cmd:project.mkdir', projectId });
    return parseProject((r['data'] as { project?: unknown } | undefined)?.project);
  }
  /** Только имя в списке, папка не трогается; список придёт event:projects. */
  async renameProject(projectId: string, name: string): Promise<void> { await this.client.cmd({ type: 'cmd:project.rename', projectId, name }); }
  /** Убрать из списка; сессии и папка на диске остаются. */
  async deleteProject(projectId: string): Promise<void> { await this.client.cmd({ type: 'cmd:project.delete', projectId }); }
  /** Сменить корень хранилища (нет — создаётся); путь проверяет сервер — STORAGE_PATH. */
  async setStorage(root: string): Promise<StorageInfo> {
    const r = await this.client.cmd({ type: 'cmd:storage.set', root });
    const storage = parseStorage((r['data'] as { storage?: unknown } | undefined)?.storage);
    this.storage = storage;
    return storage;
  }

  /* ─── поиск (Э3-7a: данные хаба, право — read; сниппет с подсветкой и маской секретов считает сервер) ─── */

  /**
   * Поиск по своим сессиям: слова — в именах, репликах, ответах и шагах (kinds; пусто — везде). Ответ — по схеме
   * протокола; чего не разобралось — пустой результат. Сервер без возможности `search` молчит на команде —
   * экраны проверяют canSearch до запроса.
   */
  async search(query: string, o: { kinds?: HubSearchKind[]; limit?: number } = {}): Promise<SearchData> {
    const r = await this.client.cmd({ type: 'cmd:search.query', query, ...(o.kinds !== undefined && o.kinds.length > 0 ? { kinds: o.kinds } : {}), ...(o.limit !== undefined ? { limit: o.limit } : {}) });
    return parseSearch(r['data']);
  }

  /* ─── панели (Э3-1: исполняет хост движков; право — read, иначе хаб откажет UNAUTHORIZED) ─── */

  /** Список папки сессии: путь относительно её cwd ('' — корень); выход за корень — OUTSIDE_ROOT. */
  async fsList(sessionId: string, path = ''): Promise<FsList> {
    const r = await this.client.cmd({ type: 'cmd:fs.list', sessionId, path });
    return parseFsList(r['data']);
  }
  /** Текст файла внутри папки сессии: до maxBytes (по умолчанию 256 КБ), обрезанный — truncated; бинарный — без текста. */
  async fsRead(sessionId: string, path: string, maxBytes = FS_READ_MAX_BYTES): Promise<FsRead> {
    const r = await this.client.cmd({ type: 'cmd:fs.read', sessionId, path, maxBytes });
    return parseFsRead(r['data']);
  }
  /** git-статус папки сессии: ветка, изменённые и новые файлы (пути от cwd); не репозиторий — branch null, не ошибка. */
  async gitStatus(sessionId: string): Promise<GitStatus> {
    const r = await this.client.cmd({ type: 'cmd:git.status', sessionId });
    return parseGitStatus(r['data']);
  }
  /** Слушающие порты машины хоста — свойство машины, сессия не нужна. */
  async netPorts(): Promise<ListenPort[]> {
    const r = await this.client.cmd({ type: 'cmd:net.ports' });
    return parsePorts(r['data']);
  }
  /** Нагрузка машины хоста: процессор, память, время в работе, свободное место. */
  async sysStats(): Promise<SysStats> {
    const r = await this.client.cmd({ type: 'cmd:sys.stats' });
    return parseSysStats(r['data']);
  }

  // ─── команды пульта → хаб ───────────────────────────────────────────────

  /** Реплика агенту; clientTag — метка, под которой реплика стоит в очереди сессии (по ней же убирается). */
  send(sessionId: string, text: string): Promise<ClientFrame> {
    const clientTag = `w${Date.now().toString(36)}-${(++this.sending).toString(36)}`;
    return this.client.cmd({ type: 'cmd:message.send', sessionId, text, clientTag });
  }
  /** Ответ на карточку: Claude — allow/deny; харнес (Э3-6) — вариантом карточки (decision) и/или ответами на вопросы (answers). */
  respond(sessionId: string, requestId: string, behavior: 'allow' | 'deny', decision?: string, answers?: Record<string, string>): Promise<ClientFrame> {
    return this.client.cmd({ type: 'cmd:permission.respond', sessionId, requestId, behavior, ...(decision !== undefined ? { decision } : {}), ...(answers !== undefined ? { answers } : {}) });
  }
  interrupt(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:interrupt', sessionId }); }
  wake(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:session.wake', sessionId }); }
  /** Удалить сессию (работающая не удаляется — отказ SESSION_BUSY); хаб разошлёт session.deleted, строка уйдёт из списка. */
  deleteSession(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:session.delete', sessionId }); }
  stop(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:session.stop', sessionId }); }

  /** Новая сессия: завести, открыть, первая реплика уходит ей. projectId — в проекте (хаб подставит папку и дефолты проекта); effort — усилие модели (null — по умолчанию). */
  async create(text: string, o: { cwd?: string; model?: string; profile?: string; name?: string; permissionMode?: string; projectId?: string; harness?: string; effort?: string | null } = {}): Promise<{ sessionId: string }> {
    const r = await this.client.cmd({
      type: 'cmd:session.new',
      ...(o.projectId !== undefined ? { projectId: o.projectId } : {}),
      ...(o.harness !== undefined ? { harness: o.harness } : {}),
      ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
      ...(o.model !== undefined ? { model: o.model } : {}),
      ...(o.profile !== undefined ? { profile: o.profile } : {}),
      ...(o.permissionMode !== undefined ? { permissionMode: o.permissionMode } : {}),
      ...(o.effort !== undefined && o.effort !== null ? { effort: o.effort } : {}),
      ...(o.name !== undefined ? { name: o.name } : {}),
    });
    const sessionId = String((r['data'] as { sessionId?: unknown } | undefined)?.sessionId ?? '');
    if (!sessionId) throw new Error('хаб не вернул id новой сессии');
    await this.open(sessionId);
    await this.send(sessionId, text);
    return { sessionId };
  }

  /**
   * Настройки живой сессии (25.12, пикеры композера): cmd:session.settings — модель, усилие (null — по умолчанию), режим
   * разрешений — на лету; аккаунт — только между ходами (занятой хаб ответит BUSY словами — источник бросит). Ответ несёт
   * сводку сессии — её поля уходят в строку списка сразу (не ждя event:session.updated, который хаб шлёт следом).
   */
  async sessionSettings(sessionId: string, patch: { profile?: string; model?: string; effort?: string | null; permissionMode?: string }): Promise<void> {
    const r = await this.client.cmd({ type: 'cmd:session.settings', sessionId, ...patch });
    const s = (r['data'] as { session?: SessionSummaryV2 } | undefined)?.session;
    const row = this.rows.get(sessionId);
    if (s && row) {
      const next: SessionRow = { ...row };
      if (s.profile !== undefined || s.model !== undefined) {
        next.profileId = s.profile ?? row.profileId;
        next.modelId = s.model ?? row.modelId;
        next.model = [s.profile ?? row.profileId, s.model ?? row.modelId].filter((x): x is string => typeof x === 'string' && x !== '').join(' · ') || 'по умолчанию';
      }
      if (s.permissionMode !== undefined) next.permissionMode = s.permissionMode;
      // усилие: сводка без него — «по умолчанию» (наши null/undefined); меняли усилие — верим ответу целиком
      if (patch.effort !== undefined || s.effort !== undefined) { if (s.effort) next.effort = s.effort; else delete next.effort; }
      this.rows.set(sessionId, this.withStopped(row, next));
      this.rowsCache = null;
      this.touched.rows = true;
      this.notify();
    }
  }

  /** Подписка на изменения: слушатель узнаёт, что изменилось — строки списка или ленты каких сессий (пачка кадров — одно уведомление). */
  subscribe(fn: (change: Change) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private notify(): void {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      const change = this.touched;
      this.touched = { rows: false, feeds: [] };
      for (const fn of this.listeners) fn(change);
    });
  }
}
