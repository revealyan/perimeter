// Настройки → «Серверы» → блок «Публичный адрес» (23.12, владелец: «ssh канал подразумевает публичный ip, поэтому тут
// всё ок»; «ну тады делаем»). У беты supervisor слушает только 127.0.0.1 за ssh-туннелем — GitHub туда не достучится.
// Публичный адрес ставит установщик (perimeter-server.sh public): Caddy с TLS на сервере, наружу — только /hooks/* →
// слушатель вебхуков supervisor'а. Две карточки:
//   «Публичный адрес» — включить (свой домен или автоматический <имя>.<ip>.sslip.io), статус (домен, «отвечает» —
//     GET https://<домен>/hooks/github без подписи → 401/404/405), выключить. Через IPC (main → установщик по ssh).
//   «Вебхук GitHub» — URL и секрет (показывается один раз, «Скопировать»), выбор событий (чекбоксы), сессия-адресат,
//     подсказка «добавьте webhook в настройках репозитория», «Отписать», «Сменить секрет». Через сокет (cmd:hooks.*).
// События приходят в сессию internal-репликами `[github · push · main] …` (InternalBlock в ленте).
import { useEffect, useState, type ReactNode } from 'react';
import { HOOK_EVENTS_DEFAULT, HOOKS_FEATURE, type HookEvent } from '@perimeter/protocol';
import type { Conn } from '../../connections';
import { CmdError, type GithubHookView, type SessionView, type SupervisorClient } from '../../supervisor';
import type { ServerStatus } from '../../lib/serverInstallModel';
import { Card, Note } from '../ds/kit';
import { Icon } from '../Icon';

/** Названия событий для чекбоксов (как в GitHub → Settings → Webhooks). */
export const HOOK_EVENT_LABEL: Record<HookEvent, string> = {
  workflow_run: 'прогоны (итог релиза — с джобами и аннотациями)',
  push: 'push (ветки и теги)',
  release: 'релизы (publication)',
  issues: 'issues (открыт · закрыт · назначен · комментарий)',
  pull_request: 'pull request (открыт · влит · закрыт · назначен · комментарий)',
};
/** Строка для GitHub: какие события отметить в «Let me select individual events». */
export const GITHUB_EVENTS_LINE = 'Workflow runs · Pushes · Releases · Issues · Pull requests · Issue comments (и «Just the push event» не годится)';

/** Статус публичного адреса от main (perimeter:public-status). */
export interface PublicStatusView { ok: boolean; message?: string; publicDomain?: string; publicPort?: number; caddy?: boolean; caddyActive?: string; managed?: boolean; plan?: string }

function errText(e: unknown): string {
  if (e instanceof CmdError && e.code === 'TIMEOUT') return 'supervisor не ответил вовремя — связь медленная';
  if (e instanceof CmdError && e.code === 'UNSUPPORTED') return 'supervisor старой версии — обновите его (блок «Supervisor на сервере»)';
  return e instanceof CmdError ? e.message : e instanceof Error ? e.message : String(e);
}

/** «12:03» по времени ping. */
const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 5);

/** Словами: что значит код ответа публичного адреса. */
export function probeLabel(p: { ok: boolean; status?: number; error?: string } | null): { tone: 'ok' | 'warn' | 'err'; text: string } {
  if (!p) return { tone: 'warn', text: 'не проверял' };
  if (p.ok) return { tone: 'ok', text: `отвечает (${p.status === 404 ? 'слушатель без подписки' : p.status === 405 ? 'слушатель на месте' : 'слушатель проверяет подпись'})` };
  if (p.status !== undefined) return { tone: 'err', text: `не отвечает: HTTP ${p.status}${p.status === 502 ? ' (Caddy не достучался до supervisor — перезапустите службу)' : ''}` };
  return { tone: 'err', text: `не отвечает: ${p.error ?? 'нет ответа'}` };
}

/**
 * Карточка «Публичный адрес» с готовыми данными (SSR-тесты — рендер в строку). st=null — статус ещё читается; ipc=false —
 * стенд без Electron (статус и кнопки установщика — в приложении). onEnable/onDisable нет — только чтение.
 */
export function PublicAddressCard({ st, sslip, probe, busy, err, result, ipc = true, onEnable, onDisable, onRefresh }: {
  st: PublicStatusView | null; sslip: string; probe: { ok: boolean; status?: number; error?: string } | null;
  busy: '' | 'enable' | 'disable'; err?: string; result?: { ok: boolean; text: string } | null; ipc?: boolean;
  onEnable?: (o: { domain?: string; sslip?: boolean }) => void; onDisable?: () => void; onRefresh?: () => void;
}) {
  const [domain, setDomain] = useState('');
  /** включён и не редактируем: статус; иначе — форма (включить / другой домен) */
  const [editing, setEditing] = useState(false);
  const on = Boolean(st?.publicDomain);
  const url = st?.publicDomain ? `https://${st.publicDomain}` : '';
  const pl = probeLabel(probe);
  const ready = st !== null && st.managed === true && (st.plan === 'ok' || st.plan === 'update' || st.plan === 'restart') && st.publicDomain !== undefined;
  const caddyState = st?.caddyActive === 'active' ? 'работает' : st?.caddyActive ? st.caddyActive : 'не запускался';
  const meta = `${st?.publicPort ? `слушатель вебхуков 127.0.0.1:${st.publicPort} · ` : ''}Caddy ${caddyState}`;
  if (!ipc) return null;
  return (
    <Card title="Публичный адрес" aside="Caddy · только /hooks/*">
      <div data-live="public-address-card" data-on={on ? 'true' : 'false'} data-editing={editing ? 'true' : 'false'}>
        <p className="dim st-sub">
          Наружу — только <span className="mono">/hooks/*</span> (вебхук GitHub) через Caddy с сертификатом Let's Encrypt; сокет supervisor'а остаётся
          закрытым — только через ssh. События GitHub будут приходить в сессию мгновенно, сторож на опросе останется запасным.
        </p>
        {st === null && <div className="dim acct-note">смотрю, что на сервере…</div>}
        {st && !st.ok && <Note warn>{st.message ?? 'статус не получен'}</Note>}
        {st?.ok && (!on || editing) && (
          <>
            {on && <div className="dim acct-note">Сейчас: <b className="mono">{url}</b> — другой домен: Caddyfile и сертификат будут заново, порт слушателя и секрет вебхука сохранятся.</div>}
            <div className="field srv-user">
              <span>Свой домен (A-запись на этот сервер; порты 80 и 443 открыты)</span>
              <input className="mono" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="perimeter.example" spellCheck={false} aria-label="Свой домен" />
            </div>
            <div className="conn-form-actions">
              <button type="button" className="btn primary sm" disabled={!ready || busy !== '' || domain.trim() === ''} onClick={() => { setEditing(false); onEnable?.({ domain: domain.trim() }); }} aria-label="Включить с доменом">
                {busy === 'enable' ? 'Включаю…' : on ? 'Переключить' : 'Включить'}
              </button>
              <button type="button" className="btn sm" disabled={!ready || busy !== '' || sslip === ''} onClick={() => { setEditing(false); onEnable?.({ sslip: true }); }} data-tip={sslip ? `Домен ${sslip} резолвится в адрес сервера сам — без покупки` : 'Адрес сервера не IP — автоматический домен не собрать'} aria-label="Включить автоматический адрес">
                {busy === 'enable' ? 'Включаю…' : 'Автоматический адрес'}
              </button>
              {sslip && <span className="dim mono">{sslip}</span>}
              {on && <button type="button" className="btn sm" disabled={busy !== ''} onClick={() => setEditing(false)}>Отмена</button>}
            </div>
            {st && !ready && <Note warn>{st.managed ? 'supervisor не отвечает — сначала обновите или перезапустите его' : 'сначала установите supervisor на сервер (кнопка выше)'}</Note>}
          </>
        )}
        {st?.ok && on && !editing && (
          <>
            <div className="hook-row public-url">
              <div className="hook-row-body">
                <span className="hook-row-label">Публичный адрес</span>
                <b className="mono">{url}</b>
                <span className="dim hook-row-meta">{meta}</span>
              </div>
              <div className="hook-row-actions">
                <span className={`ui-pill ${pl.tone === 'ok' ? 'ok' : pl.tone === 'err' ? 'err' : 'wait'}`} data-probe={pl.tone}>{pl.text}</span>
                <button type="button" className="btn sm icon-only" disabled={busy !== ''} onClick={onRefresh} aria-label="Проверить адрес" data-tip="GET /hooks/github без подписи — отвечает ли слушатель за Caddy"><Icon name="refresh" size={14} /></button>
              </div>
            </div>
            {st.caddyActive !== undefined && st.caddyActive !== '' && st.caddyActive !== 'active' && <Note warn>{`служба Caddy ${st.caddyActive} — смотрите журнал на сервере (journalctl -u perimeter-caddy)`}</Note>}
            <div className="conn-form-actions">
              <button type="button" className="btn sm" disabled={busy !== ''} onClick={() => { setDomain(st.publicDomain ?? ''); setEditing(true); }} aria-label="Другой домен" data-tip="Другой домен или автоматический адрес: Caddyfile и сертификат — заново"><Icon name="pencil" size={12} /> Другой домен</button>
              <button type="button" className="btn sm" disabled={busy !== ''} onClick={onDisable}>{busy === 'disable' ? 'Выключаю…' : 'Выключить'}</button>
            </div>
          </>
        )}
        {err !== undefined && err !== '' && <Note warn>{err}</Note>}
        {result && <div className={`${result.ok ? 'ok-text' : 'err-text'} acct-note`} role="status">{result.text}</div>}
      </div>
    </Card>
  );
}

/**
 * Карточка «Вебхук GitHub» с готовыми данными (SSR-тесты). hook=null — подписки нет; undefined — читаем; events —
 * выбранные чекбоксы; secret — секрет, показываемый один раз (после subscribe/rotate); sessions — сессии сервера для
 * выбора адресата; supported=false — сервер не объявил hooks («на сервере нет»); offline — нет связи.
 */
export function GithubHookCard({ hook, events, secret, sessions, session, pingHint, supported = true, offline = false, busy, err, publicUrl, noPublic, onChangeEvents, onSelectSession, onSubscribe, onUnsubscribe, onRotate, onRefresh }: {
  hook: GithubHookView | null | undefined; events: HookEvent[]; secret: string | null; sessions: SessionView[]; session: string;
  pingHint?: string | null; supported?: boolean; offline?: boolean; busy: '' | 'subscribe' | 'unsubscribe' | 'rotate'; err?: string;
  publicUrl: string; noPublic: boolean;
  onChangeEvents?: (events: HookEvent[]) => void; onSelectSession?: (id: string) => void; onSubscribe?: () => void; onUnsubscribe?: () => void; onRotate?: () => void; onRefresh?: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (what: string, text: string): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 2000);
    });
  };
  if (!supported) {
    return (
      <Card title="Вебхук GitHub" aside="события → сессия">
        {offline
          ? <div data-live="github-hook-card" data-supported="unknown"><Note>Нет связи с сервером — вебхук покажется после подключения.</Note></div>
          : <div data-live="github-hook-card" data-supported="false"><Note>На сервере нет вебхука — обновите supervisor (приложение новее службы).</Note></div>}
      </Card>
    );
  }
  const url = hook?.url ?? publicUrl;
  const toggle = (e: HookEvent, on: boolean): void => onChangeEvents?.(on ? [...new Set([...events, e])] : events.filter((x) => x !== e));
  const checkbox = (e: HookEvent): ReactNode => (
    <label key={e} className="hook-event">
      <input type="checkbox" checked={events.includes(e)} disabled={busy !== '' || sessions.length === 0} onChange={(ev) => toggle(e, ev.target.checked)} aria-label={HOOK_EVENT_LABEL[e]} />
      <span>{HOOK_EVENT_LABEL[e]}</span>
    </label>
  );
  return (
    <Card title="Вебхук GitHub" aside="события → сессия">
      <div data-live="github-hook-card" data-supported="true" data-subscribed={hook ? 'true' : 'false'} data-url={url} data-pinged={hook?.pingedAt !== undefined ? 'true' : 'false'}>
        <p className="dim st-sub">
          GitHub присылает события на <span className="mono">https://&lt;домен&gt;/hooks/github</span>, supervisor проверяет подпись секретом и вписывает
          событие в сессию отдельной записью (<span className="mono">[github · push · main]</span>) — она будит агента. Секрет показывается один раз.
        </p>
        {hook === undefined && <div className="dim acct-note">спрашиваю сервер…</div>}
        {hook === null && (
          <>
            <div className="field">
              <span>Сессия, куда приходить событиям</span>
              <select className="mono" value={session} disabled={busy !== '' || sessions.length === 0} onChange={(e) => onSelectSession?.(e.target.value)} aria-label="Сессия для событий GitHub">
                {sessions.length === 0 && <option value="">нет сессий</option>}
                {sessions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="hook-events" aria-label="События">{HOOK_EVENTS_DEFAULT.map(checkbox)}</div>
            <div className="conn-form-actions">
              <button type="button" className="btn primary sm" disabled={busy !== '' || sessions.length === 0 || session === ''} onClick={onSubscribe} aria-label="Подписать">
                {busy === 'subscribe' ? 'Подписываю…' : 'Подписать'}
              </button>
            </div>
            {noPublic && <Note warn>Публичный адрес не включён — GitHub некуда слать. Включите его выше, затем подпишите.</Note>}
          </>
        )}
        {hook && (
          <>
            <div className="hook-row">
              <div className="hook-row-body">
                <span className="hook-row-label">URL вебхука (Payload URL в GitHub)</span>
                {url ? <b className="mono">{url}</b> : <span className="warn-text">публичный адрес выключен — GitHub некуда слать</span>}
              </div>
              <div className="hook-row-actions">
                {url && <button type="button" className="btn sm" onClick={() => copy('url', url)} aria-label="Скопировать URL">{copied === 'url' ? <><Icon name="check" size={12} /> скопирован</> : 'Скопировать URL'}</button>}
              </div>
            </div>
            <div className="hook-row">
              <div className="hook-row-body">
                <span className="hook-row-label">Секрет (Secret в GitHub)</span>
                {secret
                  ? <b className="mono" data-secret="shown">{secret}</b>
                  : <span className="dim">{hook.secretConfigured ? 'задан — не показывается (показывается один раз при создании; «Сменить секрет» выпустит новый)' : 'не задан'}</span>}
              </div>
              <div className="hook-row-actions">
                {secret && <button type="button" className="btn sm" onClick={() => copy('secret', secret)} aria-label="Скопировать секрет">{copied === 'secret' ? <><Icon name="check" size={12} /> скопирован</> : 'Скопировать секрет'}</button>}
              </div>
            </div>
            <div className="hook-row">
              <div className="hook-row-body">
                <span className="hook-row-label">Ping от GitHub</span>
                {hook.pingedAt !== undefined ? <span>{`GitHub доставлял ping в ${clock(hook.pingedAt)} — вебхук в репозитории работает`}</span> : <span className="dim">ещё не было — после добавления вебхука в репозиторий GitHub шлёт ping сам</span>}
              </div>
              <div className="hook-row-actions">
                <span className={`ui-pill ${hook.pingedAt !== undefined ? 'ok' : 'wait'}`}>{hook.pingedAt !== undefined ? 'GitHub на связи' : 'ждём ping'}</span>
                <button type="button" className="btn sm icon-only" disabled={busy !== ''} onClick={onRefresh} aria-label="Проверить ping" data-tip="Перечитать подписку: пришёл ли ping"><Icon name="refresh" size={14} /></button>
              </div>
            </div>
            <div className="hook-row">
              <div className="hook-row-body">
                <span className="hook-row-label">Сессия — куда приходят события</span>
                <span>{sessions.find((s) => s.id === hook.sessionId)?.name ?? (hook.sessionId ? 'сессия удалена — отпишитесь и подпишите другую' : 'не выбрана')}</span>
              </div>
            </div>
            <div className="hook-events" aria-label="События">{HOOK_EVENTS_DEFAULT.map(checkbox)}</div>
            <div className="conn-form-actions">
              <button type="button" className="btn sm" disabled={busy !== ''} onClick={onSubscribe}>{busy === 'subscribe' ? 'Сохраняю…' : 'Сохранить события'}</button>
              <button type="button" className="btn sm" disabled={busy !== ''} onClick={onRotate} data-tip="Старый секрет перестанет действовать сразу — впишите новый в настройках репозитория">{busy === 'rotate' ? 'Меняю…' : 'Сменить секрет'}</button>
              <button type="button" className="btn sm" disabled={busy !== ''} onClick={onUnsubscribe}>{busy === 'unsubscribe' ? 'Отписываю…' : 'Отписать'}</button>
            </div>
          </>
        )}
        {secret && (
          <Note warn>
            Секрет показан только сейчас: скопируйте его сейчас — позже сервер его не отдаст (только «Сменить секрет»).
          </Note>
        )}
        <details className="hook-howto" open={!hook || secret ? true : undefined}>
          <summary>Как добавить вебхук в GitHub</summary>
          <ol>
            <li>Репозиторий → <b>Settings → Webhooks → Add webhook</b>.</li>
            <li><b>Payload URL</b>: <span className="mono">{url || 'https://<домен>/hooks/github'}</span> · <b>Content type</b>: <span className="mono">application/json</span>.</li>
            <li><b>Secret</b>: секрет сервера (выше). <b>SSL verification</b>: Enable.</li>
            <li>События: «Let me select individual events» — {GITHUB_EVENTS_LINE}; или «Send me everything» (лишнее сервер отсеет по чекбоксам выше).</li>
            <li>«Add webhook» — GitHub сразу шлёт ping: в карточке появится «GitHub на связи», в сессию — запись <span className="mono">[github · ping]</span>.</li>
          </ol>
        </details>
        {pingHint && <div className="dim acct-note">{pingHint}</div>}
        {err !== undefined && err !== '' && <Note warn>{err}</Note>}
      </div>
    </Card>
  );
}

/** Блок целиком: статус публичного адреса (IPC) + подписка (сокет). На странице сервера беты. */
export function PublicAddress({ conn, client, st, onRefresh }: { conn: Conn; client: SupervisorClient; st: ServerStatus | null; onRefresh: () => void }) {
  const ipcM = window.perimeterIPC;
  const hasIpc = Boolean(ipcM?.publicStatus && ipcM.publicEnable && ipcM.publicDisable);
  const declared = client.serverFeatures.includes(HOOKS_FEATURE);
  const live = client.status === 'live' || client.status === 'reconnecting';

  // ── публичный адрес (IPC) ──
  const [pub, setPub] = useState<PublicStatusView | null>(null);
  const [sslip, setSslip] = useState('');
  const [probe, setProbe] = useState<{ ok: boolean; status?: number; error?: string } | null>(null);
  const [pbusy, setPbusy] = useState<'' | 'enable' | 'disable'>('');
  const [perr, setPerr] = useState('');
  const [presult, setPresult] = useState<{ ok: boolean; text: string } | null>(null);
  const [plog, setPlog] = useState<string[]>([]);
  const loadPublic = async (): Promise<void> => {
    if (!ipcM?.publicStatus) return;
    try { const s = await ipcM.publicStatus(conn.id); setPub(s); } catch (e) { setPub({ ok: false, message: errText(e) }); }
  };
  useEffect(() => {
    if (!hasIpc) return;
    void loadPublic();
    void ipcM?.publicSslip?.(conn.id).then((r) => setSslip(r.domain), () => undefined);
  }, [conn.id, hasIpc]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => ipcM?.onServerLog?.((m) => { if (m.connId === conn.id) setPlog((l) => [...l.slice(-300), m.line]); }), [conn.id, ipcM]);
  // «отвечает»: только при включённом адресе и связи
  useEffect(() => {
    setProbe(null);
    if (!pub?.ok || !pub.publicDomain || !ipcM?.publicCheck) return;
    let alive = true;
    void ipcM.publicCheck(pub.publicDomain).then((p) => { if (alive) setProbe(p); }, (e) => { if (alive) setProbe({ ok: false, error: errText(e) }); });
    return () => { alive = false; };
  }, [pub?.ok, pub?.publicDomain, ipcM]); // eslint-disable-line react-hooks/exhaustive-deps
  const enable = async (o: { domain?: string; sslip?: boolean }): Promise<void> => {
    if (!ipcM?.publicEnable || !st) return;
    setPbusy('enable'); setPerr(''); setPlog([]); setPresult(null);
    try {
      const r = await ipcM.publicEnable(conn.id, o, st.mode === 'system' ? (conn.serviceUser ?? st.serviceUser ?? '') : undefined);
      setPresult({ ok: r.ok, text: r.ok ? `Готово: https://${r.domain}` : r.message });
    } catch (e) { setPresult({ ok: false, text: errText(e) }); } finally { setPbusy(''); await loadPublic(); onRefresh(); }
  };
  const disable = async (): Promise<void> => {
    if (!ipcM?.publicDisable) return;
    setPbusy('disable'); setPerr(''); setPlog([]); setPresult(null);
    try {
      const r = await ipcM.publicDisable(conn.id);
      setPresult({ ok: r.ok, text: r.ok ? 'Публичный адрес выключен' : r.message });
    } catch (e) { setPresult({ ok: false, text: errText(e) }); } finally { setPbusy(''); await loadPublic(); onRefresh(); }
  };

  // ── вебхук (сокет) ──
  const [hook, setHook] = useState<GithubHookView | null | undefined>(undefined);
  const [events, setEvents] = useState<HookEvent[]>([...HOOK_EVENTS_DEFAULT]);
  const [secret, setSecret] = useState<string | null>(null);
  const [session, setSession] = useState('');
  const [hbusy, setHbusy] = useState<'' | 'subscribe' | 'unsubscribe' | 'rotate'>('');
  const [herr, setHerr] = useState('');
  const [pingHint, setPingHint] = useState<string | null>(null);
  const sessions = [...client.sessions.values()].filter((s) => !s.archived);
  const loadHook = async (): Promise<void> => {
    try {
      const h = await client.hooksGet();
      setHook(h);
      if (h) { setEvents(h.events); if (h.sessionId) setSession(h.sessionId); }
      else if (session === '' && sessions[0]) setSession(sessions[0].id);
    } catch (e) {
      if (e instanceof CmdError && e.code === 'UNSUPPORTED') setHook(null); else setHerr(errText(e));
    }
  };
  useEffect(() => { if (declared && live) void loadHook(); else if (!declared) setHook(undefined); }, [client, declared, live]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (session === '' && sessions[0]) setSession(sessions[0].id); }, [sessions.length, session]); // eslint-disable-line react-hooks/exhaustive-deps
  const publicUrl = pub?.publicDomain ? `https://${pub.publicDomain}/hooks/github` : '';
  const subscribe = async (): Promise<void> => {
    setHbusy('subscribe'); setHerr(''); setSecret(null);
    try {
      const r = await client.hooksSubscribe({ sessionId: session, events, ...(publicUrl ? { url: publicUrl } : {}) });
      setHook(r.github);
      if (r.secret) setSecret(r.secret);
      setPingHint(r.secret ? 'Вебхук создан: впишите URL и секрет в настройки репозитория (инструкция ниже).' : 'События обновлены.');
    } catch (e) { setHerr(errText(e)); } finally { setHbusy(''); }
  };
  const rotate = async (): Promise<void> => {
    setHbusy('rotate'); setHerr(''); setSecret(null);
    try { const r = await client.hooksRotateSecret(); setHook(r.github); setSecret(r.secret); setPingHint('Секрет сменён: старый больше не действует — впишите новый в настройках репозитория.'); }
    catch (e) { setHerr(errText(e)); } finally { setHbusy(''); }
  };
  const unsubscribe = async (): Promise<void> => {
    setHbusy('unsubscribe'); setHerr(''); setSecret(null);
    try { await client.hooksUnsubscribe(); setHook(null); setPingHint('Отписали: слушатель снова закрыт (404).'); }
    catch (e) { setHerr(errText(e)); } finally { setHbusy(''); }
  };
  const refreshHook = async (): Promise<void> => {
    setSecret(null); setPingHint(null);
    try { const h = await client.hooksGet(); setHook(h); if (h?.pingedAt) setPingHint(`GitHub доставлял ping в ${clock(h.pingedAt)}`); }
    catch (e) { setHerr(errText(e)); }
  };

  return (
    <div className="public-address" aria-label="Публичный адрес">
      <PublicAddressCard
        st={hasIpc ? pub : null} sslip={sslip} probe={probe} busy={pbusy} {...(perr !== '' ? { err: perr } : {})} result={presult}
        ipc={hasIpc}
        onEnable={(o) => void enable(o)} onDisable={() => void disable()} onRefresh={() => { void loadPublic(); }}
      />
      {plog.length > 0 && <pre className="srv-log mono">{plog.join('\n')}</pre>}
      <GithubHookCard
        hook={hook} events={events} secret={secret} sessions={sessions} session={session}
        {...(pingHint !== null ? { pingHint } : {})} supported={declared} offline={!declared && !live} busy={hbusy}
        {...(herr !== '' ? { err: herr } : {})} publicUrl={publicUrl} noPublic={Boolean(pub && pub.ok && !pub.publicDomain)}
        onChangeEvents={setEvents} onSelectSession={setSession}
        onSubscribe={() => void subscribe()} onUnsubscribe={() => void unsubscribe()} onRotate={() => void rotate()} onRefresh={() => void refreshHook()}
      />
    </div>
  );
}
