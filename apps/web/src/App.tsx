// Пульт: сайдбар и текущая страница (сессия, новая сессия, задачи, поиск, база знаний, настройки).
// Соединение — два пути: `?live=<адрес хаба>` (туннель, стенд — доверие от транспорта) и публичный адрес (страницу
// отдаёт обратный прокси — вход только по ключу устройства, без ключа экран входа; /pair — спаривание по QR).
import { Component, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { HubClient, type ClientFrame } from './lib/client';
import { LiveSource } from './data/live';
import { AccessGate } from './views/AccessGate';
import { PairPage } from './views/PairPage';
import { CLIENT_INFO } from './app/clientInfo';
import { publicHubUrl } from './lib/access';
import { hubKeyOf, indexedDbKeyStore, loadDeviceKey, platformLabel, signerOf } from './lib/device';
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
import { Icon } from './components/Icon';
import { cx } from './lib/cx';
import { THEMES, palettesFor } from './lib/theme';

/** Узкий экран (телефон · PWA, панель приложения) — раскладка телефона вместо окна. */
export const PHONE_MAX = 760;
/** Уже этого окну с сайдбаром тесно: сайдбар стартует свёрнутым (кнопкой его можно вернуть). */
export const NARROW_MAX = 1000;

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const apply = (): void => setOn(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [query]);
  return on;
}

function Shell() {
  const c = useConsole();
  const isPhone = useMedia(`(max-width: ${PHONE_MAX - 1}px)`);
  const narrow = useMedia(`(max-width: ${NARROW_MAX - 1}px)`);
  // сайдбар скрыт кнопкой в его углу (Ctrl/Cmd+B — то же): вместо него узкая полоса с кнопкой «показать».
  // Пока человек не решал сам — в узком окне он свёрнут, в широком открыт; выбор действует до смены размера
  const [sideChoice, setSideChoice] = useState<boolean | null>(null);
  const sideHidden = sideChoice ?? narrow;
  const toggleSide = (): void => setSideChoice((v) => !(v ?? narrow));
  useEffect(() => setSideChoice(null), [narrow]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setSideChoice((v) => !(v ?? narrow)); return; }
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
  }, [c.prefs, c.setPrefs, narrow]);
  // ?chrome=1 — рамка телефона с «островком» и строкой состояния (только для сверки с кадрами М1–М3)
  if (isPhone) return <div className="win phone-mode"><Phone chrome={new URLSearchParams(location.search).get('chrome') === '1'} /></div>;
  return (
    <div className={cx('win', sideHidden && 'noside')}>
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
        <defs>
          <linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" className="rg1" /><stop offset="1" className="rg2" /></linearGradient>
        </defs>
      </svg>
      {sideHidden
        ? <button type="button" className="railbtn" aria-label="Показать сайдбар" title="Показать сайдбар (Ctrl+B)" onClick={toggleSide}><Icon n="panel" /></button>
        : <Sidebar onHide={toggleSide} />}
      {/* живой режим: окно сессии — только когда лента пришла из хаба; пока списка нет (webview раньше хаба, обрыв) по адресу
          сессии показываем «новую сессию», адрес не трогаем — сессия откроется, когда хаб её отдаст */}
      {c.view.kind === 'session' && (c.current || !c.live) && <SessionView />}
      {c.view.kind === 'session' && c.live && !c.current && <NewSession />}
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

/** Живой источник и что с ним можно сделать с экрана входа: повторить (ключ могли спарить в другой вкладке) и забыть ключ. */
export interface LiveEntry { url: string; source: LiveSource; retry: () => void; forget: () => Promise<void> }

let liveSingleton: LiveEntry | null = null;

/**
 * Стенд и туннель: `?live=<адрес хаба>` (ws:// или ws://…/путь) — живые данные вместо подставных, доверие от
 * транспорта. Один источник на вкладку: транспорт переподключается сам, источник догоняет по курсору; список
 * сессий и проектов источник перечитывает сам, когда соединение готово (LiveSource слушает состояние клиента —
 * явного `start()` здесь нет: до хаба он падал бы один раз и больше не повторялся, Э2-3).
 */
function standSource(): LiveEntry | null {
  const url = new URLSearchParams(location.search).get('live');
  if (!url) return null;
  if (liveSingleton?.url === url) return liveSingleton;
  let ingest: (f: ClientFrame) => void = () => undefined;
  const client = new HubClient({ url, client: { ...CLIENT_INFO, platform: platformLabel(navigator.userAgent) }, onEvent: (f) => ingest(f) });
  const source = new LiveSource(client);
  ingest = (f) => source.ingest(f);
  client.open();
  const entry: LiveEntry = { url, source, retry: () => client.open(), forget: async () => undefined };
  liveSingleton = entry;
  // стендам (scripts/*-shot.mts) — источник под рукой: состояние источника против DOM
  (window as unknown as { __live?: LiveSource }).__live = source;
  return entry;
}

/**
 * Публичный адрес (страницу отдаёт обратный прокси): живой режим по умолчанию, сокет того же хоста (/ws), вход —
 * только по ключу устройства из IndexedDB. Ключа нет — клиент блокируется, и пульт показывает экран входа.
 */
function keyedSource(): LiveEntry | null {
  if (location.protocol !== 'https:') return null;
  const url = publicHubUrl();
  if (liveSingleton?.url === url) return liveSingleton;
  const hub = hubKeyOf(url);
  const store = indexedDbKeyStore();
  let ingest: (f: ClientFrame) => void = () => undefined;
  const client = new HubClient({
    url, client: { ...CLIENT_INFO, platform: platformLabel(navigator.userAgent) },
    auth: async () => { const key = await loadDeviceKey(store, hub); return key ? signerOf(key) : null; },
    onEvent: (f) => ingest(f),
  });
  const source = new LiveSource(client, { keyed: true });
  ingest = (f) => source.ingest(f);
  const entry: LiveEntry = {
    url, source,
    retry: () => client.open(),
    forget: async () => { client.close(); await store.delete(hub).catch(() => undefined); },
  };
  entry.retry();
  liveSingleton = entry;
  return entry;
}

/** Пульт, соединённый по ключу: пока входа нет — экран входа; появился — окно пульта. */
function KeyedRoot({ entry }: { entry: LiveEntry }) {
  const sub = useCallback((fn: () => void) => entry.source.subscribe(fn), [entry]);
  const access = useSyncExternalStore(sub, () => entry.source.access);
  if (access === 'no-key' || access === 'unauthorized' || access === 'revoked') {
    return <AccessGate access={access} onRetry={entry.retry} onForget={() => void entry.forget().then(entry.retry)} />;
  }
  return <Guard><ConsoleProvider live={entry.source}><Shell /></ConsoleProvider></Guard>;
}

export default function App() {
  if (location.pathname.replace(/\/+$/, '') === '/pair') return <PairPage />;
  const [entry] = useState<LiveEntry | null>(() => keyedSource() ?? standSource());
  if (entry?.source.keyed) return <KeyedRoot entry={entry} />;
  const live = entry?.source;
  return <Guard><ConsoleProvider live={live ?? undefined}><Shell /></ConsoleProvider></Guard>;
}
