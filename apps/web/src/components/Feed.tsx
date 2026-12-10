// Лента сессии: сообщения человека, «размышление», карточка шагов с диффом, ответ агента, карточка разрешения.
import { useEffect, useRef } from 'react';
import type { DiffLine, FeedItem, FeedPermission, FeedSteps } from '../data/types';
import { cx } from '../lib/cx';
import { Icon } from './Icon';
import { Rich } from './Rich';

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
        <span className="r"><b className="add">+{item.added}</b> <b className="del">−{item.removed}</b></span>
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

function PermissionCard({ item, onResolve }: { item: FeedPermission; onResolve: (r: 'allow' | 'deny' | 'always') => void }) {
  return (
    <div className="perm">
      <div className="ph"><Icon n="warn" />{item.title}<span className="tag">{item.tag}</span><span className="when">{item.when}</span></div>
      <pre className="cmd"><b>$ </b>{item.command}</pre>
      <p className="why">{item.why}</p>
      <div className="pa">
        <button type="button" className="btn primary" onClick={() => onResolve('allow')}>Разрешить</button>
        <button type="button" className="btn" onClick={() => onResolve('deny')}>Отклонить</button>
        <button type="button" className="btn ghost" onClick={() => onResolve('always')}>Дальше не спрашивать</button>
      </div>
    </div>
  );
}

export interface FeedProps {
  items: FeedItem[];
  onResolve: (item: FeedPermission, r: 'allow' | 'deny' | 'always') => void;
}

export function Feed({ items, onResolve }: FeedProps) {
  const ref = useRef<HTMLDivElement>(null);
  // новая запись — лента вниз; сообщение всегда видно над композером
  useEffect(() => { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; }, [items]);
  return (
    <div className="feed" ref={ref}>
      <div className="fcol">
        {items.map((item, i) => {
          if (item.kind === 'steps') return <StepsCard key={i} item={item} />;
          if (item.kind === 'permission') return <PermissionCard key={i} item={item} onResolve={(r) => onResolve(item, r)} />;
          if (item.kind === 'think') return <div key={i} className="think"><Icon n="spark" /><Rich parts={item.paragraphs[0] ?? []} /></div>;
          const last = item.paragraphs.length - 1;
          return (
            <div key={i} className={item.kind}>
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
