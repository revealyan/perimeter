// Настройки → «Окружение» → «Субагенты» (10.12, владелец): под каким аккаунтом и в каком режиме запускать
// сабагента-воркера, когда в вызове delegate_to_agent не сказано явно. По умолчанию — как у сессии-родителя:
// тот же аккаунт (и его серверы MCP) и тот же режим разрешений («Авто» у родителя — «Авто» у воркера).
// Другой аккаунт — только явным указанием в вызове или здесь; тогда инструмент говорит, каких серверов родителя
// воркеру не хватает, и даёт ссылку в «Окружение» (perimeter://settings/env — кликабельна в ленте).
import { useEffect, useState } from 'react';
import { CmdError, type DelegateSettings as DelegateSettingsValue, type SupervisorClient } from '../../supervisor';
import { Card, Note } from '../ds/kit';
import { MODES, modeLabel } from '../SessionPickers';
import { SelectRow, type SelectRowSpec } from './rows';

function errText(e: unknown): string {
  if (e instanceof CmdError && e.code === 'TIMEOUT') return 'supervisor не ответил вовремя — связь медленная';
  return e instanceof Error ? e.message : String(e);
}

/** «как у родителя» в селектах (null на сервере) */
const PARENT = 'parent' as const;
type Choice = string; // PARENT — зарезервированное значение «как у родителя» (на сервере — null), прочие — имя аккаунта или режим

export function DelegateSettings({ client }: { client: SupervisorClient }) {
  const [s, setS] = useState<DelegateSettingsValue | null>(null);
  const [err, setErr] = useState('');
  const supported = client.serverFeatures.includes('delegate-settings');

  useEffect(() => {
    if (!supported) return;
    let alive = true;
    void client.delegateSettings()
      .then((v) => { if (alive) setS(v); })
      .catch((e) => { if (alive) setErr(errText(e)); });
    return () => { alive = false; };
  }, [client, supported]);

  const apply = (patch: { account?: string | null; mode?: string | null }) => {
    const prev = s;
    setErr('');
    // сразу применяем в селектах, ответ сервера — истина; ошибка — откат и текст
    setS((cur) => (cur ? { ...cur, ...(patch.account !== undefined ? { account: patch.account } : {}), ...(patch.mode !== undefined ? { mode: patch.mode } : {}) } : cur));
    void client.setDelegateSettings(patch)
      .then((v) => setS(v))
      .catch((e) => { setS(prev); setErr(errText(e)); });
  };

  const accountSpec: SelectRowSpec<Choice> = {
    label: 'Аккаунт, если не указан',
    hint: s?.account === null || s === null
      ? 'Сабагент идёт под аккаунтом сессии-родителя — с теми же серверами (MCP)'
      : `Сабагенты без явного указания идут под «${s.account}». Чего у этого аккаунта нет из серверов родителя — инструмент скажет и даст ссылку сюда`,
    options: [
      { value: PARENT, label: 'Как у сессии-родителя' },
      ...client.profiles.map((p) => ({ value: p.name, label: p.displayName !== undefined && p.displayName !== p.name ? `${p.displayName} — ${p.name}` : p.name })),
      // выбранный ранее аккаунт мог уйти из списка — показываем его, чтобы селект не молчал
      ...(s?.account !== null && s !== null && !client.profiles.some((p) => p.name === s.account) ? [{ value: s.account, label: `${s.account} (аккаунта нет)` }] : []),
    ],
  };
  const modeSpec: SelectRowSpec<Choice> = {
    label: 'Режим разрешений',
    hint: s?.mode === null || s === null
      ? 'Как у сессии-родителя: «Авто» у родителя — «Авто» у сабагента'
      : `${modeLabel(s.mode)} — ${MODES.find((m) => m.id === s.mode)?.hint ?? 'как задано'}`,
    options: [
      { value: PARENT, label: 'Как у сессии-родителя' },
      ...MODES.map((m) => ({ value: m.id, label: m.label })),
    ],
  };

  if (!supported) {
    return (
      <Card title="Субагенты">
        <Note>Сервер этой среды старой версии — настройки сабагентов появятся после его обновления.</Note>
      </Card>
    );
  }
  return (
    <Card title="Субагенты" aside="делегирование">
      <div className="field-row">
        <SelectRow spec={accountSpec} ariaLabel="Аккаунт сабагента по умолчанию" value={s === null || s.account === null ? PARENT : s.account} disabled={s === null}
          onChange={(v) => apply({ account: v === PARENT ? null : v })} />
        <SelectRow spec={modeSpec} ariaLabel="Режим разрешений сабагента по умолчанию" value={s === null || s.mode === null ? PARENT : s.mode} disabled={s === null}
          onChange={(v) => apply({ mode: v === PARENT ? null : v })} />
      </div>
      {err !== '' && <Note warn>{err}</Note>}
      <Note>
        Вне git-репозитория сабагент всегда только читает: команды — с разрешения.
        В режиме «Авто» вызов «запустить сабагента» решает классификатор — карточки на каждый запуск больше нет.
      </Note>
    </Card>
  );
}
