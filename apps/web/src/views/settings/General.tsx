// Настройки → «Общие»: запуск, обновления, язык и звук — на этом устройстве. Кадра в дизайн-системе нет —
// собрано на тех же строках (кадры 5, 6, 10–13).
import type { Settings } from '../../data/types';
import { useConsole } from '../../app/Console';
import { PageHead, SecHead, Seg, Select, SetRow, Switch } from '../../components/primitives';

export function General() {
  const c = useConsole();
  const s = c.settings;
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
