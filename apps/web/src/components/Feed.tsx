// Лента сессии: сообщения человека, «размышление», карточка шагов с диффом, ответ агента, карточка разрешения,
// строка «переехала из VPS»; на живых данных — ещё очередь реплик, сжатие контекста, «остановлено», ошибки словами,
// служебное (Verbose) и картинки на весь экран; делегирование (ЭП-2) — карточка вызова delegate_to_agent (воркер,
// аккаунт, задача, живой статус, «Открыть ленту», «Стоп») и итог воркера отдельным элементом. Новая запись — лента вниз, но только пока человек внизу.
// Не тормозит (scope-v1.md §2.4): лента режется на фрагменты по 50 записей (memo по содержимому, content-visibility),
// строка — memo по записи (записи неизменяемые, меняется одна — перерисовалась одна), печать — каретка в меняющемся
// блоке, подсветка и разбор — с кэшем (lib/highlight.ts, lib/markdown.tsx).
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { DiffLine, FeedItem, FeedLevel, FeedPermission, FeedSteps, FeedStep, FeedText } from '../data/types';
import { cx } from '../lib/cx';
import { useConsole, useFeed } from '../app/Console';
import { Icon } from './Icon';
import { Rich } from './Rich';
import { Markdown } from '../lib/markdown';
import { delegateOpen, diffOpen, stepsShown, thinkOpen, thinkTitle, visibleIn, workerResultOpen } from '../lib/feedMode';
import { accountLabel, canStop, phaseLabel, workerResultTitle } from '../lib/delegate';
import { useItemJump } from '../lib/jump';
import type { LiveSource } from '../data/live';
import { Btn } from './primitives';

/** Дифф: строка = номера в двух колонках, знак, код с подсветкой. */
export function DiffBlock({ lines }: { lines: DiffLine[] }) {
  return (
    <div className="diff">
      <pre>
        {lines.map((l, i) => (
          <span key={i} className={cx('dl', l.kind)}>
            <i className="ln">{l.a ?? ''}</i><i className="ln">{l.b ?? ''}</i><i className="sg">{l.sign}</i>
            <span className="cd">{l.tokens.map(([t, c], k) => (c ? <span key={k} className={c}>{t}</span> : t))}</span>
          </span>
        ))}
      </pre>
    </div>
  );
}

function Res({ res }: { res: FeedStep['res'] }) {
  return <>{res.map(([t, c], i) => (c ? <b key={i} className={c}>{t}</b> : t))}</>;
}

type Img = { src: string; alt: string };

/** Обёртка текста записи: живой markdown — Markdown (картинки — в лайтбокс), подставный — Rich из макета. */
function TextOf({ item, onImage }: { item: FeedText; onImage: (img: Img) => void }) {
  const last = item.paragraphs.length - 1;
  if (item.md !== undefined && item.kind !== 'you') return <Markdown text={item.md} typing={item.typing} onImage={(src, alt) => onImage({ src, alt })} />;
  if (item.md !== undefined && item.kind === 'you') {
    return <>{item.paragraphs.map((p, k) => <p key={k}><Rich parts={p} /></p>)}</>;
  }
  return (
    <>
      {item.paragraphs.map((p, k) => (
        <p key={k}><Rich parts={p} />{item.typing && k === last && <span className="caret"></span>}</p>
      ))}
    </>
  );
}

/** «Целиком» — обрезанное до превью содержимое (текст блока, результат инструмента) по cmd:feed.item. */
function useFull(source: LiveSource | null, sessionId: string | null, itemId: string | undefined, part: 'text' | 'result' | 'output' | 'input' | 'diff') {
  const [full, setFull] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = `${sessionId}:${itemId}:${part}`;
  const show = (): void => {
    if (!source || sessionId === null || itemId === undefined || full) return;
    setBusy(true);
    void source.feedPart(sessionId, itemId, part).then((text) => setFull({ key, text }), () => setFull({ key, text: '' })).finally(() => setBusy(false));
  };
  return { full: full?.key === key ? full.text : undefined, busy, show, onClick: show };
}

function FullButton({ onClick, busy, label = 'Показать целиком' }: { onClick: () => void; busy: boolean; label?: string }) {
  return <button type="button" className="lnkbtn" onClick={onClick} disabled={busy}>{busy ? 'читаю…' : label}</button>;
}

/** Картинка результата (Read картинки, data URL): превью — кликом на весь экран. */
function ResultImage({ src, onImage }: { src: string; onImage: (img: Img) => void }) {
  return <img className="mdimg result-img" src={src} alt="результат" onClick={() => onImage({ src, alt: 'результат' })} />;
}

function StepRow({ s, open, toggle, sid, source, onImage }: { s: FeedStep; open: boolean; toggle: () => void; sid: string | null; source: LiveSource | null; onImage: (img: Img) => void }) {
  const full = useFull(source, sid, s.itemId, s.full?.includes('output') ? 'output' : 'result');
  const isImg = s.result !== undefined && /^data:image\//.test(s.result);
  return (
    <div className={cx('stepw', open && 'open', s.status === 'error' && 'is-error', s.status === 'running' && 'is-running')}>
      <div className="step" role="button" tabIndex={0} aria-expanded={open} data-step={s.status} data-feed-id={s.itemId} onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
        <span className="t">{s.tool}</span><span className="o" title={s.target}>{s.target}</span><span className="res"><Res res={s.res} /></span>
      </div>
      {open && (s.diff || s.result || s.output || s.full?.length) && (
        <div className="stepb">
          {s.diff && <DiffBlock lines={s.diff} />}
          {!s.diff && isImg && s.result && <ResultImage src={s.result} onImage={onImage} />}
          {!s.diff && !isImg && (full.full ?? s.output ?? s.result) !== undefined && <pre className="step-pre">{full.full ?? s.output ?? s.result}</pre>}
          {s.full?.some((p) => p === 'result' || p === 'output') && !full.full && <FullButton {...full} />}
        </div>
      )}
    </div>
  );
}

function StepsCard({ item, level, sid, source, onImage }: { item: FeedSteps; level: FeedLevel; sid: string | null; source: LiveSource | null; onImage: (img: Img) => void }) {
  const [open, setOpen] = useState(false);
  const [openSteps, setOpenSteps] = useState<Record<number, boolean>>({});
  // подставная запись (кадр макета) — как на кадре: правка раскрыта; живая — свёрнута, кроме Verbose
  const mock = item.id === undefined;
  const shown = open || mock ? item.steps.length : stepsShown(level, item.steps.length);
  const isDiffOpen = (s: FeedStep): boolean => (mock || diffOpen(level)) && s.diff !== undefined;
  return (
    <div className={cx('gcard steps', open && !mock && 'open')} data-live="steps" data-feed-id={item.id} data-count={item.steps.length}>
      <div className="sh" role="button" tabIndex={0} aria-expanded={open || mock} onClick={() => setOpen(mock ? true : (v) => !v)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((v) => !v); } }}>
        <Icon n="d" /><b>{item.title}</b><span className="dim">{item.meta}</span>
        <span className="r">{item.added > 0 && <><b className="add">+{item.added}</b> <b className="del">−{item.removed}</b></>}</span>
      </div>
      {item.steps.slice(0, shown).map((s, i) => (
        <StepRow key={i} s={s} open={openSteps[i] ?? isDiffOpen(s)} toggle={() => setOpenSteps((m) => ({ ...m, [i]: !(m[i] ?? isDiffOpen(s)) }))} sid={sid} source={source} onImage={onImage} />
      ))}
      {!open && item.steps.length > shown && (
        <div className="moresteps" role="button" tabIndex={0} onClick={() => setOpen(true)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(true); }}>ещё {item.steps.length - shown} · развернуть</div>
      )}
    </div>
  );
}

/** «ждёт N с» — живой счётчик, пока карточка не решена. */
function useWaitSeconds(at: number | undefined, fallback: string): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (at === undefined) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [at]);
  if (at === undefined) return fallback;
  const s = Math.max(0, Math.round((now - at) / 1000));
  return `ждёт ${s} с`;
}

function PermissionCard({ item, resolve }: { item: FeedPermission; resolve: FeedConsole['resolvePermission'] }) {
  const when = useWaitSeconds(item.at, item.when);
  // харнес (Э3-6): варианты — от Codex / ACP-агента (Разрешить · До конца сессии · Отклонить), вопрос — выбором и своим ответом;
  // у Claude — прежние три кнопки
  const options = item.options ?? [];
  const [other, setOther] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const question = item.questions?.[0];
  const answerQuestion = (): void => {
    const answers: Record<string, string> = {};
    for (const q of item.questions ?? []) {
      const k = q.id ?? q.question;
      const own = q.id !== undefined && q.id === question?.id ? other.trim() : '';
      answers[k] = own || picked[k] || '';
    }
    resolve(item, 'answered', answers);
  };
  return (
    <div className="perm" role="alertdialog" aria-label={item.title} data-harness={item.harnessKind ?? undefined}>
      <div className="ph"><Icon n="warn" />{item.title}<span className="tag">{item.tag}</span><span className="when">{when}</span></div>
      {item.diffs && item.diffs.length > 0 && (
        <pre className="cmd perm-diff" data-live="perm-diff">{item.diffs.map((d) => `${d.path}\n${d.diff.length > 2400 ? `${d.diff.slice(0, 2400)}\n…` : d.diff}`).join('\n\n')}</pre>
      )}
      {!item.diffs && <pre className="cmd"><b>$ </b>{item.command}</pre>}
      <p className="why">{item.why}</p>
      {question && (
        <div className="perm-q" data-live="perm-question">
          {item.questions!.map((q) => (
            <div key={q.id ?? q.question} className="perm-q-item">
              {q.header && <div className="qh">{q.header}</div>}
              <div className="qt">{q.question}</div>
              <div className="qa">
                {(q.options ?? []).map((o) => (
                  <button key={o.label} type="button" className={cx('qopt', picked[q.id ?? q.question] === o.label && 'on')} onClick={() => setPicked((p) => ({ ...p, [q.id ?? q.question]: o.label }))} title={o.description}>{o.label}</button>
                ))}
              </div>
            </div>
          ))}
          {question.id !== undefined && (
            <label className="perm-other"><span className="dim">Свой ответ</span><input value={other} onChange={(e) => setOther(e.target.value)} placeholder="если ни один вариант не подходит" aria-label="Свой ответ" /></label>
          )}
          <div className="pa"><Btn primary onClick={answerQuestion}>Ответить</Btn></div>
        </div>
      )}
      {!question && (options.length > 0 ? (
        <div className="pa">
          {options.map((o, i) => (
            <Btn key={o.id} primary={i === 0} ghost={i > 1} title={o.description} onClick={() => resolve(item, o.id)}>{o.label}</Btn>
          ))}
        </div>
      ) : (
        <div className="pa">
          <Btn primary onClick={() => resolve(item, 'allow')}>Разрешить</Btn>
          <Btn onClick={() => resolve(item, 'deny')}>Отклонить</Btn>
          <Btn ghost onClick={() => resolve(item, 'always')}>Дальше не спрашивать</Btn>
        </div>
      ))}
    </div>
  );
}

function HandoffLine({ item }: { item: Extract<FeedItem, { kind: 'handoff' }> }) {
  const from = item.env === 'vps' ? 'VPS' : 'здесь';
  return (
    <div className="hl">
      <Icon n="laptop" />
      <span>
        {'Переехала из '}{from}{' · '}{item.host}{' — файлы снапшотом за '}{item.snapshot}{', ветка '}<code className="inl">{item.branch}</code>{'; разговор — пересказом, полный остался '}{item.env === 'vps' ? 'на VPS' : 'здесь'}
      </span>
    </div>
  );
}

/** Живые данные: сессия приехала с другого сервера (movedFrom сводки) — подпись источника над лентой. */
export function MovedLine({ item }: { item: Extract<FeedItem, { kind: 'moved' }> }) {
  return (
    <div className="hl" role="note" data-live="moved-from">
      <Icon n="arrow" />
      <span>Сессия переехала из «{item.from}» — история и настройки с собой; работа продолжается здесь.</span>
    </div>
  );
}

type FeedConsole = ReturnType<typeof useConsole>;
interface RowCtx { sid: string | null; source: LiveSource | null; resolve: FeedConsole['resolvePermission']; canWrite: boolean; onImage: (img: Img) => void; /** открыть сессию (ЭП-2: «Открыть ленту» воркера) */ open: (sessionId: string) => void; /** остановить ход сессии (ЭП-2: «Стоп» воркеру — cmd:interrupt) */ interrupt: (sessionId: string) => void; profiles: ReadonlyArray<{ name: string; displayName?: string }> }

function YouRow({ item, level, ctx }: { item: Extract<FeedItem, { kind: 'you' }>; level: FeedLevel; ctx: RowCtx }) {
  const full = useFull(ctx.source, ctx.sid, item.id, 'text');
  return (
    <div className="you" data-feed-id={item.id} data-status={item.status}>
      <TextOf item={item} onImage={ctx.onImage} />
      {full.full !== undefined && item.md !== undefined && <Markdown text={full.full} onImage={(src, alt) => ctx.onImage({ src, alt })} />}
      {(item.images ?? 0) > 0 && <span className="qtag imgs" title="Картинки в реплике — счётчиком от сервера; сами картинки хаб пока не отдаёт"><Icon n="img" s />{item.images} {item.images === 1 ? 'картинка' : (item.images ?? 0) < 5 ? 'картинки' : 'картинок'}</span>}
      {item.status === 'queued' && (
        <span className={cx('qtag queued', item.queueSent !== false && 'sent')} data-live="queued" title={item.queueSent === false ? 'Реплика ждёт запуска сессии' : 'Отправлено во время хода — агент прочитает на следующем шаге, без отдельного хода'}>
          в очереди{item.queueId && item.queueSent === false && ctx.canWrite && <button type="button" className="lnkbtn" aria-label="Убрать из очереди" onClick={() => ctx.source && ctx.sid && item.queueId && void ctx.source.unqueue(ctx.sid, item.queueId).catch(() => undefined)}>убрать</button>}
        </span>
      )}
      {item.status === 'sent' && level === 'verbose' && <span className="qtag taken">взята агентом</span>}
      {item.truncated && full.full === undefined && <FullButton {...full} />}
    </div>
  );
}

function ThinkRow({ item, level }: { item: Extract<FeedItem, { kind: 'think' }>; level: FeedLevel }) {
  const [open, setOpen] = useState<boolean>(() => thinkOpen(level));
  const expanded = open || thinkOpen(level);
  if (expanded) {
    return <div className="think open" data-feed-id={item.id} aria-expanded="true"><Icon n="spark" /><div className="tbody">{item.md !== undefined ? <Markdown text={item.md} typing={item.typing} /> : <Rich parts={item.paragraphs[0] ?? []} />}</div></div>;
  }
  return (
    <div className="think" role="button" tabIndex={0} aria-expanded="false" data-feed-id={item.id} title="Развернуть размышление" onClick={() => setOpen(true)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true); } }}>
      <Icon n="spark" /><span>{thinkTitle(item.durationMs, item.typing)}</span>
    </div>
  );
}

function CompactRow({ item, onImage }: { item: Extract<FeedItem, { kind: 'compact' }>; onImage: (img: Img) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cx('compact', item.failed && 'bad')} role="note" aria-label={item.title} data-feed-id={item.id}>
      <div className="cline">
        <span className="rule" aria-hidden />
        <span className="lbl"><Icon n="dash" />{item.title}</span>
        {item.meta !== '' && <span className="meta">{item.meta}</span>}
        {item.error && <span className="err">{item.error}</span>}
        <span className="rule" aria-hidden />
      </div>
      {item.summary !== undefined && (
        <>
          <button type="button" className="ctoggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}><Icon n={open ? 'd' : 'r'} s /> что осталось в памяти</button>
          {open && <div className="csum"><Markdown text={item.summary} onImage={(src, alt) => onImage({ src, alt })} /></div>}
        </>
      )}
    </div>
  );
}

const firstLine = (text: string): string => (text.split('\n')[0] ?? '').trim();

/**
 * Карточка делегирования (ЭП-2): вызов delegate_to_agent в ленте родителя — воркер, аккаунт, задача (свёрнута,
 * разворот по клику; в Verbose раскрыта), живой статус его сессии («идёт» / «ждёт разрешения» / «ответил» / «упал»…),
 * «Открыть ленту» — в сессию воркера, «Стоп» — cmd:interrupt воркеру (без права записи — подсказка).
 */
function DelegateCard({ item, level, ctx }: { item: Extract<FeedItem, { kind: 'delegate' }>; level: FeedLevel; ctx: RowCtx }) {
  const [open, setOpen] = useState<boolean>(() => delegateOpen(level));
  const account = accountLabel(item.account, ctx.profiles);
  const live = item.phase === 'starting' || item.phase === 'running' || item.phase === 'waiting';
  const bad = item.phase === 'down' || item.phase === 'refused';
  const stop = canStop(item.phase);
  return (
    <div className={cx('dlgc', item.phase, open && 'open', item.gone && 'gone')} data-live="delegate" data-phase={item.phase} data-feed-id={item.id} data-worker={item.workerId} data-status={item.status} aria-expanded={open || item.status === 'error'}>
      <div className="dh" role="button" tabIndex={0} aria-expanded={open} title={item.prompt} onClick={() => setOpen((v) => !v)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((v) => !v); } }}>
        <Icon n="bot" />
        <b>Воркер «{item.name}»</b>
        <span className="acct" data-live="delegate-account">{account}</span>
        <span className="task">{firstLine(item.prompt) || 'задача'}</span>
        <span className={cx('st', live && 'run', bad && 'bad')} data-live="delegate-status"><i className="dot"></i>{phaseLabel(item.phase, item.gone)}</span>
      </div>
      <div className="dact">
        {item.workerId !== undefined && !item.gone && <button type="button" className="btn ghost sm" data-live="delegate-open" onClick={() => ctx.open(item.workerId!)}>Открыть ленту</button>}
        {item.workerId !== undefined && !item.gone && stop && (ctx.canWrite
          ? <button type="button" className="btn ghost sm" data-live="delegate-stop" onClick={() => ctx.interrupt(item.workerId!)}>Стоп</button>
          : <button type="button" className="btn ghost sm" data-live="delegate-stop" disabled title="Остановить воркера нельзя: у этого устройства нет права записи">Стоп</button>)}
      </div>
      {/* отказ хоста раскрыт сразу — причина текстом; остальное (задача, результат) — по клику, в Verbose — сразу */}
      {(open || item.status === 'error') && (
        <div className="dbody" data-live="delegate-body">
          {open && item.prompt && <pre className="dprompt">{item.prompt}</pre>}
          {item.result && <pre className={cx('dres', item.status === 'error' && 'err')}>{item.result}</pre>}
        </div>
      )}
    </div>
  );
}

/** Сводка правок воркера с веткой кодом: «… в ветке <code>perimeter/w-…</code> — забрать в проект: git merge …». */
function ChangesLine({ summary, branch }: { summary: string; branch?: string }) {
  if (!branch) return <span>{summary}</span>;
  const at = summary.indexOf(branch);
  if (at < 0) return <span>{summary}</span>;
  return <span>{summary.slice(0, at)}<code className="inl">{branch}</code>{summary.slice(at + branch.length)}</span>;
}

/**
 * Итог воркера (ЭП-2): внутренняя реплика родителю — не реплика человека; строка с именем, аккаунтом, временем и
 * ходами, разворот — текст итога (markdown) и сводка правок с веткой; упал — с предупреждением. Normal — свёрнуто, Verbose — развёрнуто.
 */
function WorkerResultRow({ item, level, ctx, onImage }: { item: Extract<FeedItem, { kind: 'worker-result' }>; level: FeedLevel; ctx: RowCtx; onImage: (img: Img) => void }) {
  const [open, setOpen] = useState<boolean>(() => workerResultOpen(level));
  return (
    <div className={cx('wres', item.failed && 'bad', item.pending && 'pending', open && 'open')} role="note" aria-label={workerResultTitle(item)} data-live="worker-result" data-feed-id={item.id} data-worker={item.workerId}>
      <div className="cline">
        <span className="rule" aria-hidden />
        <button type="button" className="lbl" aria-expanded={open} onClick={() => setOpen((v) => !v)}><Icon n={open ? 'd' : 'r'} s /><Icon n="bot" s />{workerResultTitle(item)}{item.failed && <Icon n="warn" s />}{item.pending && <span className="dim"> · ещё работает</span>}</button>
        {item.workerId && <button type="button" className="lnkbtn" data-live="worker-result-open" onClick={() => ctx.open(item.workerId!)}>Открыть ленту</button>}
        <span className="rule" aria-hidden />
      </div>
      {open && (
        <div className="wsum" data-live="worker-result-body">
          {item.text && <Markdown text={item.text} onImage={(src, alt) => onImage({ src, alt })} />}
          {!item.text && !item.changes && <span className="dim">Без текста — ход воркера остановлен до ответа.</span>}
          {item.changes && <div className="wch"><Icon n="branch" s /><span><ChangesLine summary={item.changes.summary} branch={item.changes.branch} /></span></div>}
        </div>
      )}
    </div>
  );
}

const StopRow = ({ item }: { item: Extract<FeedItem, { kind: 'stop' }> }) => <div className="quiet" data-feed-id={item.id}>остановлено</div>;
const ErrorRow = ({ item }: { item: Extract<FeedItem, { kind: 'error' }> }) => <div className="errline" role="alert" data-feed-id={item.id}><Icon n="warn" s /><span>{item.text}</span>{item.code && <span className="dim">{item.code}</span>}</div>;
const NoticeRow = ({ item }: { item: Extract<FeedItem, { kind: 'notice' }> }) => <div className="notice" data-feed-id={item.id}>{item.text}</div>;

const FeedRow = memo(function FeedRow({ item, level, ctx }: { item: FeedItem; level: FeedLevel; ctx: RowCtx }): ReactNode {
  switch (item.kind) {
    case 'steps': return <StepsCard item={item} level={level} sid={ctx.sid} source={ctx.source} onImage={ctx.onImage} />;
    case 'permission': return <PermissionCard item={item} resolve={ctx.resolve} />;
    case 'handoff': return <HandoffLine item={item} />;
    case 'moved': return <MovedLine item={item} />;
    // подставная запись (кадр макета) — строка как есть
    case 'think': return item.id === undefined ? <div className="think"><Icon n="spark" /><Rich parts={item.paragraphs[0] ?? []} /></div> : <ThinkRow item={item} level={level} />;
    case 'you': return <YouRow item={item} level={level} ctx={ctx} />;
    case 'compact': return <CompactRow item={item} onImage={ctx.onImage} />;
    case 'stop': return <StopRow item={item} />;
    case 'error': return <ErrorRow item={item} />;
    case 'notice': return <NoticeRow item={item} />;
    case 'delegate': return <DelegateCard item={item} level={level} ctx={ctx} />;
    case 'worker-result': return <WorkerResultRow item={item} level={level} ctx={ctx} onImage={ctx.onImage} />;
    default: return <div className={item.kind} data-feed-id={item.id}><TextOf item={item} onImage={ctx.onImage} /></div>;
  }
}, (a, b) => a.item === b.item && a.level === b.level && a.ctx === b.ctx);

const CHUNK = 50;
// containment (content-visibility) — только живой ленте: в подставной он меняет сглаживание текста, а с кадрами
// макета подставная лента сверяется пиксель в пиксель
const FeedChunk = memo(function FeedChunk({ items, level, ctx, contain }: { items: FeedItem[]; level: FeedLevel; ctx: RowCtx; contain: boolean }) {
  return <div className={cx('fchunk', contain && 'cv')}>{items.map((item, i) => (visibleIn(item, level) ? <FeedRow key={'id' in item && item.id !== undefined ? item.id : `k${i}`} item={item} level={level} ctx={ctx} /> : null))}</div>;
}, (a, b) => a.level === b.level && a.ctx === b.ctx && a.contain === b.contain && a.items.length === b.items.length && a.items.every((x, i) => x === b.items[i]));

/** Ключ записи: живая — id элемента хаба, подставная — по экземпляру (WeakMap). */
function keyOf(item: FeedItem, ids: WeakMap<object, number>, seq: { n: number }): string {
  if ('id' in item && item.id !== undefined) return item.id;
  let k = ids.get(item);
  if (k === undefined) { k = ++seq.n; ids.set(item, k); }
  return `k${k}`;
}

/** Куски по 50 записей; ключ куска — ключ его первой записи: старые страницы вставляются в начало, куски ниже сохраняют ключи и состояние. */
function useChunks(items: FeedItem[]): Array<{ key: string; items: FeedItem[] }> {
  const ids = useRef(new WeakMap<object, number>());
  const seq = useRef({ n: 0 });
  return useMemo(() => {
    const out: Array<{ key: string; items: FeedItem[] }> = [];
    for (let i = 0; i < items.length; i += CHUNK) { const slice = items.slice(i, i + CHUNK); out.push({ key: keyOf(slice[0]!, ids.current, seq.current), items: slice }); }
    return out;
  }, [items]);
}

/** Насколько от низа ещё «внизу» (px): строка-другая — прилипание не отпускаем. */
export const NEAR_BOTTOM_PX = 56;
/** Сколько после колеса/пальца/клика по ленте прокрутка считается волей человека (инерция пальца тянется дольше колеса). */
export const SCROLL_INTENT_MS = 800;
/** Сколько ждать scroll-события после колеса/пальца/клика: не было — жест не прокрутил (внизу вниз, тап), прилипание снова работает. */
export const SCROLL_SETTLE_MS = 160;

/** Скролл-контейнер, как его видит хук (для тестов — подставка). */
export interface ScrollBox { scrollHeight: number; scrollTop: number; clientHeight: number }
/** Внизу ли контейнер (ближе NEAR_BOTTOM_PX к концу). */
export const isNearBottom = (el: ScrollBox): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;

/**
 * Прилип к низу (владелец 25.12: «при открытии сессии всё в начале или середине, доскролливать приходится»): лента
 * открывается внизу и держится там, пока человек не уедет вверх. Прилипание удерживают: новая запись, догоняющие страницы
 * истории сверху, шрифты, картинки и любой рост контента (ResizeObserver), сам контейнер встал на место или изменил размер
 * (webview показался, окно сузилось). Волей человека считаем прокрутку, идущую следом за колесом, пальцем или кликом по
 * ленте — программная (наша) и укладочная (scroll anchoring при вставке страницы сверху) «прилипание» не отпускают.
 * key (сессия) сменился — снова к низу: «не дёргай» одной ленты не переносится на другую. hold — переход к элементу из
 * поиска: не прилипаем, пока переход не разрулится. stuck — состояние для кнопки «вниз» (она же возвращает прилипание).
 */
export function useStickyBottom(ref: React.RefObject<HTMLElement | null>, signal: unknown, o: { key?: string | null; hold?: boolean; content?: React.RefObject<HTMLElement | null>; active?: boolean } = {}) {
  const stick = useRef(true);
  const intent = useRef(0);
  /** прокрутка человеком заявлена (колесо/палец/клик), но её scroll-событие ещё не пришло: автоприлипание молчит, иначе рост контента между колесом и scroll-событием вернул бы ленту вниз */
  const pending = useRef(false);
  const key = o.key ?? null;
  const prevKey = useRef(key);
  const holdRef = useRef(o.hold === true);
  holdRef.current = o.hold === true;
  const [stuck, setStuck] = useState(true);
  const toBottom = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stick.current = true;
    setStuck(true);
  }, [ref]);
  // active — элемент смонтирован (телефон: вкладка «Лента»): слушатели вешаются, когда он появился
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const mark = (): void => {
      intent.current = Date.now();
      if (pending.current) return;
      pending.current = true;
      // колесо/клик без прокрутки (внизу вниз, тап по шагу) — scroll-события не будет: флаг гаснет сам, прилипание — снова к низу
      timer = setTimeout(() => { pending.current = false; if (stick.current && !holdRef.current) toBottom(); }, SCROLL_SETTLE_MS);
    };
    const onScroll = (): void => {
      if (Date.now() - intent.current >= SCROLL_INTENT_MS) return; // наша прокрутка или укладка — не воля человека
      clearTimeout(timer);
      pending.current = false;
      stick.current = isNearBottom(el);
      setStuck(stick.current);
    };
    // инерция закончилась внизу — прилипаем снова (прокрутка пальцем до конца — это «доскроллить вниз»)
    const onEnd = (): void => { if (isNearBottom(el)) { stick.current = true; setStuck(true); } };
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', mark, { passive: true });
    el.addEventListener('touchstart', mark, { passive: true });
    el.addEventListener('touchmove', mark, { passive: true });
    el.addEventListener('pointerdown', mark, { passive: true });
    if ('onscrollend' in el) el.addEventListener('scrollend', onEnd);
    const content = o.content?.current ?? el.firstElementChild;
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (stick.current && !holdRef.current && !pending.current) toBottom(); });
    ro?.observe(el);
    if (content) ro?.observe(content);
    return () => {
      clearTimeout(timer);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', mark);
      el.removeEventListener('touchstart', mark);
      el.removeEventListener('touchmove', mark);
      el.removeEventListener('pointerdown', mark);
      if ('onscrollend' in el) el.removeEventListener('scrollend', onEnd);
      ro?.disconnect();
    };
  }, [ref, toBottom, key, o.content, o.active]);
  useLayoutEffect(() => {
    // смена сессии — снова к низу: «не дёргай» одной ленты не переносится на другую (синхронно, до первой прокрутки новой ленты)
    if (prevKey.current !== key) { prevKey.current = key; stick.current = true; pending.current = false; setStuck(true); }
    if (holdRef.current) { stick.current = false; setStuck(false); return; }
    // человек как раз крутит (scroll-событие ещё не пришло) — не перебиваем
    if (stick.current && !pending.current) toBottom();
  }, [ref, signal, key, o.hold, toBottom]);
  // шрифты догружаются позже и лента растёт — низ уезжает из виду (10.12: на телефоне обрезалась карточка разрешения)
  useEffect(() => {
    let alive = true;
    document.fonts.ready.then(() => { const el = ref.current; if (alive && el && stick.current && !holdRef.current && !pending.current) el.scrollTop = el.scrollHeight; });
    return () => { alive = false; };
  }, [ref, key]);
  /** Кнопка «вниз»: снова прилипнуть и уехать к последней записи. */
  const stickAgain = useCallback((): void => toBottom(), [toBottom]);
  return { stuck, toBottom: stickAgain };
}

/**
 * Более старая страница истории: кнопка вверху ленты и автозагрузка, когда кнопка подъезжает к краю; пока кнопка
 * остаётся в кадре и страница принесла записи — грузится следующая (иначе прокрутка кверху останавливается на первой).
 */
function OlderRow({ onLoad }: { onLoad: () => Promise<number> | number | void }) {
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const inView = useRef(false);
  const again = useRef(false);
  const fire = (): void => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    Promise.resolve(loadRef.current())
      .then((added) => { again.current = added !== 0 && added !== undefined; })
      .finally(() => setTimeout(() => { busyRef.current = false; setBusy(false); if (again.current && inView.current) fire(); }, 100));
  };
  const loadRef = useRef(onLoad);
  loadRef.current = onLoad;
  useEffect(() => {
    const el = ref.current;
    const root = el?.closest('.feed') as HTMLElement | null;
    if (!el || !root) return;
    const io = new IntersectionObserver((es) => { for (const e of es) { inView.current = e.isIntersecting; if (e.isIntersecting) fire(); } }, { root, rootMargin: '0px 0px 600px 0px' });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="older" ref={ref}>
      <button type="button" className="lnkbtn" aria-label="Загрузить раньше" onClick={fire}>{busy ? 'читаю…' : 'Раньше'}</button>
    </div>
  );
}

/** Картинка на весь экран: клик по картинке в ленте; колесо — масштаб, двойной клик — вписать/2×, Esc или клик мимо — закрыть. */
function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key !== 'Escape') return; e.stopPropagation(); e.preventDefault(); onClose(); };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const zoom = (next: number): void => setScale(Math.min(8, Math.max(0.2, Math.round(next * 100) / 100)));
  // портал в body: лента режет overflow, на весь экран — поверх окна
  return createPortal(
    <div className="lightbox" role="dialog" aria-label="Картинка" onClick={onClose} onWheel={(e) => { e.preventDefault(); zoom(scale * (e.deltaY < 0 ? 1.15 : 0.87)); }}>
      <img src={src} alt={alt} style={{ transform: `scale(${scale})` }} onClick={(e) => e.stopPropagation()} onDoubleClick={() => zoom(scale === 1 ? 2 : 1)} draggable={false} />
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="btn sm" onClick={() => zoom(1)} disabled={scale === 1}>вписать</button>
        <span className="dim pct">{Math.round(scale * 100)}%</span>
        <span className="dim">колесо — масштаб · Esc — закрыть</span>
        <button type="button" className="btn sm icon-only" onClick={onClose} aria-label="Закрыть"><Icon n="x" s /></button>
      </div>
    </div>,
    document.body,
  );
}

export function Feed() {
  const c = useConsole();
  const sid = c.view.kind === 'session' ? c.view.id : null;
  const items = useFeed(sid);
  const ref = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const level = c.prefs.feedLevel;
  const [img, setImg] = useState<Img | null>(null);
  const chunks = useChunks(items);
  const last = items.at(-1);
  const signal = `${items.length}:${last ? ('id' in last && last.id ? last.id : '') : ''}:${last?.kind ?? ''}:${(last as { typing?: boolean } | undefined)?.typing === true}`;
  // открытие сессии — вниз (25.12): прилипание держится, пока человек не уедет вверх; переход из поиска — не прилипаем
  const { stuck, toBottom } = useStickyBottom(ref, signal, { key: sid, hold: c.jump !== null, content: colRef });
  // из поиска (Э3-7a): встать на элемент, при необходимости подгрузив историю
  useItemJump(c, sid, items.length);
  const onImage = useCallback((x: Img) => setImg(x), []);
  // делегирование (ЭП-2): «Открыть ленту» и «Стоп» — команды пульта; профили — подписи аккаунтов воркеров
  const openSession = useCallback((id: string) => c.go({ kind: 'session', id }), [c.go]);
  const ctx = useMemo<RowCtx>(() => ({ sid, source: c.source, resolve: c.resolvePermission, canWrite: c.source?.can('write') ?? false, onImage, open: openSession, interrupt: c.interrupt, profiles: c.source?.profiles ?? [] }), [sid, c.source, c.resolvePermission, onImage, openSession, c.interrupt]);
  const moved = c.live && c.active?.movedFrom !== undefined ? c.active.movedFrom : undefined;
  return (
    // обёртка — чтобы кнопка «вниз» стояла на месте поверх прокручиваемой ленты
    <div className="feedwrap" data-stuck={stuck ? '1' : '0'}>
      <div className="feed" ref={ref} data-feed-level={level} data-feed-count={items.length}>
        {c.live && c.source && sid !== null && c.source.hasOlder(sid) && <OlderRow onLoad={() => c.source!.loadOlder(sid)} />}
        <div className="fcol" ref={colRef}>
          {moved !== undefined && <MovedLine item={{ kind: 'moved', from: moved }} />}
          {c.live && items.length === 0 && <div className="emptyfeed" data-live="feed-empty">Напиши агенту — лента пустая</div>}
          {chunks.map((chunk) => <FeedChunk key={chunk.key} items={chunk.items} level={level} ctx={ctx} contain={c.live} />)}
        </div>
      </div>
      {!stuck && items.length > 0 && (
        <button type="button" className="feed-down" aria-label="Вниз" title="К последнему сообщению" data-live="feed-down" onClick={toBottom}><Icon n="d" /></button>
      )}
      {img && <Lightbox src={img.src} alt={img.alt} onClose={() => setImg(null)} />}
    </div>
  );
}
