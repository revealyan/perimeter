// Источник живых данных пульта (срез 2, шаг 3, часть 2): сводки хаба → строки списка сессий, элементы ленты хаба →
// записи пульта, команды пульта → команды хаба. Поверх транспорта (lib/client.ts) — сам сокет не держит; состояние
// пульта (открытая сессия, карточки) — не его дело, он только хранит то, что пришло, и уведомляет подписчиков.
// Формы кадров — docs/design/v2/protocol-v2.md §5–§7; типы элементов — @perimeter/protocol.
import type { FeedItem as HubItem, SessionSummaryV2 } from '@perimeter/protocol';
import type { ClientFrame, HubClient } from '../lib/client';
import type { DiffLine, Env, FeedItem as ConsoleItem, FeedPermission, FeedStep, SessionRow, SessionState as RowState } from './types';
import { rich } from '../lib/rich';

type Transport = Pick<HubClient, 'cmd' | 'subscribe' | 'unsubscribe' | 'lastSeq'>;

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
    id: s.id, name: s.name, env, model: model || 'по умолчанию', time: '', state, project: null,
    ...(state === 'wait' ? { urgent: true } : {}),
  };
}

/** Живой источник: кадры хаба приходят в ingest(), пульт читает sessions и feed() и слушает изменения. */
export class LiveSource {
  readonly env: Env;
  private readonly rows = new Map<string, SessionRow>();
  private readonly items = new Map<string, Map<string, HubItem>>();
  private readonly cards = new Map<string, Map<string, PendingPermission>>();
  private readonly listeners = new Set<() => void>();
  private readonly opened = new Set<string>();
  private notifyQueued = false;

  constructor(private readonly client: Transport, o: { env?: Env } = {}) { this.env = o.env ?? 'vps'; }

  get sessions(): SessionRow[] { return [...this.rows.values()]; }
  isOpen(sessionId: string): boolean { return this.opened.has(sessionId); }

  /** Лента открытой сессии в записях пульта; чужую сессию не открывали — пусто. */
  feed(sessionId: string): ConsoleItem[] {
    const map = this.items.get(sessionId);
    if (!map) return [...(this.cards.get(sessionId)?.values() ?? [])];
    const sorted = [...map.values()].sort((a, b) => a.seq - b.seq || a.v - b.v);
    return toConsoleItems(sorted, { pending: [...(this.cards.get(sessionId)?.values() ?? [])], typing: this.rows.get(sessionId)?.state === 'run' });
  }

  /** Список сессий — у хаба; дальше ведётся событиями (created / updated / state / deleted). */
  async start(): Promise<void> {
    const r = await this.client.cmd({ type: 'cmd:session.list' });
    for (const s of ((r['data'] as { sessions?: SessionSummaryV2[] } | undefined)?.sessions ?? [])) this.rows.set(s.id, rowOf(s, this.env));
    this.notify();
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
      default:
        return;
    }
    this.notify();
  }

  // ─── команды пульта → хаб ───────────────────────────────────────────────

  send(sessionId: string, text: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:message.send', sessionId, text }); }
  respond(sessionId: string, requestId: string, behavior: 'allow' | 'deny'): Promise<ClientFrame> {
    return this.client.cmd({ type: 'cmd:permission.respond', sessionId, requestId, behavior });
  }
  interrupt(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:interrupt', sessionId }); }
  wake(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:session.wake', sessionId }); }
  stop(sessionId: string): Promise<ClientFrame> { return this.client.cmd({ type: 'cmd:session.stop', sessionId }); }

  /** Новая сессия: завести, открыть, первая реплика уходит ей. */
  async create(text: string, o: { cwd?: string; model?: string; name?: string; permissionMode?: string } = {}): Promise<{ sessionId: string }> {
    const r = await this.client.cmd({
      type: 'cmd:session.new',
      ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
      ...(o.model !== undefined ? { model: o.model } : {}),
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
