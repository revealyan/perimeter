// Колонка карточек справа: изменения, терминал, приложение, контекст.
import type { ReactNode } from 'react';
import { DIFF } from '../data/mock';
import type { Card, CardKind } from '../data/types';
import { Icon, type IconName } from './Icon';
import { DiffBlock } from './Feed';

function Shell({ icon, title, meta, children, onClose }: { icon: IconName; title: string; meta?: string; children?: ReactNode; onClose: () => void }) {
  return (
    <section className="card" aria-label={title}>
      <div className="c-h">
        <Icon n={icon} /><b>{title}</b>{meta && <span className="n">{meta}</span>}
        <span className="sp"></span>
        <button type="button" className="xb" aria-label={`Убрать карточку «${title}»`} title="Убрать" onClick={onClose}><Icon n="x" /></button>
      </div>
      {children}
    </section>
  );
}

function FileRow({ name, dir, stats }: { name: string; dir: string; stats: Array<[string, 'add' | 'del']> }) {
  return (
    <div className="fr">
      <Icon n="file" /><span className="dim">Изменён</span><span className="lnk">{name}</span><span className="dir">{dir}</span>
      <span className="r">{stats.map(([t, c]) => <b key={t} className={c}>{t}</b>)}</span>
    </div>
  );
}

function CardDiff({ onClose }: { onClose: () => void }) {
  return (
    <Shell icon="diff" title="Изменения" meta="за ход · 3 файла" onClose={onClose}>
      <div className="c-b">
        <FileRow name="RightRail.tsx" dir="renderer/src/components" stats={[['+6', 'add'], ['−2', 'del']]} />
        <DiffBlock lines={DIFF} />
        <FileRow name="notes.md" dir="docs" stats={[['+5', 'add']]} />
        <FileRow name="ctxNumbers.spec.ts" dir="renderer/src/lib" stats={[['+14', 'add']]} />
      </div>
    </Shell>
  );
}

const TERM: ReactNode[] = [
  '~/perimeter $ npm run build\n',
  <span className="d" key="1">&gt; electron-vite build</span>, '\n',
  'renderer  ', <span className="g" key="2">built in 2.41 s</span>, '  214 modules\n',
  'preload   ', <span className="g" key="3">built in 0.18 s</span>, '\n',
  'main      ', <span className="g" key="4">built in 1.03 s</span>, '\n',
  <span className="d" key="5">$</span>, ' vite v7.1.2 ', <span className="g" key="6">ready in 412 ms</span>, '  ', <span className="p" key="7">➜</span>, ' localhost:5173/',
];

function CardTerm({ onClose }: { onClose: () => void }) {
  return (
    <Shell icon="term" title="Терминал" meta="npm run build" onClose={onClose}>
      <pre className="term-b">{TERM}</pre>
    </Shell>
  );
}

function CardApp({ onClose }: { onClose: () => void }) {
  return (
    <Shell icon="app" title="Приложение" meta="3 запущено" onClose={onClose}>
      <div className="c-b">
        <div className="arow"><Icon n="app" /><b>vite</b><code>:5173</code><span className="st"><i className="dot ok"></i>работает</span></div>
        <div className="arow"><Icon n="api" /><b>api</b><code>:3000</code><span className="st w"><i className="dot warn"></i>поднимается</span></div>
        <div className="arow"><Icon n="db" /><b>postgres</b><code>:5432</code><span className="st">база</span></div>
        <div className="cf">
          <button type="button" className="btn sm primary">Открыть</button>
          <button type="button" className="btn sm">Журнал</button>
          <span className="sp"></span>
          <button type="button" className="lnk2"><Icon n="link" s />поделиться</button>
        </div>
      </div>
    </Shell>
  );
}

function CardCtx({ onClose }: { onClose: () => void }) {
  return (
    <Shell icon="spark" title="Контекст" onClose={onClose}>
      <div className="c-b bars">
        <div className="b">Сессия<span className="num">38%</span><span className="bar"><i style={{ width: '38%' }}></i></span></div>
        <div className="b">Неделя<span className="num">81%</span><span className="bar w"><i style={{ width: '81%' }}></i></span></div>
      </div>
    </Shell>
  );
}

const BY_KIND: Record<CardKind, (p: { onClose: () => void }) => ReactNode> = { diff: CardDiff, term: CardTerm, app: CardApp, ctx: CardCtx };

export interface CardsColumnProps {
  cards: Card[];
  onRemove: (id: string) => void;
}

export function CardsColumn({ cards, onRemove }: CardsColumnProps) {
  return (
    <aside className="colc" aria-label="Карточки">
      {cards.map((c) => { const View = BY_KIND[c.kind]; return <View key={c.id} onClose={() => onRemove(c.id)} />; })}
      <button type="button" className="cadd"><Icon n="plus" s />Карточка</button>
    </aside>
  );
}
