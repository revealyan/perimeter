// Форма подключения к серверу (ssh) и строка локального компьютера — из настроек (страница «Серверы»).
import { useState } from 'react';
import type { EnvId } from '../../supervisor';
import { LOCAL, betaUi, connections, ipc, localProduct, localTransport, type BetaUi, type Conn, type ConnInput, type LocalProduct, type Transport } from '../../connections';
import { Icon } from '../Icon';

/** Ошибка из моста Electron приходит с префиксом «Error invoking remote method …: Error: » — показываем суть. */
export function ipcError(e: unknown): string {
  const t = e instanceof Error ? e.message : String(e);
  const i = t.lastIndexOf('Error: ');
  return i >= 0 ? t.slice(i + 7) : t;
}

/** Форма VPS-подключения: добавить новое или поправить существующее. На стенде без Electron — просто адрес ws://. */
export function ConnForm({ conn, onSaved, onRemoved }: { conn?: Conn; onSaved: (id: EnvId) => void; onRemoved?: () => void }) {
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

/**
 * «Транспорт» до supervisor'а (владелец 02.12: «у людей стоят DPI-обходы и всё по пизде идёт»): «порт» — как раньше,
 * локальный TCP-порт с ssh-пробросом; «без портов» — кадры JSON по строкам через канал ssh (VPS) или pipes процесса
 * (этот компьютер), на машине окна нет ни одного слушающего порта. По умолчанию: VPS — порт, локальная среда — stdio.
 */
export function TransportPicker({ conn }: { conn: Conn }) {
  const ipcM = window.perimeterIPC;
  const [err, setErr] = useState('');
  if (!ipcM?.transportOpen) return null; // старое приложение или стенд без моста — выбора нет
  const cur: Transport = conn.transport ?? 'tcp';
  // бета с «новым интерфейсом» (сервер и «этот компьютер») идёт через порт — адаптер подключается к supervisor'у по ws://;
  // «без портов» (кадры окна) ему недоступен
  const needPort = conn.ui === 'new';
  const set = (t: Transport) => {
    setErr('');
    if (conn.kind === 'local') { connections.setLocalTransport(t); return; }
    void ipcM.updateConnection?.(conn.id, { transport: t }).catch((e) => setErr(ipcError(e)));
  };
  const hint = needPort
    ? (conn.kind === 'local'
      ? 'новому интерфейсу нужен порт: адаптер подключается к supervisor’у по ws://127.0.0.1:8791; на старом интерфейсе транспорт вернётся прежним'
      : 'новому интерфейсу нужен транспорт «порт»: адаптер подключается к supervisor’у по локальному порту туннеля; на старом интерфейсе можно вернуть «без портов»')
    : cur === 'stdio'
      ? (conn.kind === 'local' ? 'кадры по строкам процесса — без порта на этом компьютере' : 'кадры по строкам через канал ssh — на этом компьютере нет ни одного порта; нужен supervisor ≥ 0.3.14 («Обновить»)')
      : (conn.kind === 'local' ? 'websocket на 127.0.0.1:8791' : 'локальный порт → ssh-проброс → websocket');
  return (
    <div className="conn-transport">
      <div className="conn-transport-row">
        <span className="dim">Транспорт</span>
        <div className="seg env-seg" role="radiogroup" aria-label="Транспорт">
          <button type="button" role="radio" aria-checked={cur === 'tcp'} className={cur === 'tcp' ? 'on' : ''} onClick={() => set('tcp')}>порт</button>
          <button type="button" role="radio" aria-checked={cur === 'stdio'} className={cur === 'stdio' ? 'on' : ''} disabled={needPort} data-tip={needPort ? 'новому интерфейсу нужен транспорт «порт»' : undefined} onClick={() => set('stdio')}>без портов</button>
        </div>
      </div>
      <div className="dim acct-note">{hint}</div>
      {err && <div className="err-text acct-note" role="alert">{err}</div>}
    </div>
  );
}

export function LocalLink({ conn }: { conn: Conn }) {
  const ipcM = window.perimeterIPC;
  return (
    <div className="conn-form">
      <label className="acct-row acct-check">
        <input type="checkbox" checked={conn.enabled} onChange={(e) => connections.setLocalEnabled(e.target.checked)} />
        <span>Запускать supervisor на этом компьютере вместе с приложением</span>
      </label>
      <LocalProductPicker />
      <TransportPicker conn={conn} />
      <div className="dim acct-note">{conn.transport === 'stdio' ? 'Канал' : 'Адрес'}: <span className="mono">{conn.wsUrl}</span>{conn.status ? ` · ${conn.status}` : ''}</div>
      {ipcM && conn.enabled && (
        <div className="conn-form-actions">
          <button className="btn sm" onClick={() => void (async () => { await ipcM.stopLocalSupervisor(); await ipcM.startLocalSupervisor(localTransport()); })()}>Перезапустить</button>
        </div>
      )}
    </div>
  );
}

/**
 * «Этот компьютер»: бета (supervisor — панели, проекты, переезд), бета с «новым интерфейсом» (тот же supervisor, пульт
 * v2 в рабочей области на хабе-адаптере — Н2) или Perimeter v2 (хост движков и хаб — процессы приложения, сессии — в
 * пульте v2; инструментов беты в пульте пока нет, поэтому по умолчанию бета). Переключение останавливает одно и запускает
 * другое (connections.setLocalProduct / setBetaUi). Только с мостом: на стенде без Electron и в старом приложении выбора
 * нет; «новый интерфейс» — только если мост умеет хаб-адаптер.
 */
export function LocalProductPicker() {
  const ipcM = window.perimeterIPC;
  const [err, setErr] = useState('');
  if (!ipcM?.startV2Local) return null;
  const cur = localProduct();
  const ui: BetaUi = cur === 'beta' ? betaUi(LOCAL) : 'old';
  const pick = (next: LocalProduct, nextUi: BetaUi) => {
    setErr('');
    try {
      // на «бету · новый UI» с v2: сначала новый интерфейс (он переключит транспорт на «порт» и поднимет supervisor беты
      // с ним), потом продукт — иначе supervisor стартовал бы дважды (stdio → порт)
      if (next === 'beta' && nextUi === 'new') { connections.setBetaUi(LOCAL, 'new'); connections.setLocalProduct('beta'); }
      else if (next === 'beta') { connections.setLocalProduct('beta'); connections.setBetaUi(LOCAL, 'old'); }
      else connections.setLocalProduct('v2');
    } catch (e) { setErr(ipcError(e)); }
  };
  const hint = cur === 'v2'
    ? 'хост движков и хаб — процессы этого приложения, сессии — в пульте v2 (рабочая область); панелей и проектов беты там пока нет'
    : ui === 'new'
      ? 'тот же supervisor беты, но новый пульт в рабочей области: лента с шагами и дифами, карточки, поиск, колонка; транспорт — «порт» (адаптеру нужен порт)'
      : 'supervisor беты: панели, проекты, переезд — как раньше';
  const newUi = ipcM.startBetaHub !== undefined;
  return (
    <div className="conn-transport conn-product" data-local-product={cur} data-beta-ui={ui}>
      <div className="conn-transport-row">
        <span className="dim">Этот компьютер</span>
        <div className="seg env-seg" role="radiogroup" aria-label="Что запустить на этом компьютере">
          <button type="button" role="radio" aria-checked={cur === 'beta' && ui === 'old'} className={cur === 'beta' && ui === 'old' ? 'on' : ''} onClick={() => pick('beta', 'old')}>бета</button>
          {newUi && <button type="button" role="radio" aria-checked={cur === 'beta' && ui === 'new'} className={cur === 'beta' && ui === 'new' ? 'on' : ''} onClick={() => pick('beta', 'new')}>бета · новый UI</button>}
          <button type="button" role="radio" aria-checked={cur === 'v2'} className={cur === 'v2' ? 'on' : ''} onClick={() => pick('v2', 'old')}>Perimeter v2</button>
        </div>
      </div>
      <div className="dim acct-note">{hint}</div>
      {err && <div className="err-text acct-note" role="alert">{err}</div>}
    </div>
  );
}

/**
 * Интерфейс сервера беты (Н2): «старый» — клиент приложения (сайдбар, лента, панели), «новый» — пульт v2 в рабочей
 * области на хабе-адаптере (процесс приложения, подключается к supervisor'у по туннелю; клиент беты не подключается).
 * Только с мостом к хабу-адаптеру; транспорту «без портов» новый интерфейс недоступен — адаптеру нужен порт.
 */
export function BetaUiPicker({ conn }: { conn: Conn }) {
  const ipcM = window.perimeterIPC;
  const [err, setErr] = useState('');
  if (!ipcM?.startBetaHub || conn.kind !== 'vps' || conn.product === 'v2') return null;
  const cur: BetaUi = betaUi(conn.id);
  const needPort = conn.transport === 'stdio';
  const set = (ui: BetaUi) => {
    setErr('');
    try { connections.setBetaUi(conn.id, ui); } catch (e) { setErr(ipcError(e)); }
  };
  const hub = connections.betaHub(conn.id);
  const hint = cur === 'new'
    ? `новый пульт в рабочей области на хабе-адаптере: хаб — процесс приложения, подключается к supervisor’у по туннелю${hub?.wsUrl ? ` (хаб ${hub.wsUrl})` : ''}; клиент беты не подключается`
    : 'клиент приложения: сайдбар, лента и панели — как раньше';
  return (
    <div className="conn-transport conn-ui" data-beta-ui={cur}>
      <div className="conn-transport-row">
        <span className="dim">Интерфейс</span>
        <div className="seg env-seg" role="radiogroup" aria-label="Интерфейс">
          <button type="button" role="radio" aria-checked={cur === 'old'} className={cur === 'old' ? 'on' : ''} onClick={() => set('old')}>старый</button>
          <button type="button" role="radio" aria-checked={cur === 'new'} className={cur === 'new' ? 'on' : ''} disabled={needPort} data-tip={needPort ? 'новому интерфейсу нужен транспорт «порт»' : undefined} onClick={() => set('new')}>новый</button>
        </div>
      </div>
      <div className="dim acct-note">{hint}{needPort && cur === 'old' ? ' Новому интерфейсу нужен транспорт «порт» (сейчас «без портов»).' : ''}</div>
      {err && <div className="err-text acct-note" role="alert">{err}</div>}
    </div>
  );
}

/** «Этот компьютер» на v2 в настройках: включение, продукт, статус хоста и хаба (из main), запуск / остановка / перезапуск, «Открыть пульт». */
export function LocalV2Link({ conn, onOpenConsole }: { conn: Conn; onOpenConsole?: () => void }) {
  const ipcM = window.perimeterIPC;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const status = conn.status ?? 'не запущен';
  const running = status.startsWith('запущен');
  const starting = status.startsWith('запускается');
  const run = async (what: 'start' | 'stop' | 'restart') => {
    setBusy(true);
    setErr('');
    try {
      if (what === 'start') await ipcM?.startV2Local?.();
      else if (what === 'stop') await ipcM?.stopV2Local?.();
      else { await ipcM?.stopV2Local?.(); await ipcM?.startV2Local?.(); }
    } catch (e) { setErr(ipcError(e)); } finally { setBusy(false); }
  };
  return (
    <div className="conn-form">
      <label className="acct-row acct-check">
        <input type="checkbox" checked={conn.enabled} onChange={(e) => connections.setLocalEnabled(e.target.checked)} />
        <span>Запускать Perimeter v2 на этом компьютере вместе с приложением</span>
      </label>
      <LocalProductPicker />
      <div className={`acct-note ${running ? 'ok-text' : 'warn-text'}`} role="status">Статус: <span className="mono">{status}</span>{conn.version ? <span className="dim"> · версия {conn.version}</span> : null}</div>
      {conn.wsUrl && <div className="dim acct-note">Хаб: <span className="mono">{conn.wsUrl}</span> — пульт в рабочей области подключается к нему сам</div>}
      <div className="dim acct-note">
        Хост движков и хаб — дочерние процессы приложения: данные в папке профиля (<span className="mono">perimeter-v2</span>), порты 8791/8792
        (заняты — соседние свободные). Аккаунт для сессий — вход <span className="mono">claude</span> этого компьютера и профили «Аккаунты и модели»
        (передаются в данные v2 при каждом запуске). Упавший процесс перезапускается сам.
      </div>
      {ipcM?.startV2Local && conn.enabled && (
        <div className="conn-form-actions">
          {!running && !starting && <button className="btn sm primary" disabled={busy} onClick={() => void run('start')}>Запустить</button>}
          <button className="btn sm" disabled={busy || !running} onClick={() => void run('restart')}>Перезапустить</button>
          <button className="btn sm" disabled={busy || !(conn.wsUrl || starting)} onClick={() => void run('stop')}>Остановить</button>
          {onOpenConsole && <><span className="spacer" /><button className="btn sm" onClick={onOpenConsole}><Icon name="appWindow" size={12} /> Открыть пульт</button></>}
        </div>
      )}
      {err && <div className="err-text acct-note" role="alert">{err}</div>}
    </div>
  );
}
