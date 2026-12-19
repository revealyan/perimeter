// Рабочая область Perimeter v2: пульт v2 (apps/web — тот же, что открывается на телефоне) в <webview> по схеме
// app://perimeter. Хаб сервера — через ssh-туннель подключения (?live=ws://127.0.0.1:<порт>): транспорт и есть доверие,
// приложение — администратор (спаривает устройства из «Настройки → Доступ» пульта тоже). «Этот компьютер» на v2 —
// хаб из main (V2Local, адрес со статусом по IPC), Origin app://perimeter — локальное соединение, хаб пускает его без
// ключа; webview открывается только при «запущен» (хаб слушает): пульт запрашивает список сессий один раз при первой
// попытке, и открывайся он раньше — остался бы на подставной сессии; до того — статус и «Запустить». На стенде без
// Electron — заглушка.
// Перенос сессий (Э2-7): пульт подключён к одному хабу, цели — другие среды v2, до которых окно дотягивается из
// этого же webview (Origin app://perimeter — локальное соединение на любом из них): приложение передаёт их странице
// параметром `targets` (все остальные включённые среды v2 с адресом: серверы v2 — туннель ws://127.0.0.1:<порт>,
// «Этот компьютер» на v2 — хаб из вида V2Local, когда запущен), а текущую среду — параметром `env` (метка источника
// для подписи «переехала из …» на цели). Без envs (стенд, старый вызов) — адрес как раньше, без целей.
// Проброс портов (Э3-4): карточка «Приложение» пульта просит окно пробросить порт сервера — мост MessagePort
// (lib/pultBridge.ts): адрес пульта получает `bridge=1&conn=<id>` (сервер: мост есть, среда — та, что открыта) или
// `bridge=local` («этот компьютер»: адреса открываются напрямую, мост на любой проброс отвечает «local»); без
// параметра (телефон, стенд) пульт моста не ждёт. allowpopups: window.open / target=_blank пульта — во внешний
// браузер (обработчик в main на webContents гостя).
import { useEffect, useRef, useState } from 'react';
import type { Conn } from '../connections';
import { attachPultBridge } from '../lib/pultBridge';
import { Icon } from './Icon';

type Webview = HTMLElement & { reloadIgnoringCache?: () => void; contentWindow: Window | null };

/** Куда пульт может перенести сессию: остальные включённые среды v2 с адресом хаба (серверы v2 — туннель, «этот компьютер» на v2 — запущен). */
export function v2TransferTargets(conn: Conn, envs: Conn[]): Array<{ id: string; name: string; wsUrl: string }> {
  return envs
    .filter((c): c is Conn & { wsUrl: string } => c.id !== conn.id && c.product === 'v2' && c.enabled !== false && typeof c.wsUrl === 'string' && c.wsUrl.startsWith('ws://'))
    .map((c) => ({ id: c.id, name: c.name, wsUrl: c.wsUrl }));
}

/** Параметры моста в адресе пульта (Э3-4): сервер — мост есть, среда по conn («Этот компьютер» — bridge=local). */
export function bridgeParams(conn: Conn): { bridge: 'local' | '1'; conn: string } {
  return { bridge: conn.kind === 'local' ? 'local' : '1', conn: conn.id };
}

export function v2ConsoleUrl(conn: Conn, envs?: Conn[]): string | null {
  try {
    if (!conn.wsUrl) return null;
    const port = new URL(conn.wsUrl).port;
    if (!port) return null;
    // server — адрес сервера для карточек пульта (страница app://perimeter своего адреса не знает): домен или хост;
    // для «этого компьютера» — имя записи
    const server = conn.publicDomain?.trim() || conn.host || conn.name;
    const bridge = bridgeParams(conn);
    const base = `app://perimeter/index.html?live=${encodeURIComponent(`ws://127.0.0.1:${port}`)}&server=${encodeURIComponent(server)}&bridge=${bridge.bridge}&conn=${encodeURIComponent(bridge.conn)}`;
    if (!envs) return base;
    const targets = v2TransferTargets(conn, envs);
    return `${base}&env=${encodeURIComponent(conn.name)}${targets.length > 0 ? `&targets=${encodeURIComponent(JSON.stringify(targets))}` : ''}`;
  } catch {
    return null;
  }
}

/** Локальная v2 запущена: хаб слушает («запущен · ws://…»). */
export const v2LocalRunning = (conn: Conn): boolean => conn.status?.startsWith('запущен') === true;
/** Локальной v2 нет («не запущен», «не запущен: …», «остановлен», «упал…») — «Запустить» имеет смысл; «запускается…» — ждём. */
export const v2LocalDown = (conn: Conn): boolean => conn.status === undefined || /^(упал|не запущен|остановлен)/.test(conn.status);

export function V2Console({ conn, envs, onSelectEnv, onSettings, onGeneral }: { conn: Conn; envs: Conn[]; onSelectEnv: (id: string) => void; onSettings: () => void; onGeneral: () => void }) {
  const ipcM = typeof window === 'undefined' ? undefined : window.perimeterIPC;
  const local = conn.kind === 'local';
  const src = v2ConsoleUrl(conn, envs);
  const running = local ? v2LocalRunning(conn) : conn.status === 'подключён';
  // webview в DOM: адрес известен, а для «этого компьютера» — только при «запущен» (ниже); слушатели dom-ready цепляем
  // при каждом монтировании — для локального src появляется раньше («запускается…»), и по [src] эффект бы не перезапустился
  const showWebview = src !== null && (!local || running);
  const ref = useRef<HTMLElement | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    const w = ref.current as Webview | null;
    if (!w) return;
    const ok = () => { setReady(true); setFailed(''); };
    const bad = (e: { errorCode?: number; errorDescription?: string; isMainFrame?: boolean }) => { if (e.isMainFrame !== false) setFailed(e.errorDescription || `код ${e.errorCode}`); };
    w.addEventListener('dom-ready', ok);
    w.addEventListener('did-fail-load', bad as EventListener);
    return () => { w.removeEventListener('dom-ready', ok); w.removeEventListener('did-fail-load', bad as EventListener); };
  }, [src, showWebview]);
  // адрес изменился (хаб перезапустился на другом порту) или webview ушёл и вернулся — прежние «готово»/«не загрузился» не про эту страницу
  useEffect(() => { setReady(false); setFailed(''); }, [src, showWebview]);
  // мост проброса портов (Э3-4) — на webview открытой среды; при смене адреса или среды пересоздаётся (dom-ready нового
  // документа — новый порт). Без forwardPort в мосте (стенд без Electron) не цепляем — пульту там отвечать нечем
  useEffect(() => {
    const w = ref.current as Webview | null;
    const i = ipcM;
    if (!w || !i?.forwardPort) return;
    return attachPultBridge(w, { connId: conn.id, local, ipc: i });
  }, [src, showWebview, conn.id, local, ipcM]);
  const url = conn.publicDomain ? `https://${conn.publicDomain}` : '';
  // шапка: сервер — ssh, свой компьютер — статус V2Local из main
  const status = local ? (conn.status ?? 'не запущен') : conn.status === 'подключён' ? 'ssh ✓' : conn.status ? `ssh: ${conn.status}` : 'ssh';
  const down = local && v2LocalDown(conn);
  const starting = local && !running && !down;
  const start = () => void ipcM?.startV2Local?.().catch(() => undefined);
  // подпись варианта селектора: «· v2» у сервера v2 (у «этого компьютера» оно уже в имени), «· supervisor» у беты
  const optionLabel = (c: Conn) => `${c.name}${c.product === 'v2' ? (c.kind === 'local' ? '' : ' · v2') : ' · supervisor'}`;
  return (
    <div className="work v2-work" aria-label={`Пульт ${conn.name}`}>
      <header className="v2bar">
        <Icon name={local ? 'laptop' : 'server'} size={14} />
        <select className="v2bar-env" value={conn.id} onChange={(e) => onSelectEnv(e.target.value)} aria-label="Сервер">
          {envs.map((c) => <option key={c.id} value={c.id}>{optionLabel(c)}</option>)}
        </select>
        <span className={`v2bar-status ${down ? 'warn-text' : 'dim'}`} data-tip={local ? status : undefined}>Perimeter v2 · {status}</span>
        <span className="spacer" />
        {url && <button className="btn sm" onClick={() => void ipcM?.openExternal?.(url)} data-tip={url}><Icon name="externalLink" size={12} /> В браузере</button>}
        <button className="btn sm" onClick={() => (ref.current as Webview | null)?.reloadIgnoringCache?.()} aria-label="Перезагрузить пульт" data-tip="Перезагрузить пульт"><Icon name="refresh" size={12} /></button>
        <button className="btn sm" onClick={onSettings} data-tip={local ? 'Настройки этого компьютера: бета / v2' : 'Настройки сервера'}><Icon name="settings" size={12} /> Сервер</button>
        <button className="btn sm" onClick={onGeneral} aria-label="Настройки приложения" data-tip="Настройки приложения"><Icon name="more" size={12} /></button>
      </header>
      {!ipcM ? (
        <div className="empty">
          <h2>Perimeter v2</h2>
          <p className="dim">{local ? 'Perimeter v2 на этом компьютере запускает приложение (нужен Electron) — на стенде его нет.' : 'Пульт v2 открывается в приложении (нужен туннель подключения).'}</p>
        </div>
      ) : local && !running ? (
        // хост и хаб не запущены (или запускаются, или упал — V2Local перезапустит с паузой): пульт не открываем — его
        // первая попытка соединения с ещё не слушающим хабом стоит дорого (список сессий пульт запрашивает один раз),
        // откроем при «запущен». Адрес уже известен — покажем; «Запустить» — не дожидаясь паузы
        <div className="empty v2-local" role="status">
          <h2>Perimeter v2 · {status}</h2>
          {conn.wsUrl && <p className="dim mono">{conn.wsUrl}</p>}
          <p className="dim">{starting
            ? 'Хост и хаб на этом компьютере запускаются — пульт откроется здесь сам.'
            : conn.status?.startsWith('упал')
              ? 'Хост или хаб упал — перезапускаю сам (пауза до 30 с); пульт откроется, когда хаб поднимется.'
              : 'Хост и хаб на этом компьютере не запущены — пульт откроется здесь, когда запустятся.'}</p>
          {down && ipcM.startV2Local && <button className="btn primary" onClick={start}>Запустить</button>}
        </div>
      ) : src ? (
        <>
          {!ready && !failed && <div className="v2-hint dim" role="status"><Icon name="loader" size={14} /> Открываю пульт…</div>}
          {failed && (
            <div className="v2-hint err-text" role="alert">
              Пульт не загрузился ({failed}).{conn.status !== 'подключён' && !local ? ' Туннель к серверу ещё не поднят — пульт переподключится сам.' : ''}
              <button className="link-btn" onClick={() => (ref.current as Webview | null)?.reloadIgnoringCache?.()}>повторить</button>
            </div>
          )}
          {/* allowpopups — presence-атрибут (строкой: React для него true в DOM не пишет): window.open пульта — в main */}
          <webview ref={ref} src={src} partition={`persist:v2-${conn.id}`} allowpopups={'' as unknown as boolean} className={`v2-webview${ready && !failed ? ' is-ready' : ''}`} />
        </>
      ) : (
        <div className="empty">
          <h2>Perimeter v2</h2>
          <p className="dim">Пульт v2 открывается в приложении (нужен туннель подключения).</p>
        </div>
      )}
    </div>
  );
}
