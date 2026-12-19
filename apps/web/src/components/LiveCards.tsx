// Карточки на живых данных (этап 3, Э3-1: «Файлы», «Изменения», «Приложение»; Э3-2: «Терминал» — LiveTermCard.tsx;
// Э3-4: «Приложение» — проброс портов через мост к окну, lib/bridge.ts) — команды панелей хоста движков
// (cmd:fs.list/read, cmd:git.status, cmd:net.ports) через LiveSource; право — по таблице протокола (чтение), без
// права — «недоступно по правам». Данные — в самой карточке (запрос при открытии, смена папки, «обновить»); папка и
// просмотр файла «Файлов» — в состоянии пульта (по сессии), чтобы «Изменения» открыли файл в «Файлах». Виды (список,
// просмотр, пустые состояния) — чистые компоненты: рендер в строку в тестах без браузера.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useConsole } from '../app/Console';
import type { LiveSource } from '../data/live';
import {
  FS_READ_MAX_BYTES, baseName, branchText, crumbs, dirName, gitStatusClass, gitStatusLabel, isImageName, joinPath, localHub, panelError, panelRight, parentPath,
  portIcon, portProcess, portUrl, rightLabel, rootLabel, sizeText,
  type FsEntry, type FsList, type FsRead, type GitFile, type GitStatus, type ListenPort, type PanelCmd,
} from '../lib/panels';
import { isDesktopApp } from '../lib/liveUi';
import { HANDSHAKE_WAIT_MS, bridgeCall, bridgeClient, bridgeInfo, waitForBridge, type BridgeClient, type BridgeForward, type BridgeInfo } from '../lib/bridge';
import { cx } from '../lib/cx';
import { Icon } from './Icon';

/** Сколько портов показываем в карточке (дальше — «и ещё N»: на машине разработчика слушающих много). */
export const PORTS_SHOW = 12;
export const ENC_LABEL: Record<string, string> = { 'utf-8': 'UTF-8', 'utf-8-bom': 'UTF-8 (BOM)', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', 'windows-1251': 'Windows-1251', 'windows-1252': 'Windows-1252' };
const plural = (n: number, one: string, few: string, many: string): string => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);

// ─── виды (чистые) ───

/** Устройству не положено право на эту панель — карточка честно говорит об этом и не спрашивает хаб. */
export function NoRight({ right, what, verb = 'читает' }: { right: string; what: string; verb?: string }): ReactNode {
  return (
    <div className="c-b" data-live="panel-no-right" data-right={right}>
      <div className="fnote strong" role="status">Недоступно по правам</div>
      <div className="fnote">{what} {verb} устройство с правом «{rightLabel(right)}»; у этого соединения его нет.</div>
    </div>
  );
}

/** Строка-примечание в карточке: пустое состояние (status) или ошибка (alert). */
/** live — метка data-live для стенда (найти строку в странице). */
export function PanelNote({ children, strong, status, alert, live }: { children: ReactNode; strong?: boolean; status?: boolean; alert?: boolean; live?: string }): ReactNode {
  return <div className={cx('fnote', strong && 'strong')} {...(status ? { role: 'status' } : alert ? { role: 'alert' } : {})} {...(live ? { 'data-live': live } : {})}>{children}</div>;
}

/** Строка над списком: хлебные крошки / ветка / счётчик и кнопки. */
export function CardBar({ children, tools }: { children: ReactNode; tools?: ReactNode }): ReactNode {
  return <div className="cbar">{children}<span className="sp"></span>{tools}</div>;
}

export function Tool({ label, icon, onClick }: { label: string; icon: 'refresh' | 'x' | 'back' | 'arrow' | 'stop'; onClick: () => void }): ReactNode {
  return <button type="button" className="xb" aria-label={label} title={label} onClick={onClick}><Icon n={icon} /></button>;
}

/** Список папки: крошки от корня (cwd сессии), «..» не выше корня, записи — папки сначала (как отдал хост). */
export function FilesListView({ list, onPath, onOpen, onRefresh }: { list: FsList; onPath: (path: string) => void; onOpen: (e: FsEntry) => void; onRefresh: () => void }): ReactNode {
  const kindLabel = (k: FsEntry['kind']): string => (k === 'dir' ? 'папка' : k === 'link' ? 'ссылка' : 'файл');
  return (
    <div className="c-b" data-live="files" data-path={list.path}>
      <CardBar tools={<Tool label="Обновить" icon="refresh" onClick={onRefresh} />}>
        <Icon n="folder" />
        <button type="button" className="crumb-i" aria-label="Корень папки сессии" onClick={() => onPath('')}>{rootLabel(list.root)}</button>
        {crumbs(list.path).map((c) => (
          <span key={c.path} className="crumb-seg"><span className="crumb-sep">/</span><button type="button" className="crumb-i" onClick={() => onPath(c.path)}>{c.name}</button></span>
        ))}
      </CardBar>
      <div className="flist" role="list" aria-label="Файлы папки">
        {list.path !== '' && (
          <button type="button" className="fr frow" role="listitem" aria-label="На уровень выше" data-live="files-up" onClick={() => onPath(parentPath(list.path))}>
            <Icon n="up" /><span className="lnk">..</span><span className="dir">выше</span>
          </button>
        )}
        {list.entries.map((e) => (
          <button type="button" className="fr frow" role="listitem" key={e.name} data-kind={e.kind} aria-label={`${kindLabel(e.kind)} ${e.name}`} onClick={() => onOpen(e)}>
            <Icon n={e.kind === 'dir' || e.kind === 'link' ? 'folder' : 'file'} /><span className="lnk">{e.name}</span>
            {e.kind !== 'file' && <span className="dir">{kindLabel(e.kind)}</span>}
            <span className="r">{e.kind === 'file' && e.size > 0 ? sizeText(e.size) : ''}</span>
          </button>
        ))}
      </div>
      {list.entries.length === 0 && <PanelNote status>Папка пуста.</PanelNote>}
      {list.truncated && <PanelNote>Показано {list.entries.length} из {list.total} — папка большая.</PanelNote>}
      {!list.truncated && list.entries.length > 0 && <PanelNote live="files-count">{list.total} {plural(list.total, 'запись', 'записи', 'записей')}</PanelNote>}
    </div>
  );
}

/** Просмотр файла: имя, размер и кодировка, текст (до лимита) или пометка бинарного; «назад» — в папку, «×» — закрыть. */
export function FileView({ file, onBack, onClose }: { file: FsRead; onBack: () => void; onClose: () => void }): ReactNode {
  const name = baseName(file.path);
  const meta = [sizeText(file.size), file.encoding ? ENC_LABEL[file.encoding] ?? file.encoding : '', file.truncated ? 'обрезан' : ''].filter(Boolean).join(' · ');
  return (
    <div className="c-b" data-live="file" data-file={file.path}>
      <CardBar tools={<Tool label="Закрыть просмотр" icon="x" onClick={onClose} />}>
        <button type="button" className="crumb-i back" aria-label="Назад в папку" onClick={onBack}><Icon n="back" />{name}</button>
      </CardBar>
      <div className="fmeta">{meta}</div>
      {file.binary
        ? <PanelNote status>{isImageName(name) ? 'Картинка: превью не показывается — ответ хоста несёт только текст, не байты.' : 'Бинарный файл — текста для просмотра нет.'}</PanelNote>
        : <pre className="code-b file-b" data-live="file-text">{file.content}</pre>}
      {file.binary === false && file.content === '' && <PanelNote>Файл пуст.</PanelNote>}
      {file.truncated && !file.binary && <PanelNote>Показаны первые {sizeText(FS_READ_MAX_BYTES)} — файл больше.</PanelNote>}
    </div>
  );
}

/** Изменения: ветка (или «не в git»), файлы с статусом porcelain словами; клик — открыть файл в «Файлах». */
export function DiffListView({ git, onOpen, onRefresh }: { git: GitStatus; onOpen: (f: GitFile) => void; onRefresh: () => void }): ReactNode {
  const n = git.files.length;
  return (
    <div className="c-b" data-live="diff" data-branch={git.branch ?? ''}>
      <CardBar tools={<Tool label="Обновить" icon="refresh" onClick={onRefresh} />}>
        <Icon n="branch" /><span className="lnk">{branchText(git)}</span>
        {git.branch !== null && n > 0 && <span className="n">· {n} {plural(n, 'файл', 'файла', 'файлов')}</span>}
      </CardBar>
      {git.branch === null
        ? <PanelNote status>Папка сессии не в git — изменений нет.</PanelNote>
        : n === 0
          ? <PanelNote status>Нет незакоммиченных изменений.</PanelNote>
          : (
            <div className="flist" role="list" aria-label="Изменённые файлы">
              {git.files.map((f) => (
                <button type="button" className="fr frow" role="listitem" key={`${f.xy} ${f.path}`} data-status={f.status} onClick={() => onOpen(f)}>
                  <Icon n="file" /><span className={cx('st', gitStatusClass(f.status))}>{gitStatusLabel(f.status)}</span>
                  <span className="lnk">{baseName(f.path)}</span><span className="dir">{dirName(f.path)}</span>
                  {f.from !== undefined && <span className="dir">← {f.from}</span>}
                </button>
              ))}
            </div>
          )}
      {git.truncated && <PanelNote>Показано {n} — список обрезан.</PanelNote>}
    </div>
  );
}

/** Как карточка «Приложение» обращается с адресами: локальный хаб — ссылкой напрямую, окно приложения — пробросом, иначе — только список. */
export type PortMode = 'local' | 'app' | 'none';
/** local: хаб на этой машине (страница с loopback не из приложения) или окно открыло «этот компьютер»; app: окно обещало мост (bridge=1). */
export function portMode(o: { desktop: boolean; hostname: string; bridge: BridgeInfo | null }): PortMode {
  if (localHub(o) || o.bridge?.kind === 'local') return 'local';
  return o.bridge?.kind === 'app' ? 'app' : 'none';
}

/** Приложение: проброшенный порт — ссылкой в браузер и «×» убрать; не проброшен — «Открыть здесь» (проброс) или «пробрасываю…». */
function PortActions({ port, forward, busy, onOpen, onUnforward }: { port: number; forward: BridgeForward | undefined; busy: boolean; onOpen: (port: number) => void; onUnforward: (port: number) => void }): ReactNode {
  if (forward) {
    return (
      <>
        <a className="lnk2" href={forward.url} target="_blank" rel="noreferrer" data-live="port-open" data-local={forward.localPort}>127.0.0.1:{forward.localPort}<Icon n="ext" s /></a>
        <button type="button" className="xb" onClick={() => onUnforward(port)} aria-label={`Убрать проброс :${port}`} title="Убрать проброс" data-live="port-unforward"><Icon n="x" s /></button>
      </>
    );
  }
  if (busy) return <span className="app-busy" role="status" data-live="port-forwarding"><Icon n="restart" s className="spin" />пробрасываю…</span>;
  return <button type="button" className="btn sm" onClick={() => onOpen(port)} data-live="port-forward">Открыть здесь</button>;
}

/**
 * Приложение: слушающие порты машины хоста — процесс, порт, адрес. mode 'local' — ссылкой в новой вкладке; 'app' —
 * «Открыть здесь» (окно пробросит порт на компьютер владельца) и список проброшенных над списком с «убрать»; 'none' —
 * только список (телефон, стенд без приложения).
 */
export function AppListView({ ports, mode, forwards = [], busy = null, error = null, onOpen, onUnforward, onRefresh }: {
  ports: ListenPort[]; mode: PortMode; forwards?: readonly BridgeForward[]; busy?: number | null; error?: string | null;
  onOpen: (port: number) => void; onUnforward: (port: number) => void; onRefresh: () => void;
}): ReactNode {
  const shown = ports.slice(0, PORTS_SHOW);
  const byRemote = new Map(forwards.map((f) => [f.remotePort, f]));
  return (
    <div className="c-b app-card" data-live="app" data-ports={ports.length} data-mode={mode}>
      <CardBar tools={<Tool label="Обновить" icon="refresh" onClick={onRefresh} />}>
        <Icon n="app" /><span className="lnk">Машина хоста</span><span className="n">· {ports.length} {plural(ports.length, 'порт', 'порта', 'портов')}{mode === 'app' && forwards.length > 0 ? ` · ${forwards.length} здесь` : ''}</span>
      </CardBar>
      {mode === 'app' && forwards.length > 0 && (
        <div className="fws" role="list" aria-label="Проброшенные порты" data-live="forwards">
          <span className="dim">Здесь:</span>
          {forwards.map((f) => (
            <span className="fw" role="listitem" key={f.remotePort} data-remote-port={f.remotePort}>
              <b>:{f.remotePort}</b><span className="dim">→</span><a className="lnk2" href={f.url} target="_blank" rel="noreferrer">127.0.0.1:{f.localPort}</a>
              <button type="button" className="xb" onClick={() => onUnforward(f.remotePort)} aria-label={`Убрать проброс :${f.remotePort}`} title="Убрать проброс" data-live="port-unforward"><Icon n="x" s /></button>
            </span>
          ))}
        </div>
      )}
      {mode === 'app' && error && <PanelNote alert live="app-error">{error}</PanelNote>}
      {ports.length === 0 && <PanelNote status>Нет слушающих портов.</PanelNote>}
      {shown.length > 0 && (
        <div className="plist" role="list" aria-label="Слушающие порты">
          {shown.map((p) => (
            <div className="arow" role="listitem" key={`${p.host}:${p.port}`} data-port={p.port} data-process={p.process ?? ''}>
              <Icon n={portIcon(p.process)} /><b>{portProcess(p)}</b><code>:{p.port}</code>
              <span className="st">
                {mode === 'local'
                  ? <a className="lnk2" href={portUrl(p)} target="_blank" rel="noreferrer" data-live="port-open">127.0.0.1:{p.port}<Icon n="ext" s /></a>
                  : mode === 'app'
                    ? <PortActions port={p.port} forward={byRemote.get(p.port)} busy={busy === p.port} onOpen={onOpen} onUnforward={onUnforward} />
                    : <span>127.0.0.1:{p.port}</span>}
              </span>
            </div>
          ))}
        </div>
      )}
      {ports.length > shown.length && <PanelNote>и ещё {ports.length - shown.length}</PanelNote>}
      <PanelNote>{mode === 'local' ? 'Хаб на этом компьютере — адрес открывается новой вкладкой.' : mode === 'app' ? '«Открыть здесь» пробрасывает порт на этот компьютер через приложение — адрес откроется в браузере.' : 'Открыть здесь — из приложения на компьютере владельца: оно пробросит порт.'}</PanelNote>
    </div>
  );
}

// ─── данные ───

interface Load<T> { data: T | null; error: string | null; loading: boolean; refresh: () => void }

/** Запрос при включении, смене ключа и по «обновить»; ответ устаревшей папки (ключ уже другой) — не в состояние. */
function useLoad<T>(enabled: boolean, load: () => Promise<T>, key: string): Load<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null; loading: boolean }>({ key, data: null, error: null, loading: enabled });
  const [tick, setTick] = useState(0);
  const ref = useRef(load);
  ref.current = load;
  useEffect(() => {
    if (!enabled) { setState({ key, data: null, error: null, loading: false }); return; }
    let alive = true;
    setState((s) => ({ key, data: s.key === key ? s.data : null, error: null, loading: true }));
    ref.current().then(
      (data) => { if (alive) setState({ key, data, error: null, loading: false }); },
      (e: unknown) => { if (alive) setState({ key, data: null, error: panelError(e), loading: false }); },
    );
    return () => { alive = false; };
  }, [enabled, key, tick]);
  return { data: state.key === key ? state.data : null, error: state.key === key ? state.error : null, loading: state.key === key ? state.loading : enabled, refresh: () => setTick((t) => t + 1) };
}

/** Хост сейчас недоступен (обрыв, хаба нет) — карточки показывают «нет связи», а не ошибку каждой команды. */
export function usePanel(cmd: PanelCmd): { source: LiveSource | null; allowed: boolean; online: boolean; right: string | null } {
  const c = useConsole();
  const right = panelRight(cmd);
  const source = c.live ? c.source : null;
  const allowed = source !== null && (right === null || source.can(right));
  const online = source !== null && (source.access === 'local' || source.access === 'ready');
  return { source, allowed, online, right };
}

/** Пока данных нет: ошибка — словами (role=alert), иначе «Загружаю…»; данные есть — ничего. */
export function PanelPending({ load }: { load: Load<unknown> }): ReactNode | null {
  if (!load.loading && load.data === null) return <div className="c-b"><PanelNote alert>{load.error ?? ''}</PanelNote></div>;
  if (load.data === null) return <div className="c-b"><PanelNote status>Загружаю…</PanelNote></div>;
  return null;
}

export function Offline(): ReactNode {
  return <div className="c-b"><PanelNote status>Нет связи с хабом — панели обновятся, когда она вернётся.</PanelNote></div>;
}

/** Карточка «Файлы» на живых данных. */
export function LiveFilesCard(): ReactNode {
  const c = useConsole();
  const { source, allowed, online, right } = usePanel('cmd:fs.list');
  const sid = c.active?.id;
  const view = sid !== undefined ? c.files[sid] : undefined;
  const path = view?.path ?? '';
  const file = view?.file ?? null;
  const list = useLoad<FsList>(allowed && online && sid !== undefined && file === null, () => source!.fsList(sid!, path), `list:${sid}:${path}`);
  const read = useLoad<FsRead>(allowed && online && sid !== undefined && file !== null, () => source!.fsRead(sid!, file!), `read:${sid}:${file}`);
  if (!allowed && source) return <NoRight right={right!} what="Файлы сессии" />;
  if (!online) return <Offline />;
  const open = (e: FsEntry): void => {
    if (sid === undefined) return;
    const p = joinPath(path, e.name);
    // ссылка — папка это или файл, знает только хост: пробуем как папку, «не папка» — открываем как файл
    if (e.kind === 'dir') c.openFolder(sid, p);
    else if (e.kind === 'link') {
      source!.fsList(sid, p).then(
        () => c.openFolder(sid, p),
        (err: unknown) => ((err as { code?: string }).code === 'NOT_A_DIR' ? c.openFile(sid, p) : c.showToast(panelError(err))),
      );
    } else c.openFile(sid, p);
  };
  if (file !== null) {
    if (read.data === null) return <PanelPending load={read} />;
    return <FileView file={read.data} onBack={() => c.closeFile(sid!)} onClose={() => c.closeFile(sid!)} />;
  }
  if (list.data === null) return <PanelPending load={list} />;
  return <FilesListView list={list.data!} onPath={(p) => c.openFolder(sid!, p)} onOpen={open} onRefresh={list.refresh} />;
}

/** Карточка «Изменения» на живых данных: git-статус папки сессии; файл — в «Файлы». */
export function LiveDiffCard(): ReactNode {
  const c = useConsole();
  const { source, allowed, online, right } = usePanel('cmd:git.status');
  const sid = c.active?.id;
  const load = useLoad<GitStatus>(allowed && online && sid !== undefined, () => source!.gitStatus(sid!), `git:${sid}`);
  if (!allowed && source) return <NoRight right={right!} what="Изменения папки сессии" />;
  if (!online) return <Offline />;
  if (load.data === null) return <PanelPending load={load} />;
  return <DiffListView git={load.data} onOpen={(f) => c.openFile(sid!, f.path)} onRefresh={load.refresh} />;
}

interface Forwards { list: BridgeForward[]; busy: number | null; error: string | null; open: (port: number) => void; unforward: (port: number) => void; refresh: () => Promise<void> }

/** Пробросы окна (Э3-4): список — из ответа forwards и событий окна; «Открыть здесь» — forward → адрес в новой вкладке; «убрать» — unforward; отказ — словами. */
function useForwards(enabled: boolean): Forwards {
  const [list, setList] = useState<BridgeForward[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let off = (): void => undefined;
    const attach = (c: BridgeClient): void => {
      off = c.subscribe((l) => { if (alive) setList([...l]); });
      void c.call('perimeter:forwards').then((r) => { if (alive && r?.ok && r.forwards) setList(r.forwards); });
    };
    // порт от окна мог уже прийти (пульт встал позже окна) — иначе ждём его вслед за первым запросом
    const now = bridgeClient();
    if (now) attach(now);
    else void waitForBridge(HANDSHAKE_WAIT_MS).then((c) => { if (alive && c) attach(c); });
    return () => { alive = false; off(); };
  }, [enabled]);
  const refresh = async (): Promise<void> => {
    const r = await bridgeCall('perimeter:forwards');
    if (r?.ok && r.forwards) setList(r.forwards);
  };
  const open = async (port: number): Promise<void> => {
    const known = list.find((f) => f.remotePort === port);
    if (known) { window.open(known.url, '_blank'); return; }
    setBusy(port);
    setError(null);
    try {
      const r = await bridgeCall('perimeter:forward', { port });
      if (!r) return;
      if (r.ok && r.url) { window.open(r.url, '_blank'); await refresh(); }
      else setError(`Порт ${port}: ${r.message ?? 'не пробросился'}`);
    } finally { setBusy(null); }
  };
  const unforward = async (port: number): Promise<void> => {
    const r = await bridgeCall('perimeter:unforward', { port });
    if (r && !r.ok) setError(`Порт ${port}: ${r.message ?? 'не убрался'}`);
    await refresh();
  };
  return { list, busy, error, open, unforward, refresh };
}

/** Карточка «Приложение» на живых данных: порты машины хоста; адреса — напрямую, через мост окна или только список. */
export function LiveAppCard(): ReactNode {
  const { source, allowed, online, right } = usePanel('cmd:net.ports');
  const load = useLoad<ListenPort[]>(allowed && online, () => source!.netPorts(), 'ports');
  const mode = portMode({ desktop: isDesktopApp(), hostname: location.hostname, bridge: bridgeInfo() });
  const fw = useForwards(mode === 'app');
  if (!allowed && source) return <NoRight right={right!} what="Порты машины" />;
  if (!online) return <Offline />;
  if (load.data === null) return <PanelPending load={load} />;
  return <AppListView ports={load.data} mode={mode} forwards={fw.list} busy={fw.busy} error={fw.error} onOpen={(p) => void fw.open(p)} onUnforward={(p) => void fw.unforward(p)} onRefresh={() => { load.refresh(); if (mode === 'app') void fw.refresh(); }} />;
}
