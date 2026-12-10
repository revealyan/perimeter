// Настройки → «Статус»: плитки, правило памяти и таблица сессий — единственное место, где видна теплота.
import { STATUS_SESSIONS } from '../../data/mock';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { PageHead, SecHead, Select, SetRow, Switch } from '../../components/primitives';

const TILES: Array<[string, string, string, string]> = [
  ['5', 'Живые из 14', 'var(--accent)', '2 заняты ходом · 1 ждёт субагентов'],
  ['6,7', 'ГБ память', 'var(--accent-2)', 'из 8 ГБ · под правилом N / M'],
  ['23', 'Остывших', '#bf7af0', 'ленты 2,1 ГБ · поиск работает'],
  ['2,1', 'с подгрузка', 'var(--ok)', 'медиана · дольше всех 4,8 с'],
];
const IDLE: Array<[string, string]> = [['15 минут', '15 минут'], ['30 минут', '30 минут'], ['1 час', '1 час'], ['2 часа', '2 часа']];
const HEAVY: Array<[string, string]> = [['200 МБ', '200 МБ'], ['400 МБ', '400 МБ'], ['800 МБ', '800 МБ']];

export function StatusSection() {
  const c = useConsole();
  const s = c.settings;
  return (
    <section className="page" style={{ paddingBottom: 14 }}>
      <PageHead title="Статус" sub="Живые процессы, память и подгрузки по всем средам · обновляется раз в 5 с">
        <button type="button" className="gbtn lite"><Icon n="env" s />Все среды <Icon n="d" /></button>
      </PageHead>
      <div className="tiles">
        {TILES.map(([v, l, dot, sub]) => (
          <div className="tile" key={l}><div className="v">{v}</div><div className="l"><i className="dot" style={{ background: dot }}></i>{l}</div><div className="s">{sub}</div></div>
        ))}
      </div>
      <SecHead small="гасим только простаивающих и тяжёлых">Правило памяти</SecHead>
      <SetRow title="Простой не меньше" sub="минут до того, как гасить"><Select value={s.idleMinutes} options={IDLE} onChange={(v) => c.setSetting('idleMinutes', v)} width={220} /></SetRow>
      <SetRow title="Тяжелее" sub="памяти живого процесса"><Select value={s.heavyMb} options={HEAVY} onChange={(v) => c.setSetting('heavyMb', v)} width={220} /></SetRow>
      <SetRow title="Ждущих субагентов не гасить" sub="и занятых ходом или карточкой"><Switch on={s.keepWaiting} onChange={(v) => c.setSetting('keepWaiting', v)} label="Ждущих субагентов не гасить" /></SetRow>
      <SecHead>Сессии</SecHead>
      <table className="t">
        <thead><tr><th>Сессия</th><th>Среда</th><th>Состояние</th><th className="n">Память</th></tr></thead>
        <tbody>
          {STATUS_SESSIONS.map((r) => (
            <tr key={r.name}><td>{r.name}</td><td>{r.env}</td><td><span className="st">{r.state}</span></td><td className="n">{r.mem}</td></tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
