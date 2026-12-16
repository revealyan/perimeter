// Настройки → «Общие»: запуск, обновления, язык и звук — на этом устройстве. Кадра в дизайн-системе нет —
// собрано на тех же строках (кадры 5, 6, 10–13). Живой режим: строки макета ни к чему не подключены (запуск при
// входе и обновления — про приложение, языка и звука в пульте нет) — вместо них сервер и это устройство из хаба.
import type { Settings } from '../../data/types';
import { serverLabel } from '../../lib/liveUi';
import { accessLabel, rightsLabel } from '../../lib/access';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { PageHead, SecHead, Seg, Select, SetRow, Switch } from '../../components/primitives';

/** «2 часа 15 мин», «15 минут», «40 с» — время в работе. */
export function uptimeText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const hWord = (n: number): string => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'час' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'часа' : 'часов'}`;
  const mWord = (n: number): string => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'минута' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'минуты' : 'минут'}`;
  return h ? `${hWord(h)} ${m} мин` : m ? mWord(m) : `${s} с`;
}

export function General() {
  const c = useConsole();
  const s = c.settings;
  if (c.live && c.source) {
    const live = c.source;
    const srv = live.server;
    const device = live.device;
    const a = accessLabel(live.access);
    return (
      <section className="page" style={{ paddingBottom: 14 }} data-live="general">
        <PageHead title="Общие" sub="Сервер и это устройство — из хаба" />
        <SecHead style={{ marginTop: 4 }}>Сервер</SecHead>
        <SetRow title="Perimeter v2" sub={srv ? `${srv.version} · в работе ${uptimeText(srv.uptimeMs + Math.max(0, Date.now() - srv.at))}` : 'нет данных — соединение устанавливается'}>
          <span className="st" style={{ color: a.ok ? 'var(--ok)' : undefined }} data-access={live.access}>{a.ok && <Icon n="check" s />}{a.text}</span>
        </SetRow>
        <SetRow title="Адрес" sub="пульт открыт с этого адреса"><span className="mono">{serverLabel()}</span></SetRow>
        <SecHead small="устройство — ключ; отзыв — в «Доступ»">Это устройство</SecHead>
        <SetRow title={device ? `«${device.name}»` : 'локальное соединение'} sub={device ? rightsLabel(device.rights) : 'туннель или приложение — доверие транспорта, без ключа'}>
          {device && <button type="button" className="btn sm" onClick={() => c.go({ kind: 'settings', section: 'access' })}>Доступ</button>}
        </SetRow>
        <div className="dim" style={{ fontSize: 12.5, padding: '10px 2px 0' }}>Внешний вид — тема, стекло и палитра — в разделе «Внешний вид»; устройства и спаривание — в «Доступ».</div>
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
    </section>
  );
}
