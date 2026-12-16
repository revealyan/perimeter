// Рабочая область сервера Perimeter v2: пульт v2 (apps/web — тот же, что открывается на телефоне) в <webview>
// по схеме app://perimeter, хаб — через ssh-туннель подключения (?live=ws://127.0.0.1:<порт>): транспорт и есть
// доверие, приложение — администратор (спаривает устройства из «Настройки → Доступ» пульта тоже).
// На стенде без Electron — заглушка.
import { useEffect, useRef, useState } from 'react';
import type { Conn } from '../connections';
import { Icon } from './Icon';

type Webview = HTMLElement & { reloadIgnoringCache?: () => void };

export function v2ConsoleUrl(conn: Conn): string | null {
  try {
    const port = new URL(conn.wsUrl).port;
    if (!port) return null;
    // server — адрес сервера для карточек пульта (страница app://perimeter своего адреса не знает): домен или хост
    const server = conn.publicDomain?.trim() || conn.host || conn.name;
    return `app://perimeter/index.html?live=${encodeURIComponent(`ws://127.0.0.1:${port}`)}&server=${encodeURIComponent(server)}`;
  } catch {
    return null;
  }
}

export function V2Console({ conn, envs, onSelectEnv, onSettings, onGeneral }: { conn: Conn; envs: Conn[]; onSelectEnv: (id: string) => void; onSettings: () => void; onGeneral: () => void }) {
  const ipcM = typeof window === 'undefined' ? undefined : window.perimeterIPC;
  const src = v2ConsoleUrl(conn);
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
  }, [src]);
  const url = conn.publicDomain ? `https://${conn.publicDomain}` : '';
  const status = conn.status === 'подключён' ? 'ssh ✓' : conn.status ? `ssh: ${conn.status}` : 'ssh';
  return (
    <div className="work v2-work" aria-label={`Пульт ${conn.name}`}>
      <header className="v2bar">
        <Icon name="server" size={14} />
        <select className="v2bar-env" value={conn.id} onChange={(e) => onSelectEnv(e.target.value)} aria-label="Сервер">
          {envs.map((c) => <option key={c.id} value={c.id}>{c.name}{c.product === 'v2' ? ' · v2' : c.kind === 'local' ? ' · supervisor' : ' · supervisor'}</option>)}
        </select>
        <span className="dim">Perimeter v2 · {status}</span>
        <span className="spacer" />
        {url && <button className="btn sm" onClick={() => void ipcM?.openExternal?.(url)} data-tip={url}><Icon name="externalLink" size={12} /> В браузере</button>}
        <button className="btn sm" onClick={() => (ref.current as Webview | null)?.reloadIgnoringCache?.()} aria-label="Перезагрузить пульт" data-tip="Перезагрузить пульт"><Icon name="refresh" size={12} /></button>
        <button className="btn sm" onClick={onSettings}><Icon name="settings" size={12} /> Сервер</button>
        <button className="btn sm" onClick={onGeneral} aria-label="Настройки приложения" data-tip="Настройки приложения"><Icon name="more" size={12} /></button>
      </header>
      {!ipcM || !src ? (
        <div className="empty">
          <h2>Perimeter v2</h2>
          <p className="dim">Пульт v2 открывается в приложении (нужен туннель подключения).</p>
        </div>
      ) : (
        <>
          {!ready && !failed && <div className="v2-hint dim" role="status"><Icon name="loader" size={14} /> Открываю пульт…</div>}
          {failed && (
            <div className="v2-hint err-text" role="alert">
              Пульт не загрузился ({failed}).{conn.status !== 'подключён' ? ' Туннель к серверу ещё не поднят — пульт переподключится сам.' : ''}
              <button className="link-btn" onClick={() => (ref.current as Webview | null)?.reloadIgnoringCache?.()}>повторить</button>
            </div>
          )}
          <webview ref={ref} src={src} partition={`persist:v2-${conn.id}`} className={`v2-webview${ready && !failed ? ' is-ready' : ''}`} />
        </>
      )}
    </div>
  );
}
