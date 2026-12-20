// Карточки на живых данных (Э3-1: «Файлы», «Изменения», «Приложение»; Э3-2: «Терминал»; Э3-3: «Браузер»; Э3-4: проброс портов) — рендер в строку
// (без браузера: запросы идут из эффектов, здесь — виды на данных: списки, пустые состояния, «недоступно по правам»,
// «нет связи», «загружаю», палитра с пометкой подставных, стартовый набор карточек живой сессии, открытие файла из
// «Изменений»). Клики, настоящий xterm, настоящий Chromium и настоящий хост — на стенде apps/web/scripts/panels-shot.mts,
// terminal-shot.mts, browser-shot.mts.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { closeFileIn, ConsoleProvider, LIVE_CARDS, openFileIn, openFolderIn, type State } from '../app/Console';
import { LiveSource } from '../data/live';
import { PORTS_SHOW } from './LiveCards';
import { FS_READ_MAX_BYTES } from '../lib/panels';
import type { CardKind } from '../data/types';
import { AppListView, DiffListView, FileView, FilesListView, LiveAppCard, LiveDiffCard, LiveFilesCard, NoRight, portMode } from './LiveCards';
import { LiveTermCard } from './LiveTermCard';
import { BrowserView, LiveBrowserCard } from './LiveBrowserCard';
import { cardMeta, CardsColumn, isLiveCard, paletteNote } from './Cards';
import { bridgeInfo } from '../lib/bridge';
import { toConsoleItems } from '../data/live';
import { sessionPlan } from '../lib/sessionTasks';
import { LiveTasksCard, olderDecision, PLAN_OLDER_PAGES, planState, TasksPhoneView, tasksSubtitle, tasksViewModel, TasksView } from './LiveTasksCard';

/** renderToString ставит \x3c!-- --\x3e между соседними текстовыми узлами — для сверок текста убираем. */
const txt = (html: string): string => html.replace(/<!-- -->/g, '');
/** Только текст (без тегов) — для строк, где между словами стоят элементы (значок, кнопка). */
const plain = (html: string): string => txt(html).replace(/<[^>]+>/g, '');
const mem = new Map<string, string>();
let search = '';
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
  vi.stubGlobal('location', { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', protocol: 'http:', pathname: '/', get search() { return search; } });
});

const sid = '11111111-1111-4111-8111-111111111111';
const session = { id: sid, name: 'Разбор', state: 'idle' as const, needs: null };

type HubItem = import('@perimeter/protocol').FeedItem;
/** Живой источник с сессией; права — устройства (по ключу) или все (локально); access — как задано состоянием. snapshot/next — что хаб отдаст на cmd:snapshot.get сессии (лента и курсор истории). */
async function source(o: { rights?: string[]; access?: 'local' | 'ready' | 'offline' | 'connecting'; snapshot?: HubItem[]; next?: string | null } = {}) {
  const keyed = o.rights !== undefined;
  const ready = o.access !== 'offline' && o.access !== 'connecting';
  const generation = o.access === 'connecting' ? 0 : 1;
  const sent: string[] = [];
  const client = {
    cmd: async (f: Record<string, unknown>) => {
      sent.push(String(f['type']));
      return { ok: true, data: f['type'] === 'cmd:session.list' ? { sessions: [session] } : f['type'] === 'cmd:snapshot.get' ? { items: o.snapshot ?? [], next: o.next ?? null } : f['type'] === 'cmd:feed.page' ? { items: [], next: null } : {} };
    },
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    state: { ready, generation, blocked: null, rights: new Set(o.rights ?? ['read', 'write', 'perm', 'admin']) },
    rights: new Set(o.rights ?? ['read', 'write', 'perm', 'admin']),
    features: ['subscribe', 'panels'],
  };
  const s = new LiveSource(client as never, { keyed });
  await s.start();
  (s as unknown as { sent: string[] }).sent = sent;
  return s;
}
/** Элемент tool хаба (превью ввода и результата — как на проводе). */
let n = 0;
const tool = (name: string, input: unknown, result?: unknown): HubItem => ({ id: `t${++n}`, v: 1, seq: n, ts: n * 1000, kind: 'tool', data: { callId: `c${n}`, tool: name, status: result === undefined ? 'running' : 'done', input, ...(result !== undefined ? { result } : {}) } }) as unknown as HubItem;
/** План стенда: TaskCreate ×4, две сделаны, одна в работе, одна дальше. */
const PLAN_ITEMS: HubItem[] = [
  tool('TaskCreate', { subject: 'Найти причину', description: 'в RightRail', activeForm: 'Ищу причину' }, { task: { id: '1', subject: 'Найти причину' } }),
  tool('TaskCreate', { subject: 'Правка и тесты', activeForm: 'Правлю и гоню тесты' }, { task: { id: '2', subject: 'Правка и тесты' } }),
  tool('TaskCreate', { subject: 'Пересборка клиента', activeForm: 'Пересобираю клиент' }, { task: { id: '3', subject: 'Пересборка клиента' } }),
  tool('TaskCreate', { subject: 'Снимок стенда', activeForm: 'Делаю снимок' }, { task: { id: '4', subject: 'Снимок стенда' } }),
  tool('TaskUpdate', { taskId: '1', status: 'completed' }, { success: true, taskId: '1' }),
  tool('TaskUpdate', { taskId: '2', status: 'completed' }, { success: true, taskId: '2' }),
  tool('TaskUpdate', { taskId: '3', status: 'in_progress' }, { success: true, taskId: '3' }),
];
const render = async (node: React.ReactNode, q = `?view=session&id=${sid}`): Promise<string> => { search = q; return renderToString(node); };

const list = (path: string, entries: Array<{ name: string; kind: 'file' | 'dir' | 'link'; size?: number }>, o: { truncated?: boolean; total?: number } = {}) => ({
  root: '/srv/projects/demo', path, entries: entries.map((e) => ({ name: e.name, kind: e.kind, size: e.size ?? 0, mtimeMs: 1 })), truncated: o.truncated ?? false, total: o.total ?? entries.length,
});

describe('виды карточек', () => {
  it('«Файлы»: крошки от имени cwd, «..» выше корня не показывается, папки/файлы/ссылки с подписью и размером, счётчик; пустая и обрезанная папка', async () => {
    const root = await render(<FilesListView list={list('', [{ name: 'src', kind: 'dir' }, { name: 'README.md', kind: 'file', size: 24 }, { name: 'alias', kind: 'link' }])} onPath={() => undefined} onOpen={() => undefined} onRefresh={() => undefined} />);
    expect(root).toContain('data-live="files" data-path=""');
    expect(root).toContain('aria-label="Корень папки сессии"');
    expect(txt(root)).toContain('>demo<');
    expect(root).not.toContain('data-live="files-up"');
    expect(root).toContain('aria-label="папка src"');
    expect(root).toContain('aria-label="файл README.md"');
    expect(root).toContain('aria-label="ссылка alias"');
    expect(txt(root)).toContain('README.md');
    expect(txt(root)).toContain('24 байт');
    expect(txt(root)).toContain('3 записи');
    const sub = await render(<FilesListView list={list('src/inner', [{ name: 'x.ts', kind: 'file', size: 5000 }], { truncated: true, total: 40 })} onPath={() => undefined} onOpen={() => undefined} onRefresh={() => undefined} />);
    expect(sub).toContain('data-live="files-up"');
    expect(sub).toContain('aria-label="На уровень выше"');
    expect(sub).toContain('data-path="src/inner"');
    expect(txt(sub)).toContain('src/inner');
    expect(sub).toContain('aria-label="файл x.ts"');
    expect(txt(sub)).toContain('5 КБ');
    expect(txt(sub)).toContain('Показано 1 из 40');
    const empty = await render(<FilesListView list={list('', [])} onPath={() => undefined} onOpen={() => undefined} onRefresh={() => undefined} />);
    expect(txt(empty)).toContain('Папка пуста.');
    expect(empty).toContain('role="status"');
  });

  it('просмотр файла: имя, размер, кодировка, текст; обрезанный — подсказка о лимите; бинарный и картинка — без текста', async () => {
    const text = await render(<FileView file={{ path: 'src/a.ts', size: 21, mtimeMs: 1, truncated: false, binary: false, content: 'export const a = 10;\n', encoding: 'utf-8' }} onBack={() => undefined} onClose={() => undefined} />);
    expect(text).toContain('data-live="file" data-file="src/a.ts"');
    expect(txt(text)).toContain('a.ts');
    expect(txt(text)).toContain('21 байт · UTF-8');
    expect(text).toContain('<pre class="code-b file-b" data-live="file-text">export const a = 10;\n</pre>');
    expect(text).toContain('aria-label="Закрыть просмотр"');
    const cut = await render(<FileView file={{ path: 'big.log', size: 9e6, mtimeMs: 1, truncated: true, binary: false, content: 'x'.repeat(10), encoding: 'windows-1251' }} onBack={() => undefined} onClose={() => undefined} />);
    expect(txt(cut)).toContain('обрезан');
    expect(txt(cut)).toContain('Windows-1251');
    expect(txt(cut)).toContain(`Показаны первые 256 КБ`);
    const bin = await render(<FileView file={{ path: 'logo.png', size: 7, mtimeMs: 1, truncated: false, binary: true, content: '' }} onBack={() => undefined} onClose={() => undefined} />);
    expect(bin).not.toContain('file-text');
    expect(txt(bin)).toContain('Картинка: превью не показывается');
    const bin2 = await render(<FileView file={{ path: 'a.bin', size: 7, mtimeMs: 1, truncated: false, binary: true, content: '' }} onBack={() => undefined} onClose={() => undefined} />);
    expect(txt(bin2)).toContain('Бинарный файл');
  });

  it('«Изменения»: ветка и число файлов, строки со статусом словами, папка и исходник переименования; не в git, чисто, обрезан', async () => {
    const html = await render(<DiffListView git={{ root: '/r', branch: 'main', ahead: 2, files: [{ path: 'src/a.ts', status: 'M', xy: ' M' }, { path: 'src/new.txt', status: '??', xy: '??' }, { path: 'src/b.ts', status: 'R', xy: 'R ', from: 'old.ts' }, { path: 'top.md', status: ' D', xy: ' D' }] }} onOpen={() => undefined} onRefresh={() => undefined} />);
    expect(html).toContain('data-live="diff" data-branch="main"');
    expect(txt(html)).toContain('main ↑2');
    expect(txt(html)).toContain('· 4 файла');
    expect(txt(html)).toContain('изменён');
    expect(txt(html)).toContain('новый');
    expect(txt(html)).toContain('переименован');
    expect(txt(html)).toContain('удалён');
    expect(txt(html)).toContain('← old.ts');
    expect(html).toContain('data-status="??"');
    expect(html).toContain('class="st del"');
    expect(html).toContain('role="list" aria-label="Изменённые файлы"');
    const noGit = await render(<DiffListView git={{ root: '/r', branch: null, files: [] }} onOpen={() => undefined} onRefresh={() => undefined} />);
    expect(txt(noGit)).toContain('не в git');
    expect(txt(noGit)).toContain('Папка сессии не в git');
    const clean = await render(<DiffListView git={{ root: '/r', branch: 'dev', files: [] }} onOpen={() => undefined} onRefresh={() => undefined} />);
    expect(txt(clean)).toContain('Нет незакоммиченных изменений.');
    const cut = await render(<DiffListView git={{ root: '/r', branch: 'dev', files: [{ path: 'a', status: 'M', xy: ' M' }], truncated: true }} onOpen={() => undefined} onRefresh={() => undefined} />);
    expect(txt(cut)).toContain('Показано 1 — список обрезан.');
  });

  it('«Приложение»: процесс, порт, адрес; локальному хабу — ссылка новой вкладкой, иначе — подсказка; пусто; много портов', async () => {
    const ports = [{ port: 5173, host: '::1', process: 'vite', pid: 7 }, { port: 3000, host: '127.0.0.1', process: 'api-server' }, { port: 5432, host: '0.0.0.0', process: 'postgres' }, { port: 22, host: '0.0.0.0' }];
    const noop = (): void => undefined;
    const local = await render(<AppListView ports={ports} mode="local" onOpen={noop} onUnforward={noop} onRefresh={noop} />);
    expect(local).toContain('data-live="app" data-ports="4" data-mode="local"');
    expect(txt(local)).toContain('4 порта');
    expect(local).toContain('data-port="5173" data-process="vite"');
    expect(txt(local)).toContain('vite');
    expect(txt(local)).toContain('postgres');
    expect(txt(local)).toContain('<b>процесс</b><code>:22</code>');
    expect(local).toContain('href="http://127.0.0.1:3000" target="_blank"');
    expect(txt(local)).toContain('127.0.0.1:3000');
    expect(txt(local)).toContain('Хаб на этом компьютере');
    expect(local).not.toContain('data-live="port-forward"');
    expect(local).toContain('ic-db');
    expect(local).toContain('ic-api');
    const remote = await render(<AppListView ports={ports} mode="none" onOpen={noop} onUnforward={noop} onRefresh={noop} />);
    expect(remote).not.toContain('<a ');
    expect(txt(remote)).toContain('127.0.0.1:5173');
    expect(txt(remote)).toContain('Открыть здесь — из приложения на компьютере владельца: оно пробросит порт.');
    expect(remote).not.toContain('Э3-4');
    const empty = await render(<AppListView ports={[]} mode="local" onOpen={noop} onUnforward={noop} onRefresh={noop} />);
    expect(txt(empty)).toContain('Нет слушающих портов.');
    expect(txt(empty)).toContain('0 портов');
    const many = Array.from({ length: PORTS_SHOW + 3 }, (_, i) => ({ port: 1000 + i, host: '127.0.0.1' }));
    const capped = await render(<AppListView ports={many} mode="none" onOpen={noop} onUnforward={noop} onRefresh={noop} />);
    expect(capped.split('data-port=').length - 1).toBe(PORTS_SHOW);
    expect(txt(capped)).toContain('и ещё 3');
  });

  it('«Приложение» в приложении (Э3-4): bridge=1 — «Открыть здесь» на каждом порту, проброшенные — адрес сюда и «убрать», строка «Здесь: …»; пробрасываю…; ошибка словами; режим — из адреса и признака приложения', async () => {
    const ports = [{ port: 3000, host: '127.0.0.1', process: 'api-server' }, { port: 5173, host: '::1', process: 'vite' }, { port: 8080, host: '0.0.0.0' }];
    const forwards = [{ connId: 'c-v2', remotePort: 3000, localPort: 3000, url: 'http://127.0.0.1:3000' }, { connId: 'c-v2', remotePort: 4000, localPort: 40001, url: 'http://127.0.0.1:40001' }];
    const noop = (): void => undefined;
    const app = await render(<AppListView ports={ports} mode="app" forwards={forwards} onOpen={noop} onUnforward={noop} onRefresh={noop} />, '?view=session&id=x&bridge=1&conn=c-v2');
    expect(app).toContain('data-mode="app"');
    expect(txt(app)).toContain('· 3 порта · 2 здесь');
    expect(app).toContain('data-live="forwards"');
    expect(txt(app)).toContain('Здесь:');
    expect(plain(app)).toContain('Здесь::3000→127.0.0.1:3000:4000→127.0.0.1:40001');
    expect(app).toContain('href="http://127.0.0.1:40001" target="_blank"');
    expect(app.split('data-live="port-unforward"').length - 1).toBe(3);
    expect(app.split('aria-label="Убрать проброс :3000"').length - 1).toBe(2); // шапка и строка порта
    expect(app.split('aria-label="Убрать проброс :4000"').length - 1).toBe(1); // только шапка (порт не слушает)
    expect(app).toContain('data-live="port-open" data-local="3000"');
    expect(txt(app)).toContain('127.0.0.1:3000');
    expect(app.split('data-live="port-forward"').length - 1).toBe(2);
    expect(app).toContain('>Открыть здесь</button>');
    expect(txt(app)).toContain('«Открыть здесь» пробрасывает порт на этот компьютер через приложение');
    expect(app).not.toContain('role="alert"');
    const busy = await render(<AppListView ports={ports} mode="app" forwards={[]} busy={5173} onOpen={noop} onUnforward={noop} onRefresh={noop} />);
    expect(busy).toContain('data-live="port-forwarding"');
    expect(txt(busy)).toContain('пробрасываю…');
    expect(plain(busy)).toContain(':5173пробрасываю…');
    expect(busy.split('data-live="port-forward"').length - 1).toBe(2);
    expect(busy.split('data-live="port-open"').length - 1).toBe(0);
    expect(busy).not.toContain('data-live="forwards"');
    const err = await render(<AppListView ports={ports} mode="app" forwards={[]} error="Порт 22: ssh-туннель не поднят — дождитесь подключения к VPS" onOpen={noop} onUnforward={noop} onRefresh={noop} />);
    expect(err).toContain('data-live="app-error"');
    expect(err).toContain('role="alert"');
    expect(txt(err)).toContain('Порт 22: ssh-туннель не поднят — дождитесь подключения к VPS');
    // режим адресов: окно обещало мост (bridge=1) → app; «этот компьютер» (bridge=local) и локальный хаб не из приложения → local; иначе — список
    expect(portMode({ desktop: true, hostname: '127.0.0.1', bridge: { kind: 'app', conn: 'c-v2' } })).toBe('app');
    expect(portMode({ desktop: true, hostname: '127.0.0.1', bridge: { kind: 'local' } })).toBe('local');
    expect(portMode({ desktop: true, hostname: '127.0.0.1', bridge: null })).toBe('none');
    expect(portMode({ desktop: false, hostname: '127.0.0.1', bridge: null })).toBe('local');
    expect(portMode({ desktop: false, hostname: 'perimeter.example', bridge: null })).toBe('none');
    expect(portMode({ desktop: false, hostname: 'perimeter.example', bridge: { kind: 'app', conn: 'c' } })).toBe('app');
    // LiveAppCard в приложении: адрес с bridge=1 → режим app (тело карточки — в эффекте, здесь «Загружаю…»; клики — стенд ports-shot)
    expect(bridgeInfo(() => `?view=session&id=${sid}&bridge=1&conn=c-v2`)).toEqual({ kind: 'app', conn: 'c-v2' });
    expect(portMode({ desktop: true, hostname: '', bridge: bridgeInfo(() => '?bridge=1&conn=c-v2') })).toBe('app');
    const src = await source();
    const live = await render(<ConsoleProvider live={src}><LiveAppCard /></ConsoleProvider>, `?view=session&id=${sid}&bridge=1&conn=c-v2`);
    expect(txt(live)).toContain('Загружаю…');
  });

  it('«недоступно по правам»: право словами, хаб не спрашивается', async () => {
    const html = await render(<NoRight right="read" what="Файлы сессии" />);
    expect(html).toContain('data-live="panel-no-right" data-right="read"');
    expect(txt(html)).toContain('Недоступно по правам');
    expect(txt(html)).toContain('Файлы сессии читает устройство с правом «чтение»; у этого соединения его нет.');
  });
});

describe('карточки в живом режиме', () => {
  it('устройство без права read: все три карточки — «недоступно по правам», команд хабу нет; с правом — «Загружаю…» (данные — из эффектов, в строку не приходят)', async () => {
    const src = await source({ rights: ['write'] });
    const html = await render(<ConsoleProvider live={src}><LiveFilesCard /><LiveDiffCard /><LiveAppCard /></ConsoleProvider>);
    expect(html.split('data-live="panel-no-right"').length - 1).toBe(3);
    expect(txt(html)).not.toContain('Загружаю');
    const ok = await source({ rights: ['read'] });
    const loading = await render(<ConsoleProvider live={ok}><LiveFilesCard /><LiveDiffCard /><LiveAppCard /></ConsoleProvider>);
    expect(loading.split('role="status"').length - 1).toBe(3);
    expect(txt(loading).match(/Загружаю…/g)?.length).toBe(3);
    expect(loading).not.toContain('panel-no-right');
  });

  it('нет связи с хабом: карточки честно говорят об этом и не спрашивают', async () => {
    const src = await source({ access: 'offline' });
    const html = await render(<ConsoleProvider live={src}><LiveDiffCard /></ConsoleProvider>);
    expect(txt(html)).toContain('Нет связи с хабом');
    expect(html).not.toContain('Загружаю');
    const connecting = await source({ access: 'connecting' });
    expect(txt(await render(<ConsoleProvider live={connecting}><LiveAppCard /></ConsoleProvider>))).toContain('Нет связи с хабом');
  });

  it('колонка: живая сессия начинается с «Изменения», «Приложение» и «Задачи» (Э3-7b), в шапках живых карточек нет подписи подставных; палитра помечает подставные, живые — с подписью данных', async () => {
    const src = await source();
    const html = await render(<ConsoleProvider live={src}><CardsColumn /></ConsoleProvider>);
    expect(html).toContain('data-live="cards"');
    expect(html.split('<section').length - 1).toBe(3);
    expect(html).toContain('aria-label="Изменения"');
    expect(html).toContain('aria-label="Приложение"');
    expect(html).toContain('aria-label="Задачи"');
    expect(html).not.toContain('aria-label="Файлы"');
    expect(html).not.toContain('подставные данные');
    expect(html).not.toContain('3 изменены');
    const edit = await render(<ConsoleProvider live={src}><CardsColumn /></ConsoleProvider>, `?view=session&id=${sid}&edit=1`);
    expect(edit).toContain('aria-label="Добавить карточку"');
    // подставные в живом режиме: контекст, журнал — помечены; файлы, изменения, приложение, терминал, браузер, задачи — нет
    expect(edit.split('data-live="palette-mock"').length - 1).toBe(2);
    expect(edit).toContain('<b>Файлы</b><span>папка сессии</span>');
    expect(edit).toContain('<b>Изменения</b><span>git папки</span>');
    expect(edit).toContain('<b>Приложение</b><span>порты машины</span>');
    expect(edit).toContain('<b>Терминал</b><span>оболочка на сервере</span>');
    expect(edit).toContain('<b>Браузер</b><span>браузер на сервере</span>');
    expect(edit).toContain('<b>Задачи</b><span>план сессии</span>');
    // живые карточки в колонке — без подписи в шапке, тело ждёт данные; «Задачи» без плана в ленте — словами
    expect(edit).toContain('<b>Изменения</b><span class="sp"></span>');
    expect(edit).toContain('<b>Задачи</b><span class="sp"></span>');
    expect(edit.split('role="status"').length - 1).toBe(3);
    // сессию не открывали (снапшот не применён) — «Задачи» честно ждут ленту, а не говорят «задач нет»
    expect(txt(edit)).toContain('Лента сессии ещё загружается…');
    expect(txt(edit)).not.toContain('Задач нет');
  });

  it('подписи: палитра и шапка — подставные в живом режиме помечены, живые — с подписью данных или без подписи', async () => {
    expect(paletteNote('term', null, true)).toBe('оболочка на сервере');
    expect(paletteNote('globe', 'картинка серверного', true)).toBe('браузер на сервере');
    expect(paletteNote('tasks', 'план сессии', true)).toBe('план сессии');
    expect(paletteNote('spark', null, true)).toBe('подставные данные');
    expect(paletteNote('diff', 'git папки', true)).toBe('git папки');
    expect(paletteNote('diff', 'git папки', false)).toBe('git папки');
    expect(paletteNote('term', null, false)).toBeNull();
    expect(paletteNote('globe', 'картинка серверного', false)).toBe('картинка серверного');
    for (const k of ['file', 'diff', 'app', 'term', 'globe', 'tasks'] as CardKind[]) expect(isLiveCard(k)).toBe(true);
    for (const k of ['spark', 'info'] as CardKind[]) expect(isLiveCard(k)).toBe(false);
    // шапка: подставный режим — подпись макета, живой — у подставных «подставные данные», у живых нет
    expect(cardMeta('file', false)).toBe('3 изменены');
    expect(cardMeta('term', false)).toBe('npm run build');
    expect(cardMeta('spark', false)).toBeUndefined();
    expect(cardMeta('diff', true)).toBeUndefined();
    expect(cardMeta('app', true)).toBeUndefined();
    expect(cardMeta('term', true)).toBeUndefined();
    expect(cardMeta('globe', true)).toBeUndefined();
    expect(cardMeta('tasks', true)).toBeUndefined();
    expect(cardMeta('spark', true)).toBe('подставные данные');
    // подставный режим — подпись макета в палитре и шапке
    expect(paletteNote('tasks', 'план сессии', false)).toBe('план сессии');
    expect(cardMeta('tasks', false)).toBe('план сессии');
  });

  it('«Терминал» (Э3-2): в набор по умолчанию не входит, из палитры — живая; без права admin — «недоступно по правам» словами; нет связи — честно; с правом — «Загружаю терминал…» и экран (xterm — из эффекта, в строку не приходит)', async () => {
    expect(LIVE_CARDS.some((c) => c.kind === 'term')).toBe(false);
    const html = await render(<ConsoleProvider live={await source()}><CardsColumn /></ConsoleProvider>, `?view=session&id=${sid}&edit=1`);
    expect(html).toContain('<b>Терминал</b><span>оболочка на сервере</span>');
    // устройство без admin (телефон: read, write, perm): терминал — «недоступно по правам» с правом словами, хаб не спрашивается
    const phone = await source({ rights: ['read', 'write', 'perm'] });
    const noRight = await render(<ConsoleProvider live={phone}><LiveTermCard /></ConsoleProvider>);
    expect(noRight).toContain('data-live="panel-no-right" data-right="admin"');
    expect(txt(noRight)).toContain('Терминал на сервере открывает устройство с правом «администрирование»; у этого соединения его нет.');
    expect(noRight).not.toContain('Загружаю');
    const reader = await render(<ConsoleProvider live={await source({ rights: ['read'] })}><LiveTermCard /></ConsoleProvider>);
    expect(reader).toContain('data-live="panel-no-right"');
    // локальное соединение — все права: сессия открыта → загружается (xterm — в эффекте), экран на месте
    const local = await render(<ConsoleProvider live={await source()}><LiveTermCard /></ConsoleProvider>);
    expect(local).toContain('data-live="term" data-phase="loading"');
    expect(txt(local)).toContain('Загружаю терминал…');
    expect(local).toContain('data-live="term-screen"');
    expect(local).not.toContain('aria-label="Закрыть терминал"');
    // сессия не открыта (экран «новая сессия») — подсказка
    const none = await render(<ConsoleProvider live={await source()}><LiveTermCard /></ConsoleProvider>, '?view=new');
    expect(txt(none)).toContain('Откройте сессию — терминал живёт в её папке.');
    expect(none).not.toContain('term-screen');
    // нет связи
    expect(txt(await render(<ConsoleProvider live={await source({ access: 'offline' })}><LiveTermCard /></ConsoleProvider>))).toContain('Нет связи с хабом');
  });

  it('«Браузер» (Э3-3): в набор по умолчанию не входит, из палитры — живая; без права admin — «недоступно по правам» словами; нет связи — честно; с правом — запускает Chromium (эффект), адресная строка и сцена на месте', async () => {
    expect(LIVE_CARDS.some((c) => c.kind === 'globe')).toBe(false);
    const html = await render(<ConsoleProvider live={await source()}><CardsColumn /></ConsoleProvider>, `?view=session&id=${sid}&edit=1`);
    expect(html).toContain('<b>Браузер</b><span>браузер на сервере</span>');
    const phone = await source({ rights: ['read', 'write', 'perm'] });
    const noRight = await render(<ConsoleProvider live={phone}><LiveBrowserCard /></ConsoleProvider>);
    expect(noRight).toContain('data-live="panel-no-right" data-right="admin"');
    expect(txt(noRight)).toContain('Браузер на сервере открывает устройство с правом «администрирование»; у этого соединения его нет.');
    expect(noRight).not.toContain('rb-stage');
    const reader = await render(<ConsoleProvider live={await source({ rights: ['read'] })}><LiveBrowserCard /></ConsoleProvider>);
    expect(reader).toContain('data-live="panel-no-right"');
    // локальное соединение — все права: карточка стартует (открытие браузера — в эффекте, в строку не приходит), адрес и сцена на месте
    const local = await render(<ConsoleProvider live={await source()}><LiveBrowserCard /></ConsoleProvider>);
    expect(local).toContain('data-live="rb" data-phase="starting"');
    expect(local).toContain('aria-label="Адрес в браузере на сервере"');
    expect(local).toContain('data-live="rb-stage"');
    expect(txt(local)).toContain('Запускаем Chromium на сервере…');
    expect(local).not.toContain('aria-label="Закрыть браузер"');
    expect(txt(await render(<ConsoleProvider live={await source({ access: 'offline' })}><LiveBrowserCard /></ConsoleProvider>))).toContain('Нет связи с хабом');
    // сессия не открыта — браузеру она и не нужна (свойство машины): карточка всё равно стартует
    const none = await render(<ConsoleProvider live={await source()}><LiveBrowserCard /></ConsoleProvider>, '?view=new');
    expect(none).toContain('data-live="rb" data-phase="starting"');
  });

  it('вид «Браузера»: кадр в <img> (data:image/jpeg;base64) размером сцены без растяжения, адрес, заголовок, инструменты живому; закрыт — «браузер закрыт · открыть заново»; ошибка — словами', async () => {
    const base = { frame: { w: 1280, h: 800 }, hasFrame: true, stage: { w: 400, h: 300 }, page: { url: 'https://example.com/', title: 'Пример', loading: false, canGoBack: true }, addr: 'https://example.com/', error: null, stageRef: { current: null }, imgRef: { current: null }, urlRef: { current: null }, onAddr: () => undefined, onSubmit: () => undefined, onBack: () => undefined, onForward: () => undefined, onReload: () => undefined, onClose: () => undefined, onAgain: () => undefined, onOpen: () => undefined, onInput: () => undefined, onMove: () => undefined };
    const on = await render(<BrowserView {...base} phase="on" src="data:image/jpeg;base64,/9j/4AAQ" />);
    expect(on).toContain('<img class="rb-frame" data-live="rb-frame" alt="" draggable="false" src="data:image/jpeg;base64,/9j/4AAQ" style="width:400px;height:250px"/>');
    expect(on).toContain('data-live="rb" data-phase="on" data-frame="1280×800" data-url="https://example.com/" data-title="Пример"');
    expect(on).toContain('value="https://example.com/"');
    expect(on).toContain('aria-label="Закрыть браузер"');
    expect(on).toContain('aria-label="Назад"');
    expect(txt(on)).toContain('· Пример');
    expect(on).toContain('role="application"');
    expect(on).not.toContain('rb-exited');
    // кадра ещё нет — картинка скрыта, ждём первый кадр
    const waiting = await render(<BrowserView {...base} hasFrame={false} phase="on" />);
    expect(waiting).toContain('style="display:none"');
    expect(txt(waiting)).toContain('Ждём первый кадр с сервера…');
    // сцена неизвестной ширины (первый рендер) — размер картинке даст CSS, атрибута style нет... нет: без сцены кадр скрыт до замера
    const exited = await render(<BrowserView {...base} frame={null} hasFrame={false} page={{ url: '', title: '', loading: false }} addr="" phase="exited" />);
    expect(txt(exited)).toMatch(/браузер закрыт · <button[^>]*>открыть заново<\/button>/);
    expect(exited).toContain('data-live="rb-exited"');
    expect(exited).not.toContain('aria-label="Закрыть браузер"');
    expect(exited).toContain('aria-label="Открыть заново"');
    const fail = await render(<BrowserView {...base} frame={null} hasFrame={false} page={{ url: '', title: '', loading: false }} addr="" error="На сервере нет браузера" phase="error" />);
    expect(txt(fail)).toContain('На сервере нет браузера');
    expect(fail).toContain('data-live="rb-error"');
    expect(fail).toContain('role="alert"');
  });

  it('«Изменения» → файл открывается в «Файлах»: карточка «Файлы» добавляется, папка — файла, просмотр — файл; «назад» и «×» — в папку', async () => {
    const base: Pick<State, 'files' | 'data'> = { files: {}, data: { [sid]: { feed: [], cards: LIVE_CARDS.map((c) => ({ ...c })) } } };
    const opened = openFileIn(base, sid, 'src/a.ts', 1000);
    expect(opened.files?.[sid]).toEqual({ path: 'src', file: 'src/a.ts' });
    const cards = (opened as { data: Record<string, { cards: Array<{ id: string; kind: string }> }> }).data[sid]!.cards.map((c) => c.kind);
    expect(cards).toEqual(['diff', 'app', 'tasks', 'file']);
    // файл в корне — папка корень
    expect(openFileIn(base, sid, 'top.md').files?.[sid]).toEqual({ path: '', file: 'top.md' });
    // карточка «Файлы» уже была — не дублируется
    const withFile = { ...base, data: { [sid]: { feed: [], cards: [{ id: 'file', kind: 'file' as const }] } } };
    const again = openFileIn(withFile, sid, 'x.ts');
    expect((again as { data: Record<string, { cards: unknown[] }> }).data[sid]!.cards).toHaveLength(1);
    // закрыть просмотр — остаёмся в папке файла; открыть папку — просмотр закрыт; чужой сессии — только files
    const closed = closeFileIn({ files: { [sid]: { path: 'src', file: 'src/a.ts' } } }, sid);
    expect(closed?.files?.[sid]).toEqual({ path: 'src', file: null });
    expect(closeFileIn({ files: {} }, sid)).toBeNull();
    expect(openFolderIn({ files: { [sid]: { path: 'src', file: 'x' } } }, sid, '').files?.[sid]).toEqual({ path: '', file: null });
    expect(openFileIn({ files: {}, data: {} }, 'other', 'a.ts')).toEqual({ files: { other: { path: '', file: 'a.ts' } } });
  });
});

describe('карточка «Задачи» (Э3-7b): план сессии из ленты', () => {
  const planOf = (items: HubItem[]) => sessionPlan(toConsoleItems(items));

  it('вид: группы «Сделано · 2», «В работе», «Дальше» только непустые, прогресс «2 из 4» и полоса; в работе — «что делаю»; пустая — словами; план старше истории — своим словом', async () => {
    const plan = planOf(PLAN_ITEMS)!;
    const html = await render(<TasksView plan={plan} />);
    expect(html).toContain('data-live="tasks" data-state="plan" data-total="4" data-done="2" data-in-progress="1"');
    expect(txt(html)).toContain('План сессии</span><span class="n">· в работе 1');
    expect(html).toContain('role="progressbar" aria-label="Прогресс плана" aria-valuemin="0" aria-valuemax="4" aria-valuenow="2"');
    expect(html).toContain('<i style="width:50%">');
    expect(html.split('class="tgroup"').length - 1).toBe(3);
    expect(html).toContain('data-group="done"');
    expect(html).toContain('<div class="tg"><span>Сделано</span><span class="n">2</span></div>');
    expect(html).toContain('<div class="tg"><span>В работе</span><span class="n">1</span></div>');
    expect(html).toContain('<div class="tg"><span>Дальше</span><span class="n">1</span></div>');
    expect(html.split('class="step trow completed"').length - 1).toBe(2);
    expect(html.split('class="step trow in_progress"').length - 1).toBe(1);
    expect(html.split('class="step trow pending"').length - 1).toBe(1);
    // в работе — activeForm агента («что делаю»), тема — в подсказке; сделано — тема
    expect(html).toContain('<span class="o">Пересобираю клиент</span><span class="res">в работе</span>');
    expect(html).toContain('data-task-id="3" title="Пересборка клиента"');
    expect(html).toContain('<span class="o">Найти причину</span>');
    // всё сделано — одна группа, прогресс 4 из 4
    const all = planOf([...PLAN_ITEMS, tool('TaskUpdate', { taskId: '3', status: 'completed' }), tool('TaskUpdate', { taskId: '4', status: 'completed' })])!;
    const done = await render(<TasksView plan={all} />);
    expect(done.split('class="tgroup"').length - 1).toBe(1);
    expect(done).toContain('data-total="4" data-done="4" data-in-progress="0"');
    expect(txt(done)).not.toContain('в работе');
    expect(done).toContain('<i style="width:100%">');
    // пустая и «старше истории»
    const empty = await render(<TasksView plan={null} />);
    expect(empty).toContain('data-live="tasks" data-state="empty"');
    expect(empty).toContain('role="status"');
    expect(txt(empty)).toContain('Задач нет — агент ещё не составлял план');
    const older = await render(<TasksView plan={planOf([tool('TaskUpdate', { taskId: '1', status: 'completed' })])!} />);
    expect(older).toContain('data-state="older"');
    expect(txt(older)).toContain('Правки задач есть, но сам план составлен раньше загруженной истории.');
    // всё убрано — снова «нет задач»
    const gone = planOf([tool('TaskCreate', { subject: 'А' }, { task: { id: '1' } }), tool('TaskUpdate', { taskId: '1', status: 'deleted' })])!;
    expect((await render(<TasksView plan={gone} />))).toContain('data-state="empty"');
  });

  it('вид телефона: группы карточками и полоса прогресса, подзаголовок — чей план и сколько сделано; без плана — словами', async () => {
    const html = await render(<TasksPhoneView plan={planOf(PLAN_ITEMS)!} />);
    expect(html).toContain('data-live="phone-tasks"');
    expect(tasksSubtitle(planOf(PLAN_ITEMS)!, 'Редизайн клиента')).toBe('План сессии «Редизайн клиента» · 2 из 4');
    expect(tasksSubtitle(null, 'Редизайн клиента')).toBe('План сессии «Редизайн клиента»');
    expect(tasksSubtitle(null)).toBe('План сессии');
    expect(html).toContain('data-live="tasks" data-state="plan" data-total="4" data-done="2"');
    expect(html).toContain('aria-valuenow="2"');
    expect(html.split('class="psteps"').length - 1).toBe(3);
    expect(html).toContain('data-group="doing"');
    expect(html).toContain('<div class="sh"><i class="ic ic-act s" aria-hidden="true"></i>В работе<span class="r">1</span></div>');
    expect(html.split('class="pstep trow completed"').length - 1).toBe(2);
    expect(html.split('<span class="o">Правка и тесты</span>').length - 1).toBe(1); // сделано — тема, «что делаю» только у задачи в работе
    const empty = await render(<TasksPhoneView plan={null} />);
    expect(empty).toContain('data-state="empty"');
    expect(txt(empty)).toContain('Задач нет — агент ещё не составлял план');
    expect((await render(<TasksPhoneView plan={planOf([tool('TaskUpdate', { taskId: '1', status: 'completed' })])!} />))).toContain('data-state="older"');
  });

  it('решения о истории за планом: не готов снапшот — ждём; плана нет — кнопка; правки без задач — страницы сам (до 10), дальше — словом; история кончилась — не нашлось', () => {
    const older = planOf([tool('TaskUpdate', { taskId: '1', status: 'completed' })])!;
    expect(planState(null)).toBe('empty');
    expect(planState(older)).toBe('older');
    expect(planState(planOf(PLAN_ITEMS)!)).toBe('plan');
    expect(olderDecision(null, true, false, 0)).toEqual({ auto: false, note: 'Лента сессии ещё загружается…' });
    expect(olderDecision(null, true, true, 0)).toEqual({ auto: false, note: 'В загруженной истории плана нет.' });
    expect(olderDecision(null, false, true, 0)).toEqual({ auto: false, note: null });
    expect(olderDecision(older, true, true, 0)).toEqual({ auto: true, note: 'План составлен раньше загруженной истории — подгружаю…' });
    expect(olderDecision(older, true, true, PLAN_OLDER_PAGES - 1)!.auto).toBe(true);
    expect(olderDecision(older, true, true, PLAN_OLDER_PAGES)).toEqual({ auto: false, note: 'План старше загруженной истории — загрузите историю в ленте («Раньше»).' });
    expect(olderDecision(older, false, true, 3)).toEqual({ auto: false, note: 'Правки задач есть, но самих задач в истории не нашлось.' });
    expect(olderDecision(planOf(PLAN_ITEMS)!, true, true, 0)).toEqual({ auto: false, note: null });
    expect(olderDecision(planOf([]) ?? null, false, true, 0).auto).toBe(false);
    // модель вида: только непустые группы, в порядке плана
    const vm = tasksViewModel(older);
    expect(vm.groups).toEqual([]);
    expect([vm.progress, vm.share, vm.done, vm.total]).toEqual(['', 0, 0, 0]);
    const full = tasksViewModel(planOf(PLAN_ITEMS)!);
    expect(full.groups.map((g) => [g.key, g.title, g.count, g.tasks.map((t) => t.id)])).toEqual([
      ['done', 'Сделано', 2, ['1', '2']], ['doing', 'В работе', 1, ['3']], ['next', 'Дальше', 1, ['4']],
    ]);
  });

  it('живая карточка: план открытой сессии — из ленты источника (TaskCreate/TaskUpdate → группы и прогресс); ленты нет — «Задач нет»; сессия не открыта — подсказка; снапшот не применён — «загружается»', async () => {
    const withPlan = await source({ snapshot: PLAN_ITEMS });
    await withPlan.open(sid);
    const html = await render(<ConsoleProvider live={withPlan}><LiveTasksCard /></ConsoleProvider>);
    expect(html).toContain('data-live="tasks" data-state="plan" data-total="4" data-done="2"');
    expect(txt(html)).toContain('План сессии</span><span class="n">· в работе 1');
    expect(html.split('class="tgroup"').length - 1).toBe(3);
    expect(html).toContain('<span class="o">Пересобираю клиент</span>');
    // колонка целиком: карточка «Задачи» живая — с планом, без пометки подставных; прогресс плана — в шапке карточки
    const col = await render(<ConsoleProvider live={withPlan}><CardsColumn /></ConsoleProvider>);
    expect(col).toContain('aria-label="Задачи"');
    expect(col).not.toContain('подставные данные');
    expect(col.split('data-live="tasks"').length - 1).toBeGreaterThanOrEqual(1);
    expect(col).toContain('<b>Задачи</b><span class="n">2 из 4</span>');
    expect(col).toContain('role="progressbar"');
    // лента без инструментов задач
    const noPlan = await source({ snapshot: [tool('Bash', { command: 'ls' }, { stdout: '' })] });
    await noPlan.open(sid);
    const empty = await render(<ConsoleProvider live={noPlan}><LiveTasksCard /></ConsoleProvider>);
    expect(empty).toContain('data-state="empty"');
    expect(txt(empty)).toContain('Задач нет — агент ещё не составлял план');
    expect(empty).not.toContain('загрузить раньше');
    // в истории есть более старое, плана в хвосте нет — кнопка «загрузить раньше» (страницы не тянутся сами)
    const older = await source({ snapshot: [tool('Bash', { command: 'ls' }, { stdout: '' })], next: 'cursor-1' });
    await older.open(sid);
    const btn = await render(<ConsoleProvider live={older}><LiveTasksCard /></ConsoleProvider>);
    expect(btn).toContain('data-live="tasks-older"');
    expect(plain(btn)).toContain('В загруженной истории плана нет — загрузить раньше');
    expect((older as unknown as { sent: string[] }).sent).not.toContain('cmd:feed.page');
    // сессия не открыта (экран «новая сессия»)
    const none = await render(<ConsoleProvider live={await source()}><LiveTasksCard /></ConsoleProvider>, '?view=new');
    expect(txt(none)).toContain('Откройте сессию — план живёт в её ленте.');
    // снапшот ещё не применён (сессию не открывали) — честное «загружается», а не «задач нет»
    const notReady = await source({ snapshot: PLAN_ITEMS });
    const loading = await render(<ConsoleProvider live={notReady}><LiveTasksCard /></ConsoleProvider>);
    expect(txt(loading)).toContain('Лента сессии ещё загружается…');
    expect(txt(loading)).not.toContain('Задач нет');
  });
});
