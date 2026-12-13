// «Чистка после себя» (владелец 29.11: «ушёл с впс и почисти всё»): убрать Perimeter с сервера после переезда —
// панель в блоке «Supervisor на сервере». Два шага: план с сервера (только читает) → сухой прогон (перечислить,
// что уйдёт) → после слова «убрать» — настоящее удаление. Скрипт на сервере трогает только своё и отмеченное.
// Убрано — запись о сервере можно удалить здесь же (13.12: «удалил периметр, а из настроек аккаунт не удалился» —
// ссылки «удалить подключение» в настройках не было с 30.11).
import { useEffect, useRef, useState } from 'react';
import { connections, type Conn } from '../connections';
import type { UninstallPlan } from '../lib/serverInstallModel';
import { uninstallAlways, uninstallBlocked, uninstallOptions } from '../lib/serverInstallModel';
import { Icon } from './Icon';

type PlanReply = { ok: boolean; message?: string } & Partial<UninstallPlan>;
type Picks = { projects: boolean; claudeHome: boolean; docker: boolean };

/**
 * Убрано: слово и следующий шаг — удалить запись о сервере здесь же (13.12: «удалил периметр, а из настроек аккаунт
 * не удалился»). Оставить запись — чтобы поставить Perimeter сюда снова.
 */
export function UninstallDone({ conn, busy, onRemove }: { conn: { id: string; name: string; host?: string }; busy: boolean; onRemove: () => void }) {
  return (
    <>
      <p className="ok-text acct-note" role="status">Perimeter убран с сервера {conn.host ?? conn.name}.</p>
      <p className="dim acct-note">Запись о сервере осталась в настройках: по ней можно поставить Perimeter сюда снова — или удалить её.</p>
      <div className="conn-form-actions">
        <button type="button" className="btn sm stop" disabled={busy} aria-label={`Удалить подключение «${conn.name}»`} onClick={onRemove}>{busy ? 'Удаляю…' : `Удалить подключение «${conn.name}»`}</button>
      </div>
    </>
  );
}

const errText = (e: unknown): string => {
  const t = e instanceof Error ? e.message : String(e);
  const i = t.lastIndexOf('Error: ');
  return i >= 0 ? t.slice(i + 7) : t;
};

export function ServerUninstall({ conn, onRemoved }: { conn: Conn; onRemoved: () => void }) {
  const ipcM = window.perimeterIPC;
  const [plan, setPlan] = useState<PlanReply | null>(null);
  const [pick, setPick] = useState<Picks>({ projects: false, claudeHome: false, docker: false });
  /** plan — выбираем; dry — показываем, что уйдёт; ready — можно убирать; run — убираю; done — убрано */
  const [phase, setPhase] = useState<'plan' | 'dry' | 'ready' | 'run' | 'done'>('plan');
  const [removing, setRemoving] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    setPlan(null);
    void ipcM?.serverUninstallPlan?.(conn.id).then(setPlan, (e: unknown) => setPlan({ ok: false, message: errText(e) }));
  }, [conn.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => ipcM?.onServerLog?.((m) => {
    if (m.connId === conn.id) setLog((l) => [...l.slice(-300), m.line]);
  }), [conn.id, ipcM]);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [log]);

  if (!ipcM?.serverUninstallPlan || !ipcM?.serverUninstall) return null;
  const p = plan?.ok ? (plan as UninstallPlan) : null;
  const blocked = uninstallBlocked(plan?.ok ? p : null);
  const busyNow = phase === 'dry' || phase === 'run';

  const dry = async () => {
    setPhase('dry');
    setLog([]);
    setError('');
    try {
      const r = await ipcM.serverUninstall!(conn.id, { ...pick, dry: true });
      if (r.ok) {
        setPhase('ready');
        // план заново: сессии на сервере могли начать ход, пока читали — кнопка «Убрать» смотрит на свежее
        const again = await ipcM.serverUninstallPlan?.(conn.id);
        if (again?.ok) setPlan(again);
      } else { setError(r.message); setPhase('plan'); }
    } catch (e) { setError(errText(e)); setPhase('plan'); }
  };
  /** Запись о сервере уходит из настроек — только из приложения, на сервере уже всё убрано. */
  const removeConnection = async () => {
    setRemoving(true);
    setError('');
    try { await connections.remove(conn.id); onRemoved(); } catch (e) { setError(errText(e)); setRemoving(false); }
  };
  const remove = async () => {
    setPhase('run');
    setLog([]);
    setError('');
    try {
      const r = await ipcM.serverUninstall!(conn.id, { ...pick, dry: false });
      if (r.ok) setPhase('done');
      else { setError(r.message); setPhase('ready'); }
    } catch (e) { setError(errText(e)); setPhase('ready'); }
  };

  return (
    <section className="srv-uninstall" aria-label="Убрать Perimeter с сервера">
      <div className="su-head"><Icon name="alert" size={14} /> <b>Убрать Perimeter с сервера {conn.host}</b></div>
      <p className="dim acct-note">После переезда: служба и данные Perimeter на этом сервере удалятся безвозвратно. На новом сервере ничего не изменится. Системные пакеты, браузер и прочее в домашней папке останутся.</p>
      {plan === null && <p className="dim acct-note">уточняю, что на сервере…</p>}
      {plan && !plan.ok && <p className="err-text acct-note" role="alert">план не получен: {plan.message}</p>}
      {p && (
        <>
          <ul className="su-list">
            {uninstallAlways(p).map((line) => <li key={line}>{line}</li>)}
          </ul>
          {uninstallOptions(p).map((o) => (
            <label key={o.id} className={`acct-row acct-check ${o.available ? '' : 'off'}`}>
              <input
                type="checkbox"
                disabled={!o.available || busyNow || phase === 'done'}
                checked={o.available && pick[o.id]}
                onChange={(e) => { setPick((x) => ({ ...x, [o.id]: e.target.checked })); setPhase('plan'); setTyped(''); }}
              />
              <span>
                {o.title}
                {o.available && o.detail && <span className="dim"> — {o.detail}</span>}
                {!o.available && <span className="dim"> — на сервере нет</span>}
              </span>
            </label>
          ))}
          {blocked !== null && <p className="warn-text acct-note" role="alert">{blocked}</p>}
          {error !== '' && <p className="err-text acct-note" role="alert">{error}</p>}
          {phase === 'done' ? (
            <UninstallDone conn={conn} busy={removing} onRemove={() => void removeConnection()} />
          ) : (
            <div className="conn-form-actions">
              {(phase === 'plan' || phase === 'ready') && (
                <button className="btn sm" disabled={blocked !== null || busyNow} onClick={() => void dry()}>Показать, что уйдёт</button>
              )}
              {phase === 'dry' && <button className="btn sm" disabled>Смотрю…</button>}
              {phase === 'ready' && (
                <>
                  <input
                    className="mono su-confirm"
                    value={typed}
                    placeholder="напишите: убрать"
                    aria-label="Подтверждение — напишите «убрать»"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => setTyped(e.target.value.trim().toLowerCase())}
                  />
                  <button className="btn danger sm" disabled={typed !== 'убрать' || blocked !== null} onClick={() => void remove()}>Убрать с сервера</button>
                </>
              )}
              {phase === 'run' && <button className="btn danger sm" disabled>Убираю…</button>}
            </div>
          )}
        </>
      )}
      {log.length > 0 && <pre ref={logRef} className="srv-log mono">{log.join('\n')}</pre>}
    </section>
  );
}
