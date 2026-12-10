// Пульт: сайдбар и текущая страница (сессия, новая сессия, задачи, поиск, база знаний, настройки).
import { Component, useEffect, useState, type ReactNode } from 'react';
import { ConsoleProvider, useConsole } from './app/Console';
import { Sidebar } from './components/Sidebar';
import { NewSession } from './views/NewSession';
import { SessionView } from './views/SessionView';
import { TasksPage } from './views/TasksPage';
import { SearchPage } from './views/SearchPage';
import { KbPage } from './views/KbPage';
import { SettingsPage } from './views/SettingsPage';
import { Phone } from './views/phone/Phone';
import { Toast } from './components/Toast';
import { THEMES, palettesFor } from './lib/theme';

/** Узкий экран (телефон · PWA) — раскладка телефона вместо окна. */
function useIsPhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia('(max-width: 640px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const apply = (): void => setPhone(mq.matches);
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);
  return phone;
}

function Shell() {
  const c = useConsole();
  const isPhone = useIsPhone();
  // Alt+T — тема, Alt+P — следующая палитра: быстрая проверка, пока нет страницы настроек рядом
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k === 't' || k === 'е') c.setPrefs({ theme: THEMES[(THEMES.indexOf(c.prefs.theme) + 1) % THEMES.length] ?? 'dark' });
      else if (k === 'p' || k === 'з') {
        const list = palettesFor(c.prefs.theme);
        const next = list[(list.findIndex((p) => p.id === c.prefs.palette) + 1) % list.length] ?? list[0];
        if (next) c.setPrefs({ palette: next.id });
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [c.prefs, c.setPrefs]);
  // ?chrome=1 — рамка телефона с «островком» и строкой состояния (только для сверки с кадрами М1–М3)
  if (isPhone) return <div className="win phone-mode"><Phone chrome={new URLSearchParams(location.search).get('chrome') === '1'} /></div>;
  return (
    <div className="win">
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
        <defs>
          <linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" className="rg1" /><stop offset="1" className="rg2" /></linearGradient>
        </defs>
      </svg>
      <Sidebar />
      {c.view.kind === 'session' && <SessionView />}
      {c.view.kind === 'new' && <NewSession />}
      {c.view.kind === 'tasks' && <TasksPage />}
      {c.view.kind === 'search' && <SearchPage />}
      {c.view.kind === 'kb' && <KbPage />}
      {c.view.kind === 'settings' && <SettingsPage section={c.view.section} />}
      {/* тост — на каждой странице; в сессии и в новой сессии он внутри их блока, над композером */}
      {c.view.kind !== 'session' && c.view.kind !== 'new' && <div className="toasthost"><Toast /></div>}
    </div>
  );
}

/** Заглушка на случай, когда пульт сломался при отрисовке: без неё React снимает всё дерево — белый лист без слов. */
export function Crashed() {
  return (
    <div className="win">
      <div className="crash" role="alert">
        <h2>Пульт не отрисовался</h2>
        <p>Что-то в данных сессии сломало интерфейс. Сессии на сервере не пострадали — перезагрузи страницу.</p>
        <button type="button" className="btn primary" onClick={() => location.reload()}>Перезагрузить</button>
      </div>
    </div>
  );
}

class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render(): ReactNode {
    return this.state.failed ? <Crashed /> : this.props.children;
  }
}

export default function App() {
  return <Guard><ConsoleProvider><Shell /></ConsoleProvider></Guard>;
}
