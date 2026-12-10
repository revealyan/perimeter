// Настройки → «Доступ»: домен, второй вход, устройства-ключи с правами, командный хаб.
import { useState } from 'react';
import { cx } from '../../lib/cx';
import { ACCESS_ROWS, DEVICES } from '../../data/mock';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { Btn, PageHead, RowCard, SecHead, SetRow, Switch } from '../../components/primitives';

export function Access() {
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
