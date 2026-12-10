// Настройки → «Аккаунты и модели»: аккаунты с лимитами, по умолчанию, авто-режим.
import type { Settings } from '../../data/types';
import { API_KEY_ROW, ACCOUNT_ROWS } from '../../data/mock';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { Bar, Btn, PageHead, RowCard, SecHead, Seg, Select, SetRow } from '../../components/primitives';

const ACCOUNTS: Array<[string, string]> = [['Claude · подписка · sonnet', 'Claude · подписка · sonnet'], ['Claude · подписка · opus', 'Claude · подписка · opus'], ['Codex · рабочий', 'Codex · рабочий'], ['z.ai · ключ API', 'z.ai · ключ API']];
const MODELS: Array<[string, string]> = [['haiku', 'haiku'], ['sonnet', 'sonnet'], ['gpt-5-codex', 'gpt-5-codex']];

export function Accounts() {
  const c = useConsole();
  return (
    <section className="page" style={{ paddingBottom: 14 }}>
      <PageHead title="Аккаунты и модели" sub="Кто отвечает, по какой цене и что по умолчанию"><Btn primary icon="plus">Добавить</Btn></PageHead>
      <SecHead small="секреты остаются на своей среде" style={{ marginTop: 4 }}>Аккаунты</SecHead>
      {ACCOUNT_ROWS.map((r) => (
        <RowCard key={r.name} icon="bot" name={r.name} note={r.note}>
          {r.bars.map(([l, v, pct, w]) => <Bar key={l} label={l} value={v} pct={pct} warn={w} />)}
        </RowCard>
      ))}
      <RowCard icon="key" name={API_KEY_ROW.name} note={<><code>{API_KEY_ROW.masked}</code>{' · '}{API_KEY_ROW.note}</>}>
        <span className="st"><Icon n="warn" s />без серверной проверки</span>
      </RowCard>
      <SecHead>По умолчанию</SecHead>
      <SetRow title="Новая сессия" sub="аккаунт и модель">
        <Select icon="bot" value={c.settings.newSessionAccount} options={ACCOUNTS} onChange={(v) => c.setSetting('newSessionAccount', v)} width={340} />
      </SetRow>
      <SetRow title="Усилие" sub="для новой сессии">
        <Seg ariaLabel="Усилие" options={[['low', 'Малое'], ['mid', 'Среднее'], ['high', 'Высокое']] as Array<[Settings['effort'], string]>} value={c.settings.effort} onChange={(v) => c.setSetting('effort', v)} />
      </SetRow>
      <SecHead>Авто-режим</SecHead>
      <SetRow title="Серверная проверка" sub="за шлюзом не работает — тогда спрашивает каждое действие">
        <Seg ariaLabel="Серверная проверка" options={[['claude', 'Как у Claude'], ['off', 'Выключена']] as Array<[Settings['autoCheck'], string]>} value={c.settings.autoCheck} onChange={(v) => c.setSetting('autoCheck', v)} />
      </SetRow>
      <SetRow title="Модель проверок" sub="лёгкая модель для проверки команд">
        <Select icon="spark" value={c.settings.checkModel} options={MODELS} onChange={(v) => c.setSetting('checkModel', v)} width={340} />
      </SetRow>
    </section>
  );
}
