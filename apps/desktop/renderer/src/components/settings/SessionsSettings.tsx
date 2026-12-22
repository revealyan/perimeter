// Настройки → «Серверы» → карточка «Сессии» (22.12, просьба владельца: «на v1 нет всё ещё настройки сколько живут
// сессии, а очень бы хотелось»): «Останавливать процесс после простоя» — 5 мин / 15 мин / 30 мин / 1 ч / 2 ч / 4 ч /
// никогда. Та же карточка — на странице «этого компьютера» (локальная среда беты): та же команда через её соединение.
// Действует сразу (supervisor пересчитывает таймеры простоя спокойных сессий — перестоявшие гасятся тут же) и переживает
// рестарт (server-settings.json). Скашивается только процесс: сессия и история остаются, сообщение разбудит.
// Старый supervisor (не объявил server.settings в ack hello) или ответивший UNSUPPORTED — строка «на сервере нет
// настройки» (§2.3 п.3 протокола: команду шлём только тому, кто её объявил; старый выбрасывает молча).
import { useEffect, useState } from 'react';
import { IDLE_CHOICES, idleTimeoutLabel, SERVER_SETTINGS_FEATURE, type ServerSettings as ServerSettingsValue } from '@perimeter/protocol';
import { CmdError, type ServerSettings, type SupervisorClient } from '../../supervisor';
import { Card, Note } from '../ds/kit';
import { SelectRow, type SelectRowSpec } from './rows';

/** «никогда» в селекте (на сервере — 0); прочие значения — миллисекунды строкой */
export const NEVER = 'never';
type Choice = string;

function errText(e: unknown): string {
  if (e instanceof CmdError && e.code === 'TIMEOUT') return 'supervisor не ответил вовремя — связь медленная';
  return e instanceof CmdError ? e.message : e instanceof Error ? e.message : String(e);
}

/** Варианты селекта: 5 мин … 4 ч, «никогда» последней; значение вне списка (env службы, свой срок) — своей строкой, чтобы селект не молчал. */
export function idleChoices(s: ServerSettings | null): Array<{ value: Choice; label: string }> {
  const known = IDLE_CHOICES.map(([ms, label]): { value: Choice; label: string } => ({ value: String(ms), label }));
  if (s !== null && s.idleTimeoutMs !== 0 && !IDLE_CHOICES.some(([ms]) => ms === s.idleTimeoutMs)) {
    known.push({ value: String(s.idleTimeoutMs), label: `${idleTimeoutLabel(s.idleTimeoutMs)} (своя)` });
  }
  return [...known, { value: NEVER, label: 'никогда' }];
}

/** Значение селекта по настройкам: '' — пока неизвестно (селект выключен). */
export function idleChoiceOf(s: ServerSettings | null): Choice {
  if (s === null) return '';
  return s.idleTimeoutMs === 0 ? NEVER : String(s.idleTimeoutMs);
}

/** Миллисекунды из значения селекта («never» — 0). */
export const idleMsOf = (v: Choice): number => (v === NEVER ? 0 : Number(v));

/**
 * Карточка с готовыми данными (SSR-тесты — рендер в строку): значения, «никогда», старый сервер без настройки.
 * supported=false — «на сервере нет настройки» (сервер на связи, но возможности не объявил); offline=true без supported —
 * «нет связи» (возможность узнать неоткуда); s=null — читаем (селект выключен); onChange нет — только чтение.
 */
export function SessionsCard({ s, supported, offline = false, err, onChange, local }: { s: ServerSettings | null; supported: boolean; offline?: boolean; err?: string; onChange?: (ms: number) => void; /** «этот компьютер» — слова подсказки про этот компьютер */ local?: boolean }) {
  if (!supported) {
    return (
      <Card title="Сессии" aside="сколько живут">
        {offline
          ? <div data-live="sessions-card" data-supported="unknown"><Note>Нет связи с сервером — настройка покажется после подключения.</Note></div>
          : <div data-live="sessions-card" data-supported="false"><Note>На сервере нет настройки — обновите supervisor (приложение новее службы).</Note></div>}
      </Card>
    );
  }
  const spec: SelectRowSpec<Choice> = {
    label: 'Останавливать процесс после простоя',
    hint: local
      ? 'Сессия и история остаются — сообщение разбудит. Процесс Claude Code на этом компьютере останавливается, память освобождается'
      : 'Сессия и история остаются — сообщение разбудит. Процесс Claude Code на сервере останавливается, память освобождается',
    options: idleChoices(s),
  };
  return (
    <Card title="Сессии" aside="сколько живут">
      <div data-live="sessions-card" data-supported="true" data-idle={s === null ? undefined : s.idleTimeoutMs}>
        <SelectRow spec={spec} ariaLabel="Останавливать процесс после простоя" value={idleChoiceOf(s)} disabled={s === null || onChange === undefined} onChange={(v) => onChange?.(idleMsOf(v))} />
      </div>
      {err !== undefined && err !== '' && <Note warn>{err}</Note>}
    </Card>
  );
}

/** Карточка «Сессии» сервера: читает cmd:server.settings (только если сервер объявил возможность), правка — сразу, ответ сервера — истина. */
export function SessionsSettings({ client, local }: { client: SupervisorClient; local?: boolean }) {
  const [s, setS] = useState<ServerSettings | null>(null);
  const [err, setErr] = useState('');
  const [unsupported, setUnsupported] = useState(false);
  const declared = client.serverFeatures.includes(SERVER_SETTINGS_FEATURE);
  const supported = declared && !unsupported;
  // возможности узнают из ack hello: без связи их неоткуда — «нет связи», а не «на сервере нет настройки»
  const offline = !declared && client.status !== 'live' && client.status !== 'reconnecting';

  useEffect(() => {
    if (!declared) return;
    let alive = true;
    void client.serverSettings()
      .then((v) => { if (alive) setS(v); })
      .catch((e) => { if (!alive) return; if (e instanceof CmdError && e.code === 'UNSUPPORTED') setUnsupported(true); else setErr(errText(e)); });
    return () => { alive = false; };
  }, [client, declared]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = (ms: number): void => {
    const prev = s;
    setErr('');
    // сразу применяем в селекте, ответ сервера — истина; ошибка — откат и текст
    setS((cur) => (cur ? { idleTimeoutMs: ms } : cur));
    void client.setServerSettings({ idleTimeoutMs: ms })
      .then((v) => setS(v))
      .catch((e) => { setS(prev); if (e instanceof CmdError && e.code === 'UNSUPPORTED') setUnsupported(true); else setErr(errText(e)); });
  };

  return <SessionsCard s={s} supported={supported} {...(offline ? { offline } : {})} {...(err !== '' ? { err } : {})} onChange={apply} {...(local ? { local } : {})} />;
}

export type { ServerSettingsValue };
