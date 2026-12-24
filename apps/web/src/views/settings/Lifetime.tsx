// Настройки → «Общие» → «Сколько живут сессии» (22.12, просьба владельца; scope-v1 принцип 6 — «N и M — в настройках»):
// «Останавливать после простоя» (никогда / 5 мин … 4 ч), «При нехватке памяти гасить спокойные после» (N), «Свободной памяти
// меньше, МБ» (порог), «Не трогать тяжелее, МБ» (M; 0 — смотреть всех). Слова — как в принципе 6: «занятые не гаснут никогда;
// погашенная разбудится сообщением». Исполняет хост (cmd:server.settings / .set, форма protocol) — действует сразу, переживает
// рестарт (data/server.json). Правит admin (таблица прав протокола: .set — admin, чтение — read); телефон — только чтение;
// хост без возможности (старый) — блока нет.
import { useEffect, useRef, useState } from 'react';
import { IDLE_CHOICES, idleTimeoutLabel, type ServerSettings, type ServerSettingsPatch } from '@perimeter/protocol';
import { ClientError } from '../../lib/client';
import { useConsole } from '../../app/Console';
import { SecHead, Select, SetRow } from '../../components/primitives';

/** «никогда» в селекте простоя (на хосте — 0); прочие значения — миллисекунды строкой */
export const NEVER = 'never';
type Choice = string;

/** N: после какого простоя спокойную можно погасить при нехватке памяти — «сразу» (0) и дальше. */
export const WARM_CHOICES: ReadonlyArray<readonly [number, string]> = [
  [0, 'сразу'], [60_000, '1 мин'], [5 * 60_000, '5 мин'], [10 * 60_000, '10 мин'], [30 * 60_000, '30 мин'], [60 * 60_000, '1 ч'], [2 * 60 * 60_000, '2 ч'],
];

function withOwn(s: ServerSettings | null, ms: number | undefined, known: ReadonlyArray<readonly [number, string]>, ownLabel: (ms: number) => string): Array<[Choice, string]> {
  const out: Array<[Choice, string]> = known.map(([k, label]): [Choice, string] => [String(k), label]);
  if (s !== null && ms !== undefined && !known.some(([k]) => k === ms)) out.push([String(ms), `${ownLabel(ms)} (своё)`]);
  return out;
}
/** Простой: 5 мин … 4 ч, «никогда» последней; значение вне списка (env службы, своё) — своей строкой, чтобы селект не молчал. */
export function idleChoices(s: ServerSettings | null): Array<[Choice, string]> {
  return [...withOwn(s, s?.idleTimeoutMs || undefined, IDLE_CHOICES, idleTimeoutLabel), [NEVER, 'никогда']];
}
/** N: сразу / 1 мин … 2 ч; своё — своей строкой. */
export function warmChoices(s: ServerSettings | null): Array<[Choice, string]> {
  return withOwn(s, s?.warmIdleMs, WARM_CHOICES, idleTimeoutLabel);
}
export const idleChoiceOf = (s: ServerSettings | null): Choice => (s === null ? '' : s.idleTimeoutMs === 0 ? NEVER : String(s.idleTimeoutMs));
export const warmChoiceOf = (s: ServerSettings | null): Choice => (s === null || s.warmIdleMs === undefined ? '' : String(s.warmIdleMs));
export const idleMsOf = (v: Choice): number => (v === NEVER ? 0 : Number(v));
/** МБ из поля: пусто и мусор — 0 (диапазон проверит хост). */
export const mbOf = (text: string): number => { const n = Number(text.trim()); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; };

/** Отказ хаба словами: не ответил вовремя — связь; UNAUTHORIZED — нет права; SCHEMA — вне диапазона. */
export function lifetimeError(e: unknown): string {
  if (e instanceof ClientError && e.code === 'TIMEOUT') return 'сервер не ответил вовремя — связь медленная';
  if (e instanceof ClientError && e.code === 'UNAUTHORIZED') return 'у этого устройства нет права администратора — «сколько живут сессии» правят только администраторы';
  if (e instanceof ClientError && e.code === 'SCHEMA') return 'значение вне диапазона: простой — до 24 ч, память — целые МБ';
  return e instanceof Error ? e.message.replace(/^[A-Z_]+: /, '') : String(e);
}

/** Блок с готовыми данными (SSR-тесты — рендер в строку): четыре строки; readOnly — селекты и поля выключены с подсказкой; s=null — читаем. */
export function LifetimeRows({ s, readOnly, onChange, err }: { s: ServerSettings | null; readOnly: boolean; onChange?: (patch: ServerSettingsPatch) => void; err?: string }) {
  const off = s === null || readOnly || onChange === undefined;
  // числовые поля — локальный текст, уходят по blur/Enter: каждый нажатый символ не шлём
  const [minFree, setMinFree] = useState(() => (s?.warmMinFreeMb === undefined ? '' : String(s.warmMinFreeMb)));
  const [heavy, setHeavy] = useState(() => (s?.warmHeavyMb === undefined ? '' : String(s.warmHeavyMb)));
  useEffect(() => { setMinFree(s?.warmMinFreeMb === undefined ? '' : String(s.warmMinFreeMb)); setHeavy(s?.warmHeavyMb === undefined ? '' : String(s.warmHeavyMb)); }, [s?.warmMinFreeMb, s?.warmHeavyMb]);
  const commit = (text: string, cur: number | undefined, key: 'warmMinFreeMb' | 'warmHeavyMb', reset: () => void): void => {
    const n = mbOf(text);
    if (cur !== undefined && n === cur) { reset(); return; }
    onChange?.({ [key]: n });
  };
  return (
    <>
      <SecHead style={{ marginTop: 14 }} small="занятые не гаснут никогда; погашенная разбудится сообщением">Сколько живут сессии</SecHead>
      <div data-live="lifetime" data-readonly={readOnly ? 'true' : undefined} data-idle={s === null ? undefined : s.idleTimeoutMs} data-warm-idle={s?.warmIdleMs} data-min-free={s?.warmMinFreeMb} data-heavy={s?.warmHeavyMb}>
        <SetRow title="Останавливать после простоя" sub={s === null ? 'читаю настройки…' : s.idleTimeoutMs === 0 ? 'никогда: процесс сессии живёт, пока сессию не остановят' : `через ${idleTimeoutLabel(s.idleTimeoutMs)} без сообщений процесс останавливается — история остаётся, сообщение разбудит`}>
          <Select ariaLabel="Останавливать после простоя" value={idleChoiceOf(s)} options={idleChoices(s)} onChange={(v) => onChange?.({ idleTimeoutMs: idleMsOf(v) })} width={220} disabled={off} />
        </SetRow>
        {/* тепло по памяти — только у хоста v2 (настройки несут warm*); бета за адаптером их не знает — строк нет */}
        {s !== null && s.warmIdleMs !== undefined && (
          <>
        <SetRow title="При нехватке памяти гасить спокойные после" sub={s === null ? 'читаю настройки…' : s.warmIdleMs === undefined ? 'хост не сообщает' : s.warmIdleMs === 0 ? 'сразу любого спокойного — первыми тяжёлые и те, кто давно ждёт; занятые не трогаем' : `простоявших не меньше ${idleTimeoutLabel(s.warmIdleMs)} — первыми тяжёлые и те, кто давно ждёт; занятые не трогаем`}>
          <Select ariaLabel="При нехватке памяти гасить спокойные после" value={warmChoiceOf(s)} options={warmChoices(s)} onChange={(v) => onChange?.({ warmIdleMs: Number(v) })} width={220} disabled={off || s?.warmIdleMs === undefined} />
        </SetRow>
        <SetRow title="Свободной памяти меньше, МБ" sub="гасить спокойных, пока свободной памяти меньше этого порога">
          <input className="mono" type="number" min={0} max={1024 * 1024} step={1} value={minFree} aria-label="Свободной памяти меньше, МБ" disabled={off} data-live="lifetime-min-free"
            onChange={(e) => setMinFree(e.target.value)} onBlur={() => commit(minFree, s?.warmMinFreeMb, 'warmMinFreeMb', () => setMinFree(String(s?.warmMinFreeMb ?? '')))}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} style={{ width: 140 }} />
        </SetRow>
        <SetRow title="Не трогать тяжелее, МБ" sub="легче этого — не кандидат, когда вес известен; 0 — смотреть всех">
          <input className="mono" type="number" min={0} max={1024 * 1024} step={1} value={heavy} aria-label="Не трогать тяжелее, МБ" disabled={off} data-live="lifetime-heavy"
            onChange={(e) => setHeavy(e.target.value)} onBlur={() => commit(heavy, s?.warmHeavyMb, 'warmHeavyMb', () => setHeavy(String(s?.warmHeavyMb ?? '')))}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} style={{ width: 140 }} />
        </SetRow>
          </>
        )}
      </div>
      {readOnly && <div className="tnote" data-live="lifetime-ro">Только чтение: менять «сколько живут сессии» можно с компьютера — администратором.</div>}
      {err && <div className="tnote err" role="alert" data-live="lifetime-err">{err}</div>}
    </>
  );
}

/** Как часто перечитывать настройки, пока блок открыт: правка из другого окна или протоколом — события нет, спрашиваем (как пул — sysStats). */
export const LIFETIME_POLL_MS = 10_000;

/** Блок «Сколько живут сессии» в живом режиме: читает настройки (ack hello, потом cmd:server.settings), правит с правом admin; телефон — чтение; старый хост — ничего. */
export function Lifetime({ phone = false }: { phone?: boolean }) {
  const c = useConsole();
  const live = c.live && c.source ? c.source : null;
  const [s, setS] = useState<ServerSettings | null>(null);
  const [err, setErr] = useState('');
  /** номер правки: ответ опроса, ушедшей до правки, не затирает её результат (гонка «опрос старого состояния» против set) */
  const applySeq = useRef(0);
  const can = live !== null && live.canServerSettings;
  const admin = live !== null && live.can('admin');
  const readOnly = phone || !admin;
  useEffect(() => {
    if (!live || !can) return;
    let alive = true;
    setS(live.serverSettings ?? null);
    const refresh = (): void => {
      const n = applySeq.current;
      void live.loadServerSettings().then((v) => { if (alive && applySeq.current === n) setS(v); }).catch((e: unknown) => { if (alive && applySeq.current === n) setErr(lifetimeError(e)); });
    };
    refresh();
    // правка из другого окна или протоколом события не шлёт — перечитываем, пока блок открыт
    const t = setInterval(refresh, LIFETIME_POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, [live, can]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!live || !can) return null;
  const apply = (patch: ServerSettingsPatch): void => {
    const prev = s;
    applySeq.current++;
    setErr('');
    setS((cur) => (cur ? { ...cur, ...patch } : cur)); // сразу в строках; ответ сервера — истина, ошибка — откат
    void live.setServerSettings(patch)
      .then((v) => setS(v))
      .catch((e: unknown) => { setS(prev); setErr(lifetimeError(e)); });
  };
  return <LifetimeRows s={s} readOnly={readOnly} onChange={readOnly ? undefined : apply} {...(err !== '' ? { err } : {})} />;
}
