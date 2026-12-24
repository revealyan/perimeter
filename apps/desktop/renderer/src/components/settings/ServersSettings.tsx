// Настройки → «Серверы» («Смесь», экран 07): все серверы на одной странице — слева списком (связь, версия
// supervisor, счётчик сессий), справа выбранный: версия и откат, возможности по строкам (недостающее — кнопкой),
// ключи и GitHub, переезд и чистка. «Новый сервер» (экран 10): адрес и пароль один раз, справа — план из шести
// шагов, который обновляется по ходу. Само ничего не ставит — только по кнопке (решение владельца 13.11).
import { useEffect, useRef, useState } from 'react';
import type { ClientSet, EnvId, SupervisorClient } from '../../supervisor';
import { connections, ipc, type Conn } from '../../connections';
import { FEATURES, describeServer, featuresNeedConfirm, packagesLine, type FeatureId, type ServerStatus } from '../../lib/serverInstallModel';
import { STEPS, initialSteps, markStep, stepNumber, stepOfLine, type StepId, type StepState } from '../../lib/serverSteps';
import { ServerUninstall } from '../ServerUninstall';
import { ServerDetailV2 } from './ServerDetailV2';
import { ServerKeys } from '../ServerKeys';
import { SessionsSettings } from './SessionsSettings';
import { PublicAddress } from './PublicAddress';
import { Button } from '../ds/kit';
import { Icon, type IconName } from '../Icon';
import { ConnForm, LocalLink, LocalV2Link, TransportPicker, ipcError } from './ConnForm';

const FEAT_ICON: Record<FeatureId, IconName> = { git: 'gitBranch', terminal: 'terminal', browser: 'globe', docker: 'binary' };
/** короткая подпись строки возможности (полная — в подсказке) */
const FEAT_SHORT: Record<FeatureId, string> = {
  git: 'панели «Файлы» и ключ проектов',
  terminal: 'настоящий pty в панели',
  browser: 'chromium + xvfb',
  docker: 'rootless под пользователем службы',
};
const TONE = { ok: 'ok-text', warn: 'warn-text', err: 'err-text', dim: 'dim' } as const;

const errText = (e: unknown): string => {
  const t = e instanceof Error ? e.message : String(e);
  const i = t.lastIndexOf('Error: ');
  return i >= 0 ? t.slice(i + 7) : t;
};

/** «:8791» из ws://127.0.0.1:8791 */
function portOf(url: string): string {
  try { return `:${new URL(url).port}`; } catch { return ''; }
}

/** Perimeter v2 на новом сервере: что произойдёт — по шагам; установка — сама после входа ключом, остальное — кнопками. */
const V2_STEPS: Array<{ id: 'key' | 'install' | 'public' | 'pair'; title: string; detail: string }> = [
  { id: 'key', title: 'Ключ приложения', detail: 'пароль один раз → на сервере ключ этого приложения' },
  { id: 'install', title: 'Установка Perimeter v2', detail: 'релиз с GitHub Releases, systemd-службы, свой Node, Claude Code, Caddy — само' },
  { id: 'public', title: 'Публичный доступ и сертификат', detail: 'свой домен или автоматически <имя>.<адрес>.sslip.io — Let’s Encrypt' },
  { id: 'pair', title: 'Телефон по QR', detail: 'в настройках сервера: QR и код сверки здесь, подтверждение кнопкой' },
];

export function NewServer({ onDone, onCancel, onAccounts, onOpenConsole }: { onDone: (id: EnvId) => void; onCancel: () => void; onAccounts: (id: EnvId) => void; /** v2: «Готово — к серверу» сразу открывает пульт v2 в рабочей области */ onOpenConsole?: (id: EnvId) => void }) {
  const ipcM = window.perimeterIPC;
  const managed = connections.managed;
  const [f, setF] = useState({ host: '', port: '', user: 'root', name: '' });
  // что ставить: Perimeter v2 (новое) или supervisor беты (как сейчас на проде)
  const [product, setProduct] = useState<'v2' | 'beta'>('v2');
  const [svc, setSvc] = useState('perimeter');
  const [domain, setDomain] = useState('');
  const [v2steps, setV2steps] = useState<Record<'key' | 'install' | 'public' | 'pair', StepState>>({ key: 'wait', install: 'wait', public: 'wait', pair: 'wait' });
  const [password, setPassword] = useState('');
  // новый сервер: по умолчанию — пароль один раз (приложение само положит свой ключ); «мой ключ уже на сервере» — как раньше
  const [auth, setAuth] = useState<'password' | 'key'>(() => (connections.canSetupKey ? 'password' : 'key'));
  const [privateKey, setPrivateKey] = useState('');
  const [busy, setBusy] = useState<'' | 'key' | 'add' | 'install' | 'docker' | 'status'>('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [connId, setConnId] = useState<EnvId | null>(null);
  const [steps, setSteps] = useState<Record<StepId, StepState>>(initialSteps);
  const [st, setSt] = useState<ServerStatus | null>(null);
  const [v2, setV2] = useState<PerimeterV2Status | null>(null);
  const [user, setUser] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [log]);
  const set = (patch: Partial<typeof f>) => { setF({ ...f, ...patch }); setMsg(null); };
  const valid = managed ? f.host.trim() !== '' && f.user.trim() !== '' && (auth === 'key' || password !== '') && (product !== 'v2' || svc.trim() !== '') : false;

  /** Perimeter v2: установка одной командой сразу после входа ключом («там всё само установится»). */
  const installV2 = async (id: EnvId, withDomain?: string, sslip = false) => {
    if (!ipcM?.v2Install) return;
    setBusy('install'); setLog([]); setMsg(null); setV2steps((s) => ({ ...s, install: 'run' }));
    try {
      const r = await ipcM.v2Install(id, { ...(sslip ? { sslip: true } : withDomain ? { domain: withDomain } : {}), serviceUser: svc.trim() });
      setMsg({ ok: r.ok, text: r.message });
      if (r.ok) setV2steps((s) => ({ ...s, install: 'done', public: r.domain ? 'done' : 'wait' }));
    } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(''); void refresh(id); }
  };

  const refresh = async (id: EnvId) => {
    try {
      if (product === 'v2') { if (ipcM?.v2Status) setV2(await ipcM.v2Status(id)); return; }
      if (!ipcM?.serverStatus) return;
      const s = await ipcM.serverStatus(id); setSt(s); if (s.serviceUser) setUser((u) => u || s.serviceUser || '');
    } catch { /* статус — по кнопке */ }
  };
  useEffect(() => ipcM?.onServerLog?.((m) => {
    if (m.connId !== connId) return;
    setLog((l) => [...l.slice(-300), m.line]);
    const step = stepOfLine(m.line);
    if (step) setSteps((s) => markStep(s, step));
  }), [connId, ipcM]);

  /** Пароль → ключ приложения на сервере → подключение в списке. */
  const connect = async () => {
    setMsg(null);
    let key = privateKey || undefined;
    setBusy('key');
    if (auth === 'password') {
      try {
        const r = await connections.setupKey!({ host: f.host.trim(), user: f.user.trim(), password, ...(f.port ? { port: Number(f.port) } : {}) });
        if (!r.ok || !r.privateKeyPath) { setMsg({ ok: false, text: r.message }); setBusy(''); return; }
        key = r.privateKeyPath;
        setPassword('');
      } catch (e) { setMsg({ ok: false, text: ipcError(e) }); setBusy(''); return; }
    }
    setSteps((s) => ({ ...s, key: 'done', user: 'run' }));
    setBusy('add');
    try {
      const c = await connections.add({
        name: f.name.trim() || f.host.trim(), host: f.host.trim(), user: f.user.trim(), ...(f.port ? { port: Number(f.port) } : {}), ...(key ? { privateKey: key } : {}),
        product, ...(product === 'v2' ? { serviceUser: svc.trim() } : {}),
      });
      setConnId(c.id);
      if (product === 'v2') { setV2steps((s) => ({ ...s, key: 'done' })); await installV2(c.id, domain.trim() || undefined); return; }
      await refresh(c.id);
    } catch (e) { setMsg({ ok: false, text: ipcError(e) }); } finally { setBusy(''); }
  };
  const install = async () => {
    if (!connId || !ipcM?.serverInstall) return;
    setBusy('install'); setLog([]); setMsg(null); setSteps((s) => markStep(s, 'user'));
    try {
      const r = await ipcM.serverInstall(connId, st?.mode === 'system' ? user.trim() : undefined);
      setMsg({ ok: r.ok, text: r.message });
      if (r.ok) setSteps((s) => ({ ...s, user: 'done', packages: 'done', supervisor: 'done' }));
    } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(''); if (connId) void refresh(connId); }
  };
  const docker = async () => {
    if (!connId || !ipcM?.serverFeature) return;
    setBusy('docker'); setMsg(null); setSteps((s) => ({ ...s, docker: 'run' }));
    try {
      const r = await ipcM.serverFeature(connId, 'docker');
      setMsg({ ok: r.ok, text: r.message });
      if (r.ok) setSteps((s) => ({ ...s, docker: 'done' }));
    } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(''); if (connId) void refresh(connId); }
  };
  const pickKey = async () => { const k = await ipc()?.pickKeyFile?.(); if (k) setPrivateKey(k); };

  if (connId && product === 'v2') {
    return (
      <div className="sv-new">
        <div className="spage-lead">
          <h3>Новый сервер <span className="dim mono">{f.host}</span> <span className="ui-pill">v2</span></h3>
          <p className="dim">Ключ приложен, подключение в списке слева. Perimeter v2 ставится сам — одной командой; ход установки справа.</p>
        </div>
        <div className="sv-new-grid">
          <div className="ui-card sv-plan">
            <div className="ui-h"><span>Что произойдёт</span><span className="n">план обновляется по ходу</span></div>
            <ol className="sv-steps">
              {V2_STEPS.map((s, i) => {
                const state = v2steps[s.id];
                return (
                  <li key={s.id} className={`sv-step is-${state}`}>
                    <span className="sv-step-n">{state === 'done' ? <Icon name="check" size={12} /> : i + 1}</span>
                    <span className="sv-step-body"><b>{s.title}</b><span className="dim">{s.detail}</span></span>
                    {state === 'run' && <span className="ui-pill run">идёт</span>}
                    {state === 'done' && <span className="ui-pill ok">готово</span>}
                  </li>
                );
              })}
            </ol>
          </div>
          <div className="sv-new-side">
            {v2steps.install === 'done' && !v2?.url && (
              <div className="sv-new-actions">
                <div className="dim sv-line">Без публичного адреса пульт открывается только через ssh (в этом приложении — уже работает). Для телефона — включите:</div>
                <label className="field"><span>Свой домен (A-запись на {f.host})</span><input className="mono" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="perimeter.example.com" spellCheck={false} /></label>
                <Button variant="primary" disabled={busy !== '' || domain.trim() === ''} onClick={() => void installV2(connId, domain.trim())}>{busy === 'install' ? 'Выпускаю сертификат…' : 'Свой домен'}</Button>
                <Button disabled={busy !== ''} onClick={() => void installV2(connId, undefined, true)} data-tip="Бесплатный адрес <имя>.<адрес>.sslip.io; сертификат Let's Encrypt выпускается сам">{busy === 'install' ? 'Выпускаю сертификат…' : 'Автоматически (sslip.io)'}</Button>
              </div>
            )}
            {v2?.url && <div className="ok-text acct-note">Пульт: <span className="mono">{v2.url}</span> — телефон спаривается по QR в настройках сервера.</div>}
            {msg && <div className={`${msg.ok ? 'ok-text' : 'err-text'} acct-note`} role="status">{msg.text}</div>}
            {log.length > 0 && <pre ref={logRef} className="srv-log mono">{log.join('\n')}</pre>}
          </div>
        </div>
        <div className="spage-foot">
          <span className={`ui-pill ${v2steps.install === 'done' ? 'ok' : 'run'}`}><span className={`dot ${v2steps.install === 'done' ? 'dot-green' : 'dot-amber'}`} />{v2steps.install === 'done' ? 'установлено' : busy === 'install' ? 'ставится…' : 'ожидание'}</span>
          <span className="spacer" />
          <Button onClick={onCancel}>К списку</Button>
          <Button variant="primary" disabled={busy !== ''} onClick={() => (onOpenConsole ? onOpenConsole(connId) : onDone(connId))}>Готово — к серверу</Button>
        </div>
      </div>
    );
  }

  if (connId) {
    const installed = st ? describeServer(st) : null;
    const n = stepNumber(steps);
    const current = STEPS[n - 1]!;
    const dockerMissing = st?.features?.docker?.state === 'missing';
    return (
      <div className="sv-new">
        <div className="spage-lead">
          <h3>Новый сервер <span className="dim mono">{f.host}</span></h3>
          <p className="dim">Ключ приложен, подключение в списке слева. Дальше — по шагам, каждый своей кнопкой.</p>
        </div>
        <div className="sv-new-grid">
          <div className="ui-card sv-plan">
            <div className="ui-h"><span>Что произойдёт</span><span className="n">план обновляется по ходу</span></div>
            <ol className="sv-steps">
              {STEPS.map((s, i) => {
                const state = steps[s.id];
                return (
                  <li key={s.id} className={`sv-step is-${state}`}>
                    <span className="sv-step-n">{state === 'done' ? <Icon name="check" size={12} /> : i + 1}</span>
                    <span className="sv-step-body"><b>{s.title}</b><span className="dim">{s.detail}</span></span>
                    {s.id === 'docker' && state === 'wait' && installed && dockerMissing && <Button disabled={busy !== ''} onClick={() => void docker()}>{busy === 'docker' ? 'Ставлю…' : 'Поставить'}</Button>}
                    {s.id === 'docker' && state === 'wait' && installed && !dockerMissing && <span className="ui-pill ok">есть</span>}
                    {s.id === 'account' && <Button variant="ghost" onClick={() => onAccounts(connId)}>Аккаунты и модели →</Button>}
                    {state === 'run' && <span className="ui-pill run">идёт</span>}
                    {state === 'done' && s.id !== 'account' && <span className="ui-pill ok">готово</span>}
                  </li>
                );
              })}
            </ol>
          </div>
          <div className="sv-new-side">
            {installed && !installed.askUser && installed.primary && steps.supervisor !== 'done' && (
              <div className="sv-new-actions">
                <div className={`${TONE[installed.tone]} sv-line`}>{installed.text}</div>
                {installed.notes.map((x) => <div key={x} className="warn-text acct-note">{x}</div>)}
                <Button variant="primary" disabled={busy !== '' || st?.installing === true} onClick={() => void install()}>{busy === 'install' ? 'Ставлю…' : installed.primary}</Button>
              </div>
            )}
            {installed && installed.askUser && steps.supervisor !== 'done' && (
              <div className="sv-new-actions">
                <div className={`${TONE[installed.tone]} sv-line`}>{installed.text}</div>
                <label className="field srv-user">
                  <span>Пользователь службы (вход под root, а supervisor работает под обычным пользователем)</span>
                  <input className="mono" value={user} onChange={(e) => setUser(e.target.value)} placeholder="например, perimeter" spellCheck={false} />
                </label>
                <Button variant="primary" disabled={busy !== '' || user.trim() === ''} onClick={() => void install()}>{busy === 'install' ? 'Ставлю…' : installed.primary}</Button>
              </div>
            )}
            {installed && steps.supervisor === 'done' && <div className="ok-text acct-note">{installed.text}</div>}
            {msg && <div className={`${msg.ok ? 'ok-text' : 'err-text'} acct-note`} role="status">{msg.text}</div>}
            {log.length > 0 && <pre ref={logRef} className="srv-log mono">{log.join('\n')}</pre>}
          </div>
        </div>
        <div className="spage-foot">
          <span className="ui-pill run"><span className="dot dot-green" />Шаг {n} из {STEPS.length}{steps[current.id] !== 'done' ? ` · ${current.title.toLowerCase()}` : ' — готово'}</span>
          <span className="spacer" />
          <Button onClick={onCancel}>К списку</Button>
          <Button variant="primary" onClick={() => onDone(connId)}>Готово — к серверу</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="sv-new">
      <div className="spage-lead">
        <h3>Новый сервер</h3>
        <p className="dim">Пароль нужен один раз: приложение положит свой ключ и дальше ходит им. Системное ставится под root, агент работает под пользоватателем службы без sudo.</p>
      </div>
      <div className="sv-new-grid">
        <div className="ui-card">
          <div className="ui-h"><span>Подключение</span></div>
          <div className="seg env-seg conn-auth" role="radiogroup" aria-label="Что поставить на сервере">
            <button type="button" role="radio" aria-checked={product === 'v2'} className={product === 'v2' ? 'on' : ''} onClick={() => { setProduct('v2'); setMsg(null); }}>Perimeter v2</button>
            <button type="button" role="radio" aria-checked={product === 'beta'} className={product === 'beta' ? 'on' : ''} onClick={() => { setProduct('beta'); setMsg(null); }} data-tip="Supervisor беты — как на текущем проде">supervisor (бета)</button>
          </div>
          {managed ? (
            <>
              <div className="field-row">
                <label className="field grow2"><span>Адрес</span><input className="mono" value={f.host} onChange={(e) => set({ host: e.target.value })} placeholder="185.119.17.115 или имя" autoFocus spellCheck={false} /></label>
                <label className="field"><span>Порт</span><input className="mono" value={f.port} onChange={(e) => set({ port: e.target.value })} placeholder="22" /></label>
              </div>
              <div className="field-row">
                <label className="field"><span>Пользователь</span><input className="mono" value={f.user} onChange={(e) => set({ user: e.target.value })} spellCheck={false} /></label>
                {auth === 'password'
                  ? <label className="field"><span>Пароль</span><input type="password" autoComplete="off" value={password} onChange={(e) => { setPassword(e.target.value); setMsg(null); }} spellCheck={false} /></label>
                  : <label className="field"><span>Ключ ssh</span><span className="field-inline"><input className="mono" value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} placeholder="пусто — ssh-agent и ~/.ssh/id_*" spellCheck={false} /><button type="button" className="btn sm" onClick={() => void pickKey()}><Icon name="folder" size={12} /></button></span></label>}
              </div>
              <label className="field"><span>Имя</span><input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="velohost-xxl" /></label>
              {product === 'v2' && f.user.trim() === 'root' && (
                <label className="field"><span>Пользователь службы (вход под root, службы работают под обычным пользователем)</span><input className="mono" value={svc} onChange={(e) => setSvc(e.target.value)} placeholder="perimeter" spellCheck={false} /></label>
              )}
              {product === 'v2' && (
                <label className="field"><span>Домен для телефона (необязательно; пусто — потом кнопкой, в том числе автоматически)</span><input className="mono" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="perimeter.example.com" spellCheck={false} /></label>
              )}
              {connections.canSetupKey && (
                <div className="seg env-seg conn-auth" role="radiogroup" aria-label="Как войти">
                  <button type="button" role="radio" aria-checked={auth === 'password'} className={auth === 'password' ? 'on' : ''} onClick={() => { setAuth('password'); setMsg(null); }}>Пароль</button>
                  <button type="button" role="radio" aria-checked={auth === 'key'} className={auth === 'key' ? 'on' : ''} onClick={() => { setAuth('key'); setPassword(''); setMsg(null); }}>Мой ssh-ключ уже на сервере</button>
                </div>
              )}
            </>
          ) : (
            <p className="dim">На стенде без Electron серверы не подключаются — откройте приложение.</p>
          )}
          {msg && <div className={`${msg.ok ? 'ok-text' : 'err-text'} acct-note`} role="status">{msg.text}</div>}
          <Button variant="primary" full icon="lock" disabled={!valid || busy !== ''} onClick={() => void connect()}>
            {busy === 'key' ? 'Вхожу и кладу ключ…' : busy === 'add' ? 'Подключаю…' : busy === 'install' ? 'Ставлю Perimeter v2…' : product === 'v2' ? 'Подключиться и поставить' : 'Подключиться ключом'}
          </Button>
        </div>
        <div className="ui-card sv-plan">
          <div className="ui-h"><span>Что произойдёт</span><span className="n">план обновляется по ходу</span></div>
          <ol className="sv-steps">
            {product === 'v2' && V2_STEPS.map((s, i) => (
              <li key={s.id} className="sv-step is-wait">
                <span className="sv-step-n">{i + 1}</span>
                <span className="sv-step-body"><b>{s.title}</b><span className="dim">{s.detail}</span></span>
              </li>
            ))}
            {product === 'beta' && STEPS.map((s, i) => (
              <li key={s.id} className="sv-step is-wait">
                <span className="sv-step-n">{i + 1}</span>
                <span className="sv-step-body"><b>{s.title}</b><span className="dim">{s.detail}</span></span>
              </li>
            ))}
          </ol>
        </div>
      </div>
      <div className="spage-foot">
        <span className="spacer" />
        <Button onClick={onCancel}>Отмена</Button>
      </div>
    </div>
  );
}

// ─── выбранный сервер: версия, возможности, ключи, действия ────────────────

/** «Этот компьютер» на v2 (Э2-3): не сервер — ни ssh, ни установщика; статус хоста и хаба из main, продукт, «Открыть пульт». */
function LocalV2Detail({ conn, onOpenConsole }: { conn: Conn; onOpenConsole?: () => void }) {
  return (
    <div className="sv-detail sv2" aria-label={conn.name}>
      <div className="sv-detail-head">
        <h3>{conn.name} <span className="ui-pill">v2</span></h3>
        <span className="dim mono sv-addr">{conn.wsUrl ?? 'хаб не запущен'}</span>
      </div>
      <LocalV2Link conn={conn} {...(onOpenConsole ? { onOpenConsole } : {})} />
    </div>
  );
}

/**
 * Подключение удалили из настроек: в селекторе и карточках остаётся первый из оставшихся серверов (он же —
 * «Этот компьютер», если VPS был последним), пусто — форма нового.
 */
export function nextServerAfterRemove(remaining: Conn[]): EnvId | 'new' {
  return remaining[0]?.id ?? 'new';
}

function ServerDetail({ conn, client, st, onRefresh, onMigrate, onAccounts, onRemoved }: { conn: Conn; client: SupervisorClient; st: ServerStatus | null; onRefresh: () => void; onMigrate: () => void; onAccounts: () => void; onRemoved: () => void }) {
  const ipcM = window.perimeterIPC;
  const [busy, setBusy] = useState<'' | 'install' | 'rollback' | 'packages' | 'features' | 'feat'>('');
  const [log, setLog] = useState<string[]>([]);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [user, setUser] = useState(conn.serviceUser ?? '');
  /** вторая кнопка при идущих ходах: «Всё равно …» */
  const [confirm, setConfirm] = useState<'' | 'install' | 'rollback' | 'features'>('');
  /** открыто: «Параметры подключения» / «Убрать Perimeter с сервера» */
  const [edit, setEdit] = useState(false);
  const [uninstall, setUninstall] = useState(false);
  /** автообновление supervisor'а на этом сервере (main): ждёт конца ходов / обновляется; конец — статус заново */
  const [auto, setAuto] = useState<{ state: string; message?: string } | null>(null);
  useEffect(() => ipcM?.onServerUpdate?.((e) => {
    if (e.connId !== conn.id) return;
    if (e.state === 'done' || e.state === 'failed') { setAuto(null); onRefresh(); return; }
    setAuto({ state: e.state, message: e.message });
  }), [conn.id, ipcM]); // eslint-disable-line react-hooks/exhaustive-deps
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [log]);
  useEffect(() => ipcM?.onServerLog?.((m) => { if (m.connId === conn.id) setLog((l) => [...l.slice(-300), m.line]); }), [conn.id, ipcM]);

  const v = st ? describeServer(st) : null;
  const run = async (kind: 'install' | 'rollback' | 'packages'): Promise<void> => {
    if (!ipcM || !st) return;
    if (kind !== 'packages' && (st.busy ?? 0) > 0 && confirm !== kind) { setConfirm(kind); return; }
    setConfirm('');
    setBusy(kind);
    setLog([]);
    setResult(null);
    try {
      const r = kind === 'install'
        ? await ipcM.serverInstall!(conn.id, st.mode === 'system' ? user.trim() : undefined)
        : kind === 'rollback'
          ? await ipcM.serverRollback!(conn.id)
          : await ipcM.serverPackages!(conn.id, st.packagesMissing ?? []);
      setResult({ ok: r.ok, text: r.message });
    } catch (e) {
      setResult({ ok: false, text: errText(e) });
    } finally {
      setBusy('');
      onRefresh();
    }
  };
  /** Поставить одну возможность (кнопка в строке); терминал перезапустит supervisor — при ходах спрашиваем */
  const runFeature = async (id: FeatureId): Promise<void> => {
    if (!st || !ipcM?.serverFeature) return;
    if (featuresNeedConfirm(st, [id]) && confirm !== 'features') { setConfirm('features'); return; }
    setConfirm('');
    setBusy('feat');
    setLog([]);
    setResult(null);
    try {
      const f = FEATURES.find((x) => x.id === id)!;
      setLog((l) => [...l, `── ${f.label}`]);
      const r = await ipcM.serverFeature(conn.id, id);
      setResult({ ok: r.ok, text: r.ok ? `Готово: ${f.label}` : `${f.label}: ${r.message}` });
    } catch (e) {
      setResult({ ok: false, text: errText(e) });
    } finally {
      setBusy('');
      onRefresh();
    }
  };
  const label = (kind: 'install' | 'rollback', text: string): string => {
    if (busy === kind) return kind === 'install' ? 'Ставлю…' : 'Откатываю…';
    return confirm === kind ? `Всё равно: ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
  };
  const version = st?.running || st?.current;
  const addr = conn.kind === 'vps' ? [conn.host, conn.user, 'perimeter.service'].filter(Boolean).join(' · ') : conn.wsUrl ?? '';

  return (
    <div className="sv-detail" aria-label={conn.name}>
      <div className="sv-detail-head">
        <h3>{conn.name}</h3>
        <span className="dim mono sv-addr">{addr}</span>
      </div>
      {conn.kind === 'local' && <LocalLink conn={conn} />}
      {conn.kind === 'vps' && <TransportPicker conn={conn} />}
      {/* интерфейс (старый | новый) — один на всё приложение, «Настройки → Общие» (владелец 24.12); сервер «без портов» под
          «новым» остаётся в старом — адаптеру нужен порт: сказать словами здесь (в сайдбаре — строка с кнопкой сюда) */}
      {conn.uiBlocked && (
        <div className="dim acct-note" role="status" data-beta-ui-blocked="stdio">
          Интерфейс приложения — «новый», но этот сервер остаётся в старом: транспорту «без портов» хаб-адаптер недоступен. Переключите транспорт на «порт» — пульт откроется в рабочей области.
        </div>
      )}
      {conn.kind === 'vps' && !ipcM?.serverStatus && (
        <div className="dim acct-note">Статус supervisor на сервере — в приложении (тут стенд без Electron).</div>
      )}
      {ipcM?.serverStatus && (
        <>
          <div className="sv-row sv-version">
            <span className="sv-row-label">supervisor</span>
            <span className="sv-row-body">
              <b className="mono">{version ?? '—'}</b>
              {st?.running && st.appVersion && <span className="dim"> — {st.running === st.appVersion ? 'как у приложения' : `у приложения ${st.appVersion}`}</span>}
            </span>
            {st?.managed && st.previous && (
              <Button disabled={busy !== '' || st.installing === true} onClick={() => void run('rollback')} data-tip={`Вернуть прошлая версию ${st.previous}`}>{label('rollback', 'Откатить')}</Button>
            )}
            {v?.primary && (
              <Button variant="primary" disabled={busy !== '' || st?.installing === true || (v.askUser && user.trim() === '')} onClick={() => void run('install')}>{label('install', v.primary)}</Button>
            )}
            <Button variant="ghost" className="icon-only" disabled={busy !== ''} onClick={onRefresh} aria-label="Проверить" data-tip="Проверить, что стоит на сервере"><Icon name="refresh" size={14} /></Button>
          </div>
          {!st && <div className="dim acct-note">смотрю, что стоит на сервере…</div>}
          {v && <div className={`${TONE[v.tone]} sv-line`}>{v.text}</div>}
          {auto && (
            <div className="dim acct-note" role="status">
              {auto.message ?? (auto.state === 'updating' ? 'Обновляю supervisor…' : 'Supervisor обновится сам, когда в сессиях закончатся ходы')}
            </div>
          )}
          {v?.notes.map((n) => <div key={n} className="warn-text acct-note">{n}</div>)}
          {v?.askUser && (
            <label className="field srv-user">
              <span>Пользователь службы (вход под root, а supervisor работает под обычным пользователем)</span>
              <input className="mono" value={user} onChange={(e) => setUser(e.target.value)} placeholder="например, perimeter" spellCheck={false} />
            </label>
          )}
          {confirm !== '' && <div className="conn-form-actions"><button className="btn sm" onClick={() => setConfirm('')}>Не сейчас</button></div>}

          {st?.ok && st.features && st.managed && (
            <div className="sv-caps" aria-label="Возможности сервера">
              {FEATURES.map((f) => {
                const s = st.features?.[f.id];
                if (!s) return null;
                return (
                  <div key={f.id} className={`sv-cap state-${s.state}`}>
                    <Icon name={FEAT_ICON[f.id]} size={16} />
                    <span className="sv-cap-body"><b>{f.label}</b><span className="dim">{FEAT_SHORT[f.id]}</span></span>
                    {s.state === 'manual' && <span className="ui-pill wait" data-tip={s.why}>вручную</span>}
                    {s.state === 'ok' && <span className="ui-pill ok">есть</span>}
                    {s.state === 'missing' && <Button disabled={busy !== ''} onClick={() => void runFeature(f.id)}>{busy === 'feat' ? 'Ставлю…' : 'Поставить'}</Button>}
                    {s.state === 'manual' && s.why && <span className="warn-text sv-cap-why">{s.why}</span>}
                  </div>
                );
              })}
            </div>
          )}
          {st?.ok && !st.features && packagesLine(st) && (
            <div className="conn-form-actions">
              <span className="warn-text acct-note" style={{ flex: 1 }}>{packagesLine(st)}</span>
              {st.pkgManager !== 'none' && (st.packagesMissing?.length ?? 0) > 0 && (
                <button className="btn sm" disabled={busy !== ''} onClick={() => void run('packages')}>{busy === 'packages' ? 'Ставлю пакеты…' : 'Установить недостающее'}</button>
              )}
            </div>
          )}
        </>
      )}
      {/* «сколько живут сессии» (22.12): простои на сервере / на этом компьютере — та же команда через соединение среды;
          с «новым интерфейсом» клиент беты не подключается — «Сколько живут сессии» в настройках пульта («Общие»), ключи — в старом
          (переключатель — «Настройки → Общие», один на всё приложение) */}
      {conn.ui === 'new'
        ? <div className="dim acct-note" data-beta-ui="new">С «новым интерфейсом» (общий переключатель в «Настройки → Общие») клиент беты не подключается: «Сколько живут сессии» — в настройках пульта («Общие»); ключи сервера — переключите интерфейс на «старый».</div>
        : <>
            {/* публичный адрес (23.12): Caddy на сервере (установщик, IPC) и вебхук GitHub (сокет) — только для VPS */}
            {conn.kind === 'vps' && <PublicAddress conn={conn} client={client} st={st} onRefresh={onRefresh} />}
            <SessionsSettings client={client} local={conn.kind === 'local'} />
            <ServerKeys client={client} local={conn.kind === 'local'} />
          </>}
      <div className="sv-actions">
        <Button icon="arrowLeftRight" onClick={onMigrate}>Переехать отсюда…</Button>
        <Button icon="sparkles" variant="ghost" onClick={onAccounts}>Аккаунты и модели</Button>
        {conn.kind === 'vps' && (
          <Button variant={edit ? 'secondary' : 'ghost'} icon="pencil" onClick={() => setEdit(!edit)} aria-expanded={edit}>{edit ? 'Свернуть' : 'Параметры подключения'}</Button>
        )}
        {ipcM?.serverUninstallPlan && ipcM.serverUninstall && conn.kind === 'vps' && (
          <Button variant="danger" icon="archive" onClick={() => setUninstall(!uninstall)} data-tip="После переезда на другой сервер: убрать службу, данные Perimeter и ключ приложения с этого сервера">Убрать Perimeter с этого сервера…</Button>
        )}
      </div>
      {edit && conn.kind === 'vps' && <div className="sv-edit"><ConnForm key={conn.id} conn={conn} onSaved={() => undefined} onRemoved={onRemoved} /></div>}
      {uninstall && <ServerUninstall conn={conn} onRemoved={onRemoved} />}
      {result && <div className={`${result.ok ? 'ok-text' : 'err-text'} acct-note`} role="status">{result.text}</div>}
      {log.length > 0 && <pre ref={logRef} className="srv-log mono">{log.join('\n')}</pre>}
    </div>
  );
}

// ─── страница: список серверов + выбранный ─────────────────────────────────

export function ServersSettings({ clients, conns, selected, onSelect, onMigrate, onAccounts, onOpenConsole }: {
  clients: ClientSet;
  conns: Conn[];
  /** сервер v2: показать его пульт в рабочей области (настройки закрываются) */
  onOpenConsole?: (id: EnvId) => void;
  /** выбранный сервер или 'new' — новый сервер */
  selected: EnvId | 'new';
  onSelect: (id: EnvId | 'new') => void;
  /** «Переехать отсюда…» — вкладка «Переезд» с этим сервером */
  onMigrate: (env: EnvId) => void;
  /** «Аккаунты и модели» — вкладка с этим сервером */
  onAccounts: (env: EnvId) => void;
}) {
  const ipcM = window.perimeterIPC;
  const [sts, setSts] = useState<Partial<Record<EnvId, ServerStatus | null>>>({});
  const list = [...conns.filter((c) => c.kind === 'vps'), ...conns.filter((c) => c.kind === 'local')];
  const refresh = async (id?: EnvId) => {
    if (!ipcM?.serverStatus) return;
    const ids = (id ? [id] : list.filter((c) => c.kind === 'vps').map((c) => c.id)).filter((i) => connections.get(i)?.product !== 'v2');
    for (const i of ids) {
      try { setSts((m) => ({ ...m, [i]: null })); const s = await ipcM.serverStatus(i); setSts((m) => ({ ...m, [i]: s })); } catch (e) { setSts((m) => ({ ...m, [i]: { ok: false, message: errText(e) } })); }
    }
  };
  useEffect(() => { void refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // автообновление supervisor'а (main) кончилось — версия в карточке пересматривается сама (02.12: «висело, что
  // версии разные, пока в сессию не ткнулся» — страница жила со статусом, взятым до обновления)
  useEffect(() => ipcM?.onServerUpdate?.((e) => { if (e.state === 'done' || e.state === 'failed') void refresh(e.connId); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = list.find((c) => c.id === selected);

  if (selected === 'new' || !sel) {
    const back = list[0]?.id;
    return <NewServer onDone={(id) => { void refresh(id); onSelect(id); }} onCancel={() => back && onSelect(back)} onAccounts={onAccounts} {...(onOpenConsole ? { onOpenConsole } : {})} />;
  }
  return (
    <div className="spage-lead">
      <h3>Серверы</h3>
      <p className="dim">Где живут сессии. Вход — ключом приложения, служба supervisor обновляется вместе с приложением.</p>
      <div className="sv-grid">
        <div className="sv-list" role="listbox" aria-label="Серверы">
          {list.map((c) => {
            const cl = clients.get(c.id);
            const live = cl.status === 'live';
            const n = [...cl.sessions.values()].filter((s) => !s.archived).length;
            const st = sts[c.id];
            const v = st ? describeServer(st) : null;
            const ssh = connections.get(c.id)?.status;
            const on = c.id === sel.id;
            const line2 = c.kind === 'vps'
              ? c.product === 'v2'
                ? `${ssh === 'подключён' ? 'ssh ✓' : ssh ? `ssh ${ssh}` : 'ssh'} · Perimeter v2${c.publicDomain ? ` · ${c.publicDomain}` : ''}`
                : `${ssh === 'подключён' ? 'ssh ✓' : ssh ? `ssh ${ssh}` : 'ssh'} · supervisor ${st?.running ?? st?.current ?? (ipcM?.serverStatus ? '…' : cl.serverVersion ?? '—')}${c.ui === 'new' ? ' · новый UI' : c.uiBlocked ? ' · без портов — старый UI' : ''}`
              : c.product === 'v2'
                ? `Perimeter v2 · ${c.status ?? 'не запущен'}`
                : c.ui === 'new'
                  ? `локально · новый UI · хаб ${c.hub?.status ?? 'не запущен'}`
                  : portOf(c.wsUrl ?? '').length > 1 ? `локально · ${portOf(c.wsUrl ?? '')}` : 'локально · без портов';
            return (
              <button key={c.id} type="button" role="option" aria-selected={on} className={`sv-card ${on ? 'on' : ''} ${live ? '' : 'off'}`} onClick={() => onSelect(c.id)}>
                <span className="sv-card-head">
                  <Icon name={c.kind === 'vps' ? 'server' : 'laptop'} size={16} />
                  <span className="sv-card-name">{c.name}</span>
                  <span className="spacer" />
                  <span className="dim">{n} {n === 1 ? 'сессия' : n > 1 && n < 5 ? 'сессии' : 'сессий'}</span>
                </span>
                <span className="sv-card-sub dim">{line2}</span>
                {!live && c.product !== 'v2' && c.ui !== 'new' && <span className="sv-card-sub warn-text">{c.kind === 'vps' ? 'нет связи — сессии на сервере продолжают работать' : `supervisor: ${c.status || 'нет связи'}`}</span>}
                {c.ui === 'new' && c.hub?.status?.startsWith('не запущен') && <span className="sv-card-sub warn-text">хаб: {c.hub.status}</span>}
                {live && v && v.tone !== 'ok' && <span className="sv-card-sub warn-text">{v.text}</span>}
                {live && st?.ok && st.features && Object.values(st.features).some((f) => f?.state === 'manual') && (
                  <span className="sv-card-sub warn-text">{FEATURES.filter((f) => st.features?.[f.id]?.state === 'manual').map((f) => f.label.toLowerCase()).join(', ')} — вручную</span>
                )}
              </button>
            );
          })}
          <button type="button" className="sv-card sv-card-add" onClick={() => onSelect('new')}><Icon name="plus" size={16} /> Подключить сервер</button>
        </div>
        {sel.kind === 'local' && sel.product === 'v2'
          ? <LocalV2Detail key={sel.id} conn={sel} {...(onOpenConsole ? { onOpenConsole: () => onOpenConsole(sel.id) } : {})} />
          : sel.product === 'v2'
            ? <ServerDetailV2 key={sel.id} conn={sel} onRefresh={() => void refresh(sel.id)} onRemoved={() => onSelect(nextServerAfterRemove(list.filter((c) => c.id !== sel.id)))} onOpenConsole={onOpenConsole} />
            : <ServerDetail key={sel.id} conn={sel} client={clients.get(sel.id)} st={sts[sel.id] ?? null} onRefresh={() => void refresh(sel.id)} onMigrate={() => onMigrate(sel.id)} onAccounts={() => onAccounts(sel.id)} onRemoved={() => onSelect(nextServerAfterRemove(list.filter((c) => c.id !== sel.id)))} />}
      </div>
    </div>
  );
}
