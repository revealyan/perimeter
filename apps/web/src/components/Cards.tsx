// Колонка карточек: изменения, терминал, приложение, контекст, файлы, браузер, задачи, журнал. Карточку можно
// убрать, свернуть (клик по заголовку), переставить (перетащить за заголовок), добавить в палитре.
// Живой режим (Э3-1, Э3-2, Э3-3): «Файлы», «Изменения», «Приложение», «Терминал», «Браузер» — на данных хоста движков
// (LiveCards.tsx, LiveTermCard.tsx, LiveBrowserCard.tsx); «Задачи» (Э3-7b) — план сессии из ленты (LiveTasksCard.tsx);
// остальные пока на подставные — помечены маленькой подписью в шапке и в палитре. «Терминал» и «Браузер» в набор по
// умолчанию не входят — из палитры.
import { useRef, useState, type ReactNode } from 'react';
import { DIFF } from '../data/sessions';
import type { Card, CardKind } from '../data/types';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon, type IconName } from './Icon';
import { DiffBlock } from './Feed';
import { LiveAppCard, LiveDiffCard, LiveFilesCard } from './LiveCards';
import { LiveTermCard } from './LiveTermCard';
import { LiveBrowserCard } from './LiveBrowserCard';
import { LiveTasksCard, useSessionPlan } from './LiveTasksCard';
import { progressText } from '../lib/sessionTasks';

/** Карточки на живых данных (Э3-1, Э3-2, Э3-3; «Задачи» — Э3-7b); остальные в живом режиме — подставные. */
export const LIVE_CARD_KINDS: readonly CardKind[] = ['file', 'diff', 'app', 'term', 'globe', 'tasks'];
export const isLiveCard = (k: CardKind): boolean => (LIVE_CARD_KINDS as readonly string[]).includes(k);

const META: Record<CardKind, { icon: IconName; title: string; meta?: string }> = {
  file: { icon: 'file', title: 'Файлы', meta: '3 изменены' },
  diff: { icon: 'diff', title: 'Изменения', meta: 'за ход · 3 файла' },
  term: { icon: 'term', title: 'Терминал', meta: 'npm run build' },
  globe: { icon: 'globe', title: 'Браузер', meta: 'localhost:5173' },
  app: { icon: 'app', title: 'Приложение', meta: '3 запущено' },
  tasks: { icon: 'tasks', title: 'Задачи', meta: 'план сессии' },
  spark: { icon: 'spark', title: 'Контекст' },
  info: { icon: 'info', title: 'Журнал', meta: 'лог приложения' },
};

/** Палитра «Добавить карточку» (подписи — макета): третья колонка — заметка или галочка. */
const PALETTE: Array<[CardKind, string, string | null]> = [
  ['file', 'Файлы', 'дерево и предпросмотр'], ['diff', 'Изменения', null], ['term', 'Терминал', null], ['globe', 'Браузер', 'картинка серверного'],
  ['app', 'Приложение', null], ['tasks', 'Задачи', 'план сессии'], ['spark', 'Контекст', null], ['info', 'Журнал', 'лог приложения'],
];
/** Живой режим: что показывает живая карточка (у подставных — «подставные данные»). */
const LIVE_NOTES: Partial<Record<CardKind, string>> = { file: 'папка сессии', diff: 'git папки', app: 'порты машины', term: 'оболочка на сервере', globe: 'браузер на сервере', tasks: 'план сессии' };

/** Подпись пункта палитры: подставный режим — заметка макета; живой — у живых карточек что показывает, у подставных «подставные данные». */
export function paletteNote(kind: CardKind, note: string | null, live: boolean): string | null {
  if (!live) return note;
  return isLiveCard(kind) ? LIVE_NOTES[kind] ?? null : 'подставные данные';
}

/** Подпись в шапке карточки: подставный режим — макетная («3 изменены»); живой — у живых карточек нет (ветку, путь и счётчик пишет тело), у подставных — «подставные данные». */
export function cardMeta(kind: CardKind, live: boolean): string | undefined {
  if (!live) return META[kind].meta;
  return isLiveCard(kind) ? undefined : 'подставные данные';
}

function FileRow({ name, dir, stats }: { name: string; dir: string; stats: Array<[string, 'add' | 'del']> }) {
  return (
    <div className="fr">
      <Icon n="file" /><span className="dim">Изменён</span><span className="lnk">{name}</span><span className="dir">{dir}</span>
      <span className="r">{stats.map(([t, c]) => <b key={t} className={c}>{t}</b>)}</span>
    </div>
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

const FILES = [
  { name: 'RightRail.tsx', dir: 'renderer/src/components', stats: [['+6', 'add'], ['−2', 'del']] as Array<[string, 'add' | 'del']> },
  { name: 'notes.md', dir: 'docs', stats: [['+5', 'add']] as Array<[string, 'add' | 'del']> },
  { name: 'ctxNumbers.spec.ts', dir: 'renderer/src/lib', stats: [['+14', 'add']] as Array<[string, 'add' | 'del']> },
];
const PREVIEW = `export function ctxRing(pct: number) {
  // SDK отдаёт percentage, а не usedPercentage
  const share = Math.max(0, Math.min(1, pct / 100));
  return <Ring offset={LEN * (1 - share)} />;
}`;

const LOG = `12:41:03  supervisor  стартовал, версия 0.4.0
12:41:04  wss         клиент подключился (уровень 2)
12:41:05  harness     claude: процесс поднят, pid 48211
12:42:10  session     редизайн клиента: шаг «Правка», +6 −2
12:43:02  perm        карточка разрешения показана (Bash)
12:43:15  perm        разрешено, команда выполнена за 6 с`;

/** Тело подставной карточки (живые виды в живом режиме — LiveCards, сюда попадают только в подставном режиме). */
function Body({ kind }: { kind: CardKind }) {
  switch (kind) {
    case 'diff':
      return (
        <div className="c-b">
          <FileRow name="RightRail.tsx" dir="renderer/src/components" stats={[['+6', 'add'], ['−2', 'del']]} />
          <DiffBlock lines={DIFF} />
          <FileRow name="notes.md" dir="docs" stats={[['+5', 'add']]} />
          <FileRow name="ctxNumbers.spec.ts" dir="renderer/src/lib" stats={[['+14', 'add']]} />
        </div>
      );
    case 'term': return <div className="c-b plain"><pre className="term-b">{TERM}</pre></div>;
    case 'app':
      return (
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
      );
    case 'spark':
      return (
        <div className="c-b bars">
          <div className="b">Сессия<span className="num">38%</span><span className="bar"><i style={{ width: '38%' }}></i></span></div>
          <div className="b">Неделя<span className="num">81%</span><span className="bar w"><i style={{ width: '81%' }}></i></span></div>
        </div>
      );
    case 'file':
      return (
        <div className="c-b">
          {FILES.map((f) => <FileRow key={f.name} {...f} />)}
          <pre className="code-b">{PREVIEW}</pre>
        </div>
      );
    case 'globe':
      return (
        <div className="c-b">
          <div className="urlbar"><Icon n="lock" />localhost:5173<span className="sp"></span><Icon n="refresh" s /></div>
          <img className="shot" src="/mock/preview.webp" alt="Страница приложения на стенде" />
        </div>
      );
    case 'tasks':
      return (
        <div className="c-b">
          <div className="step"><span>Сделано</span><span className="o">Найти причину в RightRail</span><span className="res"><b className="add">✓</b></span></div>
          <div className="step"><span>В работе</span><span className="o">Правка и тесты</span><span className="res">шаг 2 из 4</span></div>
          <div className="step"><span>Дальше</span><span className="o">Пересборка клиента</span><span className="res">ждёт</span></div>
        </div>
      );
    case 'info': return <div className="c-b plain"><pre className="term-b log">{LOG}</pre></div>;
  }
}

/** Тело живой карточки (Э3-1, Э3-2, Э3-3): данные — команды панелей хоста; сессия не открыта (нет active) — карточке нечего показать. */
function LiveBody({ kind }: { kind: CardKind }) {
  switch (kind) {
    case 'file': return <LiveFilesCard />;
    case 'diff': return <LiveDiffCard />;
    case 'app': return <LiveAppCard />;
    case 'term': return <LiveTermCard />;
    case 'globe': return <LiveBrowserCard />;
    case 'tasks': return <LiveTasksCard />;
    default: return null;
  }
}

export function CardsColumn() {
  const c = useConsole();
  const cards = c.current?.cards ?? [];
  const dragFrom = useRef<number | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const has = (k: CardKind): boolean => cards.some((x) => x.kind === k);
  const live = c.live && c.source !== null;
  // «Задачи» (Э3-7b): прогресс плана — в шапке карточки, пока сама она за пределами колонки или свёрнута
  const plan = useSessionPlan(live && has('tasks') ? c.active?.id : null);
  const progress = plan && plan.total > 0 ? progressText(plan) : undefined;
  return (
    <aside className={cx('colc', c.columnEdit && 'ccol-edit', live && 'live')} aria-label="Карточки" data-live={live ? 'cards' : undefined}>
      {cards.map((card, i) => {
        const m = META[card.kind];
        // живой режим: статической подписи макета («3 изменены») нет — живая карточка сама пишет ветку, путь, счётчик; подставная помечена;
        // «Задачи» — прогресс плана («2 из 4») в шапке
        const mock = live && !isLiveCard(card.kind);
        const meta = cardMeta(card.kind, live) ?? (card.kind === 'tasks' ? progress : undefined);
        return (
          <section key={card.id} className={cx('card', card.collapsed && 'collapsed', dragging === i && 'drag')} aria-label={m.title}
            draggable onDragStart={(e) => { dragFrom.current = i; setDragging(i); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => { dragFrom.current = null; setDragging(null); }}
            onDragOver={(e) => { if (dragFrom.current !== null && dragFrom.current !== i) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); const from = dragFrom.current; dragFrom.current = null; setDragging(null); if (from !== null && from !== i) c.moveCard(from, from < i ? i : i - 1); }}>
            <div className="c-h" role="button" tabIndex={0} aria-expanded={!card.collapsed} title="Свернуть или развернуть"
              onClick={(e) => { if ((e.target as HTMLElement).closest('.xb')) return; c.toggleCollapse(card.id); }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); c.toggleCollapse(card.id); } }}>
              <Icon n={m.icon} /><b>{m.title}</b>{meta && <span className={cx('n', mock && 'mock')}>{meta}</span>}
              <span className="sp"></span>
              <button type="button" className="xb" aria-label={`Убрать карточку «${m.title}»`} title="Убрать" onClick={() => c.removeCard(card.id)}><Icon n="x" /></button>
            </div>
            {!card.collapsed && (live && isLiveCard(card.kind) ? <LiveBody kind={card.kind} /> : <Body kind={card.kind} />)}
          </section>
        );
      })}
      <button type="button" className={cx('cadd', c.columnEdit && 'on')} aria-pressed={c.columnEdit} onClick={() => c.setColumnEdit(!c.columnEdit)}>
        <Icon n="plus" s />Карточка
      </button>
      {c.columnEdit && (
        <div className="pop pal" role="menu" aria-label="Добавить карточку">
          <div className="ph">Добавить карточку</div>
          {PALETTE.map(([k, title, note]) => {
            const n = paletteNote(k, note, live);
            return (
              <button key={k} type="button" className={cx('pi', has(k) && 'has')} role="menuitemcheckbox" aria-checked={has(k)} data-live={live && !isLiveCard(k) ? 'palette-mock' : undefined} onClick={() => (has(k) ? c.removeCard(cards.find((x) => x.kind === k)!.id) : c.addCard(k))}>
                <Icon n={META[k].icon} /><b>{title}</b>{n ? <span>{n}</span> : <span><Icon n="check" s /></span>}
              </button>
            );
          })}
        </div>
      )}
    </aside>
  );
}
