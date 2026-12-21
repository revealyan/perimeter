// Настройки → «Аккаунты и модели». Подставный режим — макет (кадр 09: аккаунты с лимитами, умолчания, авто-режим).
// Живой режим (этап 3.5, ЭП-4; хост объявил возможность `accounts`): слева — аккаунты сервера карточками (аватар,
// подпись, провайдер · ключ / вход, состояние, мини-шкалы лимитов), первой — «По умолчанию» (аккаунт службы без записи
// в реестре: только чтение — модели из рукопожатия, ключ и лимиты — в окружении службы); справа — карточка выбранного:
// модели (источник, счётчик, «Обновить модели» — cmd:profile.models refresh), модель по умолчанию, окно автокомпакта и
// лимит ответа (селекты → cmd:profile.update), флаги запуска (список задач, делегирование, нативные субагенты, ultracode —
// переключатели → cmd:profile.update), лимиты (квота z.ai / окна подписки — cmd:profile.usage), ключ (задан · …ABCD;
// новый — только запись), «Войти» для подписки без входа, «Убрать» с подтверждением (PROFILE_IN_USE — словами «есть
// сессии»). «Добавить аккаунт» — диалог с вкладками «Подписка Claude» (cmd:profile.login.start → ссылка → «Открыть
// страницу входа» / «Скопировать ссылку», код → login.code, «Отменить» → login.cancel; браузер открывается только по
// кнопке), «Ключ API» (Anthropic, токен подписки — «Получить токен»), «Шлюз» (z.ai GLM, свой адрес: адрес + токен):
// проверка ключа мини-запросом перед добавлением (cmd:profile.check), добавление — cmd:profile.add; ключ живёт только
// в поле и в кадре команды, в состоянии пульта не остаётся. Ошибки — словами по кодам (lib/accounts.ts · accountError).
// Форма и слова — как в бете (AccountsSettings.tsx, AddAccountDialog.tsx). Телефон — только чтение (app/layout.tsx ·
// usePhone): список, состояние, лимиты. Клики — на стенде scripts/accounts-shot.mts в настоящем Chromium.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { UsageInfo, UsageWindow } from '@perimeter/protocol';
import type { LiveSource } from '../../data/live';
import type { Settings } from '../../data/types';
import { API_KEY_ROW, ACCOUNT_ROWS } from '../../data/mock';
import { useConsole } from '../../app/Console';
import { usePhone } from '../../app/layout';
import {
  KEY_TEMPLATES, accountError, accountKind, accountState, cardSub, checkFail, compactOptions, flagPatch, highOptions, keyOk, loginOver, loginText, modelText,
  modelsCount, nameProblem, normalOptions, orderWindows, profileLabel, providerText, resetIn, restartNote, sourceText, templateOf, urlOk, usageLine, usageTone,
  type KeyTemplate, type LoginEvent, type ProfilePatch,
} from '../../lib/accounts';
import type { ModelInfo, ProfileInfo } from '../../lib/client';
import { cx } from '../../lib/cx';
import { Icon } from '../../components/Icon';
import { useDismiss } from '../../components/Menu';
import { Bar, Btn, PageHead, RowCard, SecHead, Seg, Select, SetRow } from '../../components/primitives';

const ACCOUNTS: Array<[string, string]> = [['Claude · подписка · sonnet', 'Claude · подписка · sonnet'], ['Claude · подписка · opus', 'Claude · подписка · opus'], ['Codex · рабочий', 'Codex · рабочий'], ['z.ai · ключ API', 'z.ai · ключ API']];
const MODELS: Array<[string, string]> = [['haiku', 'haiku'], ['sonnet', 'sonnet'], ['gpt-5-codex', 'gpt-5-codex']];

export function Accounts() {
  const c = useConsole();
  if (c.source) return <LiveAccounts live={c.source} />;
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

/** Имя аккаунта службы (без записи в реестре) — строка «По умолчанию» в списке. */
export const DEFAULT_ACCOUNT = 'default';

/** Отказ хоста / хаба словами (по кодам беты) — с role=alert; ничего не было — ничего. */
export function AccountErrorNote({ e, kind }: { e: unknown; kind?: string }) {
  if (e === null || e === undefined || e === '') return null;
  return <div className="tnote err" role="alert" data-live={kind ?? 'account-error'}>{accountError(e)}</div>;
}

/** Подписка Claude (вход на странице Anthropic) — «C» на тёплом; остальное — первая буква имени на акценте. */
function Avatar({ p }: { p: ProfileInfo }) {
  const sub = p.auth !== undefined && p.keyEditable !== true;
  return <span className={cx('acc-ava', sub && 'is-claude')} aria-hidden>{sub ? 'C' : p.name.charAt(0).toUpperCase()}</span>;
}

/** Состояние значком и словом: «вошёл · почта», «не вошёл», «ключ …ABCD». */
function State({ p }: { p: ProfileInfo }) {
  const s = accountState(p);
  return <span className={cx('st', s.tone)} data-live="account-state" data-tone={s.tone}><Icon n={s.tone === 'ok' ? 'check' : s.tone === 'warn' ? 'warn' : 'dash'} s />{s.text}</span>;
}

const shortLabel = (w: UsageWindow): string => (/^5 час/.test(w.label) ? '5ч' : /^неделя$/.test(w.label) ? 'нед' : w.label);

/** Мини-шкалы лимитов (5 часов, неделя) — видно и в карточке списка. */
function UsageMini({ usage }: { usage: UsageInfo | undefined }) {
  if (!usage || usage.windows.length === 0) return null;
  const ws = orderWindows(usage.windows).slice(0, 2);
  return (
    <span className="usage-mini" title={usageLine(usage)} data-live="usage-mini">
      {ws.map((w) => <span key={w.id} className="usage-mini-w"><span className="dim">{shortLabel(w)}</span><span className={cx('usage-bar', `tone-${usageTone(w.pct)}`)} aria-hidden><i style={{ width: `${Math.max(2, Math.min(100, w.pct))}%` }} /></span><span className="mono">{Math.round(w.pct)}%</span></span>)}
    </span>
  );
}

/** Лимиты аккаунта (как /usage в Claude Code): окна с заполненностью и временем сброса; окон нет — заметка источника. */
export function UsageBars({ usage, note, loading, can, onRefresh }: { usage: UsageInfo | null | undefined; note?: string; loading?: boolean; can?: boolean; onRefresh?: () => void }) {
  const ws = usage ? orderWindows(usage.windows) : [];
  return (
    <div className="usage" data-live="usage">
      {ws.length > 0 ? (
        <ul className="usage-list">
          {ws.map((w) => (
            <li key={w.id}>
              <span className="usage-label">{w.label}</span>
              <span className={cx('usage-bar', `tone-${usageTone(w.pct)}`)} aria-hidden><i style={{ width: `${Math.max(1, Math.min(100, w.pct))}%` }} /></span>
              <span className="mono usage-pct">{Math.round(w.pct)}%</span>
              <span className="usage-reset">{w.used !== undefined && w.limit !== undefined ? `${w.used.toLocaleString('ru')} из ${w.limit.toLocaleString('ru')} · ` : ''}{resetIn(w.resetsAt)}</span>
            </li>
          ))}
        </ul>
      ) : <div className="dim acct-note" data-live="usage-note">{loading ? 'спрашиваю лимиты…' : note ?? 'лимиты ещё не получены'}</div>}
      {(usage?.plan !== undefined || usage !== undefined || can) && (
        <div className="usage-foot dim">
          {usage?.plan !== undefined && <span>тариф {usage.plan}</span>}
          {usage != null && <span>обновлено {new Date(usage.at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</span>}
          <span className="sp" />
          {can && <Btn sm ghost icon="refresh" disabled={loading} onClick={onRefresh} data-live="usage-refresh">{loading ? 'Спрашиваю…' : 'Обновить лимиты'}</Btn>}
        </div>
      )}
    </div>
  );
}

/** Переключатель флага запуска аккаунта (cmd:profile.update); без onChange или disabled — только чтение. */
export function FlagRow({ flag, label, on, disabled, onChange, children }: { flag: 'tasks' | 'delegate' | 'nativeAgents' | 'ultracode'; label: string; on: boolean; disabled?: boolean; onChange?: (v: boolean) => void; children: ReactNode }) {
  const ro = disabled === true || onChange === undefined;
  return (
    <div className="acc-check">
      <button type="button" role="switch" aria-checked={on} aria-label={label} aria-disabled={ro ? 'true' : undefined} data-live="flag" data-flag={flag} data-on={on} title={ro ? 'Только чтение' : label}
        className={cx('sw', !on && 'off', ro && 'ro')} onClick={() => { if (!ro) onChange(!on); }} />
      <span>{children}</span>
    </div>
  );
}

/** Варианты селекта моделей: «решает Claude Code» + модели аккаунта (+ текущая модель, которой нет в списке). */
export function modelOptions(p: ProfileInfo): Array<[string, string]> {
  const out: Array<[string, string]> = [['', p.modelsSource === 'manual' ? '—' : 'решает Claude Code']];
  for (const m of p.models ?? []) out.push([m.id, modelText(m)]);
  if (p.model !== undefined && !(p.models ?? []).some((m) => m.id === p.model)) out.push([p.model, p.model]);
  return out;
}
/** Варианты селекта лимита/окна: '' — «по умолчанию» (null на сервере). */
const limitOptions = (os: ReadonlyArray<{ value: number | null; label: string }>): Array<[string, string]> => os.map((o): [string, string] => [o.value === null ? '' : String(o.value), o.label]);

/**
 * Карточка выбранного аккаунта: модели, умолчания, флаги, лимиты, ключ, удаление. Страница с готовыми данными
 * (SSR-тесты — рендер в строку): правки — через live (эффекты и клики), ответы хоста — истина (список ведёт источник).
 */
export function AccountDetail({ live, p, admin, usage, usageNote, onLogin, onRemoved }: { live: LiveSource; p: ProfileInfo; admin: boolean; usage: UsageInfo | undefined; usageNote: string | undefined; onLogin: (p: ProfileInfo) => void; onRemoved: (p: ProfileInfo) => void }) {
  const [busy, setBusy] = useState<'' | 'refresh' | 'save' | 'usage' | 'del'>('');
  const [err, setErr] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);
  const [delErr, setDelErr] = useState('');
  const [key, setKey] = useState('');
  const [keyNote, setKeyNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  // лимиты — по входу (последнее известное; заново — кнопкой)
  useEffect(() => {
    if (p.usageSource === undefined || p.usage === false) return;
    let alive = true;
    setUsageLoading(true);
    void live.profileUsage(p.name).catch(() => undefined).finally(() => { if (alive) setUsageLoading(false); });
    return () => { alive = false; };
  }, [live, p.name, p.usageSource]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = (kind: 'refresh' | 'save', fn: () => Promise<unknown>): void => {
    setBusy(kind); setErr('');
    fn().catch((e: unknown) => setErr(accountError(e))).finally(() => setBusy(''));
  };
  const save = (patch: ProfilePatch): void => run('save', () => live.profileUpdate(p.name, patch));
  const saveFlag = (flag: 'tasks' | 'delegate' | 'nativeAgents' | 'ultracode', v: boolean): void => save(flagPatch(flag, v));
  const refreshUsage = (): void => {
    setBusy('usage'); setErr('');
    live.profileUsage(p.name, true).catch((e: unknown) => setErr(accountError(e))).finally(() => setBusy(''));
  };
  const remove = (): void => {
    setBusy('del'); setDelErr('');
    live.profileRemove(p.name).then(() => { setConfirmDel(false); onRemoved(p); }, (e: unknown) => setDelErr(accountError(e))).finally(() => setBusy(''));
  };
  const cleanKey = key.trim();
  const saveKey = (): void => {
    if (!keyOk(cleanKey)) return;
    setBusy('save'); setErr(''); setKeyNote(null);
    live.profileUpdate(p.name, { apiKey: cleanKey })
      .then((r) => { setKey(''); setKeyNote({ kind: 'ok', text: ['ключ сохранён', restartNote({ restarted: r.restarted ?? 0, busy: r.busy ?? 0 })].join(' · ') }); }, (e: unknown) => setKeyNote({ kind: 'err', text: accountError(e) }))
      .finally(() => setBusy(''));
  };
  const manual = p.modelsSource === 'manual';
  const models = p.models ?? [];
  const kind = accountKind(p);
  const editable = admin && p.modelsSource !== undefined && busy === '';
  return (
    <div className="acc-detail" aria-label={profileLabel(p)} data-live="account-detail" data-account={p.name} data-kind={kind}>
      <div className="acc-head">
        <h3>{profileLabel(p)}</h3>
        <State p={p} />
        {p.auth?.loggedIn === false && admin && <Btn icon="spark" onClick={() => onLogin(p)} disabled={busy !== ''} data-live="login">Войти</Btn>}
        <span className="sp" />
        {admin && p.modelsSource !== undefined && <Btn sm ghost icon="trash" onClick={() => { setConfirmDel(true); setDelErr(''); }} disabled={busy !== ''} data-live="remove-account" title="Убрать аккаунт с сервера вместе с ключом и настройками">Убрать</Btn>}
      </div>
      {confirmDel && (
        <div className="acc-del" role="alertdialog" aria-label="Удаление аккаунта" data-live="remove-confirm">
          <div className="acc-del-text">
            <b>Убрать аккаунт «{profileLabel(p)}»?</b>
            <span>{kind === 'subscription' ? 'Токен входа будет удалён — чтобы вернуть аккаунт, придётся входить заново.' : 'Ключ и настройки аккаунта будут удалены с сервера.'} Сессий у аккаунта быть не должно — архив в том числе.</span>
            {delErr !== '' && <span className="err" role="alert" data-live="remove-error">{delErr}</span>}
          </div>
          <Btn sm danger disabled={busy === 'del'} onClick={remove} data-live="remove-account-confirm">{busy === 'del' ? 'Убираю…' : 'Убрать'}</Btn>
          <Btn sm ghost disabled={busy === 'del'} onClick={() => setConfirmDel(false)} data-live="remove-cancel">Отмена</Btn>
        </div>
      )}
      <AccountErrorNote e={err} />
      {p.modelsSource === undefined && <div className="tnote" data-live="old-host">Хост этой среды старой версии — модели, умолчания и ключ здесь не настраиваются. Обновите его.</div>}
      {p.description !== undefined && <div className="dim acc-desc">{p.description}</div>}
      <div className="acc-src-row">
        <span className="acct-src">{sourceText(p)}</span>
        {!manual && p.modelsAt !== undefined && <span className="dim">обновлено {new Date(p.modelsAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>}
        <span className="sp" />
        <span className="dim">{modelsCount(models.length)}</span>
        {admin && <Btn sm ghost icon="refresh" disabled={busy !== ''} onClick={() => run('refresh', () => live.profileModels(p.name, true))} data-live="refresh-models" title="Спросить список у провайдера (/v1/models); не ответит — у Claude Code">{busy === 'refresh' ? 'Обновляю…' : 'Обновить модели'}</Btn>}
      </div>
      {models.length > 0 ? (
        <div className="acc-models" data-live="models">
          {models.map((m) => <span key={m.id} className={cx('am', m.id === p.model && 'on')} title={m.description ?? m.id}>{modelText(m)}{modelText(m) !== m.id && m.id.length <= 40 && <small className="mono">{m.id}</small>}</span>)}
        </div>
      ) : <div className="acc-empty" data-live="models-empty">{manual ? 'Список пуст — нажмите «Обновить модели» (спросит у провайдера) или задайте модели установщиком.' : 'Список ещё не получен — нажмите «Обновить модели».'}</div>}
      {p.modelsSource !== undefined && (
        <>
          <div className="acc-defs">
            <SetRow title="Модель по умолчанию" sub="для новых сессий аккаунта, пока в поле ввода не выбрали другую">
              <Select ariaLabel="Модель по умолчанию" value={p.model ?? ''} options={modelOptions(p)} disabled={!editable} onChange={(v) => save({ model: v === '' ? null : v })} width={230} data-live="default-model" />
            </SetRow>
            <SetRow title="Окно автокомпакта" sub="дойдя до окна, Claude Code сжимает историю; сессия без своего окна берёт его отсюда">
              <Select ariaLabel="Окно автокомпакта" value={p.compactWindow === undefined ? '' : String(p.compactWindow)} options={limitOptions(compactOptions(p.compactWindow))} disabled={!editable} onChange={(v) => save({ compactWindow: v === '' ? null : Number(v) })} width={230} data-live="compact-window" />
            </SetRow>
            <SetRow title="Лимит ответа" sub="потолок одного ответа целиком: размышления, текст и аргументы инструментов; идущим сессиям — сразу">
              <span className="acc-def-group">
                <Select ariaLabel="Лимит ответа обычно" value={p.maxOutput === undefined ? '' : String(p.maxOutput)} options={limitOptions(normalOptions(p.maxOutput))} disabled={!editable} onChange={(v) => save({ maxOutput: v === '' ? null : Number(v) })} width={170} data-live="max-output" />
                <span className="dim">на xhigh и max</span>
                <Select ariaLabel="Лимит ответа на xhigh и max" value={p.maxOutputHigh === undefined ? '' : String(p.maxOutputHigh)} options={limitOptions(highOptions(p.maxOutputHigh))} disabled={!editable} onChange={(v) => save({ maxOutputHigh: v === '' ? null : Number(v) })} width={150} data-live="max-output-high" />
              </span>
            </SetRow>
          </div>
          <div className="acc-checks">
            <FlagRow flag="tasks" label="Список задач" on={p.tasks !== false} disabled={!editable} onChange={(v) => saveFlag('tasks', v)}>
              <b>Список задач</b> — агент ведёт план (TaskCreate/TaskUpdate), как в Claude Code Desktop{p.tasks === false ? ' · выключен' : ''}; новым сессиям и после простоя
            </FlagRow>
            <FlagRow flag="delegate" label="Делегирование" on={p.delegate === true} disabled={!editable} onChange={(v) => saveFlag('delegate', v)}>
              <b>Делегирование</b> — агент может передавать задачи воркерам-сессиям других аккаунтов (тратится квота выбранного аккаунта){p.delegate === true ? '' : ' · выключено'}
            </FlagRow>
            <FlagRow flag="nativeAgents" label="Нативные субагенты" on={p.nativeAgents !== false} disabled={!editable} onChange={(v) => saveFlag('nativeAgents', v)}>
              <b>Нативные субагенты (Task)</b> — быстрые помощники в той же сессии; у шлюзов по умолчанию выключены (моделей Anthropic нет), кросс-аккаунтные воркеры — через делегирование
            </FlagRow>
            <FlagRow flag="ultracode" label="Ultracode" on={p.ultracode !== false} disabled={!editable} onChange={(v) => saveFlag('ultracode', v)}>
              <b>ultracode</b> — агент раздаёт работу субагентам{p.ultracode === false ? ' · выключен: кнопки в поле ввода нет' : ''}
            </FlagRow>
          </div>
        </>
      )}
      {p.usageSource !== undefined && (
        <>
          <SecHead small={p.usageSource === 'zai' ? 'квота GLM Coding Plan (z.ai)' : 'окна подписки Claude: 5 часов и неделя'} style={{ marginTop: 14 }}>Лимиты</SecHead>
          {p.usage === false && <div className="dim acct-note">Показ лимитов выключен у аккаунта — в строке статуса сессий их нет.</div>}
          <UsageBars usage={usage} note={usageNote} loading={usageLoading || busy !== ''} can={admin} onRefresh={refreshUsage} />
        </>
      )}
      {p.keyEditable === true && p.modelsSource !== undefined && (
        <div className="acc-key-row" data-live="key-row">
          <SetRow title="Ключ API" sub={p.keyHint ? <>задан · <code className="mono">{p.keyHint}</code> — уходит только на сервер и обратно не показывается</> : 'не задан — вставьте ключ аккаунта'}>
            <input type="password" className="mono" autoComplete="off" spellCheck={false} placeholder={p.keyHint ? 'новый ключ — заменит текущий' : 'вставьте ключ'} value={key} disabled={!admin} aria-label={`Ключ API · ${profileLabel(p)}`}
              onChange={(e) => { setKey(e.target.value); if (busy !== 'save') setKeyNote(null); }} onKeyDown={(e) => { if (e.key === 'Enter') saveKey(); }} data-live="key-input" />
            <Btn sm primary disabled={!admin || !keyOk(cleanKey) || busy !== ''} onClick={saveKey} data-live="key-save">{busy === 'save' ? 'Сохраняю…' : 'Сохранить ключ'}</Btn>
          </SetRow>
          {keyNote && <div className={cx('acct-note', keyNote.kind === 'err' ? 'err' : 'ok-text')} role={keyNote.kind === 'err' ? 'alert' : 'status'} data-live="key-note">{keyNote.text}</div>}
          {kind === 'gateway' && /z\.ai/i.test(providerText(p)) && <div className="dim acct-note">Для z.ai — ключ с вкладки «Personal Coding Plan»: ключи со вкладки «Standard» кодинг-план не берут (ошибка 429 · 1113).</div>}
        </div>
      )}
      <div className="dim acc-foot">Умолчания и флаги действуют новым сессиям аккаунта; лимит ответа — идущим сразу; новый ключ — спокойным сессиям со следующим сообщением.</div>
    </div>
  );
}

/** Строка «По умолчанию»: аккаунт службы (окружение юнита) — выбирается, чтобы прочитать; ключ и лимиты — вне реестра. */
export function DefaultCard({ models, defaultModel, on, onClick }: { models: readonly ModelInfo[]; defaultModel: string | undefined; on: boolean; onClick: () => void }) {
  const label = models.find((m) => m.id === defaultModel);
  return (
    <button type="button" role="option" aria-selected={on} className={cx('acc-card', 'default', on && 'on')} onClick={onClick} data-live="account" data-account={DEFAULT_ACCOUNT} data-kind="default">
      <span className="acc-ava" aria-hidden>П</span>
      <b className="acc-name">По умолчанию</b>
      <span className="acc-side"><span className="st dim" data-live="account-state" data-tone="dim"><Icon n="lock" s />только чтение</span></span>
      <span className="acc-sub dim">{['аккаунт службы', models.length ? modelsCount(models.length) : null, label ? `модель ${modelText(label)}` : null].filter(Boolean).join(' · ')}</span>
    </button>
  );
}
/** Карточка «По умолчанию» — только чтение: что есть у аккаунта службы (модели из рукопожатия) и почему остальное — установщиком. */
export function DefaultDetail({ models, defaultModel }: { models: readonly ModelInfo[]; defaultModel: string | undefined }) {
  const label = models.find((m) => m.id === defaultModel);
  return (
    <div className="acc-detail" aria-label="По умолчанию" data-live="account-detail" data-account={DEFAULT_ACCOUNT} data-kind="default">
      <div className="acc-head"><h3>По умолчанию</h3><span className="st dim" data-live="account-state" data-tone="dim"><Icon n="lock" s />только чтение</span></div>
      <div className="dim acc-desc">Аккаунт службы Perimeter: ключ и адрес — в окружении юнита, сессии без профиля идут под ним. Здесь только чтение: проверить ключ, лимиты и модели хост умеет лишь у аккаунтов с записью в реестре.</div>
      <div className="acc-src-row"><span className="acct-src">модели из рукопожатия</span><span className="sp" /><span className="dim">{modelsCount(models.length)}</span></div>
      {models.length > 0 ? (
        <div className="acc-models" data-live="models">
          {models.map((m) => <span key={m.id} className={cx('am', m.id === defaultModel && 'on')} title={m.description ?? m.id}>{modelText(m)}{modelText(m) !== m.id && <small className="mono">{m.id}</small>}</span>)}
        </div>
      ) : <div className="acc-empty" data-live="models-empty">Список моделей не отдаётся — задайте его установщиком (perimeter-v2 account).</div>}
      <div className="dim acc-foot">Ключ и умолчания аккаунта службы правятся установщиком на сервере: <code className="mono">perimeter-v2 account …</code></div>
    </div>
  );
}

/** Карточка аккаунта в списке: аватар, подпись, провайдер · ключ/вход, мини-шкалы, состояние. */
export function AccountCard({ p, on, usage, onClick }: { p: ProfileInfo; on: boolean; usage: UsageInfo | undefined; onClick: () => void }) {
  return (
    <button type="button" role="option" aria-selected={on} className={cx('acc-card', on && 'on')} onClick={onClick} data-live="account" data-account={p.name} data-kind={accountKind(p)} title={cardSub(p)}>
      <Avatar p={p} />
      <b className="acc-name">{profileLabel(p)}</b>
      <span className="acc-side"><State p={p} /></span>
      <span className="acc-sub dim">{cardSub(p)}</span>
      <span className="acc-side acc-side-b"><UsageMini usage={usage} /></span>
    </button>
  );
}

/** Телефон: только чтение — список аккаунтов строками-карточками (состояние, модель, лимиты), первой — «По умолчанию». */
export function AccountsPhone({ accounts, models, defaultModel, usageOf, loadUsage }: { accounts: readonly ProfileInfo[]; models: readonly ModelInfo[]; defaultModel: string | undefined; usageOf: (name: string) => UsageInfo | undefined; loadUsage?: (name: string) => Promise<unknown> }) {
  const label = models.find((m) => m.id === defaultModel);
  // лимиты — по входу для аккаунтов с источником (квота z.ai, окна подписки): карточки телефона их не загружают
  const withLimits = accounts.filter((p) => p.usageSource !== undefined && p.usage !== false).map((p) => p.name).join('\n');
  useEffect(() => {
    if (!loadUsage) return;
    for (const name of withLimits.split('\n')) if (usageOf(name) === undefined) void loadUsage(name).catch(() => undefined);
  }, [loadUsage, withLimits]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div data-live="accounts-phone">
      <div className="dimnote"><Icon n="info" s />Только чтение: аккаунты, ключи и флаги правятся в окне пульта</div>
      {!accounts.some((p) => p.name === DEFAULT_ACCOUNT) && (
        <RowCard icon="server" name="По умолчанию" data-account={DEFAULT_ACCOUNT} data-kind="default" note={['аккаунт службы', models.length ? modelsCount(models.length) : null, label ? `модель ${modelText(label)}` : null].filter(Boolean).join(' · ')}>
          <span className="st"><Icon n="lock" s />только чтение</span>
        </RowCard>
      )}
      {accounts.map((p) => {
        const s = accountState(p);
        const u = usageOf(p.name);
        return (
          <RowCard key={p.name} icon="bot" name={profileLabel(p)} data-account={p.name} data-kind={accountKind(p)}
            note={<>{p.description ?? cardSub(p)}{p.model ? ` · модель ${p.model}` : ''}{p.models ? ` · ${modelsCount(p.models.length)}` : ''}</>}>
            <span className={cx('st', s.tone === 'ok' ? 'ok' : s.tone === 'warn' ? 'w' : undefined)} data-live="account-state" data-tone={s.tone}><Icon n={s.tone === 'ok' ? 'check' : s.tone === 'warn' ? 'warn' : 'dash'} s />{s.text}</span>
            {u && u.windows.length > 0 && <span className="pbars" data-live="usage-mini">{orderWindows(u.windows).map((w) => <Bar key={w.id} label={w.label} value={`${Math.round(w.pct)}%`} pct={w.pct} warn={usageTone(w.pct) === 'warn'} err={usageTone(w.pct) === 'err'} />)}</span>}
          </RowCard>
        );
      })}
      {accounts.length === 0 && <div className="dim" style={{ fontSize: 13.5, padding: '6px 2px' }}>Профилей нет — аккаунт один (служба).</div>}
    </div>
  );
}

/** Живой раздел: список → карточка; правки — команды хоста; телефон — только чтение. */
export function LiveAccounts({ live }: { live: LiveSource }) {
  const c = useConsole();
  const phone = usePhone();
  const sub = useCallback((fn: () => void) => live.subscribe(fn), [live]);
  const accounts = useSyncExternalStore(sub, () => live.accounts, () => live.accounts);
  const [sel, setSel] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | { login?: ProfileInfo }>(null);
  const [loaded, setLoaded] = useState(false);
  const admin = live.can('admin');
  const generation = live.connGeneration;
  // список с полными сведениями хоста — по входу и после переподключения (пока связи не было, всё могло измениться)
  useEffect(() => {
    let alive = true;
    void live.loadAccounts().catch(() => undefined).finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [live, generation]);
  const selected = sel === DEFAULT_ACCOUNT ? DEFAULT_ACCOUNT : sel !== null && accounts.some((p) => p.name === sel) ? sel : accounts[0]?.name ?? null;
  const cur = accounts.find((p) => p.name === selected);
  const usage = useSyncExternalStore(sub, () => (selected !== null && selected !== DEFAULT_ACCOUNT ? live.usageOf(selected) : undefined), () => (selected !== null && selected !== DEFAULT_ACCOUNT ? live.usageOf(selected) : undefined));
  const usageNote = selected !== null && selected !== DEFAULT_ACCOUNT ? live.usageNoteOf(selected) : undefined;
  if (phone) return <section className="page accounts accounts-phone" data-live="accounts"><AccountsPhone accounts={accounts} models={live.models} defaultModel={live.defaultModel} usageOf={(n) => live.usageOf(n)} loadUsage={(n) => live.profileUsage(n)} /></section>;
  return (
    <section className="page accounts" style={{ paddingBottom: 14 }} data-live="accounts">
      <PageHead title="Аккаунты и модели" sub="Кто отвечает: аккаунты сервера, их модели и умолчания · ключи остаются на сервере">
        {admin && live.canAccounts && <Btn primary icon="plus" onClick={() => setDialog({})} data-live="add-account">Добавить аккаунт</Btn>}
      </PageHead>
      {!live.canAccounts && <div className="tnote" data-live="no-accounts">Хост не управляет аккаунтами с этой установки (возможность <code className="mono">accounts</code> не объявлена) — список только чтение: команды аккаунтов выключены (PERIMETER_ACCOUNTS=0) или хост старой версии.</div>}
      {!admin && live.canAccounts && <div className="dimnote"><Icon n="info" s />Только чтение: у этого устройства нет права администратора — аккаунты меняет администратор</div>}
      <div className="acc-grid">
        <div className="acc-list" role="listbox" aria-label="Аккаунты" data-live="account-list">
          <DefaultCard models={live.models} defaultModel={live.defaultModel} on={selected === DEFAULT_ACCOUNT} onClick={() => setSel(DEFAULT_ACCOUNT)} />
          {accounts.map((p) => <AccountCard key={p.name} p={p} on={p.name === selected} usage={live.usageOf(p.name)} onClick={() => setSel(p.name)} />)}
          {loaded && accounts.length === 0 && <div className="dim" style={{ fontSize: 13.5, padding: '6px 2px' }} data-live="no-profiles">{admin ? 'Аккаунтов с записью в реестре нет — добавьте подписку Claude или ключ API: «Добавить аккаунт». Аккаунт службы — строка «По умолчанию».' : 'Аккаунтов с записью в реестре нет — сессии идут под аккаунтом службы.'}</div>}
        </div>
        {selected === DEFAULT_ACCOUNT
          ? <DefaultDetail models={live.models} defaultModel={live.defaultModel} />
          : cur
            ? <AccountDetail key={cur.name} live={live} p={cur} admin={admin} usage={usage} usageNote={usageNote} onLogin={(p) => setDialog({ login: p })} onRemoved={(p) => { c.showToast(`Аккаунт «${profileLabel(p)}» убран`); setSel(null); }} />
            : <div className="acc-detail"><div className="dim" data-live="accounts-empty">{loaded ? 'Выберите аккаунт слева.' : 'Читаю аккаунты…'}</div></div>}
      </div>
      {dialog && (
        <>
          <div className="scrim"></div>
          <AddAccountDialog live={live} {...(dialog.login ? { loginProfile: dialog.login } : {})} onClose={() => setDialog(null)} onAdded={(p, how) => { setDialog(null); setSel(p.name); c.showToast(`Аккаунт «${profileLabel(p)}» ${how}`); }} />
        </>
      )}
    </section>
  );
}

/* ─── диалог «Добавить аккаунт» ─── */

/** Открыть ссылку входа в системном браузере — только по кнопке (в приложении main перехватит window.open). */
function openExternal(url: string): void { window.open(url, '_blank', 'noopener'); }
/** Скопировать ссылку входа; буфера нет (не https, запрет) — промис просто не возникнет. */
function copyText(text: string): void { try { void navigator.clipboard?.writeText(text); } catch { /* буфер недоступен — ссылка видна в подсказке */ } }
const LOGIN_URL_RE = /^https:\/\//;

/**
 * Вход в подписку — шаги с готовым ходом (SSR-тесты — рендер в строку): ссылка с сервера, браузер открывается только по
 * кнопке «Открыть страницу входа» (или копируется); код со страницы — в поле; «Отменить» прерывает вход на сервере.
 * rbError — браузера на сервере нет (сразу слова); rbId — страница открылась на сервере сама, вход может завершиться без кода.
 */
export function LoginPanel({ ev, can, code, codeErr, onOpen, onCopy, onCode, onCancel, onRestart, onDone, onCodeChange }: { ev: LoginEvent | null; can: boolean; code: string; codeErr: string; onOpen: (url: string) => void; onCopy: (url: string) => void; onCode: () => void; onCancel: () => void; onRestart: () => void; onDone: (ev: LoginEvent) => void; onCodeChange: (v: string) => void }) {
  const url = ev?.url;
  const over = loginOver(ev);
  const state = ev?.state;
  if (state === 'done' && ev) {
    return (
      <>
        <div className="aa-done" role="status" data-live="login-done"><Icon n="check" s /><div><b>{ev.email ? `Вошли: ${ev.email}` : 'Вход выполнен'}</b><div className="dim">{[ev.plan, ev.profile ? `аккаунт «${ev.profile}»` : null, 'вход сохранён на сервере и сам обновляется'].filter(Boolean).join(' · ')}</div></div></div>
        <div className="mf"><span className="sp" /><Btn primary onClick={() => onDone(ev)} data-live="login-close">Готово</Btn></div>
      </>
    );
  }
  const failed = state === 'failed';
  const cancelled = state === 'cancelled';
  return (
    <div className="aa-sub" data-live="login-panel" data-state={ev?.state ?? 'starting'}>
      {ev?.rbError && <div className="aa-banner" role="status" data-live="login-rb-error">Браузер на сервере недоступен ({ev.rbError}) — войдите у себя и вставьте код.</div>}
      {failed && ev && <div className="tnote err" role="alert" data-live="login-error">{ev.error || 'вход не удался'}</div>}
      {cancelled && <div className="tnote" role="status" data-live="login-cancelled">Вход прерван — аккаунт не создан.</div>}
      {!over && (
        <>
          <div className="aa-step"><span className="aa-num">1</span><span>Откройте страницу входа у себя в браузере — кнопкой (сама не открывается)</span></div>
          <div className="aa-acts" data-live="login-acts">
            <Btn sm primary disabled={!url || !LOGIN_URL_RE.test(url ?? '')} onClick={() => { if (url) onOpen(url); }} data-live="open-login"><Icon n="ext" s />Открыть страницу входа</Btn>
            {url && <button type="button" className="aa-link" onClick={() => onCopy(url)} data-live="copy-login">Скопировать ссылку</button>}
            {!url && <span className="dim">получаем ссылку входа…</span>}
          </div>
          <div className="aa-step"><span className="aa-num">2</span><span>Войдите в Claude — страница покажет код{ev?.rbId ? '. Если страница входа открылась на сервере сама, вход завершится и без кода.' : ''}</span></div>
          <div className="aa-step"><span className="aa-num">3</span><span>Вставьте код сюда</span></div>
          <form className="aa-code" onSubmit={(e) => { e.preventDefault(); onCode(); }}>
            <input className="mono" value={code} onChange={(e) => onCodeChange(e.target.value)} placeholder="код со страницы Anthropic" aria-label="Код входа" spellCheck={false} autoComplete="off" data-live="login-code" />
            <Btn primary type="submit" disabled={!can || code.trim() === '' || ev?.state === 'verifying'} data-live="login-code-send">{ev?.state === 'verifying' ? 'Проверяю…' : 'Войти'}</Btn>
          </form>
          {codeErr !== '' && <div className="tnote err" role="alert" data-live="login-code-error">{codeErr}</div>}
        </>
      )}
      <div className={cx('aa-status', failed ? 'bad' : cancelled ? '' : 'run')} role="status">
        <span className="dot" />
        <span className="txt" data-live="login-status">{loginText(ev, true)}</span>
        <span className="sp" />
        {!over && can && <Btn sm ghost onClick={onCancel} data-live="login-cancel">Отменить</Btn>}
        {over && <Btn sm onClick={onRestart} data-live="login-restart">Начать заново</Btn>}
      </div>
    </div>
  );
}

/** Вход в подписку на сервере: запускает вход (cmd:profile.login.start), ждёт ход по loginOf, код руками, отмена — и при закрытии. */
export function SubscriptionLogin({ live, profile, onDone, onClose }: { live: LiveSource; profile?: ProfileInfo; onDone: (ev: LoginEvent) => void; onClose: () => void }) {
  const sub = useCallback((fn: () => void) => live.subscribe(fn), [live]);
  const [loginId, setLoginId] = useState<string | null>(null);
  const [startErr, setStartErr] = useState('');
  const [code, setCode] = useState('');
  const [codeErr, setCodeErr] = useState('');
  const [attempt, setAttempt] = useState(0);
  const current = useRef<string | null>(null);
  useEffect(() => {
    let on = true;
    setCode(''); setCodeErr(''); setStartErr('');
    void live.loginStart(profile ? { profile: profile.name } : {}).then((r) => {
      if (!on) { void live.loginCancel(r.loginId).catch(() => undefined); return; }
      current.current = r.loginId;
      setLoginId(r.loginId);
    }, (e: unknown) => { if (on) setStartErr(accountError(e)); });
    return () => {
      on = false;
      const id = current.current;
      current.current = null;
      // окно закрыли или начали заново посреди входа — прервать вход на сервере (процесс и вкладка закрываются, аккаунт не создаётся)
      if (id !== null && !loginOver(live.loginOf(id))) void live.loginCancel(id).catch(() => undefined);
    };
  }, [live, profile?.name, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  const ev = useSyncExternalStore(sub, () => (loginId === null ? null : live.loginOf(loginId) ?? null), () => (loginId === null ? null : live.loginOf(loginId) ?? null));
  const can = live.can('admin');
  const sendCode = (): void => {
    if (loginId === null || code.trim() === '') return;
    setCodeErr('');
    void live.loginCode(loginId, code.trim()).catch((e: unknown) => setCodeErr(accountError(e)));
  };
  if (startErr !== '') {
    return (
      <>
        <div className="tnote err" role="alert" data-live="login-error">{startErr}</div>
        <div className="mf"><span className="sp" /><Btn ghost onClick={() => setAttempt((a) => a + 1)} data-live="login-restart">Начать заново</Btn><Btn ghost onClick={onClose}>Закрыть</Btn></div>
      </>
    );
  }
  return <LoginPanel ev={ev} can={can} code={code} codeErr={codeErr}
    onOpen={openExternal} onCopy={copyText}
    onCode={sendCode} onCancel={() => { if (loginId !== null) void live.loginCancel(loginId).catch(() => undefined); }}
    onRestart={() => setAttempt((a) => a + 1)} onDone={onDone} onCodeChange={setCode} />;
}
/** Выпуск токена подписки на сервере (cmd:profile.token.start → ссылка → код → done → token.take): токен — в поле ключа, в состоянии не хранится. */
export function TokenIssuer({ live, onToken }: { live: LiveSource; onToken: (token: string) => void }) {
  const sub = useCallback((fn: () => void) => live.subscribe(fn), [live]);
  const [loginId, setLoginId] = useState<string | null>(null);
  const [url, setUrl] = useState<string | undefined>(undefined);
  const [err, setErr] = useState('');
  const [code, setCode] = useState('');
  const current = useRef<string | null>(null);
  useEffect(() => () => { const id = current.current; if (id !== null && !loginOver(live.loginOf(id))) void live.loginCancel(id).catch(() => undefined); }, [live]);
  const ev = useSyncExternalStore(sub, () => (loginId === null ? null : live.loginOf(loginId) ?? null), () => (loginId === null ? null : live.loginOf(loginId) ?? null));
  // вход прошёл — забрать токен (один раз); не готов — NO_TOKEN словами
  useEffect(() => {
    if (ev?.state !== 'done' || loginId === null) return;
    let alive = true;
    void live.tokenTake(loginId).then((t) => { if (alive) onToken(t); }, (e: unknown) => { if (alive) setErr(accountError(e)); });
    return () => { alive = false; };
  }, [ev?.state, loginId]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = (): void => {
    setErr(''); setCode('');
    void live.tokenStart().then((r) => { current.current = r.loginId; setLoginId(r.loginId); setUrl(r.url); }, (e: unknown) => setErr(accountError(e)));
  };
  const link = ev?.url ?? url;
  const over = loginOver(ev);
  const running = !over && loginId !== null;
  const state = ev?.state;
  return (
    <div className="aa-token" data-live="token-issuer">
      {!running && !over && (
        <>
          <Btn onClick={start} icon="ext" data-live="token-start">Получить токен</Btn>
          <span className="dim aa-hint">Сервер запустит «claude setup-token» и покажет ссылку входа — страницу Anthropic откроете сами; войдёте — токен встанет в поле ниже сам.</span>
          {err !== '' && <div className="tnote err" role="alert">{err}</div>}
        </>
      )}
      {(running || over) && (
        <>
          <div className={cx('aa-status', over && state !== 'done' ? 'bad' : 'run')} role="status">
            <span className="dot" />
            <span className="txt">{over ? loginText(ev, true) : state === 'verifying' ? 'Проверяем код…' : 'Откройте страницу входа по кнопке, войдите на Anthropic — токен подставится сам.'}</span>
            <span className="sp" />
            {running && <Btn sm ghost onClick={() => { if (loginId !== null) void live.loginCancel(loginId).catch(() => undefined); }} data-live="token-cancel">Отмена</Btn>}
          </div>
          {!over && (
            <>
              <div className="aa-step"><span className="aa-num">1</span><span>Страница входа</span><span className="sp" /><Btn sm primary disabled={!link} onClick={() => { if (link) openExternal(link); }} data-live="open-login"><Icon n="ext" s />Открыть страницу входа</Btn>{link && <button type="button" className="aa-link" onClick={() => { if (link) copyText(link); }}>Скопировать ссылку</button>}</div>
              <div className="aa-step"><span className="aa-num">2</span><span>Страница показала код — вставьте его</span></div>
              <form className="aa-code" onSubmit={(e) => { e.preventDefault(); if (loginId !== null && code.trim() !== '') void live.loginCode(loginId, code.trim()).catch((e2: unknown) => setErr(accountError(e2))); }}>
                <input className="mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="код со страницы Anthropic" aria-label="Код входа" spellCheck={false} autoComplete="off" />
                <Btn primary type="submit" disabled={code.trim() === '' || ev?.state === 'verifying'}>Отправить</Btn>
              </form>
            </>
          )}
          {err !== '' && <div className="tnote err" role="alert">{err}</div>}
        </>
      )}
    </div>
  );
}

type CheckState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done'; r: { ok: boolean; ms: number; status?: number; message?: string } } | { kind: 'err'; text: string };

/**
 * Аккаунт на ключе по шаблону (вкладка «Ключ API» или «Шлюз»): шаблон, имя, подпись, адрес («Свой адрес»), ключ, проверка
 * мини-запросом, добавление. initial — чем заполнить (SSR-тесты). Ключ — только в поле и в кадре команд; после добавления
 * поле очищается.
 */
export function KeyAccount({ live, group, initial, onDone }: { live: LiveSource; group: 'key' | 'gateway'; initial?: { template?: KeyTemplate; name?: string; displayName?: string; apiKey?: string; baseUrl?: string; model?: string }; onDone: (p: ProfileInfo, how: string) => void }) {
  const templates = KEY_TEMPLATES.filter((t) => t.group === group);
  const [tpl, setTpl] = useState<KeyTemplate>(initial?.template !== undefined && templates.some((t) => t.id === initial.template) ? initial.template : templates[0]!.id);
  const t = templateOf(tpl);
  const [name, setName] = useState(initial?.name ?? t.name);
  const [nameTouched, setNameTouched] = useState(initial?.name !== undefined);
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '');
  const [url, setUrl] = useState(initial?.baseUrl ?? '');
  const [key, setKey] = useState(initial?.apiKey ?? '');
  const [model, setModel] = useState(initial?.model ?? '');
  const [check, setCheck] = useState<CheckState>({ kind: 'idle' });
  const [adding, setAdding] = useState(false);
  const [addErr, setAddErr] = useState('');
  const accounts = useSyncExternalStore(useCallback((fn: () => void) => live.subscribe(fn), [live]), () => live.accounts, () => live.accounts);
  const pick = (id: KeyTemplate): void => { setTpl(id); setCheck({ kind: 'idle' }); if (!nameTouched) setName(templateOf(id).name); };
  const cleanKey = key.trim();
  const urlFine = tpl !== 'custom' || urlOk(url);
  const nameProb = nameProblem(name, accounts);
  const keyGood = keyOk(cleanKey);
  const draft = (): { template: KeyTemplate; apiKey: string; baseUrl?: string } => ({ template: tpl, apiKey: cleanKey, ...(tpl === 'custom' ? { baseUrl: url.trim() } : {}) });
  const runCheck = (k: string): void => {
    setCheck({ kind: 'busy' });
    live.profileCheck({ ...draft(), apiKey: k }).then((r) => setCheck({ kind: 'done', r }), (e: unknown) => setCheck({ kind: 'err', text: accountError(e) }));
  };
  const add = (): void => {
    if (!keyGood || !urlFine || nameProb !== null) return;
    setAdding(true); setAddErr('');
    const want = { displayName: displayName.trim(), model: model.trim() };
    live.profileAdd({ name, template: tpl, apiKey: cleanKey, ...(want.displayName !== '' ? { displayName: want.displayName } : {}), ...(tpl === 'custom' ? { baseUrl: url.trim() } : {}) })
      .then((p) => (want.model !== '' && p.model !== want.model ? live.profileUpdate(p.name, { model: want.model }).then((u) => u.profile, () => p) : Promise.resolve(p)))
      .then((p) => { setKey(''); onDone(p, 'добавлен'); }, (e: unknown) => { setAddErr(accountError(e)); })
      .finally(() => setAdding(false));
  };
  const fail = check.kind === 'done' && !check.r.ok ? checkFail(check.r, tpl) : null;
  const keyLabel = tpl === 'claude-token' ? 'Токен' : 'Ключ API';
  return (
    <form className="aa-key" onSubmit={(e) => { e.preventDefault(); add(); }} data-live="key-form" data-template={tpl}>
      <div className="pfield"><span>Шаблон</span>
        <div className="aa-chips" role="radiogroup" aria-label="Шаблон">
          {templates.map((x) => <button key={x.id} type="button" role="radio" aria-checked={tpl === x.id} className={cx('aa-chip', tpl === x.id && 'on')} onClick={() => pick(x.id)} data-template={x.id}>{x.label}</button>)}
        </div>
      </div>
      <div className="row2">
        <label className="pfield"><span>Имя</span>
          <input className="mono" value={name} onChange={(e) => { setName(e.target.value.toLowerCase()); setNameTouched(true); }} maxLength={32} aria-label="Имя аккаунта" spellCheck={false} data-live="key-name" />
          {nameProb !== null && <span className="err">{nameProb}</span>}
        </label>
        <label className="pfield"><span>Подпись</span>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={60} aria-label="Подпись аккаунта" placeholder="как подписан в выборе «аккаунт · модель»" data-live="key-display-name" />
        </label>
      </div>
      <label className="pfield"><span>Адрес</span>
        {tpl === 'custom'
          ? <input className="mono" value={url} onChange={(e) => { setUrl(e.target.value); setCheck({ kind: 'idle' }); }} placeholder="https://…/api/anthropic" aria-label="Адрес API" spellCheck={false} data-live="key-url" />
          : <input className="mono" value={t.url ?? 'api.anthropic.com (по умолчанию)'} readOnly aria-label="Адрес API" />}
        {tpl === 'custom' && url.trim() !== '' && !urlFine && <span className="err">Нужен адрес http(s)://…</span>}
      </label>
      {tpl === 'claude-token' && <TokenIssuer live={live} onToken={(token) => { setKey(token); runCheck(token); }} />}
      <label className="pfield"><span>{keyLabel}</span>
        <input type="password" className="mono" autoComplete="off" spellCheck={false} value={key} onChange={(e) => { setKey(e.target.value); setCheck({ kind: 'idle' }); }} placeholder="вставьте ключ" aria-label="Ключ API" data-live="dialog-key" />
        <span className="hint">Ключ уходит только на сервер и обратно не показывается — видны последние 4 символа. {t.hint}.</span>
      </label>
      <label className="pfield"><span>Модель по умолчанию <span className="dim">— необязательно</span></span>
        <input className="mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder={t.id === 'zai' ? 'glm-5.3' : 'например, claude-sonnet-5-5'} aria-label="Модель по умолчанию" spellCheck={false} data-live="key-model" />
      </label>
      <div className="aa-status" role="status" data-live="check-status" data-check={check.kind}>
        {check.kind === 'idle' && <span className="txt dim">{tpl === 'claude-token' ? 'Проверка — один короткий запрос через сам Claude Code на сервере (пара токенов подписки, до минуты)' : 'Проверка — один короткий запрос к API (max_tokens 1)'}</span>}
        {check.kind === 'busy' && <><Icon n="refresh" s className="spin" /><span className="txt">{tpl === 'claude-token' ? 'Спрашиваем Claude Code на сервере…' : 'Проверяем ключ…'}</span></>}
        {check.kind === 'done' && check.r.ok && <><span className="dot ok" /><span className="txt" data-live="check-ok">{tpl === 'claude-token' ? 'Токен работает' : 'Ключ работает'} · ответ за {(check.r.ms / 1000).toFixed(1).replace('.', ',')} с</span></>}
        {fail && check.kind === 'done' && <><span className="dot bad" /><span className="txt" data-live="check-fail"><b>{fail.title}</b>{fail.hint ? ` — ${fail.hint}` : ''}{check.r.message ? <span className="dim"> · {check.r.message}</span> : null}</span></>}
        {check.kind === 'err' && <><span className="dot bad" /><span className="txt">{check.text}</span></>}
      </div>
      <AccountErrorNote e={addErr} kind="add-error" />
      <div className="mf">
        <span className="sp" />
        <Btn ghost type="button" disabled={!keyGood || !urlFine || check.kind === 'busy' || adding} onClick={() => runCheck(cleanKey)} data-live="check-key">Проверить</Btn>
        <Btn primary type="submit" disabled={!keyGood || !urlFine || nameProb !== null || adding} data-live="add-key">{adding ? 'Добавляю…' : 'Добавить'}</Btn>
      </div>
    </form>
  );
}

/** Диалог «Добавить аккаунт» / «Вход: <аккаунт>»: вкладки «Подписка Claude» · «Ключ API» · «Шлюз»; закрытие — клик мимо, Esc, кнопка. */
export function AddAccountDialog({ live, loginProfile, onClose, onAdded }: { live: LiveSource; loginProfile?: ProfileInfo; onClose: () => void; onAdded: (p: ProfileInfo, how: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  const [kind, setKind] = useState<'sub' | 'key' | 'gateway'>('sub');
  const can = live.can('admin');
  return (
    <div className="modal pform aa" role="dialog" aria-modal="true" aria-label={loginProfile ? `Вход: ${profileLabel(loginProfile)}` : 'Добавить аккаунт'} ref={ref} data-live="add-account-dialog">
      <div className="aa-head">
        <div>
          <h2>{loginProfile ? `Вход: ${profileLabel(loginProfile)}` : 'Добавить аккаунт'}</h2>
          <p className="sub">Аккаунт появится в выборе «аккаунт · модель» у новых сессий · ключи и токены остаются на сервере</p>
        </div>
        <button type="button" className="btn ghost ic" onClick={onClose} aria-label="Закрыть" data-live="close-dialog"><Icon n="x" /></button>
      </div>
      {!loginProfile && <div className="aa-types"><Seg ariaLabel="Тип аккаунта" options={[['sub', 'Подписка Claude'], ['key', 'Ключ API'], ['gateway', 'Шлюз']]} value={kind} onChange={setKind} /></div>}
      {!can && <div className="tnote err">Нет права администратора — аккаунты добавляет только администратор.</div>}
      {can && kind === 'sub' && <SubscriptionLogin key={loginProfile?.name ?? ''} live={live} {...(loginProfile ? { profile: loginProfile } : {})} onClose={onClose}
        onDone={(ev) => onAdded(live.accounts.find((p) => p.name === ev.profile) ?? { name: ev.profile ?? '' }, ev.profile ? '— вход выполнен' : 'готов')} />}
      {can && kind === 'key' && <KeyAccount live={live} group="key" onDone={onAdded} />}
      {can && kind === 'gateway' && <KeyAccount live={live} group="gateway" onDone={onAdded} />}
      <div className="mf"><span className="sp" /><Btn ghost onClick={onClose} data-live="dialog-cancel">Закрыть</Btn></div>
    </div>
  );
}
