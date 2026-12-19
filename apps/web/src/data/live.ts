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
import { deviceListDataSchema, devicePairDataSchema, rbInputSchema, type DeviceInfo, type DevicePairData, type DeviceRight, type EventDevicePair, type FeedItem as HubItem, type ProjectInfoFrame, type RbInput, type SessionSummaryV2 } from '@perimeter/protocol';
import type { ClientFrame, ClientState, HelloDevice, HubClient, ModelInfo, ProfileInfo, ServerInfo } from '../lib/client';
import type { TransferSide } from '../lib/transfer';
import type { DiffLine, Env, FeedItem as ConsoleItem, FeedPermission, FeedStep, SessionRow, SessionState as RowState } from './types';
import { parseProject, parseProjects, parseStorage, type CreateData, type CreateQuery, type InspectData, type InspectQuery, type ScanData, type StorageInfo } from '../lib/projects';
import { FS_READ_MAX_BYTES, parseFsList, parseFsRead, parseGitStatus, parsePorts, parseRbEvent, parseRbInfo, parseRbList, parseSysStats, parseTermAttach, parseTermEvent, parseTermInfo, parseTermList, type FsList, type FsRead, type GitStatus, type ListenPort, type RbEvent, type RbInfo, type SysStats, type TermAttached, type TermEvent, type TermInfo } from '../lib/panels';
import { rich } from '../lib/rich';

type Transport = Pick<HubClient, 'cmd' | 'subscribe' | 'unsubscribe' | 'lastSeq'> & Partial<Pick<HubClient, 'state' | 'onState' | 'rights' | 'device' | 'features' | 'server' | 'models' | 'defaultModel' | 'profiles'>>;

/** Клон git может идти минутами — создание проекта ждёт дольше обычной команды (хаб даёт клону 10 минут). */
export const PROJECT_CREATE_TIMEOUT_MS = 11 * 60_000;
/** Список не получен при готовом соединении (таймаут) — повтор с паузой, не больше стольких раз. */
const START_RETRIES = 5;
/** События терминала, пришедшие раньше подписки onTerm (ответ open/attach ещё не разобран): копим не больше стольких. */
const TERM_EARLY_MAX = 64;
/** События браузера, пришедшие раньше подписки onRb: кадры тяжёлые — держим последний, state — последний, exit — всегда. */
const RB_EARLY_MAX = 8;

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

const toolLabel = (tool: string): string => {
  const known: Record<string, string> = { Bash: 'Команда', Read: 'Чтение', Edit: 'Правка', Write: 'Файл', Glob: 'Поиск', Grep: 'Поиск', WebSearch: 'Поиск в сети', WebFetch: 'Страница', TodoWrite: 'Задачи' };
  return known[tool] ?? tool;
};

const preview = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (v === undefined) return '';
  try { return JSON.stringify(v); } catch { return String(v); }
};

const sec = (ms: number | undefined): string => (ms === undefined ? '' : ms < 1000 ? `${ms} мс` : `${Math.round(ms / 1000)} с`);

/** Строка диффа из хунка: номера строк — счётчики от начала хунка (как у structuredPatch). */
function diffOf(hunks: Array<{ oldStart: number; newStart: number; lines: Array<{ t: string; text: string }> }>): DiffLine[] {
  const out: DiffLine[] = [];
  for (const h of hunks) {
    let a = h.oldStart;
    let b = h.newStart;
    for (const l of h.lines) {
      if (l.t === 'ctx') out.push({ a: String(a++), b: String(b++), sign: ' ', tokens: [[l.text]] });
      else if (l.t === 'del') out.push({ a: String(a++), b: null, sign: '−', kind: 'del', tokens: [[l.text]] });
      else out.push({ a: null, b: String(b++), sign: '+', kind: 'add', tokens: [[l.text]] });
    }
  }
  return out;
}

function stepOf(item: Extract<HubItem, { kind: 'tool' }>): FeedStep {
  const d = item.data;
  const edit = d.edit;
  const res: FeedStep['res'] = [];
  if (edit) {
    if (edit.added) res.push([`+${edit.added}`, 'add']);
    if (edit.removed) res.push([`−${edit.removed}`, 'del']);
  }
  if (d.status === 'running') res.push(['идёт']);
  else if (d.status === 'error') res.push(['ошибка']);
  else res.push([`ok${d.durationMs !== undefined ? ` · ${sec(d.durationMs)}` : ''}`]);
  const target = edit?.path ?? d.title ?? preview(d.input);
  return { tool: toolLabel(d.tool), target: target.length > 120 ? `${target.slice(0, 119)}…` : target, res, ...(edit && !edit.truncated ? { diff: diffOf(edit.hunks) } : {}) };
}

/** Подряд идущие вызовы инструментов — одна карточка шагов (как в макете: шаги свёрнуты в группу). */
function stepsCard(items: Array<Extract<HubItem, { kind: 'tool' }>>): ConsoleItem {
  const steps = items.map(stepOf);
  const added = items.reduce((n, i) => n + (i.data.edit?.added ?? 0), 0);
  const removed = items.reduce((n, i) => n + (i.data.edit?.removed ?? 0), 0);
  const files = new Set(items.flatMap((i) => (i.data.edit ? [i.data.edit.path] : []))).size;
  const ms = items.reduce((n, i) => n + (i.data.durationMs ?? 0), 0);
  const meta = [files ? `${files} файл${files === 1 ? '' : files < 5 ? 'а' : 'ов'}` : '', ms ? sec(ms) : ''].filter(Boolean).join(' · ');
  return { kind: 'steps', title: `${steps.length} шаг${steps.length === 1 ? '' : steps.length < 5 ? 'а' : 'ов'}`, meta: meta ? `· ${meta}` : '', added, removed, steps };
}

/**
 * Элементы ленты хаба (по порядку seq) → записи пульта. Печать (дельты) приходит элементом text/thinking с
 * неполным текстом и typing-меткой; последняя такая запись помечается «печатает», пока ход идёт.
 */
export function toConsoleItems(items: HubItem[], o: { pending?: PendingPermission[]; typing?: boolean } = {}): ConsoleItem[] {
  const out: ConsoleItem[] = [];
  let tools: Array<Extract<HubItem, { kind: 'tool' }>> = [];
  const flush = () => { if (tools.length) { out.push(stepsCard(tools)); tools = []; } };
  for (const it of items) {
    if (it.kind === 'tool') { tools.push(it); continue; }
    flush();
    if (it.kind === 'user') { if (it.data.internal !== true) out.push({ kind: 'you', paragraphs: paragraphs(it.data.text) }); }
    else if (it.kind === 'text') out.push({ kind: 'agent', paragraphs: paragraphs(it.data.text) });
    else if (it.kind === 'thinking') out.push({ kind: 'think', paragraphs: [[it.data.text]] });
    // turn, permission (запись о решении), error, notice, compact, subagent — в ленту пульта пока не рисуем
  }
  flush();
  if (o.typing) {
    const last = out.at(-1);
    if (last && last.kind === 'agent') (last as { typing?: boolean }).typing = true;
  }
  if (o.pending?.length) out.push(...o.pending);
  return out;
}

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
  };
}

/** Живой источник: кадры хаба приходят в ingest(), пульт читает sessions и feed() и слушает изменения. */
export class LiveSource {
  readonly env: Env;
  /** вход по ключу устройства (пульт открыт с публичного адреса), не доверие транспорта */
  readonly keyed: boolean;
  private readonly pairs = new Map<string, EventDevicePair['pair']>();
  private rows = new Map<string, SessionRow>();
  private readonly items = new Map<string, Map<string, HubItem>>();
  private readonly cards = new Map<string, Map<string, PendingPermission>>();
  private readonly listeners = new Set<() => void>();
  private readonly opened = new Set<string>();
  /** подписчики потока терминалов: termId → слушатели (карточка «Терминал») */
  private readonly termFans = new Map<string, Set<(ev: TermEvent) => void>>();
  /** вывод терминала до подписки — отдаётся первому onTerm(termId) */
  private readonly termEarly = new Map<string, TermEvent[]>();
  /** подписчики потока браузеров: rbId → слушатели (карточка «Браузер») */
  private readonly rbFans = new Map<string, Set<(ev: RbEvent) => void>>();
  /** события браузера до подписки — отдаются первому onRb(rbId) */
  private readonly rbEarly = new Map<string, RbEvent[]>();
  private projectList: ProjectInfoFrame[] = [];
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

  get sessions(): SessionRow[] { return [...this.rows.values()]; }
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
  /** Модели аккаунта сервера (из ack на hello): что предложить для новой сессии; пусто — выбора нет. */
  get models(): readonly ModelInfo[] { return this.client.models ?? []; }
  /** Модель по умолчанию (id), если клиент не выбрал. */
  get defaultModel(): string | undefined { return this.client.defaultModel; }
  /** Профили аккаунтов сервера (несколько аккаунтов): пусто — аккаунт один. */
  get profiles(): readonly ProfileInfo[] { return this.client.profiles ?? []; }
  /** Возможности сервера из ack на hello: `device.auth` — вход по ключу включён. */
  get features(): readonly string[] { return this.client.features ?? []; }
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

  /** Лента открытой сессии в записях пульта; чужую сессию не открывали — пусто. */
  feed(sessionId: string): ConsoleItem[] {
    const map = this.items.get(sessionId);
    if (!map) return [...(this.cards.get(sessionId)?.values() ?? [])];
    const sorted = [...map.values()].sort((a, b) => a.seq - b.seq || a.v - b.v);
    return toConsoleItems(sorted, { pending: [...(this.cards.get(sessionId)?.values() ?? [])], typing: this.rows.get(sessionId)?.state === 'run' });
  }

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
    // проекты — не ценой списка сессий: отказ project.list (старый хаб, право) оставляет прошлый список проектов
    const [sessions, projects] = await Promise.all([
      this.client.cmd({ type: 'cmd:session.list' }),
      this.client.cmd({ type: 'cmd:project.list' }).catch(() => null),
    ]);
    // список — целиком с сервера: удалённые, пока связи не было, уходят
    const rows = new Map<string, SessionRow>();
    for (const s of (sessions['data'] as { sessions?: SessionSummaryV2[] } | undefined)?.sessions ?? []) rows.set(s.id, rowOf(s, this.env));
    this.rows = rows;
    if (projects) this.projectList = parseProjects((projects['data'] as { projects?: unknown } | undefined)?.projects);
    this.generation = this.client.state?.generation ?? this.generation;
    this.loadedFlag = true;
    this.retries = 0;
    if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.notify();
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
    const snap = await this.client.cmd({ type: 'cmd:snapshot.get', sessionId });
    for (const item of ((snap['data'] as { items?: HubItem[] } | undefined)?.items ?? [])) this.ingest({ type: 'event:feed.item', sessionId, item });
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

  /** Каждый кадр сервера (не ответ) из транспорта — сюда. */
  ingest(f: ClientFrame): void {
    const type = String(f['type']);
    const sessionId = typeof f['sessionId'] === 'string' ? f['sessionId'] : '';
    switch (type) {
      case 'event:session.created':
      case 'event:session.updated': {
        const s = f['session'] as SessionSummaryV2 | undefined;
        if (s) this.rows.set(s.id, rowOf(s, this.env));
        break;
      }
      case 'event:session.state': {
        const row = this.rows.get(sessionId);
        if (row && typeof f['state'] === 'string') {
          const state = ROW_STATE[f['state']] ?? 'idle';
          const next: SessionRow = { ...row, state, ...(state === 'wait' ? { urgent: true } : {}) };
          if (state !== 'wait') delete next.urgent;
          this.rows.set(sessionId, next);
        }
        break;
      }
      case 'event:session.deleted':
        this.rows.delete(sessionId);
        this.items.delete(sessionId);
        this.cards.delete(sessionId);
        break;
      case 'event:feed.item': {
        const item = f['item'] as HubItem | undefined;
        if (!item) return;
        const map = this.items.get(sessionId) ?? new Map<string, HubItem>();
        // у элемента версия только растёт: поздний догон не затирает живое
        if ((map.get(item.id)?.v ?? -1) <= item.v) map.set(item.id, item);
        this.items.set(sessionId, map);
        break;
      }
      case 'event:feed.delta': {
        // печать: дельты клеятся к элементу с его id, готовый блок придёт элементом с версией ≥ 1
        const seq = typeof f['seq'] === 'number' ? f['seq'] : 0;
        for (const p of (f['parts'] as Array<{ itemId: string; kind: string; delta: string }> | undefined) ?? []) {
          const map = this.items.get(sessionId) ?? new Map<string, HubItem>();
          const cur = map.get(p.itemId);
          if (cur && cur.v > 0) continue; // блок уже дописан — дельты к нему опоздали
          const kind = p.kind === 'thinking' ? 'thinking' : 'text';
          map.set(p.itemId, (cur ?? { id: p.itemId, v: 0, seq, ts: 0, kind, data: { text: '', truncated: false } }) as HubItem);
          const it = map.get(p.itemId)!;
          if (it.kind === kind) (it.data as { text: string }).text += p.delta;
          this.items.set(sessionId, map);
        }
        break;
      }
      case 'event:permission.request': {
        const requestId = String(f['requestId'] ?? '');
        const toolName = String(f['toolName'] ?? '');
        const input = (f['input'] ?? {}) as Record<string, unknown>;
        const command = typeof input['command'] === 'string' ? input['command'] : typeof input['file_path'] === 'string' ? String(input['file_path']) : '';
        const card: PendingPermission = {
          kind: 'permission', requestId,
          title: toolName === 'Edit' || toolName === 'Write' ? 'Разрешить правку?' : 'Разрешить команду?',
          tag: toolName, when: '', command: command || JSON.stringify(input).slice(0, 200), why: '', at: typeof f['ts'] === 'number' ? f['ts'] : Date.now(),
        };
        const map = this.cards.get(sessionId) ?? new Map<string, PendingPermission>();
        map.set(requestId, card);
        this.cards.set(sessionId, map);
        break;
      }
      case 'event:permission.result':
        this.cards.get(sessionId)?.delete(String(f['requestId'] ?? ''));
        break;
      case 'event:device.pair': {
        const pair = f['pair'] as EventDevicePair['pair'] | undefined;
        if (!pair) return;
        this.pairs.set(pair.pairId, pair);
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

  send(sessionId: string, text: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:message.send', sessionId, text }); }
  respond(sessionId: string, requestId: string, behavior: 'allow' | 'deny'): Promise<ClientFrame> {
    return this.client.cmd({ type: 'cmd:permission.respond', sessionId, requestId, behavior });
  }
  interrupt(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:interrupt', sessionId }); }
  wake(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:session.wake', sessionId }); }
  /** Удалить сессию (работающая не удаляется — отказ SESSION_BUSY); хаб разошлёт session.deleted, строка уйдёт из списка. */
  deleteSession(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:session.delete', sessionId }); }
  stop(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:session.stop', sessionId }); }

  /** Новая сессия: завести, открыть, первая реплика уходит ей. projectId — в проекте (хаб подставит папку и дефолты проекта). */
  async create(text: string, o: { cwd?: string; model?: string; profile?: string; name?: string; permissionMode?: string; projectId?: string } = {}): Promise<{ sessionId: string }> {
    const r = await this.client.cmd({
      type: 'cmd:session.new',
      ...(o.projectId !== undefined ? { projectId: o.projectId } : {}),
      ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
      ...(o.model !== undefined ? { model: o.model } : {}),
      ...(o.profile !== undefined ? { profile: o.profile } : {}),
      ...(o.permissionMode !== undefined ? { permissionMode: o.permissionMode } : {}),
      ...(o.name !== undefined ? { name: o.name } : {}),
    });
    const sessionId = String((r['data'] as { sessionId?: unknown } | undefined)?.sessionId ?? '');
    if (!sessionId) throw new Error('хаб не вернул id новой сессии');
    await this.open(sessionId);
    await this.send(sessionId, text);
    return { sessionId };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private notify(): void {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => { this.notifyQueued = false; for (const fn of this.listeners) fn(); });
  }
}
