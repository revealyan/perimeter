// Настройки → «Доступ»: домен, второй вход, устройства-ключи с правами, командный хаб.
// Живой режим: устройства и спаривание — из хаба (срез 2 «Доступ»); «Спарить по QR» — диалог с ссылкой и кодом сверки.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DeviceInfo, DevicePairData } from '@perimeter/protocol';
import { ACCESS_ROWS, DEVICES } from '../../data/mock';
import type { LiveSource } from '../../data/live';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { QrCode } from '../../components/QrCode';
import { Btn, PageHead, RowCard, SecHead, SetRow, Switch } from '../../components/primitives';
import { useDismiss } from '../../components/Menu';
import { cx } from '../../lib/cx';
import { accessLabel, ago, mmss, rightsLabel } from '../../lib/access';
import { isDesktopApp, serverLabel } from '../../lib/liveUi';

export function Access() {
  const c = useConsole();
  if (c.source) return <LiveAccess live={c.source} />;
  return <MockAccess />;
}

/** Подставный режим (сверка с кадром 11): как в макете. */
function MockAccess() {
  const c = useConsole();
  const [devices, setDevices] = useState(DEVICES.map((d) => d.name));
  return (
    <section className="page" style={{ paddingBottom: 14 }}>
      <PageHead title="Доступ" sub="Кто и как входит: домен, второй вход, устройства" />
      <SecHead style={{ marginTop: 4 }}>Вход наружу</SecHead>
      {ACCESS_ROWS.map((r) => (
        <RowCard key={r.name} icon="globe" name={r.name} note={r.note}>
          <span className={cx('st', r.ok && 'ok')}>{r.ok && <Icon n="check" s />}{r.state}</span>
        </RowCard>
      ))}
      <SecHead small="устройство — ключ; отзыв — одной кнопкой">Устройства</SecHead>
      <table className="t">
        <thead><tr><th>Устройство</th><th>Видно</th><th>Права</th><th>Последний вход</th><th className="n"></th></tr></thead>
        <tbody>
          {DEVICES.filter((d) => devices.includes(d.name)).map((d) => (
            <tr key={d.name}>
              <td>{d.name}</td><td>{d.seen}</td><td>{d.rights}</td><td>{d.last}</td>
              <td className="n">
                {d.action === 'этот ключ'
                  ? <span className="lnk" style={{ fontSize: 14 }}>этот ключ</span>
                  : <button type="button" className="lnk" style={{ fontSize: 14 }} onClick={() => { setDevices((ds) => ds.filter((x) => x !== d.name)); c.showToast(`Ключ «${d.name}» отозван — устройство выйдет при следующем входе`); }}>Отозвать</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><Btn icon="qr">Спарить по QR</Btn></div>
      <SecHead>Команда</SecHead>
      <SetRow title="Командный хаб на этом сервере" sub="присутствие, уведомления и «поделиться» для других supervisor'ов">
        <Switch on={c.settings.teamHub} onChange={(v) => c.setSetting('teamHub', v)} label="Командный хаб" />
      </SetRow>
    </section>
  );
}

function LiveAccess({ live }: { live: LiveSource }) {
  const c = useConsole();
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState(false);
  const [now, setNow] = useState(Date.now());
  const admin = live.can('admin');
  const reload = (): void => { live.devices().then(setDevices, (e: unknown) => setError(String((e as Error)?.message ?? e))); };
  // вход изменился (спарили, отозвали в другом окне, связь оборвалась) — страница перерисовывается и список устройств обновляется
  const sub = useCallback((fn: () => void) => live.subscribe(fn), [live]);
  const access = useSyncExternalStore(sub, () => live.access, () => live.access);
  // хаб не объявляет «устройство вошло» событием — список перечитывается каждые 5 с (записей ≤ 100): «Последний вход»
  // и устройства, спаренные или отозванные в другом окне, появляются сами
  useEffect(() => { reload(); const t = setInterval(() => { reload(); setNow(Date.now()); }, 5000); return () => clearInterval(t); }, [live, access]); // eslint-disable-line react-hooks/exhaustive-deps
  const a = accessLabel(access);
  const keyed = access === 'ready' && live.device !== undefined;
  const features = live.features;

  const revoke = (d: DeviceInfo): void => {
    live.revokeDevice(d.id).then(() => { c.showToast(`Ключ «${d.name}» отозван — устройство отрезано сразу`); reload(); }, (e: unknown) => c.showToast(`Не отозвалось: ${String((e as Error)?.message ?? e).slice(0, 120)}`));
  };

  return (
    <section className="page access" style={{ paddingBottom: 14 }}>
      <PageHead title="Доступ" sub="Кто и как входит: домен, второй вход, устройства" />
      <SecHead style={{ marginTop: 4 }}>Вход наружу</SecHead>
      <RowCard icon="globe" name={serverLabel()} note={live.keyed ? 'публичный адрес пульта · обратный прокси с TLS перед хабом' : isDesktopApp() ? 'через приложение — туннель до хаба, соединение с этой машины' : 'туннель или стенд · соединение с этой машины, без ключа'}>
        <span className={cx('st', a.ok && 'ok')} data-access={access}>{a.ok && <Icon n="check" s />}{a.text}</span>
      </RowCard>
      <RowCard icon="shield" name="Вход по ключу устройства" note={features.includes('device.auth') ? 'сервер принимает спаренные устройства · отзыв — сразу' : 'этот сервер без реестра устройств'}>
        <span className={cx('st', features.includes('device.auth') && 'ok')}>{features.includes('device.auth') && <Icon n="check" s />}{features.includes('device.auth') ? 'на месте' : 'выключен'}</span>
      </RowCard>
      <SecHead small="устройство — ключ; отзыв — одной кнопкой">Устройства</SecHead>
      {/* своё устройство — строкой «этот ключ» в таблице; карточка сверху — только пока список не получен или его там нет */}
      {keyed && !(devices ?? []).some((d) => d.current) && (
        <RowCard icon={live.device.name.startsWith('Телефон') ? 'phone' : 'laptop'} name={live.device.name} note={keyedNote(live)}>
          <span className="st ok"><Icon n="check" s />этот браузер</span>
        </RowCard>
      )}
      {error && <div className="pairerr" role="alert">Список устройств не получен: {error} <button type="button" className="lnk" onClick={reload}>Повторить</button></div>}
      <table className="t">
        <thead><tr><th>Устройство</th><th>Права</th><th>Последний вход</th><th className="n"></th></tr></thead>
        <tbody>
          {(devices ?? []).map((d) => (
            <tr key={d.id}>
              <td><b>{d.name}</b>{d.platform && <small className="devplat"> · {d.platform}</small>}</td>
              <td>{rightsLabel(d.rights)}</td>
              <td>{ago(d.lastSeenAt, now)}</td>
              <td className="n">
                {d.current
                  ? <span className="lnk" style={{ fontSize: 14 }}>этот ключ</span>
                  : admin ? <button type="button" className="lnk" style={{ fontSize: 14 }} aria-label={`Отозвать ${d.name}`} onClick={() => revoke(d)}>Отозвать</button> : null}
              </td>
            </tr>
          ))}
          {devices && devices.length === 0 && <tr><td colSpan={4} className="dimcell">Устройств ещё нет — спарьте телефон по QR</td></tr>}
          {devices === null && !error && <tr><td colSpan={4} className="dimcell">Загружаю…</td></tr>}
        </tbody>
      </table>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        {admin
          ? <Btn icon="qr" onClick={() => setDialog(true)}>Спарить по QR</Btn>
          : <span className="dimnote"><Icon n="info" s /> Спаривание и отзыв — с компьютера, где пульт соединён напрямую</span>}
      </div>
      {dialog && <PairDialog live={live} onClose={() => { setDialog(false); reload(); }} onDone={(name) => c.showToast(`Устройство «${name}» спарено — читает, пишет и разрешает`)} />}
    </section>
  );
}

function keyedNote(live: LiveSource): string {
  const d = live.device!;
  return `этот браузер · ${rightsLabel(d.rights)}`;
}

/** Диалог спаривания: ссылка для QR и код сверки; устройство присоединилось — сверить код и подтвердить. */
export function PairDialog({ live, onClose, onDone }: { live: LiveSource; onClose: () => void; onDone: (name: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const [ticket, setTicket] = useState<DevicePairData | null>(null);
  const [joined, setJoined] = useState<{ name: string; platform?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const start = (): void => {
    setTicket(null); setJoined(null); setError(null);
    live.startPairing().then(setTicket, (e: unknown) => setError(String((e as Error)?.message ?? e)));
  };
  useEffect(() => { if (!started.current) { started.current = true; start(); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, []);
  // событие талона из хаба (в том числе из другого окна пульта): устройство присоединилось, спаривание подтверждено или отменено
  const pairId = ticket?.pairId;
  useEffect(() => live.subscribe(() => {
    const p = pairId ? live.pairing(pairId) : undefined;
    if (p?.phase === 'joined' && p.device) setJoined(p.device);
    if (p?.phase === 'confirmed') { onDone(p.device?.name ?? 'устройство'); onClose(); }
    if (p?.phase === 'cancelled') onClose();
  }), [live, pairId, onClose, onDone]);
  // закрыли диалог или истекла ссылка — талон отменяется (пульт больше не ждёт устройство)
  const cancel = (): void => { if (pairId) void live.cancelPairing(pairId).catch(() => undefined); onClose(); };
  useDismiss(ref, cancel);
  const left = ticket ? ticket.expiresAt - now : 0;
  const confirm = (): void => {
    if (!ticket) return;
    setBusy(true);
    live.confirmPairing(ticket.pairId).then((d) => { onDone(d.name); onClose(); }, (e: unknown) => { setBusy(false); setError(String((e as Error)?.message ?? e)); });
  };
  return (
    <div className="modal pairbox" role="dialog" aria-modal="true" aria-label="Спарить по QR" ref={ref}>
      <h2>Спарить устройство</h2>
      <p className="sub">Наведите камеру телефона на код — откроется страница спаривания.</p>
      {error && <div className="pairerr" role="alert">{error}</div>}
      {ticket && (
        <div className="pairbody">
          <div className="pairqr"><QrCode text={ticket.url} label="QR-код ссылки спаривания" /></div>
          <div className="pairinfo">
            <div className="fl">Код сверки</div>
            <div className="paircodebox" aria-label="Код сверки">{ticket.code}</div>
            <div className="pairlife" data-left={Math.max(0, left)}>{left > 0 ? <>Ссылка действует <b>{mmss(left)}</b></> : 'Ссылка истекла'}</div>
          </div>
        </div>
      )}
      {!ticket && !error && <div className="pairhold">Готовлю ссылку…</div>}
      <div className={cx('pairhold', joined && 'on')} data-joined={joined ? joined.name : undefined}>
        {joined ? <>Присоединилось: <b>{joined.name}</b>{joined.platform ? <small> · {joined.platform}</small> : null} — сверьте код на его экране с кодом выше</> : 'Ждём устройство…'}
      </div>
      <div className="mf">
        <span className="sp"></span>
        {ticket && left <= 0
          ? <Btn onClick={start}>Новая ссылка</Btn>
          : <Btn ghost onClick={cancel}>Отмена</Btn>}
        {ticket && left > 0 && joined && <Btn primary disabled={busy} onClick={confirm}>Подтвердить</Btn>}
      </div>
    </div>
  );
}
