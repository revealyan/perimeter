// Настройки → «Общие»: запуск, обновления, язык и звук — на этом устройстве. Кадра в дизайн-системе нет —
// собрано на тех же строках (кадры 5, 6, 10–13). Живой режим: строки макета ни к чему не подключены (запуск при
// входе и обновления — про приложение, языка и звука в пульте нет) — вместо них сервер и это устройство из хаба.
// Уведомления (Э3-7c) — в обоих режимах: конец хода, карточки разрешения, «только когда пульт не перед глазами»;
// вне приложения — разрешение браузера на уведомления (Notification.requestPermission).
// Пул тёплых процессов (ЭП-6): маленькой строкой под сервером — «1 из 1 готово»; из ack на hello, дальше cmd:sys.stats
// раз в 10 с, пока страница открыта (слоты забираются и греются заново). Пула нет (PERIMETER_POOL_SIZE=0) — строки нет;
// страницы статуса (ЭП-10) пока нет — здесь.
// «Сколько живут сессии» (22.12): блок Lifetime (settings/Lifetime.tsx) — простой, N, порог памяти, M; правит admin, телефон — чтение.
// «Приложение» (24.12, владелец: «в настройках нового интерфейса отсутствует в принципе переключалка между интерфейсами»): в окне
// приложения для беты с «новым» — «Интерфейс: старый | новый» через мост (lib/bridge.ts appCall: perimeter:ui.set → окно зовёт
// connections.setBetaUi), «Тема и палитра» — ссылкой в «Внешний вид», «Настройки приложения…» — старая страница окна (серверы,
// аккаунты беты, переезд, обновления) по perimeter:app.settings. Телефон, стенд и v2 (пульт и есть интерфейс) — блока нет.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Settings } from '../../data/types';
import type { LiveSource } from '../../data/live';
import type { PoolStats } from '../../lib/client';
import type { SysStats } from '../../lib/panels';
import { serverLabel } from '../../lib/liveUi';
import { accessLabel, rightsLabel } from '../../lib/access';
import { browserPermission, permissionText } from '../../lib/notify';
import { appCall, appUi, appUiAnswered, inAppWindow, reloadPult, subscribeAppUi, type UiPref } from '../../lib/bridge';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { PageHead, SecHead, Seg, Select, SetRow, Switch } from '../../components/primitives';
import { Lifetime } from './Lifetime';

/** «2 часа 15 мин», «15 минут», «40 с» — время в работе. */
export function uptimeText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const hWord = (n: number): string => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'час' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'часа' : 'часов'}`;
  const mWord = (n: number): string => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'минута' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'минуты' : 'минут'}`;
  return h ? `${hWord(h)} ${m} мин` : m ? mWord(m) : `${s} с`;
}

/** У браузера спрашиваем разрешение и перечитываем ответ (старый WebKit не возвращает промис — читаем после вызова). */
export function requestBrowserPermission(): Promise<void> {
  const N = typeof Notification === 'undefined' ? undefined : Notification;
  if (!N) return Promise.resolve();
  return Promise.resolve(N.requestPermission()).then(() => undefined, () => undefined);
}

/** Пул тёплых процессов (ЭП-6): из ack на hello, дальше — cmd:sys.stats раз в 10 с, пока страница открыта; пула нет — undefined. */
function usePool(live: Pick<LiveSource, 'pool' | 'sysStats'> | null): PoolStats | undefined {
  const [pool, setPool] = useState<PoolStats | undefined>(() => live?.pool);
  useEffect(() => {
    setPool(live?.pool);
    if (!live) return;
    let alive = true;
    const tick = (): void => { void live.sysStats().then((st: SysStats) => { if (alive) setPool(st.pool ?? live.pool); }, () => undefined); };
    tick();
    const t = setInterval(tick, 10_000);
    return () => { alive = false; clearInterval(t); };
  }, [live]);
  return pool;
}

/** «Общие → Уведомления» (Э3-7c): три правила и — вне приложения — разрешение браузера. */
export function NotifyRows() {
  const c = useConsole();
  const s = c.settings;
  const inApp = inAppWindow();
  const [perm, setPerm] = useState(() => browserPermission());
  const ask = (): void => { void requestBrowserPermission().then(() => setPerm(browserPermission())); };
  return (
    <>
      <SecHead style={{ marginTop: 14 }}>Уведомления</SecHead>
      <SetRow title="Уведомлять о конце хода" sub="ход завершён или прерван, движок сессии остановлен; ход, остановленный вами, — молча"><Switch on={s.notifyTurn} onChange={(v) => c.setSetting('notifyTurn', v)} label="Уведомлять о конце хода" /></SetRow>
      <SetRow title="О карточках разрешения" sub="агент ждёт разрешения или задал вопрос"><Switch on={s.notifyPermission} onChange={(v) => c.setSetting('notifyPermission', v)} label="О карточках разрешения" /></SetRow>
      <SetRow title="Только когда пульт не перед глазами" sub="вкладка скрыта, не в фокусе или открыта другая сессия; иначе — только тост"><Switch on={s.notifyOnlyAway} onChange={(v) => c.setSetting('notifyOnlyAway', v)} label="Только когда пульт не перед глазами" /></SetRow>
      {inApp
        ? <SetRow title="Уведомления системы" sub="показывает окно приложения; выключить — в настройках окна, «Уведомления ОС»"><span className="st">окно приложения</span></SetRow>
        : <SetRow title="Уведомления браузера" sub="вне приложения уведомление показывает браузер — нужно разрешение сайта">
            <span className="st" data-notify-permission={perm}>{permissionText(perm, false)}</span>
            {perm !== 'granted' && perm !== 'unsupported' && perm !== 'denied' && <button type="button" className="btn sm" onClick={ask}>Разрешить</button>}
          </SetRow>}
    </>
  );
}

/** Интерфейс приложения из моста: null — окно не ответило, телефон/стенд или переключать нечего (v2: пульт и есть интерфейс). */
export function useAppUi(): UiPref | null {
  return useSyncExternalStore(subscribeAppUi, appUi, appUi);
}

/** Окно ответило на ui.get — мост работает (в окне приложения); иначе блок «Приложение» не показываем (телефон, стенд). */
export function useAppUiAnswered(): boolean {
  return useSyncExternalStore(subscribeAppUi, appUiAnswered, appUiAnswered);
}

/** Подсказка под строкой «Интерфейс»: что меняется и где ещё переключатель. */
export const APP_UI_HINT = 'новый — этот пульт в окне приложения; старый — прежний вид. Переключатель — и в настройках приложения, «Общие»';

/**
 * «Общие → Приложение» (в окне приложения): интерфейс старый | новый через мост (только когда этой среде есть что
 * переключать — бета; у v2 пульт и есть интерфейс); тема и палитра — в «Внешнем виде»; «Настройки приложения…» — страница
 * окна; «Перезагрузить пульт» — мелкой кнопкой (бывший пункт меню «…» шапки, 25.12 — шапки нет). Среда — селектором в сайдбаре.
 */
export function AppRows() {
  const c = useConsole();
  const ui = useAppUi();
  const answered = useAppUiAnswered();
  const [err, setErr] = useState('');
  const fail = (r: { ok: boolean; message?: string } | null): void => setErr(r?.message ?? 'Окно приложения не ответило — попробуйте ещё раз.');
  const setUi = (v: UiPref): void => {
    setErr('');
    void appCall('perimeter:ui.set', { ui: v }).then((r) => { if (!r || !r.ok) fail(r); }, () => fail(null));
  };
  /** открыть настройки окна: без tab — общие; 'servers' — страница текущей среды (бывший пункт «Настройки этого компьютера…»). */
  const openApp = (tab?: string): void => {
    setErr('');
    void appCall('perimeter:app.settings', tab ? { tab } : {}).then((r) => { if (!r || !r.ok) fail(r); }, () => fail(null));
  };
  const reload = (): void => {
    setErr('');
    void reloadPult().then((r) => { if (!r || !r.ok) fail(r); }, () => fail(null));
  };
  // только в окне приложения (мост обещан адресом) и когда окно ответило
  if (!answered || !inAppWindow()) return null;
  return (
    <>
      <SecHead style={{ marginTop: 4 }}>Приложение</SecHead>
      {ui !== null && (
        <SetRow title="Интерфейс" sub={APP_UI_HINT} data-live="app-ui" data-ui={ui}>
          <Seg ariaLabel="Интерфейс" options={[['old', 'старый'], ['new', 'новый']]} value={ui} onChange={setUi} />
        </SetRow>
      )}
      <SetRow title="Тема и палитра" sub="тёмная или светлая, стекло, обои и палитра — в «Внешний вид»">
        <button type="button" className="btn sm" onClick={() => c.go({ kind: 'settings', section: 'appearance' })}>Внешний вид</button>
      </SetRow>
      <SetRow title="Среда" sub="какой компьютер или сервер открыт — селектор вверху сайдбара; его страница (транспорт, продукт, установка) — «Настроить»">
        <span className="st">{c.env}</span>
        <button type="button" className="btn sm" data-live="env-settings" title="Настройки этого компьютера или сервера — страница окна приложения" onClick={() => openApp('servers')}>Настроить…</button>
      </SetRow>
      <SetRow title="Настройки приложения…" sub="серверы и подключения, аккаунты беты, переезд, обновления — страница окна приложения">
        <button type="button" className="btn sm" onClick={() => openApp()}>Открыть</button>
      </SetRow>
      <SetRow title="Перезагрузить пульт" sub="если пульт ведёт себя странно — перезагрузить страницу в окне; сессии на сервере не пострадают" data-live="pult-reload">
        <button type="button" className="btn sm" onClick={reload}>Перезагрузить</button>
      </SetRow>
      {err && <div role="alert" style={{ padding: '6px 2px 0', fontSize: 13, color: 'var(--err)' }}>{err}</div>}
    </>
  );
}

export function General({ readOnly = false }: { readOnly?: boolean }) {
  const c = useConsole();
  const s = c.settings;
  const live = c.live && c.source ? c.source : null;
  const pool = usePool(live);
  if (live) {
    const srv = live.server;
    const device = live.device;
    const a = accessLabel(live.access);
    return (
      <section className="page" style={{ paddingBottom: 14 }} data-live="general">
        <PageHead title="Общие" sub="Сервер, это устройство и уведомления" />
        {/* в окне приложения — сначала про само приложение: интерфейс, тема, настройки окна */}
        <AppRows />
        <SecHead style={{ marginTop: 4 }}>Сервер</SecHead>
        <SetRow title={srv && !/^(2\.|v2)/.test(srv.version) ? 'Perimeter' : 'Perimeter v2'} sub={srv ? `${srv.version} · в работе ${uptimeText(srv.uptimeMs + Math.max(0, Date.now() - srv.at))}` : 'нет данных — соединение устанавливается'}>
          <span className="st" style={{ color: a.ok ? 'var(--ok)' : undefined }} data-access={live.access}>{a.ok && <Icon n="check" s />}{a.text}</span>
        </SetRow>
        {pool && (
          <div className="dim" style={{ fontSize: 12.5, padding: '6px 2px 0' }} data-live="pool" data-warm={pool.warm} data-target={pool.target}>
            Пул тёплых процессов: <span className="mono">{`${pool.warm} из ${pool.target}`}</span> готово — новая сессия стартует без прогрева
          </div>
        )}
        {/* «сколько живут сессии» (22.12): на телефоне — только чтение (правит администратор с компьютера) */}
        <Lifetime phone={readOnly} />
        <SetRow title="Адрес" sub="пульт открыт с этого адреса"><span className="mono">{serverLabel()}</span></SetRow>
        <SecHead small="устройство — ключ; отзыв — в «Доступ»">Это устройство</SecHead>
        <SetRow title={device ? `«${device.name}»` : 'локальное соединение'} sub={device ? rightsLabel(device.rights) : 'туннель или приложение — доверие транспорта, без ключа'}>
          {device && <button type="button" className="btn sm" onClick={() => c.go({ kind: 'settings', section: 'access' })}>Доступ</button>}
        </SetRow>
        <div className="dim" style={{ fontSize: 12.5, padding: '10px 2px 0' }}>Внешний вид — тема, стекло и палитра — в разделе «Внешний вид»; устройства и спаривание — в «Доступ».</div>
        <NotifyRows />
      </section>
    );
  }
  return (
    <section className="page" style={{ paddingBottom: 14 }}>
      <PageHead title="Общие" sub="Запуск, обновления и язык — на этом устройстве" />
      <SecHead style={{ marginTop: 4 }}>Приложение</SecHead>
      <SetRow title="Запускать при входе" sub="пульт открывается вместе с системой"><Switch on={s.launchAtLogin} onChange={(v) => c.setSetting('launchAtLogin', v)} label="Запускать при входе" /></SetRow>
      <SetRow title="Обновления" sub="новая версия ставится сама; установщик переспрашивает">
        <Seg ariaLabel="Обновления" options={[['auto', 'Автоматом'], ['ask', 'Спрашивать'], ['off', 'Выключены']] as Array<[Settings['updates'], string]>} value={s.updates} onChange={(v) => c.setSetting('updates', v)} />
      </SetRow>
      <SetRow title="Язык" sub="язык интерфейса"><Select value={s.language} options={[['ru', 'Русский'], ['en', 'English']] as Array<[Settings['language'], string]>} onChange={(v) => c.setSetting('language', v)} width={220} /></SetRow>
      <SetRow title="Звук уведомлений" sub="короткий сигнал, когда агент ждёт разрешения"><Switch on={s.sounds} onChange={(v) => c.setSetting('sounds', v)} label="Звук уведомлений" /></SetRow>
      <NotifyRows />
    </section>
  );
}
