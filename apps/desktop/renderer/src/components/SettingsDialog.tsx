// Настройки: слева «Общие» и подключения (как в Happy — «Этот компьютер» есть всегда, VPS добавляются),
// справа страница выбранного: связь, аккаунты и модели, проекты — у каждого подключения своё.
import { useEffect, useState } from 'react';
import { THEME_KEY, loadTheme, type ThemeMode } from '../lib/theme';
import type { ClientSet, EnvId } from '../supervisor';
import { envLabel } from '../supervisor';
import { LOCAL, connections, ipc, type Conn, type ConnInput } from '../connections';
import { playTurnDone } from '../lib/sound';
import { useEscape } from './ui';
import { Icon } from './Icon';
import { AccountsSettings } from './AccountsSettings';
import { McpSettings } from './McpSettings';
import { ProjectsSettings } from './ProjectsSettings';
import { ServerInstall } from './ServerInstall';
import { ServerKeys } from './ServerKeys';
import { MigrateTab } from './MigrateTab';
import { EnvPage } from './EnvPage';
import { COMPOSER_STYLE_HINT, COMPOSER_STYLE_LABEL, type ComposerStyle } from '../lib/composerModel';
import { updateText } from '../lib/updateModel';
import { useUpdate } from '../lib/useUpdate';

/** Ошибка из моста Electron приходит с префиксом «Error invoking remote method …: Error: » — показываем суть. */
export function ipcError(e: unknown): string {
  const t = e instanceof Error ? e.message : String(e);
  const i = t.lastIndexOf('Error: ');
  return i >= 0 ? t.slice(i + 7) : t;
}

type Page = { kind: 'general' } | { kind: 'env' } | { kind: 'conn'; id: EnvId } | { kind: 'add' };
type ConnTab = 'link' | 'accounts' | 'mcp' | 'projects' | 'keys' | 'migrate';

/** Версия приложения и обновление: проверить сейчас, перезапустить, когда скачано. */
function UpdateRow() {
  const u = useUpdate();
  const ipcU = window.perimeterIPC;
  const [autoSrv, setAutoSrv] = useState<boolean | null>(null);
  useEffect(() => { void ipcU?.appSettings?.().then((x) => setAutoSrv(x.autoServerUpdate)).catch(() => undefined); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!u) return null;
  return (
    <>
    <div className="field update-row">
      <span>Версия <b className="mono">{u.current}</b></span>
      <span className="field-inline">
        <span className={u.state === 'error' ? 'warn-text' : u.state === 'ready' ? 'ok-text' : 'dim'}>{updateText(u)}</span>
        <span className="spacer" />
        {u.state === 'ready' && <button className="btn sm primary" onClick={() => void ipcU?.updateInstall?.()}>Перезапустить и обновить</button>}
        {u.state !== 'off' && u.state !== 'ready' && u.state !== 'downloading' && (
          <button className="btn sm" disabled={u.state === 'checking'} onClick={() => void ipcU?.updateCheck?.()}>Проверить обновления</button>
        )}
        {u.state === 'off' && u.url && <button className="btn sm" onClick={() => void ipcU?.openExternal?.(u.url!)}>Страница релизов</button>}
      </span>
    </div>
    {autoSrv !== null && (
      <label className="acct-row acct-check">
        <input type="checkbox" checked={autoSrv} onChange={(e) => void ipcU?.setAppSettings?.({ autoServerUpdate: e.target.checked }).then((x) => setAutoSrv(x.autoServerUpdate))} />
        <span>Обновлять supervisor на серверах сам — после обновления приложения, при подключении и когда в сессиях нет идущих ходов</span>
      </label>
    )}
    </>
  );
}

function General({ composerStyle, onComposerStyle }: { composerStyle: ComposerStyle; onComposerStyle: (v: ComposerStyle) => void }) {
  const [theme, setTheme] = useState<ThemeMode>(loadTheme(localStorage));
  const [notifyOn, setNotifyOn] = useState(localStorage.getItem('perimeter:notify') !== 'off');
  const [turnSound, setTurnSound] = useState(localStorage.getItem('perimeter:turn-sound') ?? 'bg');
  const [keepAwake, setKeepAwake] = useState(localStorage.getItem('perimeter:keep-awake') === 'on');
  const [autoLaunch, setAutoLaunch] = useState<boolean | null>(null);
  useEffect(() => {
    void window.perimeterIPC?.autoLaunch?.().then(setAutoLaunch).catch(() => setAutoLaunch(null));
  }, []);
  const applyMode = (t: ThemeMode) => {
    setTheme(t);
    localStorage.setItem(THEME_KEY, t);
    // сам класс на <html> ставит App (слушает и системную тему для «auto») — здесь только сигнал
    window.dispatchEvent(new Event('perimeter:theme'));
  };
  return (
    <>
      <h3 className="st-h">Общие</h3>
      <UpdateRow />
      <div className="field">
        <span>Поле ввода</span>
        <div className="seg env-seg" role="radiogroup" aria-label="Поле ввода">
          {(['card', 'panel'] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={composerStyle === v} className={composerStyle === v ? 'on' : ''} onClick={() => onComposerStyle(v)}>
              {COMPOSER_STYLE_LABEL[v]}
            </button>
          ))}
        </div>
        <span className="dim field-hint">{COMPOSER_STYLE_HINT[composerStyle]}</span>
      </div>
      <div className="field-row">
        <label className="field">
          <span>Тема</span>
          <select value={theme} onChange={(e) => applyMode(e.target.value as ThemeMode)}>
            <option value="dark">тёмная</option>
            <option value="light">светлая</option>
            <option value="auto">как в системе</option>
          </select>
        </label>
        <label className="field">
          <span>Уведомления ОС</span>
          <select value={notifyOn ? 'on' : 'off'} onChange={(e) => { const on = e.target.value === 'on'; setNotifyOn(on); localStorage.setItem('perimeter:notify', on ? 'on' : 'off'); }}>
            <option value="on">включены</option>
            <option value="off">выключены</option>
          </select>
        </label>
        <label className="field">
          <span>Звук по завершении хода</span>
          <select value={turnSound} onChange={(e) => { setTurnSound(e.target.value); localStorage.setItem('perimeter:turn-sound', e.target.value); if (e.target.value !== 'off') playTurnDone(); }}>
            <option value="bg">когда окно не в фокусе</option>
            <option value="always">всегда</option>
            <option value="off">выключен</option>
          </select>
        </label>
      </div>
      <label className="field">
        <span>Не давать компьютеру спать</span>
        <select value={keepAwake ? 'on' : 'off'} onChange={(e) => { const on = e.target.value === 'on'; setKeepAwake(on); localStorage.setItem('perimeter:keep-awake', on ? 'on' : 'off'); }}>
          <option value="off">как обычно</option>
          <option value="on">пока идёт работа сессий</option>
        </select>
        <span className="dim field-hint">Держит систему бодрой, пока хоть одна сессия работает или ждёт ответа</span>
      </label>
      <label className="field">
        <span>Запускать вместе с системой</span>
        <select
          value={autoLaunch === null ? 'unknown' : autoLaunch ? 'on' : 'off'}
          onChange={(e) => { const on = e.target.value === 'on'; setAutoLaunch(on); void window.perimeterIPC?.setAutoLaunch?.(on); }}
        >
          {autoLaunch === null && <option value="unknown">—</option>}
          <option value="on">да</option>
          <option value="off">нет</option>
        </select>
      </label>
    </>
  );
}

/** Форма VPS-подключения: добавить новое или поправить существующее. На стенде без Electron — просто адрес ws://. */
function ConnForm({ conn, onSaved, onRemoved }: { conn?: Conn; onSaved: (id: EnvId) => void; onRemoved?: () => void }) {
  const managed = connections.managed;
  const [f, setF] = useState<ConnInput & { wsUrl?: string }>(() => ({
    name: conn?.name ?? '', host: conn?.host ?? '', user: conn?.user ?? 'root',
    ...(conn?.port !== undefined ? { port: conn.port } : {}),
    ...(conn?.privateKey !== undefined ? { privateKey: conn.privateKey } : {}),
    ...(conn?.remotePort !== undefined ? { remotePort: conn.remotePort } : {}),
    ...(!managed ? { wsUrl: conn?.wsUrl ?? '' } : {}),
  }));
  const [busy, setBusy] = useState<'' | 'test' | 'save' | 'remove' | 'key'>('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  // новый сервер: по умолчанию — пароль один раз (приложение само положит свой ключ); «мой ключ уже на сервере» — как раньше
  const [auth, setAuth] = useState<'password' | 'key'>(() => (!conn && connections.canSetupKey ? 'password' : 'key'));
  // пароль — только в памяти формы: уходит в один вход и стирается
  const [password, setPassword] = useState('');
  const set = (patch: Partial<typeof f>) => { setF({ ...f, ...patch }); setMsg(null); };
  const byPassword = managed && auth === 'password';
  const valid = f.name.trim() !== '' && (managed ? f.host.trim() !== '' && f.user.trim() !== '' && (!byPassword || password !== '') : /^wss?:\/\//.test(f.wsUrl ?? ''));
  const input = (): ConnInput => ({
    name: f.name.trim(), host: f.host.trim(), user: f.user.trim(),
    ...(f.port ? { port: f.port } : {}),
    ...(f.privateKey ? { privateKey: f.privateKey } : {}),
    ...(f.remotePort ? { remotePort: f.remotePort } : {}),
  });
  const test = async () => {
    setBusy('test');
    try { const r = await connections.test(input()); setMsg({ ok: r.ok, text: r.message }); } catch (e) { setMsg({ ok: false, text: ipcError(e) }); } finally { setBusy(''); }
  };
  /** Пароль → ключ приложения на сервере; дальше подключение ходит ключом (путь — в поле ключа). */
  const installKey = async (): Promise<string | null> => {
    setBusy('key');
    setMsg({ ok: true, text: 'Вхожу паролем и кладу на сервер ключ приложения…' });
    const r = await connections.setupKey({ host: f.host.trim(), user: f.user.trim(), password, ...(f.port ? { port: f.port } : {}) });
    if (!r.ok || !r.privateKeyPath) { setMsg({ ok: false, text: r.message }); setBusy(''); return null; }
    setPassword('');
    setAuth('key');
    setF((x) => ({ ...x, privateKey: r.privateKeyPath! }));
    return r.privateKeyPath;
  };
  const save = async () => {
    let key = f.privateKey;
    if (byPassword) {
      const k = await installKey();
      if (k === null) return;
      key = k;
    }
    setBusy('save');
    const withKey = { ...input(), ...(key ? { privateKey: key } : {}) };
    try {
      if (conn) {
        await connections.update(conn.id, { ...withKey, ...(!managed ? { wsUrl: f.wsUrl ?? '' } : {}) });
        setMsg({ ok: true, text: 'сохранено' });
        onSaved(conn.id);
      } else {
        const c = await connections.add({ ...withKey, ...(!managed && f.wsUrl ? { wsUrl: f.wsUrl } : {}) });
        onSaved(c.id);
      }
    } catch (e) { setMsg({ ok: false, text: ipcError(e) }); } finally { setBusy(''); }
  };
  const pickKey = async () => {
    const k = await ipc()?.pickKeyFile?.();
    if (k) set({ privateKey: k });
  };

  return (
    <div className="conn-form">
      <label className="field"><span>Название</span><input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="например: VPS RackNerd" autoFocus={!conn} /></label>
      {managed ? (
        <>
          <div className="field-row">
            <label className="field grow2"><span>Хост</span><input className="mono" value={f.host} onChange={(e) => set({ host: e.target.value })} placeholder="198.12.84.32 или имя" spellCheck={false} /></label>
            <label className="field"><span>Порт ssh</span><input className="mono" value={f.port ?? ''} onChange={(e) => set({ port: Number(e.target.value) || undefined })} placeholder="22" /></label>
          </div>
          <div className="field-row">
            <label className="field"><span>Пользователь</span><input className="mono" value={f.user} onChange={(e) => set({ user: e.target.value })} spellCheck={false} /></label>
            <label className="field"><span>Порт supervisor на сервере</span><input className="mono" value={f.remotePort ?? ''} onChange={(e) => set({ remotePort: Number(e.target.value) || undefined })} placeholder="8790" /></label>
          </div>
          {connections.canSetupKey && (
            <div className="seg env-seg conn-auth" role="radiogroup" aria-label="Как войти">
              <button type="button" role="radio" aria-checked={auth === 'password'} className={auth === 'password' ? 'on' : ''} onClick={() => { setAuth('password'); setMsg(null); }}>Пароль</button>
              <button type="button" role="radio" aria-checked={auth === 'key'} className={auth === 'key' ? 'on' : ''} onClick={() => { setAuth('key'); setPassword(''); setMsg(null); }}>Мой ssh-ключ уже на сервере</button>
            </div>
          )}
          {byPassword ? (
            <label className="field">
              <span>Пароль {f.user.trim() || 'пользователя'} (тот, что дал хостер)</span>
              <input type="password" autoComplete="off" value={password} onChange={(e) => { setPassword(e.target.value); setMsg(null); }} spellCheck={false} />
              <span className="conn-pass-note"><Icon name="lock" size={12} /> Пароль нужен один раз: войдём, положим на сервер ключ этого приложения и дальше будем ходить только им. Пароль не сохраняется — ни на этом компьютере, ни на сервере.</span>
            </label>
          ) : (
            <label className="field">
              <span>Ключ ssh (пусто — ssh-agent и ~/.ssh/id_*)</span>
              <span className="field-inline">
                <input className="mono" value={f.privateKey ?? ''} onChange={(e) => set({ privateKey: e.target.value || undefined })} placeholder="C:\Users\…\.ssh\id_ed25519" spellCheck={false} />
                <button type="button" className="btn sm" onClick={() => void pickKey()}><Icon name="folder" size={12} /> Выбрать</button>
              </span>
            </label>
          )}
        </>
      ) : (
        <label className="field">
          <span>Адрес supervisor (стенд без Electron — напрямую, без ssh)</span>
          <input className="mono" value={f.wsUrl ?? ''} onChange={(e) => set({ wsUrl: e.target.value })} placeholder="ws://127.0.0.1:8797" spellCheck={false} />
        </label>
      )}
      {msg && <div className={msg.ok ? 'ok-text acct-note' : 'err-text acct-note'} role="status">{msg.text}</div>}
      <div className="conn-form-actions">
        {conn && onRemoved && (confirmRemove
          ? <>
              <span className="dim">Удалить подключение «{conn.name}»? Сессии на сервере останутся.</span>
              <button className="btn sm stop" disabled={busy !== ''} onClick={() => void (async () => { setBusy('remove'); try { await connections.remove(conn.id); onRemoved(); } catch (e) { setMsg({ ok: false, text: ipcError(e) }); } finally { setBusy(''); } })()}>Удалить</button>
              <button className="btn sm" onClick={() => setConfirmRemove(false)}>Нет</button>
            </>
          : <button className="link-btn danger" onClick={() => setConfirmRemove(true)}>удалить подключение</button>)}
        <span className="spacer" />
        {managed && !byPassword && <button className="btn" disabled={!valid || busy !== ''} onClick={() => void test()}>{busy === 'test' ? 'Проверяю…' : 'Проверить'}</button>}
        <button className="btn primary" disabled={!valid || busy !== ''} onClick={() => void save()}>{busy === 'key' ? 'Ставлю ключ…' : conn ? 'Сохранить' : 'Подключить'}</button>
      </div>
    </div>
  );
}

function LocalLink({ conn }: { conn: Conn }) {
  const ipcM = window.perimeterIPC;
  return (
    <div className="conn-form">
      <label className="acct-row acct-check">
        <input type="checkbox" checked={conn.enabled} onChange={(e) => connections.setLocalEnabled(e.target.checked)} />
        <span>Запускать supervisor на этом компьютере вместе с приложением</span>
      </label>
      <div className="dim acct-note">Адрес: <span className="mono">{conn.wsUrl}</span>{conn.status ? ` · ${conn.status}` : ''}</div>
      {ipcM && conn.enabled && (
        <div className="conn-form-actions">
          <button className="btn sm" onClick={() => void (async () => { await ipcM.stopLocalSupervisor(); await ipcM.startLocalSupervisor(); })()}>Перезапустить</button>
        </div>
      )}
    </div>
  );
}

export function SettingsDialog({ clients, initial, composerStyle, onComposerStyle, onClose }: {
  clients: ClientSet;
  /** открыть сразу на подключении / «Добавить подключение» */
  initial?: EnvId | 'add';
  composerStyle: ComposerStyle;
  onComposerStyle: (v: ComposerStyle) => void;
  onClose: () => void;
}) {
  useEscape(onClose);
  const [page, setPage] = useState<Page>(initial === 'add' ? { kind: 'add' } : initial ? { kind: 'conn', id: initial } : { kind: 'general' });
  const [tab, setTab] = useState<ConnTab>('link');
  const [, tick] = useState(0);
  useEffect(() => connections.subscribe(() => tick((t) => t + 1)), []);
  const list = [...connections.list.filter((c) => c.kind === 'vps'), ...connections.list.filter((c) => c.kind === 'local')];
  const conn = page.kind === 'conn' ? connections.get(page.id) : undefined;
  const live = conn ? clients.get(conn.id).status === 'live' : false;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal settings two-pane" role="dialog" aria-label="Настройки" onMouseDown={(e) => e.stopPropagation()}>
        <nav className="st-nav">
          <div className="modal-title">Настройки</div>
          <button className={`st-nav-item ${page.kind === 'general' ? 'on' : ''}`} onClick={() => setPage({ kind: 'general' })}><Icon name="settings" /> Общие</button>
          <button className={`st-nav-item ${page.kind === 'env' ? 'on' : ''}`} onClick={() => setPage({ kind: 'env' })}><Icon name="gauge" /> Окружение</button>
          <div className="st-nav-title">Подключения</div>
          {list.map((c) => {
            const cl = clients.get(c.id);
            const dot = !c.enabled ? 'off' : cl.status === 'live' ? 'green' : cl.status === 'connecting' ? 'yellow' : 'red';
            return (
              <button key={c.id} className={`st-nav-item ${page.kind === 'conn' && page.id === c.id ? 'on' : ''}`} onClick={() => { setPage({ kind: 'conn', id: c.id }); setTab('link'); }}>
                <Icon name={c.kind === 'vps' ? 'server' : 'laptop'} /> <span className="st-nav-name">{c.name}</span>
                <span className={`dot dot-${dot}`} />
              </button>
            );
          })}
          <button className={`st-nav-item add ${page.kind === 'add' ? 'on' : ''}`} onClick={() => setPage({ kind: 'add' })}><Icon name="plus" /> Добавить подключение</button>
        </nav>
        <div className="st-body">
          {page.kind === 'general' && <General composerStyle={composerStyle} onComposerStyle={onComposerStyle} />}
          {page.kind === 'env' && <EnvPage clients={clients} conns={list} />}
          {page.kind === 'add' && (
            <>
              <h3 className="st-h">Новое подключение</h3>
              <p className="dim st-sub">Сервер (VPS), где будут жить сессии. Хватит адреса и пароля, который дал хостер: приложение положит туда свой ключ, поставит supervisor кнопкой ниже и покажет его сессии отдельной секцией.</p>
              <ConnForm onSaved={(id) => { setPage({ kind: 'conn', id }); setTab('link'); }} />
            </>
          )}
          {page.kind === 'conn' && conn && (
            <>
              <h3 className="st-h">
                <Icon name={conn.kind === 'vps' ? 'server' : 'laptop'} /> {conn.name}
                <span className={`st-status ${live ? 'ok-text' : 'dim'}`}>{!conn.enabled ? 'выключено' : live ? 'на связи' : conn.status || 'подключаюсь…'}</span>
                {conn.kind === 'vps' && (
                  <label className="st-toggle">
                    <input type="checkbox" checked={conn.enabled} onChange={(e) => void connections.update(conn.id, { enabled: e.target.checked })} /> включено
                  </label>
                )}
              </h3>
              <div className="seg env-seg st-tabs" role="tablist">
                {([['link', 'Подключение'], ['accounts', 'Аккаунты и модели'], ['mcp', 'MCP'], ['projects', 'Проекты'], ['keys', conn.kind === 'vps' ? 'С сервера' : 'Ключи'], ['migrate', 'Переезд']] as const).map(([id, label]) => (
                  <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>
                ))}
              </div>
              {tab === 'link' && (conn.kind === 'local'
                ? <LocalLink conn={conn} />
                : (
                  <>
                    <ConnForm key={conn.id} conn={conn} onSaved={() => undefined} onRemoved={() => setPage({ kind: 'general' })} />
                    {connections.managed && <ServerInstall key={`srv-${conn.id}`} conn={conn} />}
                  </>
                ))}
              {tab === 'accounts' && <AccountsSettings clients={clients} envs={[conn.id]} initialEnv={conn.id} />}
              {tab === 'mcp' && <McpSettings client={clients.get(conn.id)} />}
              {tab === 'projects' && <ProjectsSettings clients={clients} envs={[conn.id]} initialEnv={conn.id} />}
              {tab === 'keys' && <ServerKeys key={`keys-${conn.id}`} client={clients.get(conn.id)} local={conn.kind === 'local'} />}
              {tab === 'migrate' && <MigrateTab key={`mig-${conn.id}`} clients={clients} conns={list} here={conn.id} />}
            </>
          )}
          {page.kind === 'conn' && !conn && <p className="dim">Подключение «{envLabel(page.id)}» удалено.</p>}
          <div className="modal-actions st-actions">
            <button className="btn primary" onClick={onClose}>Готово</button>
          </div>
        </div>
      </div>
    </div>
  );
}
