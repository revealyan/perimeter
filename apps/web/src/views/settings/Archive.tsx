// Настройки → «Архив и хранение»: политика переключателями и место на диске.
import { ARCHIVE_ROWS } from '../../data/mock';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { Bar, Btn, PageHead, RowCard, SecHead, SetRow, Switch } from '../../components/primitives';

export function Archive() {
  const c = useConsole();
  const s = c.settings;
  return (
    <section className="page" style={{ paddingBottom: 14 }}>
      <PageHead title="Архив и хранение" sub="Что происходит с лентами, когда сессия остывает"><Btn icon="box">Открыть архив</Btn></PageHead>
      <SecHead style={{ marginTop: 4 }}>Политика</SecHead>
      <SetRow title="Консервировать" sub="через 30 дней простоя лента уезжает в архив, из списка исчезает"><Switch on={s.conserve} onChange={(v) => c.setSetting('conserve', v)} label="Консервировать" /></SetRow>
      <SetRow title="Сжимать" sub="через 180 дней"><Switch on={s.compress} onChange={(v) => c.setSetting('compress', v)} label="Сжимать" /></SetRow>
      <SetRow title="Удалять автоматически" sub="никогда по умолчанию; вручную — только выбранное и с подтверждением"><Switch on={s.autodelete} onChange={(v) => c.setSetting('autodelete', v)} label="Удалять автоматически" /></SetRow>
      <SecHead small="на VPS · velohost">Место</SecHead>
      {ARCHIVE_ROWS.map((r) => (
        <RowCard key={r.name} icon="box" name={r.name} note={r.note}>
          {r.bar && <Bar label={r.bar[0]} value={r.bar[1]} pct={r.bar[2]} />}
          {r.ok && <span className="st ok"><Icon n="check" s />{r.ok}</span>}
        </RowCard>
      ))}
    </section>
  );
}
