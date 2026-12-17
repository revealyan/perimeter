// Настройки → «Серверы» → сервер Perimeter v2: что стоит (версия, службы, публичный адрес), установка/обновление
// одной командой, «Публичный доступ» (свой домен или автоматически <имя>.<адрес>.sslip.io — Let's Encrypt),
// «Спарить телефон по QR», устройства, уход с сервера. Всё — по ssh подключения, теми же командами, что в README.
import { useEffect, useRef, useState } from 'react';
import type { Conn } from '../../connections';
import { Button } from '../ds/kit';
import { Icon } from '../Icon';
import { PairDialogV2 } from './PairDialogV2';
import { ConnForm, ipcError } from './ConnForm';

type Status = PerimeterV2Status;
type Device = PerimeterV2Device;
type Plan = { base?: string; size?: string; sessions?: boolean; devices?: boolean; always?: string; optional?: string };
type Profile = { name: string; description: string; model: string; envKeys: string[]; transferable: boolean };
type ServerAccount = { name: string; description: string; model: string; models: number };

const ACCESS_TEXT: Record<string, string> = { root: 'вход под root — системные службы', sudo: 'вход с sudo — системные службы', user: 'без root — службы пользователя, порты 80/443 недоступны' };
const ago = (ts?: number): string => {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60_000);
  if (m < 1) return 'только что';
  if (m < 60) return `${m} мин назад`;
  if (m < 60 * 24) return `${Math.round(m / 60)} ч назад`;
  return `${Math.round(m / (60 * 24))} дн назад`;
};

export function ServerDetailV2({ conn, onRefresh, onRemoved, onOpenConsole }: { conn: Conn; onRefresh: () => void; onRemoved: () => void; /** закрыть настройки и показать пульт v2 этого сервера */ onOpenConsole?: (id: string) => void }) {
  const ipcM = typeof window === 'undefined' ? undefined : window.perimeterIPC;
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState<'' | 'install' | 'domain' | 'sslip' | 'account' | 'uninstall' | 'revoke'>('');
  const [log, setLog] = useState<string[]>([]);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [domain, setDomain] = useState('');
  const [sslip, setSslip] = useState('');
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [pair, setPair] = useState(false);
  const [uninstall, setUninstall] = useState<{ plan: Plan; keepData: boolean } | null>(null);
  const [edit, setEdit] = useState(false);
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [profile, setProfile] = useState('');
  const [addProfile, setAddProfile] = useState('');
  /** аккаунты на сервере: по умолчанию и профили (perimeter-v2 account list) */
  const [serverAccounts, setServerAccounts] = useState<{ defaultAccount: boolean; profiles: ServerAccount[] } | null>(null);
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current?.scrollHeight); }, [log]);
  useEffect(() => ipcM?.onServerLog?.((m) => { if (m.connId === conn.id) setLog((l) => [...l.slice(-300), m.line]); }), [conn.id, ipcM]);

  const load = async () => {
    if (!ipcM?.v2Status) return;
    try {
      const s = await ipcM.v2Status(conn.id);
      setSt(s);
      setDevices(s.installed ? (await ipcM.v2Devices?.(conn.id).catch(() => null))?.devices ?? [] : null);
      if (!sslip && ipcM.v2SslipDomain) setSslip((await ipcM.v2SslipDomain(conn.id).catch(() => ({ domain: '' }))).domain);
      // профили аккаунтов этого компьютера — для «Аккаунт для сессий» (один раз; значения env не приходят)
      if (profiles === null && ipcM.v2Profiles) setProfiles((await ipcM.v2Profiles().catch(() => null))?.profiles ?? []);
      if (s.installed && ipcM.v2AccountList) { const a = await ipcM.v2AccountList(conn.id).catch(() => null); setServerAccounts(a?.ok ? { defaultAccount: a.defaultAccount === true, profiles: a.profiles ?? [] } : null); }
    } catch (e) {
      setSt({ ok: false, message: ipcError(e) });
    }
  };
  useEffect(() => { void load(); }, [conn.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (kind: typeof busy, fn: () => Promise<{ ok: boolean; message: string }>): Promise<void> => {
    setBusy(kind); setLog([]); setResult(null);
    try { const r = await fn(); setResult({ ok: r.ok, text: r.message }); } catch (e) { setResult({ ok: false, text: ipcError(e) }); } finally { setBusy(''); await load(); onRefresh(); }
  };
  const install = () => run('install', () => ipcM!.v2Install!(conn.id, {}));
  const ownDomain = () => run('domain', () => ipcM!.v2Install!(conn.id, { domain }));
  const autoDomain = () => run('sslip', () => ipcM!.v2Install!(conn.id, { sslip: true }));
  const uninstallNow = () => run('uninstall', () => ipcM!.v2Uninstall!(conn.id, { keepData: uninstall?.keepData === true }));
  const plan = async () => {
    try {
      const p = await ipcM!.v2UninstallPlan!(conn.id);
      if (!p.ok) { setResult({ ok: false, text: p.message ?? 'не получилось прочитать план' }); return; }
      setUninstall({ plan: p, keepData: false });
    } catch (e) { setResult({ ok: false, text: ipcError(e) }); }
  };
  const revoke = (id: string) => run('revoke', () => ipcM!.v2Revoke!(conn.id, id));
  const sendAccount = () => run('account', () => ipcM!.v2Account!(conn.id, profile));
  const removeAccount = () => run('account', () => ipcM!.v2Account!(conn.id, null));
  const addServerProfile = () => run('account', () => ipcM!.v2Account!(conn.id, { action: 'add', profile: addProfile }));
  const removeServerProfile = (name: string) => run('account', () => ipcM!.v2Account!(conn.id, { action: 'remove', name }));

  const installed = st?.installed === true;
  const url = st?.url || (conn.publicDomain ? `https://${conn.publicDomain}` : '');
  const service = (s: string) => (s === 'active' ? <span className="ui-pill ok">работает</span> : <span className="ui-pill wait">{s || '—'}</span>);

  return (
    <div className="sv-detail sv2" aria-label={conn.name}>
      <div className="sv-detail-head">
        <h3>{conn.name} <span className="ui-pill">v2</span></h3>
        <span className="dim mono sv-addr">{[conn.host, conn.user].filter(Boolean).join(' · ')}</span>
      </div>
      {!ipcM?.v2Status && <div className="dim acct-note">На стенде без Electron серверы не подключаются — откройте приложение.</div>}
      {ipcM?.v2Status && (
        <>
          <div className="sv-row sv-version">
            <span className="sv-row-label">Perimeter v2</span>
            <span className="sv-row-body"><b className="mono">{st?.running || st?.current || (st && !installed ? 'не установлен' : '…')}</b></span>
            {installed && st?.previous && <span className="dim">прежняя {st.previous.replace(/^app\//, '')}</span>}
            <Button variant="ghost" className="icon-only" disabled={busy !== ''} onClick={() => void load()} aria-label="Проверить" data-tip="Проверить, что стоит на сервере"><Icon name="refresh" size={14} /></Button>
            <Button variant="primary" disabled={busy !== '' || st?.installing === true || !st?.ok} onClick={() => void install()}>{busy === 'install' ? 'Ставлю…' : installed ? 'Обновить до новейшего' : 'Установить'}</Button>
            {installed && onOpenConsole && <Button variant="primary" onClick={() => onOpenConsole(conn.id)} data-tip="Пульт v2 этого сервера — в рабочей области; сюда — кнопкой «Сервер» в строке сверху"><Icon name="appWindow" size={14} /> Открыть пульт</Button>}
          </div>
          {!st && <div className="dim acct-note">смотрю, что стоит на сервере…</div>}
          {st && !st.ok && <div className="err-text acct-note" role="alert">{st.message}</div>}
          {st?.ok && !installed && (
            <div className="dim acct-note">
              {st.access ? ACCESS_TEXT[st.access] : ''}. Установка — одна команда: релиз с GitHub Releases, systemd-службы под пользователем <span className="mono">{st.serviceUser}</span>, свой Node, Claude Code, Caddy; данные — <span className="mono">~/.perimeter-v2</span>.
            </div>
          )}
          {installed && st?.ok && (
            <>
              <div className="sv2-services">
                <div className="sv2-service"><span>движки</span>{service(st.active?.host ?? '')}</div>
                <div className="sv2-service"><span>хаб</span>{service(st.active?.hub ?? '')}</div>
                <div className="sv2-service"><span>прокси</span>{st.domain ? service(st.active?.proxy ?? '') : <span className="dim">без домена</span>}</div>
                <div className="sv2-service"><span>автообновление</span>{st.autoupdate ? <span className="ui-pill ok">включено</span> : <span className="dim">выключено</span>}</div>
              </div>

              <div className="sv2-card ui-card">
                <div className="ui-h"><span>Публичный доступ для спаривания с телефоном</span></div>
                {url && <a className="sv2-url mono" href={url} onClick={(e) => { e.preventDefault(); void ipcM.openExternal?.(url); }} data-tip="Открыть пульт в браузере"><Icon name="externalLink" size={12} /> {url}</a>}
                <p className="dim">Пульт открывается из интернета по HTTPS, вход — только по ключу устройства (спаривание по QR). Сертификат Let’s Encrypt ставится сам.</p>
                <div className="conn-form-actions">
                  <input className="mono sv2-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="perimeter.example.com" spellCheck={false} aria-label="Свой домен" />
                  <Button disabled={busy !== '' || domain.trim() === ''} onClick={() => void ownDomain()}>{busy === 'domain' ? 'Ставлю…' : 'Свой домен'}</Button>
                </div>
                <div className="conn-form-actions">
                  <span className="dim">{url && sslip !== st.domain ? 'Или бесплатно, без своего домена:' : 'Без своего домена — автоматически:'} <span className="mono">{sslip || '…'}</span></span>
                  <Button disabled={busy !== '' || !sslip} onClick={() => void autoDomain()} data-tip="Бесплатный адрес <имя>.<адрес сервера>.sslip.io резолвится в адрес сервера; сертификат выпускается на него">{busy === 'sslip' ? 'Выпускаю сертификат…' : 'Автоматически (sslip.io)'}</Button>
                </div>
                <div className="conn-form-actions">
                  <span className="dim">Телефон: QR и код сверки — здесь, подтверждение — кнопкой.</span>
                  <Button variant="primary" icon="smartphone" disabled={busy !== '' || !st.domain} onClick={() => { setResult(null); setPair(true); }} data-tip={st.domain ? undefined : 'Сначала публичный доступ: телефону нужен адрес, по которому он дойдёт до пульта'}>Спарить телефон по QR</Button>
                </div>
              </div>

              <div className="sv2-card ui-card" data-account={st.account ? 'yes' : 'no'}>
                <div className="ui-h"><span>Аккаунт для сессий</span>{st.account ? <span className="ui-pill ok">на сервере есть</span> : <span className="ui-pill wait">нет — сессии не заведутся</span>}</div>
                <p className="dim">Сессии на сервере ходят к провайдеру с ключом аккаунта. Профиль этого приложения передаётся по ssh в <span className="mono">data/account.env</span> (0600, пользователь службы) — ключ в окне не показывается; движки на сервере перезапустятся.</p>
                {profiles === null ? <div className="dim">смотрю профили этого приложения…</div> : profiles.length === 0
                  ? <div className="dim">В этом приложении нет профилей с ключом — добавьте аккаунт в «Аккаунты и модели» и обновите страницу.</div>
                  : (
                    <div className="conn-form-actions">
                      <select className="sv2-domain" value={profile} onChange={(e) => setProfile(e.target.value)} aria-label="Аккаунт" disabled={busy !== ''}>
                        <option value="">аккаунт этого приложения…</option>
                        {profiles.map((p) => <option key={p.name} value={p.name} disabled={!p.transferable}>{p.name}{p.description ? ` · ${p.description}` : ''}{p.model ? ` · ${p.model}` : ''}{p.transferable ? '' : ' — вход через браузер, ключом не передаётся'}</option>)}
                      </select>
                      <Button variant={st.account ? 'secondary' : 'primary'} disabled={busy !== '' || !profile} onClick={() => void sendAccount()} data-tip="Адрес провайдера и ключ профиля → на сервер; при идущих ходах установщик подождёт">{busy === 'account' ? 'Передаю…' : st.account ? 'Заменить на сервере' : 'Передать на сервер'}</Button>
                      {st.account && <Button variant="ghost" disabled={busy !== ''} onClick={() => void removeAccount()} data-tip="Убрать файл окружения аккаунта с сервера">Убрать</Button>}
                    </div>
                  )}
                {/* профили на сервере: несколько аккаунтов — сессия выбирает «модель · профиль»; добавляются профилем этого приложения */}
                <div className="ui-h" style={{ marginTop: 14 }}><span>Профили на сервере</span><span className="dim">{serverAccounts?.profiles.length ?? 0}</span></div>
                <p className="dim">Несколько аккаунтов рядом: каждый профиль — свой ключ, в пульте новая сессия выбирает «модель · профиль».</p>
                {serverAccounts?.profiles.length === 0 && <div className="dim">Профилей нет — сессии ходят с аккаунтом по умолчанию.</div>}
                {serverAccounts?.profiles.map((p) => (
                  <div key={p.name} className="sv2-device" data-server-profile={p.name}>
                    <Icon name="lock" size={14} />
                    <span className="sv2-device-body"><b>{p.name}</b>{p.description ? <span className="dim"> · {p.description}</span> : null}<span className="dim"> · по умолчанию {p.model || '—'} · моделей: {p.models}</span></span>
                    <Button variant="ghost" className="icon-only" disabled={busy !== ''} onClick={() => void removeServerProfile(p.name)} aria-label={`Убрать профиль ${p.name}`} data-tip="Убрать ключ профиля с сервера (сессии с ним больше не заведутся)"><Icon name="trash" size={14} /></Button>
                  </div>
                ))}
                {profiles && profiles.length > 0 && (
                  <div className="conn-form-actions" style={{ marginTop: 8 }}>
                    <select className="sv2-domain" value={addProfile} onChange={(e) => setAddProfile(e.target.value)} aria-label="Профиль этого приложения для сервера" disabled={busy !== ''}>
                      <option value="">добавить на сервер профиль этого приложения…</option>
                      {profiles.filter((p) => p.transferable).map((p) => <option key={p.name} value={p.name}>{p.name}{p.description ? ` · ${p.description}` : ''}{p.model ? ` · ${p.model}` : ''}</option>)}
                    </select>
                    <Button disabled={busy !== '' || !addProfile} onClick={() => void addServerProfile()} data-tip="Профиль уйдёт на сервер отдельным ключом (data/profiles/<имя>.env, 0600); в пульте появится выбор «модель · профиль»">{busy === 'account' ? 'Передаю…' : 'Добавить на сервер'}</Button>
                  </div>
                )}
              </div>

              <div className="sv2-card ui-card">
                <div className="ui-h"><span>Устройства</span><span className="dim">{devices?.length ?? 0}</span></div>
                {devices === null && <div className="dim">список…</div>}
                {devices?.length === 0 && <div className="dim">Спаренных устройств нет. Компьютер входит по ssh-туннелю — он администратор.</div>}
                {devices?.map((d) => (
                  <div key={d.id} className="sv2-device">
                    <Icon name="smartphone" size={14} />
                    <span className="sv2-device-body"><b>{d.name}</b>{d.platform ? <span className="dim"> · {d.platform}</span> : null}<span className="dim"> · {d.rights.join(', ')} · {ago(d.lastSeenAt ?? d.pairedAt)}</span></span>
                    <span className="mono dim sv2-device-id" data-tip={d.id}>{d.id.slice(0, 10)}…</span>
                    <Button variant="ghost" className="icon-only" disabled={busy !== ''} onClick={() => void revoke(d.id)} aria-label="Отозвать" data-tip="Отозвать ключ — соединения этого устройства закрываются сразу"><Icon name="trash" size={14} /></Button>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
      <div className="sv-actions">
        <Button variant={edit ? 'secondary' : 'ghost'} icon="pencil" onClick={() => setEdit(!edit)} aria-expanded={edit}>{edit ? 'Свернуть' : 'Параметры подключения'}</Button>
        {ipcM?.v2Uninstall && installed && <Button variant="danger" icon="archive" onClick={() => void plan()} data-tip="Убрать службы, юниты и каталог Perimeter v2 с сервера (данные — по галке)">Убрать Perimeter v2 с сервера…</Button>}
      </div>
      {edit && <div className="sv-edit"><ConnForm key={conn.id} conn={conn} onSaved={() => undefined} onRemoved={onRemoved} /></div>}
      {uninstall && (
        <div className="ui-card sv2-uninstall" role="dialog" aria-label="Убрать Perimeter v2 с сервера">
          <div className="ui-h"><span>Убрать Perimeter v2 с сервера</span><span className="dim mono">{uninstall.plan.size}</span></div>
          <div className="dim">Уйдёт всегда: службы, юниты, программы, пароль канала, реестр устройств. Каталог <span className="mono">{uninstall.plan.base}</span>.</div>
          <label className="acct-row acct-check"><input type="checkbox" checked={uninstall.keepData} onChange={(e) => setUninstall({ ...uninstall, keepData: e.target.checked })} /><span>Оставить данные (реестр сессий и ленты{uninstall.plan.sessions ? ' — сессии есть' : ''})</span></label>
          <div className="conn-form-actions">
            <Button onClick={() => setUninstall(null)}>Не сейчас</Button>
            <Button variant="danger" disabled={busy !== ''} onClick={() => void uninstallNow()}>{busy === 'uninstall' ? 'Убираю…' : 'Убрать'}</Button>
          </div>
        </div>
      )}
      {result && <div className={`${result.ok ? 'ok-text' : 'err-text'} acct-note`} role="status">{result.text}</div>}
      {log.length > 0 && <pre ref={logRef} className="srv-log mono">{log.join('\n')}</pre>}
      {pair && <PairDialogV2 conn={conn} onClose={() => { setPair(false); void load(); }} onPaired={() => undefined} />}
    </div>
  );
}
