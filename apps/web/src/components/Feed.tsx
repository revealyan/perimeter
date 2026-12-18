// Лента сессии: сообщения человека, «размышление», карточка шагов с диффом, ответ агента, карточка разрешения,
// строка «переехала из VPS». Новая запись — лента вниз.
import { useEffect, useRef, useState } from 'react';
import type { DiffLine, FeedItem, FeedPermission, FeedSteps } from '../data/types';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon } from './Icon';
import { Rich } from './Rich';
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

function Res({ res }: { res: FeedSteps['steps'][number]['res'] }) {
  return <>{res.map(([t, c], i) => (c ? <b key={i} className={c}>{t}</b> : t))}</>;
}

function StepsCard({ item }: { item: FeedSteps }) {
  return (
    <div className="gcard steps">
      <div className="sh">
        <Icon n="d" /><b>{item.title}</b><span className="dim">{item.meta}</span>
        <span className="r">{item.added > 0 && <><b className="add">+{item.added}</b> <b className="del">−{item.removed}</b></>}</span>
      </div>
      {item.steps.map((s, i) => (
        <div key={i}>
          <div className="step"><span>{s.tool}</span><span className="o">{s.target}</span><span className="res"><Res res={s.res} /></span></div>
          {s.diff && <DiffBlock lines={s.diff} />}
        </div>
      ))}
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

function PermissionCard({ item }: { item: FeedPermission }) {
  const c = useConsole();
  const when = useWaitSeconds(item.at, item.when);
  return (
    <div className="perm" role="alertdialog" aria-label={item.title}>
      <div className="ph"><Icon n="warn" />{item.title}<span className="tag">{item.tag}</span><span className="when">{when}</span></div>
      <pre className="cmd"><b>$ </b>{item.command}</pre>
      <p className="why">{item.why}</p>
      <div className="pa">
        <Btn primary onClick={() => c.resolvePermission(item, 'allow')}>Разрешить</Btn>
        <Btn onClick={() => c.resolvePermission(item, 'deny')}>Отклонить</Btn>
        <Btn ghost onClick={() => c.resolvePermission(item, 'always')}>Дальше не спрашивать</Btn>
      </div>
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

export function Feed() {
  const c = useConsole();
  const ref = useRef<HTMLDivElement>(null);
  const items = c.current?.feed ?? [];
  // ключи — по экземпляру записи: после снятия карточки остальные не «переезжают» в чужие ключи
  const ids = useRef(new WeakMap<object, number>());
  const seq = useRef(0);
  const keyOf = (item: FeedItem): number => { let k = ids.current.get(item); if (k === undefined) { k = ++seq.current; ids.current.set(item, k); } return k; };
  // новая запись — лента вниз; сообщение всегда видно над композером. Шрифты догружаются позже и лента растёт —
  // низ уезжает из виду (10.12: на телефоне при холодной загрузке обрезалась карточка разрешения), поэтому ещё раз
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const down = (): void => { el.scrollTop = el.scrollHeight; };
    down();
    let alive = true;
    document.fonts.ready.then(() => { if (alive) down(); });
    return () => { alive = false; };
  }, [items]);
  return (
    <div className="feed" ref={ref}>
      <div className="fcol">
        {items.map((item, i) => {
          if (item.kind === 'steps') return <StepsCard key={keyOf(item)} item={item} />;
          if (item.kind === 'permission') return <PermissionCard key={keyOf(item)} item={item} />;
          if (item.kind === 'handoff') return <HandoffLine key={keyOf(item)} item={item} />;
          if (item.kind === 'moved') return <MovedLine key={keyOf(item)} item={item} />;
          if (item.kind === 'think') return <div key={keyOf(item)} className="think"><Icon n="spark" /><Rich parts={item.paragraphs[0] ?? []} /></div>;
          const last = item.paragraphs.length - 1;
          return (
            <div key={keyOf(item)} className={item.kind}>
              {item.paragraphs.map((p, k) => (
                <p key={k}><Rich parts={p} />{item.typing && k === last && <span className="caret"></span>}</p>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
