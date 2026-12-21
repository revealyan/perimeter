// Настройки → «Субагенты» (этап 3.5, ЭП-2; живой режим, раздел виден, когда хост объявил делегирование — возможность
// `delegate` в ack): аккаунт и режим разрешений воркера по умолчанию — когда в вызове delegate_to_agent не сказано
// явно (cmd:delegate.settings / .set — форма беты: null — «как у родителя»; право admin по таблице протокола);
// у каждого профиля — чекбокс «делегирование» (флаг delegate реестра) только чтением: правится `perimeter-v2 account`,
// команды правки профиля в хосте ещё нет (ЭП-3). Форма и слова — как в бете (settings/DelegateSettings.tsx).
import { useEffect, useState } from 'react';
import type { DelegateSettings } from '@perimeter/protocol';
import { ClientError, type ProfileInfo } from '../../lib/client';
import { DELEGATE_MODES, modeLabel } from '../../lib/delegate';
import { cx } from '../../lib/cx';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { PageHead, SecHead, Select, SetRow } from '../../components/primitives';

/** «как у родителя» в селектах (null на сервере) */
export const PARENT = 'parent' as const;
type Choice = typeof PARENT | string;
export type DelegatePatch = { account?: string | null; mode?: string | null };

/** Отказ хаба словами: не ответил вовремя — связь; UNAUTHORIZED — нет права; BAD_MODE — режим. */
export function errText(e: unknown): string {
  if (e instanceof ClientError && e.code === 'TIMEOUT') return 'сервер не ответил вовремя — связь медленная';
  if (e instanceof ClientError && e.code === 'UNAUTHORIZED') return 'у этого устройства нет права администратора — настройки сабагентов читают и правят только администраторы';
  return e instanceof Error ? e.message.replace(/^[A-Z_]+: /, '') : String(e);
}

/** Подпись профиля: displayName — name (когда отличаются), иначе name. */
export function profileLabel(p: { name: string; displayName?: string }): string {
  return p.displayName !== undefined && p.displayName !== p.name ? `${p.displayName} — ${p.name}` : p.name;
}

/** Варианты селекта аккаунтов: «как у родителя», профили хаба; выбранный ранее аккаунт, которого больше нет, — с пометкой (селект не молчит). */
export function accountChoices(s: DelegateSettings | null, profiles: ReadonlyArray<ProfileInfo>): Array<[Choice, string]> {
  return [
    [PARENT, 'Как у родителя'],
    ...profiles.map((p): [Choice, string] => [p.name, profileLabel(p)]),
    ...(s !== null && s.account !== null && !profiles.some((p) => p.name === s.account) ? [[s.account, `${s.account} (аккаунта нет)`] as [Choice, string]] : []),
  ];
}

export function modeChoices(): Array<[Choice, string]> {
  return [[PARENT, 'Как у родителя'], ...DELEGATE_MODES.map(([id, label]): [Choice, string] => [id, label])];
}

/** Переключатель только чтением (флаг, который правится вне пульта). */
function ReadOnlySwitch({ on, label, hint }: { on: boolean; label: string; hint: string }) {
  return <span className={cx('sw', 'ro', !on && 'off')} role="switch" aria-checked={on} aria-disabled="true" aria-label={label} title={hint} data-live="profile-delegate" data-on={on}><i></i></span>;
}

/** Страница с готовыми данными (SSR-тесты — рендер в строку): селекты, ошибка, чекбоксы профилей. */
export function AgentsRows({ s, profiles, admin, onChange, err }: { s: DelegateSettings | null; profiles: ReadonlyArray<ProfileInfo>; admin: boolean; onChange?: (patch: DelegatePatch) => void; err?: string }) {
  const account = s === null || s.account === null ? PARENT : s.account;
  const mode = s === null || s.mode === null ? PARENT : s.mode;
  const accountLabel = s !== null && s.account !== null ? profiles.find((p) => p.name === s.account) : undefined;
  return (
    <>
      <SecHead style={{ marginTop: 4 }} small="когда в вызове delegate_to_agent не сказано явно">По умолчанию</SecHead>
      <SetRow title="Аккаунт воркера" sub={s === null ? 'читаю настройки…' : s.account === null ? 'воркер идёт под аккаунтом сессии-родителя — с теми же серверами (MCP)' : `воркеры без явного указания идут под «${accountLabel ? profileLabel(accountLabel) : s.account}»`}>
        <Select value={account} options={accountChoices(s, profiles)} onChange={(v) => onChange?.({ account: v === PARENT ? null : v })} width={320} />
      </SetRow>
      <SetRow title="Режим разрешений" sub={s === null ? 'читаю настройки…' : s.mode === null ? 'как у сессии-родителя: «Авто» у родителя — «Авто» у воркера' : `${modeLabel(s.mode)} — ${DELEGATE_MODES.find(([id]) => id === s.mode)?.[2] ?? 'как задано'}`}>
        <Select value={mode} options={modeChoices()} onChange={(v) => onChange?.({ mode: v === PARENT ? null : v })} width={320} />
      </SetRow>
      {!admin && <div className="tnote err" data-live="delegate-settings-ro">Только чтение: у этого устройства нет права администратора — менять настройки сабагентов нельзя.</div>}
      {err && <div className="tnote err" role="alert" data-live="delegate-settings-err">{err}</div>}
      <SecHead small="правится `perimeter-v2 account` — команды правки профиля в хосте ещё нет">Аккаунты</SecHead>
      {profiles.length === 0 && <div className="dim" style={{ fontSize: 13.5, padding: '4px 2px 0' }}>Профилей нет — аккаунт один, воркеры идут под ним.</div>}
      {profiles.map((p) => (
        <SetRow key={p.name} title={profileLabel(p)} sub={p.delegate === false ? 'делегирование выключено записью delegate: false — сессии аккаунта не получают инструмент' : 'сессии аккаунта получают инструмент delegate_to_agent'}>
          <ReadOnlySwitch on={p.delegate !== false} label={`Делегирование: ${profileLabel(p)}`} hint="Только чтение: правится `perimeter-v2 account` (ЭП-3 даст команду из пульта)" />
        </SetRow>
      ))}
      <div className="dim" style={{ fontSize: 12.5, padding: '10px 2px 0' }}>Вне git-репозитория воркер только читает: команды — с разрешения. В режиме «Авто» вызов «запустить воркера» решает классификатор — карточки на каждый запуск нет. Воркер — отдельная сессия проекта: в списке вложенной строкой под родителем, в git — своя копия-ветка.</div>
    </>
  );
}

export function Agents() {
  const c = useConsole();
  const live = c.live ? c.source : null;
  const [s, setS] = useState<DelegateSettings | null>(null);
  const [profiles, setProfiles] = useState<ProfileInfo[]>([]);
  const [err, setErr] = useState('');
  const admin = live?.can('admin') ?? false;
  useEffect(() => {
    if (!live) return;
    let alive = true;
    void live.profileList().then((p) => { if (alive) setProfiles(p); }, () => undefined);
    void live.delegateSettings().then((v) => { if (alive) setS(v); }, (e: unknown) => { if (alive) setErr(errText(e)); });
    return () => { alive = false; };
  }, [live]);
  // сразу применяем в селектах, ответ сервера — истина; ошибка — откат и текст (как в бете)
  const apply = (patch: DelegatePatch): void => {
    const prev = s;
    setErr('');
    setS((cur) => (cur ? { ...cur, ...(patch.account !== undefined ? { account: patch.account } : {}), ...(patch.mode !== undefined ? { mode: patch.mode } : {}) } : cur));
    void live?.setDelegateSettings(patch).then((v) => setS(v), (e: unknown) => { setS(prev); setErr(errText(e)); });
  };
  return (
    <section className="page" style={{ paddingBottom: 14 }} data-live="agents">
      <PageHead title="Субагенты" sub="Делегирование: под каким аккаунтом и в каком режиме запускается воркер" />
      <AgentsRows s={s} profiles={profiles} admin={admin} onChange={admin ? apply : undefined} err={err || undefined} />
      <div className="dim" style={{ fontSize: 12.5, padding: '10px 2px 0', display: 'flex', gap: 6, alignItems: 'center' }}><Icon n="info" s />Карточка воркера в ленте родителя: статус, «Открыть ленту», «Стоп»; итог воркера приходит в ленту родителя отдельной записью.</div>
    </section>
  );
}
