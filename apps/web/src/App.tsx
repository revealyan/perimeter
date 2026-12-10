// Главное окно пульта: сайдбар, лента с композером, колонка карточек. Данные пока подставные (data/mock.ts).
import { useEffect, useState } from 'react';
import { CardsColumn } from './components/Cards';
import { Composer } from './components/Composer';
import { Feed } from './components/Feed';
import { SessionHeader } from './components/SessionHeader';
import { Sidebar } from './components/Sidebar';
import { ACTIVE_SESSION_ID, CARDS, FEED, LOOSE, PROJECTS, rich } from './data/mock';
import type { Card, EnvFilter, FeedItem, FeedPermission, Nav } from './data/types';
import { cx } from './lib/cx';
import { THEMES, palettesFor, usePrefs } from './lib/theme';

export default function App() {
  const [prefs, setPrefs] = usePrefs();
  const [filter, setFilter] = useState<EnvFilter>('all');
  const [nav, setNav] = useState<Nav | null>(null);
  const [activeId, setActiveId] = useState<string | null>(ACTIVE_SESSION_ID);
  const [cardsOn, setCardsOn] = useState(true);
  const [items, setItems] = useState<FeedItem[]>(FEED);
  const [cards, setCards] = useState<Card[]>(CARDS);

  // Alt+T — тема, Alt+P — следующая палитра: для стенда и быстрой проверки, пока нет страницы настроек.
  useEffect(() => {
    const cycleTheme = () => setPrefs((prev) => ({ theme: THEMES[(THEMES.indexOf(prev.theme) + 1) % THEMES.length] }));
    const cyclePalette = () => setPrefs((prev) => {
      const list = palettesFor(prev.theme);
      return { palette: (list[(list.findIndex((p) => p.id === prev.palette) + 1) % list.length] ?? list[0]).id };
    });
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k === 't' || k === 'е') cycleTheme();
      else if (k === 'p' || k === 'з') cyclePalette();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPrefs]);

  const all = [...LOOSE, ...PROJECTS.flatMap((p) => p.sessions)];
  const active = all.find((s) => s.id === activeId) ?? null;
  const project = PROJECTS.find((p) => p.sessions.some((s) => s.id === activeId))?.name ?? '';

  const send = (text: string) => setItems((prev) => [...prev, { kind: 'you', paragraphs: rich(text) }]);
  const resolve = (item: FeedPermission) => setItems((prev) => prev.filter((x) => x !== item));

  return (
    <div className="win">
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
        <defs>
          <linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" className="rg1" /><stop offset="1" className="rg2" /></linearGradient>
        </defs>
      </svg>
      <Sidebar projects={PROJECTS} loose={LOOSE} activeId={activeId} filter={filter} nav={nav}
        onNav={setNav} onFilter={setFilter} onPick={(s) => { setActiveId(s.id); setNav(null); }} />
      <div className={cx('main', !cardsOn && 'nocol')}>
        <div className="chat">
          <SessionHeader title={active?.name ?? 'Новая сессия'} project={project} running={active?.state === 'run'} cards={cardsOn} onToggleCards={() => setCardsOn((v) => !v)} />
          <Feed items={items} onResolve={resolve} />
          <Composer env={active?.env ?? 'vps'} contextPct={38} onSend={send} />
        </div>
        {cardsOn && <CardsColumn cards={cards} onRemove={(id) => setCards((prev) => prev.filter((c) => c.id !== id))} />}
      </div>
    </div>
  );
}
