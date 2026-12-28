// Лента в терминальной манере (BD2): блоки «› ты» и «◆ агент» с полосой статуса слева,
// шаги — однострочниками колонками (✓ глагол · цель · итог), правка — с дифом, запросы — промптом Y/N/A.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FeedItem, SessionView, SupervisorClient } from '../supervisor';
import { Markdown, CodeBlock } from './Markdown';
import { DiffView } from './DiffView';
import { AskPrompt } from './Ask';
import { Icon } from './Icon';
import { Lightbox } from './Lightbox';
import { FullText } from './ui';
import { compactJson, fmtCost, fmtDuration, fmtTokens, inputDiff, resultView, shortPath, toolHead, type ResultView } from '../lib/toolFormat';
import { bindDelegateWorkers, changedRange, feedBlocks, internalBody, internalTitle, isInternalItem, isRunning, lastAction, releaseNoteOf, retryPrompt, segments, stepResult, stepsSummary, turnUsageOf, usageLabel, type FeedBlock } from '../lib/feedModel';
import { compactLine, compactingText } from '../lib/compactLine';
import { lineSummary, moreLines } from '../lib/multiline';
import { clock, countOf } from '../lib/ru';
import { STATE_LABEL } from './labels';
import { explainApiError, isApiErrorText, retryLine } from '../lib/apiErrors';
import { requestComposerAction } from '../composeBus';
import { activityText } from '../lib/activity';
import { isQueued } from '../lib/queued';

/** Уже этой ширины «Рядом» в дифе не влезает — построчно. */
const COMPACT_W = 760;

/** Подтянуть картинку результата инструмента из транскрипта (в подгруженной истории она вырезана — вес). null — не нашлась. */
type ImageLoader = (toolUseId: string) => Promise<string | null>;
const ImageLoaderCtx = createContext<ImageLoader | null>(null);

/** Связь карточек делегирования с воркерами + действия блока (открыть ленту, остановить). */
export interface DelegateTools {
  /** id tool-use-карточки delegate_to_agent → id сессии воркера */
  bind: Map<string, string>;
  byId: Map<string, SessionView>;
  open: (id: string) => void;
  stop: (id: string) => void;
  /** подтянуть историю ленты (воркер живёт отдельной сессией — грузим при раскрытии карточки) */
  load: (id: string) => void;
}

export const DELEGATE_TOOL_NAME = 'mcp__perimeter__delegate_to_agent';

export function Feed({ session, client, onOpenChange, onOpenSession }: {
  session: SessionView;
  client: SupervisorClient;
  /** открыть файл в панели «Изменения» */
  onOpenChange: (path: string) => void;
  /** открыть ленту другой сессии (воркера делегирования) */
  onOpenSession?: (id: string) => void;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [compact, setCompact] = useState(false);

  // автоскролл только если пользователь и так был внизу; иначе — кнопка «к последнему»
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    stick.current = bottom;
    if (bottom !== atBottom) setAtBottom(bottom);
  };
  const toBottom = (smooth = false) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };
  useLayoutEffect(() => { stick.current = true; setAtBottom(true); toBottom(); }, [session.id]);
  useLayoutEffect(() => {
    if (stick.current) toBottom();
  });
  // ширина ленты: при открытой панели диф «Рядом» не влезает
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setCompact(el.clientWidth < COMPACT_W));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const loading = session.state === 'initializing' || session.state === 'creating' || session.resyncing === true;
  const empty = session.items.length === 0 && !session.printing && session.permissions.length === 0;
  const busy = session.state === 'working' || session.state === 'waiting_permission' || session.state === 'waiting_input';
  // реплики «в очереди» — не в потоке, а внизу под строкой активности, пока агент их не взял (тогда встают туда,
  // где прочитаны, — clearQueued); иначе ответ, писавшийся по старому запросу, вставал под ними
  const queuedItems = session.items.filter(isQueued);
  const blocks = feedBlocks(queuedItems.length > 0 ? session.items.filter((it) => !isQueued(it)) : session.items);
  // воркеры делегирования этой сессии: связь карточек с ними (FIFO) и действия блока
  const delegateTools = useMemo<DelegateTools>(() => {
    const workers = [...client.sessions.values()].filter((v) => v.parentSessionId === session.id);
    return {
      bind: bindDelegateWorkers(session.items, workers),
      byId: new Map(workers.map((w) => [w.id, w])),
      open: (id) => onOpenSession?.(id),
      stop: (id) => client.stopSession(id),
      load: (id) => client.ensureHistory(id),
    };
  }, [client, session, onOpenSession]);
  // вызов, на котором стоит запрос разрешения: после ресинка он помечен законченным, но результата нет
  const waiting = new Set(session.permissions.filter((p) => !p.questions?.length).map((p) => `${p.toolName}|${JSON.stringify(p.input)}`));
  const head = blocks;
  const last = head[head.length - 1];
  // ответ печатается в открытый блок агента; если его нет (только что спросили) — в новый
  const printInLast = last?.kind === 'agent' && !last.turn;
  const loadImage = useCallback<ImageLoader>((toolUseId) => client.transcriptImage(session.id, toolUseId), [client, session.id]);

  return (
    <ImageLoaderCtx.Provider value={loadImage}>
    <div className="feed-wrap">
      <div className="feed" ref={scroller} onScroll={onScroll}>
        <div className="feed-col">
          {/* T2: сессия приехала из другой среды — отметка с итогом переноса */}
          {session.movedFrom !== undefined && (
            <div className="feed-moved" role="note">
              <Icon name="arrowRight" size={12} />
              Сессия переехала из «{session.movedFrom}» — история и настройки с собой, работа продолжается здесь
            </div>
          )}
          {loading && empty && (
            <div className="feed-skeleton" aria-label="загрузка ленты">
              <div className="skeleton-line w40" />
              <div className="skeleton-line w70" />
              <div className="skeleton-line w85" />
            </div>
          )}
          {!loading && empty && (
            <div className="feed-empty">
              <div className="feed-empty-title">Сессия пуста</div>
              <div className="dim">Напишите задачу — сессия живёт на сервере и переживёт обрыв связи.</div>
            </div>
          )}
          {head.map((b, i) => {
            if (b.kind === 'user') return <UserBlock key={b.key} item={b.item} />;
            if (b.kind === 'event') return <EventLine key={b.key} item={b.item} />;
            const isLast = i === head.length - 1;
            return (
              <AgentBlock
                key={b.key}
                block={b}
                model={session.model}
                live={isLast && !b.turn && busy}
                printing={isLast && printInLast ? session.printing : null}
                compact={compact}
                waiting={waiting}
                onOpenChange={onOpenChange}
                delegateTools={delegateTools}
              />
            );
          })}
          {session.printing && !printInLast && (
            <AgentBlock
              block={{ kind: 'agent', key: 'printing', items: [], ...(lastUserTs(blocks) !== undefined ? { startTs: lastUserTs(blocks)! } : {}) }}
              model={session.model}
              live
              printing={session.printing}
              compact={compact}
              waiting={waiting}
              onOpenChange={onOpenChange}
              delegateTools={delegateTools}
            />
          )}
          {session.retry && <RetryLine retry={session.retry} gateway={client.profiles.find((p) => p.name === session.profile)?.keyEditable === true} />}
          {/* ход идёт (или сжимается контекст) — что именно делается (как «Thinking…» в Claude Code): не кажется, что всё зависло */}
          {(session.state === 'working' || session.compacting !== undefined) && session.permissions.length === 0 && !session.retry && <ActivityLine session={session} />}
          {queuedItems.map((it) => <UserBlock key={it.id} item={it} removable={it.data['queuedSent'] === false} onRemove={() => client.unqueue(session.id, it.id)} />)}
          {/* ход упал ошибкой API и не идёт повтор — «повторить» и «сменить модель» */}
          {retryPrompt(session) !== null && session.retry === undefined && session.state !== 'working' && (
            <div className="turn-error-actions" role="group" aria-label="Ход упал">
              <span className="dim">ход упал</span>
              <span className="spacer" />
              <button className="btn ghost sm" data-tip="Открою выбор аккаунта и модели в поле ввода" onClick={() => requestComposerAction('open-model')}>Сменить модель</button>
              <button className="btn tint sm" data-tip="Отправлю последнее сообщение заново" onClick={() => { const t = retryPrompt(session); if (t !== null) client.sendText(session.id, t); }}>Повторить</button>
            </div>
          )}
          {session.permissions.map((p) => <AskPrompt key={p.requestId} card={p} sid={session.id} client={client} compact={compact} />)}
        </div>
      </div>
      {!atBottom && (
        <button className="to-bottom" onClick={() => { stick.current = true; toBottom(true); }}><Icon name="arrowDown" size={14} /> к последнему</button>
      )}
    </div>
    </ImageLoaderCtx.Provider>
  );
}

function lastUserTs(blocks: FeedBlock[]): number | undefined {
  for (let k = blocks.length - 1; k >= 0; k--) {
    const b = blocks[k]!;
    if (b.kind === 'user') return b.item.ts;
  }
  return undefined;
}

/** Текущее время, тикает раз в секунду (для «работает 0:12»), только пока нужно. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

// ─── блоки ──────────────────────────────────────────────────────────────────

/** Ссылка наружу — через main (shell.openExternal); в браузере-стенде — обычной ссылкой (как FilesTab). */
function openExternal(url: string): void {
  const ipc = window.perimeterIPC;
  if (ipc?.openExternal) { void ipc.openExternal(url); return; }
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noreferrer';
  a.target = '_blank';
  a.click();
}

/**
 * internal-запись (23.12): реплика, ушедшая агенту не от человека — итог воркера делегирования, итог сторожа релиза.
 * Не «ты»: подпись вместо человека, шапка `[сторож · релиз vX · исход]` не повторяется, у релиза — кнопка «Открыть
 * релиз» (страница тега) и черта по исходу (зелёная/красная).
 */
export function InternalBlock({ item }: { item: FeedItem }) {
  const text = internalBody(item);
  const release = releaseNoteOf(item);
  return (
    <div className="block user internal" data-internal="true" {...(release ? { 'data-release': release.ok ? 'ok' : 'bad' } : {})}>
      <div className="block-head">
        <span className="glyph">↳</span>
        <b>{internalTitle(item)}</b>
        {item.ts && <span className="block-meta mono">{timeOf(item.ts)}</span>}
        {release && (
          <button type="button" className="btn sm internal-release" aria-label="Открыть релиз" data-tip="Страница релиза на GitHub" onClick={() => openExternal(release.url)}>
            <Icon name="externalLink" size={12} />Открыть релиз
          </button>
        )}
      </div>
      {text !== '' && <div className="user-text">{text}</div>}
    </div>
  );
}

function UserBlock({ item, removable = false, onRemove }: { item: FeedItem; removable?: boolean; onRemove?: () => void }) {
  if (isInternalItem(item)) return <InternalBlock item={item} />;
  const imgs = Array.isArray(item.data['images']) ? (item.data['images'] as string[]) : [];
  const text = String(item.data['text'] ?? '').trim();
  /** открытая на весь экран картинка-вложение */
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null);
  return (
    <div className="block user">
      <div className="block-head">
        <span className="glyph">›</span>
        <b>ты</b>
        {item.ts && <span className="block-meta mono">{timeOf(item.ts)}</span>}
        {item.data['queued'] === true && (
          <span className="block-meta queued" data-tip={removable ? 'Процесс сессии умер, пока агент не взял реплику — уйдёт при следующем запуске сессии. Можно убрать' : 'Отправлено во время хода — агент прочитает на следующем шаге, без отдельного хода. Очередь держит сервер: реплика переживает закрытие окна'}>
            {removable ? 'ждёт запуска сессии' : 'в очереди'}
          </span>
        )}
        {removable && onRemove && (
          <button type="button" className="queued-remove" aria-label="Убрать из очереди" data-tip="Убрать реплику из очереди" onClick={onRemove}>
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      {imgs.length > 0 && (
        <div className="msg-imgs">
          {imgs.map((b64, i) => (
            <button key={i} type="button" className="msg-img" data-tip="Открыть" aria-label={`Вложение ${i + 1}: открыть`} onClick={() => setZoom({ src: imgSrc(b64), alt: `вложение ${i + 1}` })}>
              <img src={imgSrc(b64)} alt={`вложение ${i + 1}`} />
            </button>
          ))}
        </div>
      )}
      {zoom && <Lightbox src={zoom.src} alt={zoom.alt} onClose={() => setZoom(null)} />}
      {text !== '' && <div className="user-text">{text}</div>}
    </div>
  );
}

function AgentBlock({ block, model, live, printing, compact, waiting, onOpenChange, delegateTools }: {
  block: Extract<FeedBlock, { kind: 'agent' }>;
  model: string | undefined;
  live: boolean;
  printing: string | null;
  compact: boolean;
  waiting: Set<string>;
  onOpenChange: (path: string) => void;
  delegateTools: DelegateTools;
}) {
  const now = useNow(live && block.startTs !== undefined);
  const turn = block.turn;
  // ход остановил человек (Esc): тихая строка вместо красного «ход прерван» (как в Claude Code CLI — просто стоп)
  const stopped = turn?.data['interrupted'] === true;
  const ok = !turn || stopped || turn.data['subtype'] === undefined || turn.data['subtype'] === 'success';
  const tone = live ? 'run' : !ok ? 'bad' : stopped ? 'idle' : turn ? 'ok' : 'idle';
  const meta: string[] = [];
  if (model) meta.push(model);
  if (live) meta.push(block.startTs !== undefined ? `работает ${clock(now - block.startTs)}` : 'работает');
  else if (typeof turn?.data['durationMs'] === 'number') meta.push(fmtDuration(turn.data['durationMs']));
  // total_cost_usd в потоковой сессии накопительный — это стоимость сессии на конец хода
  const cost = typeof turn?.data['costUsd'] === 'number' ? fmtCost(turn.data['costUsd']) : null;
  // токены этого хода: вход / кэш / выход (в подсказке — длинно)
  const turnUsage = turn ? turnUsageOf(turn) : undefined;
  const turnTokens = turnUsage ? `${fmtTokens(turnUsage.inputTokens ?? 0)}/${fmtTokens(turnUsage.cacheReadTokens ?? 0)}/${fmtTokens(turnUsage.outputTokens ?? 0)}` : null;

  return (
    <div className={`block agent tone-${tone}`}>
      <div className="block-head">
        <span className="glyph diamond">◆</span>
        <b>агент</b>
        {meta.length > 0 && <span className="block-meta mono">{meta.join(' · ')}</span>}
        {cost && <span className="block-meta mono" data-tip="Стоимость сессии на конец этого хода"> · {cost}</span>}
        {turnTokens && <span className="block-meta mono" data-tip={`Токены этого хода: ${turnUsage ? usageLabel(turnUsage, fmtTokens) : ''} (вход / кэш / выход)`}> · {turnTokens}</span>}
      </div>
      {segments(block.items).map((seg) => (seg.kind === 'steps'
        ? <StepsGroup key={seg.key} items={seg.items} compact={compact} waiting={waiting} onOpenChange={onOpenChange} delegateTools={delegateTools} />
        : <AgentItem key={seg.key} item={seg.item} />))}
      {printing && <div className="agent-text printing"><Markdown text={printing} /><span className="caret">▍</span></div>}
      {!ok && <div className="event-line bad">ход прерван</div>}
      {stopped && <div className="event-line quiet">остановлено</div>}
    </div>
  );
}

/** Запрос к модели повторяется: что случилось и что делать, пока Claude Code ждёт следующей попытки. */
/** Строка активности: что модель шлёт прямо сейчас / какой инструмент выполняется; тишина дольше 20 с — видна. */
function ActivityLine({ session }: { session: SessionView }) {
  const now = useNow(true);
  if (session.compacting) {
    return (
      <div className="activity-line" role="status" aria-live="polite">
        <span className="activity-dots" aria-hidden><span /><span /><span /></span>
        <span>{compactingText(session.compacting.at, now)}</span>
      </div>
    );
  }
  const lastTool = [...session.items].reverse().find((it) => it.kind === 'tool-use');
  const runningTool = !session.activity && lastTool && lastTool.data['done'] !== true ? String(lastTool.data['name'] ?? '') || null : null;
  return (
    <div className="activity-line" role="status" aria-live="polite">
      <span className="activity-dots" aria-hidden><span /><span /><span /></span>
      <span>{activityText(session.activity, runningTool, now)}</span>
    </div>
  );
}

function RetryLine({ retry, gateway }: { retry: NonNullable<SessionView['retry']>; gateway: boolean }) {
  const why = explainApiError({ status: retry.status, error: retry.error, gateway });
  return (
    <div className={`retry-line tone-${why.tone}`} role="status">
      <span className="retry-spin" aria-hidden><Icon name="loader" size={14} /></span>
      <span className="retry-what">{retryLine(retry)} · <b>{why.title}</b></span>
      {why.hint && <span className="retry-hint">{why.hint}</span>}
    </div>
  );
}

/** «API Error: …» от Claude Code — блоком ошибки с объяснением; исходный текст — мелко, для точности. */
function ApiErrorBlock({ text }: { text: string }) {
  const why = explainApiError({ text });
  return (
    <div className={`api-error tone-${why.tone}`} role="alert">
      <div className="api-error-title"><Icon name="alert" size={14} /> {why.title}</div>
      {why.hint && <div className="api-error-hint">{why.hint}</div>}
      <div className="api-error-raw mono">{text}</div>
    </div>
  );
}

function AgentItem({ item }: { item: FeedItem }) {
  switch (item.kind) {
    case 'text': {
      const text = String(item.data['text'] ?? '');
      if (isApiErrorText(text)) return <ApiErrorBlock text={text} />;
      return <div className="agent-text"><Markdown text={text} /></div>;
    }
    case 'thinking':
      return (
        <details className="thinking">
          <summary>размышления</summary>
          <div className="thinking-body"><Markdown text={String(item.data['text'] ?? '')} /></div>
        </details>
      );
    default:
      return <EventLine item={item} />;
  }
}

function EventLine({ item }: { item: FeedItem }) {
  switch (item.kind) {
    case 'state':
      return <div className="event-line">{String(item.data['text'])}</div>;
    case 'error':
      return <div className="feed-error"><b>{String(item.data['code'] ?? 'Ошибка')}</b> {String(item.data['text'])}</div>;
    case 'permission-log': {
      const b = String(item.data['behavior']);
      return <div className={`event-line perm-${b}`}>{b === 'allow' ? 'разрешено' : b === 'deny' ? 'отклонено' : `без ответа${item.data['reason'] ? ` · ${String(item.data['reason'])}` : ''}`}</div>;
    }
    case 'subagent':
      return <div className="event-line">{item.data['phase'] === 'start' ? `субагент${item.data['agentType'] ? ` ${String(item.data['agentType'])}` : ''} запущен` : 'субагент закончил'}</div>;
    case 'compact':
      return <CompactLine item={item} />;
    case 'turn':
      return null;
    default:
      return null;
  }
}

/**
 * Сжатие контекста (/compact или само, у окна автокомпакта): разделитель ленты с цифрами — было → стало, за сколько;
 * под ним кнопкой — изложение, которое агент видит дальше вместо ранней истории.
 */
function CompactLine({ item }: { item: FeedItem }) {
  const [open, setOpen] = useState(false);
  const c = compactLine(item.data);
  return (
    <div className={`compact-line-wrap${c.tone === 'bad' ? ' bad' : ''}`}>
      <div className="compact-line" role="note" aria-label={c.title}>
        <span className="compact-rule" aria-hidden />
        <span className="compact-label"><Icon name="minimize" size={12} /> {c.title}</span>
        {c.meta !== '' && <span className="compact-meta mono">{c.meta}</span>}
        {c.error && <span className="compact-err">{c.error}</span>}
        <span className="compact-rule" aria-hidden />
      </div>
      {c.summary !== null && (
        <>
          <button className="compact-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /> что осталось в памяти
          </button>
          {open && <div className="compact-summary"><Markdown text={c.summary} /></div>}
        </>
      )}
    </div>
  );
}

// ─── шаги ───────────────────────────────────────────────────────────────────

function StepsGroup({ items, compact, waiting, onOpenChange, delegateTools }: { items: FeedItem[]; compact: boolean; waiting: Set<string>; onOpenChange: (path: string) => void; delegateTools: DelegateTools }) {
  const sum = stepsSummary(items);
  const [open, setOpen] = useState(true);
  return (
    <div className="steps">
      <button className="steps-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
        <b>{countOf(sum.count, ['шаг', 'шага', 'шагов'])}</b>
        {sum.files > 0 && <span> · {countOf(sum.files, ['файл изменён', 'файла изменено', 'файлов изменено'])}</span>}
        {sum.durationMs !== undefined && <span> · {fmtDuration(sum.durationMs)}</span>}
        {(sum.added > 0 || sum.removed > 0) && <span className="mono"> <span className="add">+{sum.added}</span> <span className="del">−{sum.removed}</span></span>}
        {sum.running > 0 && <span className="run-text"> · выполняется {sum.running}</span>}
        {sum.errors > 0 && <span className="err-text"> · {countOf(sum.errors, ['ошибка', 'ошибки', 'ошибок'])}</span>}
      </button>
      {open && (
        <div className="steps-rows">
          {items.map((it) => <StepItem key={it.id} item={it} compact={compact} waiting={waiting} onOpenChange={onOpenChange} delegateTools={delegateTools} />)}
        </div>
      )}
    </div>
  );
}

function StepItem({ item, compact, waiting, onOpenChange, delegateTools }: { item: FeedItem; compact: boolean; waiting: Set<string>; onOpenChange: (path: string) => void; delegateTools: DelegateTools }) {
  switch (item.kind) {
    case 'tool-use':
      return <StepRow item={item} compact={compact} asking={item.data['result'] === undefined && waiting.has(`${String(item.data['name'])}|${JSON.stringify(item.data['input'])}`)} onOpenChange={onOpenChange} delegateTools={delegateTools} />;
    case 'tool-result':
      return <OrphanResult item={item} />;
    case 'permission-log': {
      const b = String(item.data['behavior']);
      return (
        <div className={`step-mini perm-${b}`}>
          <Icon name={b === 'allow' ? 'check' : 'x'} size={14} />
          {b === 'allow' ? 'разрешено' : b === 'deny' ? 'отклонено' : `без ответа${item.data['reason'] ? ` · ${String(item.data['reason'])}` : ''}`}
        </div>
      );
    }
    case 'subagent':
      return (
        <div className="step-mini">
          <Icon name="bot" size={14} />
          {item.data['phase'] === 'start' ? `субагент${item.data['agentType'] ? ` ${String(item.data['agentType'])}` : ''} запущен` : 'субагент закончил'}
        </div>
      );
    default:
      return null;
  }
}

/**
 * Лента воркера внутри раскрытой карточки делегирования (как сабсессии Claude Code Desktop):
 * задача, шаги и реплики воркера видны прямо в родительской ленте — подгружаются из его сессии
 * при первом раскрытии (ensureHistory), дальше едут живьём. Воркер сам не делегирует (глубина 1),
 * поэтому шагам отдаётся пустой stub-DelegateTools — рекурсии нет.
 */
function WorkerFeed({ item, delegateTools, onOpenChange }: { item: FeedItem; delegateTools: DelegateTools; onOpenChange: (path: string) => void }) {
  const wid = delegateTools.bind.get(String(item.data['id']));
  const w = wid !== undefined ? delegateTools.byId.get(wid) : undefined;
  useEffect(() => { if (wid !== undefined) delegateTools.load(wid); }, [wid]); // гварды внутри стора
  if (!w) return null;
  const stub: DelegateTools = { bind: new Map(), byId: new Map(), open: delegateTools.open, stop: delegateTools.stop, load: delegateTools.load };
  let promptShown = false;
  return (
    <div className="dw-feed">
      <div className="dw-feed-head dim">
        {w.items.length === 0 && w.state !== 'working' && w.state !== 'creating' && w.state !== 'initializing'
          ? 'лента воркера загружается…'
          : 'что делал воркер'}
      </div>
      {w.items.map((it) => {
        if (it.kind === 'tool-use' || it.kind === 'tool-result' || it.kind === 'permission-log') {
          return <StepItem key={it.id} item={it} compact waiting={new Set()} onOpenChange={onOpenChange} delegateTools={stub} />;
        }
        if (it.kind === 'text') {
          const t = String((it.data as { text?: string }).text ?? '');
          if (t.trim() === '') return null;
          return <div className="dw-text" key={it.id}>{t}</div>;
        }
        if (it.kind === 'user' && !promptShown) {
          promptShown = true;
          const t = String((it.data as { text?: string }).text ?? '');
          return t.trim() === '' ? null : <div className="dw-prompt" key={it.id}>задача: {t}</div>;
        }
        return null; // thinking/state/turn — шум для врезки
      })}
      {w.items.length === 0 && (w.state === 'working' || w.state === 'creating' || w.state === 'initializing') && (
        <div className="dw-text dim">воркер ещё не начал отвечать…</div>
      )}
    </div>
  );
}

function StepRow({ item, compact, asking, onOpenChange, delegateTools }: { item: FeedItem; compact: boolean; asking: boolean; onOpenChange: (path: string) => void; delegateTools: DelegateTools }) {
  const name = String(item.data['name']);
  const input = item.data['input'];
  const running = isRunning(item);
  const done = !running;
  const isError = item.data['isError'] === true;
  const head = toolHead(name, input);
  const res = asking ? { text: 'ждёт разрешения', tone: 'warn' as const } : stepResult(name, input, item.data['result'], isError, done);
  const view = resultView(name, input, item.data['result'], isError, toolUseIdOf(item));
  const isPath = head.kind === 'read' || head.kind === 'edit' || head.kind === 'write';
  const target = lineSummary(isPath ? shortPath(head.target) : head.target);
  // правка и ошибка раскрыты сразу (у чужого харнеса правку узнаём по дифу во входе вызова); остальное — по клику
  const [open, setOpen] = useState<boolean>(isError || name === 'Edit' || name === 'MultiEdit' || inputDiff(input) !== null);
  const [full, setFull] = useState(false);
  useEffect(() => { if (isError) setOpen(true); }, [isError]);
  const patch = view.type === 'patch' ? view.patch : null;

  return (
    <div className={`step ${isError ? 'is-error' : asking ? 'is-asking' : running ? 'is-running' : ''} ${open ? 'open' : ''}`} id={`feed-${item.id}`}>
      <div
        className="step-row"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return; // Enter на «+N строк» — это его клик
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(!open); }
          if (e.code === 'KeyO' && patch) { e.preventDefault(); onOpenChange(patch.path); }
        }}
      >
        <span className="step-ico">{isError ? <Icon name="x" size={14} /> : asking ? <Icon name="lock" size={14} /> : running ? <Icon name="loader" size={14} className="spin" /> : <Icon name="check" size={14} />}</span>
        <span className="step-verb">{head.verb}</span>
        <span className="step-target mono" title={head.note ? `${head.note}\n${head.target}` : head.target}>
          <span className="step-first">{target.first || '—'}</span>
          {target.extra > 0 && (
            <button
              className={`ml-more ${full ? 'on' : ''}`}
              aria-expanded={full}
              onClick={(e) => { e.stopPropagation(); setFull(!full); }}
              data-tip={full ? 'Свернуть' : 'Показать целиком'}
            >{moreLines(target.extra)}</button>
          )}
        </span>
        <span className={`step-res tone-${res.tone}`}>
          {'added' in res && res.added !== undefined
            ? <span className="mono"><span className="add">+{res.added}</span>{res.removed ? <> <span className="del">−{res.removed}</span></> : null}</span>
            : res.text}
        </span>
      </div>
      {full && <FullText text={head.target} className="step-full" />}
      {name === DELEGATE_TOOL_NAME && (() => {
        // живой блок воркера: статус его сессии, чем занят, переход в ленту и стоп — видно и в свёрнутой карточке
        const wid = delegateTools.bind.get(String(item.data['id']));
        const w = wid !== undefined ? delegateTools.byId.get(wid) : undefined;
        if (!w) return null;
        const working = w.state === 'working' || w.state === 'waiting_permission' || w.state === 'waiting_input';
        return (
          <div className="dw" onClick={(e) => e.stopPropagation()}>
            <span className={`dw-dot ${working ? 'run' : w.state === 'error' ? 'bad' : 'idle'}`} />
            <span className="dw-status">{STATE_LABEL[w.state] ?? w.state} · {w.needs ?? lastAction(w.items, w.printing)}</span>
            <span className="dw-actions">
              <button className="btn ghost sm" onClick={() => delegateTools.open(w.id)}>Открыть ленту</button>
              {w.state !== 'dead' && <button className="btn ghost sm" onClick={() => delegateTools.stop(w.id)}>Стоп</button>}
            </span>
          </div>
        );
      })()}
      {open && (
        <div className="step-body">
          {head.note && <div className="step-note">{head.note}</div>}
          {name === DELEGATE_TOOL_NAME && <WorkerFeed item={item} delegateTools={delegateTools} onOpenChange={onOpenChange} />}
          {patch
            ? <DiffView
                patch={patch}
                allowSplit={!compact}
                head={(
                  <>
                    <Icon name={name === 'Write' ? 'filePlus' : 'file'} size={14} />
                    <span className="mono">{shortPath(patch.path, 3)}</span>
                    <span className="mono"><span className="add">+{patch.added}</span> <span className="del">−{patch.removed}</span></span>
                    {changedRange(patch) && <span className="dim">· {changedRange(patch)}</span>}
                    <button className="link-btn" onClick={() => onOpenChange(patch.path)} data-tip="Все правки этого файла" data-key="O">в Изменениях →</button>
                  </>
                )}
              />
            : view.type === 'none'
              ? (done ? <div className="tool-empty">вывода нет</div> : <pre className="tool-raw">{compactJson(input, 2000)}</pre>)
              : <ResultBody view={view} />}
        </div>
      )}
    </div>
  );
}

function OrphanResult({ item }: { item: FeedItem }) {
  const [open, setOpen] = useState(false);
  const isError = item.data['isError'] === true;
  const name = String(item.data['toolName'] ?? '');
  return (
    <div className={`step ${isError ? 'is-error' : ''}`}>
      <div className="step-row" role="button" tabIndex={0} onClick={() => setOpen(!open)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(!open); }}>
        <span className="step-ico"><Icon name={isError ? 'x' : 'check'} size={14} /></span>
        <span className="step-verb">Результат</span>
        <span className="step-target mono">{name}</span>
        <span className="step-res" />
      </div>
      {open && <div className="step-body"><ResultBody view={resultView(name, undefined, item.data['result'], isError, toolUseIdOf(item))} /></div>}
    </div>
  );
}

const MAX_LINES = 14;

function Collapsible({ text, className }: { text: string; className: string }) {
  const lines = text.split('\n');
  const [all, setAll] = useState(false);
  const long = lines.length > MAX_LINES;
  return (
    <>
      <pre className={className}>{all || !long ? text : lines.slice(0, MAX_LINES).join('\n')}</pre>
      {long && <button className="link-btn" onClick={() => setAll(!all)}>{all ? 'свернуть' : `показать всё (${lines.length} строк)`}</button>}
    </>
  );
}

/** id вызова у карточки шага (tool-use) или одинокого результата (после ресинка): по нему тянется вырезанная картинка. */
function toolUseIdOf(item: FeedItem): string | undefined {
  const v = item.data[item.kind === 'tool-result' ? 'toolUseId' : 'id'];
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/**
 * Картинка, которую supervisor вырезал из подгруженной истории: кнопка «показать» → cmd:transcript.image →
 * картинка на месте (клик — на весь экран). Без toolUseId (старый кэш без id) картинки не достать — говорим как есть.
 */
function OmittedImage({ bytes, text, toolUseId }: { bytes?: number; text?: string; toolUseId?: string }) {
  const load = useContext(ImageLoaderCtx);
  const [st, setSt] = useState<{ status: 'idle' | 'loading' | 'failed' } | { status: 'done'; src: string }>({ status: 'idle' });
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null);
  const can = toolUseId !== undefined && load !== null;
  const kb = bytes !== undefined && bytes > 0 ? ` · ${Math.max(1, Math.round(bytes / 1024))} КБ` : '';
  const run = () => {
    if (!can) return;
    setSt({ status: 'loading' });
    load(toolUseId!).then((src) => setSt(src ? { status: 'done', src } : { status: 'failed' }), () => setSt({ status: 'failed' }));
  };
  return (
    <div className="tool-body">
      {text && <Collapsible text={text} className="console" />}
      {st.status === 'done' ? (
        <>
          <button type="button" className="msg-img" data-tip="Открыть" aria-label="Картинка: открыть" onClick={() => setZoom({ src: st.src, alt: 'результат' })}>
            <img className="result-img" src={st.src} alt="результат" />
          </button>
          {zoom && <Lightbox src={zoom.src} alt={zoom.alt} onClose={() => setZoom(null)} />}
        </>
      ) : (
        <button
          type="button"
          className={`btn sm ${st.status === 'failed' ? 'ghost' : 'tint'}`}
          disabled={!can || st.status === 'loading'}
          data-tip={can ? undefined : 'в этой истории картинка не сохранилась'}
          onClick={run}
        >
          <Icon name="image" size={14} />
          {st.status === 'loading' ? 'загружаю картинку…' : st.status === 'failed' ? 'картинка не загрузилась — ещё раз' : `показать картинку${kb}`}
        </button>
      )}
    </div>
  );
}

function ResultBody({ view }: { view: ResultView }) {
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null);
  switch (view.type) {
    case 'none':
      return null;
    case 'console':
      return (
        <div className="tool-body">
          {view.stdout !== '' && <Collapsible text={view.stdout.replace(/\n$/, '')} className="console" />}
          {view.stderr !== '' && <Collapsible text={view.stderr.replace(/\n$/, '')} className="console err" />}
          {view.stdout === '' && view.stderr === '' && <div className="tool-empty">вывода нет</div>}
          {view.interrupted && <div className="tool-empty">прервано</div>}
        </div>
      );
    case 'text':
      if (view.markdown) return <div className="tool-body md-result"><Markdown text={view.text} /></div>;
      if (view.lang && !view.error) return <div className="tool-body"><CodeBlock code={view.text} lang={view.lang} collapsible /></div>;
      return <div className="tool-body"><Collapsible text={view.text} className={`console ${view.error ? 'err' : ''}`} /></div>;
    case 'patch':
      return <div className="tool-body"><DiffView patch={view.patch} /></div>;
    case 'files':
      return (
        <div className="tool-body">
          <ul className="file-list">
            {view.files.slice(0, 30).map((f) => <li key={f} title={f}>{shortPath(f, 4)}</li>)}
          </ul>
          {(view.files.length > 30 || view.truncated) && <div className="tool-empty">всего {view.total}{view.truncated ? '+' : ''}</div>}
          {view.files.length === 0 && <div className="tool-empty">ничего не найдено</div>}
        </div>
      );
    case 'image':
      return (
        <div className="tool-body">
          <button type="button" className="msg-img" data-tip="Открыть" aria-label="Картинка: открыть" onClick={() => setZoom({ src: view.src, alt: 'результат' })}>
            <img className="result-img" src={view.src} alt="результат" />
          </button>
          {zoom && <Lightbox src={zoom.src} alt={zoom.alt} onClose={() => setZoom(null)} />}
          {view.caption && <div className="tool-empty">{view.caption}</div>}
        </div>
      );
    case 'image-omitted':
      return <OmittedImage bytes={view.bytes} text={view.text} toolUseId={view.toolUseId} />;
    case 'answers':
      return (
        <div className="tool-body">
          {view.pairs.map((p) => <div key={p.q} className="answer"><span className="dim">{p.q}</span> <b>{p.a}</b></div>)}
        </div>
      );
    case 'todos':
      return (
        <ul className="tool-body todo-list">
          {view.items.map((t, i) => (
            <li key={i} className={`todo-${t.status}`}>
              <span aria-hidden>{t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '◐' : '○'}</span> {t.text}
            </li>
          ))}
        </ul>
      );
  }
}

// ─── утилиты ────────────────────────────────────────────────────────────────

function timeOf(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/** src для <img>: принимает и полный dataURL, и сырой base64. */
function imgSrc(b64: string): string {
  return b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
}
