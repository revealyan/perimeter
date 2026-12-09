// Настройки → Аккаунты и модели (макет 09 «Смесь»): слева — аккаунты среды (аватар, имя, подпись), справа —
// карточка выбранного: шапка с лимитами и обновлением, таблица моделей (модель · усилие · 1M · автокомпакт, радио —
// модель по умолчанию), умолчания (модель, усилие, автокомпакт остальным, лимит ответа), ключ API, переключатели.
// Токены и env сюда не ходят — правится только описание. Скрытые модели — под «Скрытые · N».
// Автокомпакт (владелец 28.11: «не понял, как настраивать — надо у сессии и у моделей»): в строке модели кнопка
// «авто» — своё окно модели; ниже — окно остальным моделям аккаунта; у сессии своё — вкладка «Контекст».
// «Своя модель» (та же модель ещё раз в списке, с другим окном) осталась для старых записей — под ссылкой.
import { useEffect, useState } from 'react';
import type { EnvId, ProfileInfo, SupervisorClient, ClientSet } from '../supervisor';
import { CmdError, envLabel, profileLabel } from '../supervisor';
import { highOptions, normalOptions, tokensLabel } from '../lib/outputLimit';
import { compactOptions, withModelWindow } from '../lib/compactWindow';
import { CompactChip } from './CompactChip';
import { UsageBars, UsageMini } from './UsageBars';
import { EFFORT_LABEL, EFFORT_ORDER, addCustomModel, addManualModel, baseModelId, ctxLabel, customLabel, effortRange, type EffortLevel, type ModelChoice } from '../lib/modelsModel';
import { hiddenModels, setModelHidden, subscribeHidden } from '../lib/modelVisibility';
import { Icon } from './Icon';
import { Button, Note, Select } from './ds/kit';
import { AddAccountDialog } from './AddAccountDialog';

function errText(e: unknown): string {
  if (e instanceof CmdError && e.code === 'TIMEOUT') {
    return 'ответ не пришёл за 30 с — связь медленная или занята; изменение могло примениться, обновлённые данные придут сами';
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * Что стало с процессами аккаунта после смены его окружения (ключ, настройки авто-режима): env читается только при
 * подъёме процесса, supervisor перезапускает сессии — спокойные сразу, занятые в конце хода.
 */
function restartNote(r: { restarted: number; busy: number }, tail = 'с новыми настройками'): string {
  const parts: string[] = [];
  if (r.restarted > 0) parts.push(`перезапущено сессий: ${r.restarted} — следующее сообщение пойдёт уже ${tail}`);
  if (r.busy > 0) parts.push(`заняты ходом или карточкой ещё ${r.busy} — перезапустятся сами в конце хода`);
  return parts.length > 0 ? parts.join(' · ') : `живых сессий нет — следующая запустится уже ${tail}`;
}

/** Ключ API: только запись. Для z.ai — ключ с вкладки Personal Coding Plan (ключи со Standard кодинг-план не берут). */
function KeyRow({ p, client }: { p: ProfileInfo; client: SupervisorClient }) {
  const [key, setKey] = useState('');
  const [state, setState] = useState<{ kind: 'idle' | 'saving' | 'ok' | 'err'; text?: string }>({ kind: 'idle' });
  const clean = key.trim();
  const valid = clean.length >= 8 && !/\s/.test(clean);
  const save = async () => {
    if (!valid) return;
    setState({ kind: 'saving' });
    try {
      const r = await client.setProfileKey(p.name, clean);
      setKey('');
      const parts = ['ключ сохранён'];
      if (r.restarted > 0 || r.busy > 0) parts.push(restartNote(r, 'с новым ключом'));
      setState({ kind: 'ok', text: parts.join(' · ') });
    } catch (e) {
      setState({ kind: 'err', text: errText(e) });
    }
  };
  return (
    <div className="acc-key">
      <div className="acc-def">
        <span className="acc-def-l">Ключ API</span>
        <span className={p.keyHint ? 'mono acc-def-v' : 'dim acc-def-v'}>{p.keyHint ? `задан · ${p.keyHint}` : 'не задан'}</span>
      </div>
      <form className="acc-key-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <input
          type="password"
          className="mono"
          autoComplete="off"
          spellCheck={false}
          placeholder={p.keyHint ? 'новый ключ — заменит текущий' : 'вставьте ключ'}
          value={key}
          onChange={(e) => { setKey(e.target.value); if (state.kind !== 'saving') setState({ kind: 'idle' }); }}
          aria-label={`Ключ API · ${profileLabel(p)}`}
        />
        <Button variant="primary" type="submit" disabled={!valid || state.kind === 'saving'}>{state.kind === 'saving' ? 'Сохраняю…' : 'Сохранить ключ'}</Button>
      </form>
      <Note>Ключ уходит только в supervisor этой среды и обратно не показывается. Для z.ai — ключ с вкладки «Personal Coding Plan»: ключи со вкладки «Standard» кодинг-план не берут (ошибка 429 · 1113).</Note>
      {state.kind === 'ok' && <div className="ok-text acc-note" role="status">{state.text}</div>}
      {state.kind === 'err' && <div className="err-text acc-err" role="alert">{state.text}</div>}
    </div>
  );
}

/** «низкое → максимальное» → «низк. — макс.»: в таблице узко, полностью — в подсказке. */
function shortEffort(range: string): string {
  return range.replace(/минимальное/g, 'мин.').replace(/низкое/g, 'низк.').replace(/среднее/g, 'средн.').replace(/высокое/g, 'выс.').replace(/максимальное/g, 'макс.').replace(/ → /g, ' — ');
}

/** 1 модель, 2 модели, 5 моделей */
function modelsCount(n: number): string {
  const d = n % 10;
  const dd = n % 100;
  const w = d === 1 && dd !== 11 ? 'модель' : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'модели' : 'моделей';
  return `${n} ${w}`;
}

/** Подписка Claude (вход на странице Anthropic) — «C» на тёплом; ключ API — первая буква имени на акценте. */
const isSubscription = (p: ProfileInfo): boolean => p.auth !== undefined && !p.keyEditable;
function Avatar({ p }: { p: ProfileInfo }) {
  const sub = isSubscription(p);
  return <span className={`acc-ava ${sub ? 'is-claude' : ''}`} aria-hidden>{sub ? 'C' : p.name.charAt(0)}</span>;
}

/** Вторая строка карточки: провайдер · токен/вход. */
function cardSub(p: ProfileInfo): string {
  if (isSubscription(p)) {
    return ['подписка', p.auth?.loggedIn === false ? 'не вошёл' : p.auth?.email ?? p.auth?.plan ?? null].filter(Boolean).join(' · ');
  }
  const provider = /z\.ai|bigmodel/i.test(`${p.gatewayHost ?? ''}${p.description ?? ''}`) ? 'z.ai' : p.keyEditable ? 'ключ API' : null;
  const token = p.keyHint ? `токен ${p.keyHint.startsWith('…') ? '' : '…'}${p.keyHint}` : null;
  return [provider, token ?? p.description ?? null].filter(Boolean).join(' · ') || 'аккаунт';
}

/** Карточка выбранного аккаунта: модели, умолчания, ключ, переключатели, удаление (в шапке, с подтверждением). */
function AccountDetail({ p, client, env, onLogin, onRemoved }: { p: ProfileInfo; client: SupervisorClient; env: EnvId; onLogin: (p: ProfileInfo) => void; onRemoved: (p: ProfileInfo) => void }) {
  // скрытые модели (уходят в «Другие модели» в выборе модели) — хранятся в клиенте по подключению и аккаунту
  const [, setVis] = useState(0);
  useEffect(() => subscribeHidden(() => setVis((v) => v + 1)), []);
  const hidden = hiddenModels(env, p.name);
  const [busy, setBusy] = useState<'' | 'refresh' | 'save'>('');
  const [err, setErr] = useState('');
  // удаление аккаунта: подтверждение в шапке, отказ supervisor'а (сессии ещё есть, аккаунт Perimeter) — тут же
  const [confirmDel, setConfirmDel] = useState(false);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState('');
  const remove = async () => {
    setDelBusy(true);
    setDelErr('');
    try { await client.removeProfile(p.name); onRemoved(p); } catch (e) { setDelErr(errText(e)); } finally { setDelBusy(false); }
  };
  // Esc при подтверждении — только отменить его, а не закрыть всю страницу настроек (центральный обработчик смотрит defaultPrevented)
  useEffect(() => {
    if (!confirmDel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal')) return;
      e.preventDefault();
      setConfirmDel(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [confirmDel]);
  const [draft, setDraft] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  // форма «своя модель» (ещё одна запись той же модели со своим окном) — раскрыта ссылкой
  const [showCustomAdd, setShowCustomAdd] = useState(false);
  // своя модель: база, окно в K, подпись
  const [cBase, setCBase] = useState('');
  const [cK, setCK] = useState('');
  const [cLabel, setCLabel] = useState('');
  const run = async (kind: 'refresh' | 'save', fn: () => Promise<unknown>) => {
    setBusy(kind);
    setErr('');
    try { await fn(); } catch (e) { setErr(errText(e)); } finally { setBusy(''); }
  };
  // модели ещё не известны клиенту — спросить у supervisor'а (кэш, без запуска claude); старый supervisor — молча
  useEffect(() => {
    if (!p.models && client.status === 'live') void client.profileModels(p.name).catch(() => undefined);
  }, [p.name, client.status]);

  // окружение процесса (настройки авто-режима) читается при подъёме: supervisor перезапускает сессии аккаунта —
  // сколько остановлено и сколько ждёт конца хода, сказать здесь же (владелец 09.12: «настройки изменились, но
  // они не подхватятся — надо, чтоб процесс перезапустился»)
  const [envNote, setEnvNote] = useState<{ text: string; at: 'model' | 'server' } | null>(null);
  const save = (patch: Parameters<SupervisorClient['updateProfile']>[1]) => run('save', async () => {
    const r = await client.updateProfile(p.name, patch);
    if (patch.autoModeModel !== undefined) setEnvNote({ text: restartNote(r), at: 'model' });
    else if (patch.autoModeServer !== undefined) setEnvNote({ text: restartNote(r), at: 'server' });
  });
  const manual = p.modelsSource === 'manual';
  const models = p.models ?? [];
  const long = new Set(p.long ?? []);
  const toggleLong = (id: string) => save({ long: long.has(id) ? [...long].filter((x) => x !== id) : [...long, id] });
  const source = manual ? 'модели вручную' : p.modelsFrom === 'claude-code' ? 'модели из Claude Code' : 'модели от провайдера';
  const anyEffort = models.some((m) => (m.efforts ?? []).length > 0);
  const next = addManualModel(models, draft);
  const custom = p.custom ?? [];
  const nextCustom = addCustomModel(custom, cBase, cK.trim() === '' ? NaN : Number(cK), cLabel);
  // скрытые (глазом) — под «Скрытые · N»; модель по умолчанию видна всегда
  const shownModels = models.filter((m) => !hidden.has(m.id) || p.model === m.id);
  const hiddenList = models.filter((m) => hidden.has(m.id) && p.model !== m.id);

  const modelRow = (m: ModelChoice) => (
    <div key={m.id} className={`acc-tr ${p.model === m.id ? 'on' : ''} ${hidden.has(m.id) ? 'is-hidden' : ''}`}>
      <label className="acc-td-model">
        <input type="radio" name={`def-${p.name}`} checked={p.model === m.id} disabled={busy !== ''} onChange={() => void save({ model: m.id })} />
        <span className="acc-mname" title={m.id} data-tip={m.description ?? m.id}>{m.label ?? m.description ?? m.id}</span>
        {m.id !== (m.label ?? m.description ?? m.id) && m.id.length <= 14 && <span className="dim mono acc-mid">{m.id}</span>}
      </label>
      <span className="acc-td-eff" title={effortRange(m.efforts)}>{shortEffort(effortRange(m.efforts))}</span>
      {/\[1m\]$/i.test(m.id)
        ? <span className="acct-1m on is-fixed" data-tip="1M задан в самом идентификаторе модели">1M</span>
        : (
          <button
            type="button"
            className={`acct-1m ${long.has(m.id) ? 'on' : ''}`}
            aria-pressed={long.has(m.id)}
            disabled={busy !== ''}
            aria-label={`Контекст 1M · ${m.id}`}
            data-tip={`${long.has(m.id) ? 'Контекст 1M включён: Claude Code запускается с ' + m.id + '[1m]. Нажмите, чтобы выключить' : 'Включить контекст 1M — если он есть у вашего тарифа или шлюза'}${m.ctx ? ` · у провайдера окно ${ctxLabel(m.ctx)}` : ''}`}
            onClick={(e) => { e.preventDefault(); void toggleLong(m.id); }}
          >1M</button>
        )}
      {p.compact !== undefined && (
        <CompactChip
          value={p.compact[m.id]}
          above={{ source: p.compactWindow !== undefined ? 'account' : 'claude', ...(p.compactWindow !== undefined ? { window: p.compactWindow } : {}) }}
          disabled={busy !== ''}
          modelName={m.id}
          onChange={(w) => void save({ compact: withModelWindow(p.compact, m.id, w) })}
        />
      )}
      <button
        type="button"
        className={`icon-btn sm acc-vis ${hidden.has(m.id) ? 'off' : ''}`}
        aria-pressed={!hidden.has(m.id)}
        aria-label={hidden.has(m.id) ? `Показывать ${m.id} в списке` : `Убрать ${m.id} в «Другие модели»`}
        data-tip={hidden.has(m.id) ? 'Скрыта: в выборе модели — в «Другие модели». Нажмите, чтобы показывать в списке' : 'Показывается в выборе модели. Нажмите, чтобы убрать в «Другие модели»'}
        onClick={(e) => { e.preventDefault(); setModelHidden(env, p.name, m.id, !hidden.has(m.id)); }}
      >
        <Icon name={hidden.has(m.id) ? 'eyeOff' : 'eye'} size={14} />
      </button>
      {manual ? (
        <button type="button" className="icon-btn sm" aria-label={`Убрать ${m.id}`} data-tip="Убрать из списка" disabled={busy !== ''} onClick={(e) => { e.preventDefault(); void save({ models: models.filter((x) => x.id !== m.id) }); }}>
          <Icon name="x" size={12} />
        </button>
      ) : <span />}
    </div>
  );

  return (
    <div className="acc-detail" aria-label={profileLabel(p)}>
      <div className="acc-detail-head">
        <h3>{profileLabel(p)}</h3>
        {p.auth?.loggedIn === false && (
          <Button variant="secondary" icon="sparkles" onClick={() => onLogin(p)} data-tip="Войти в подписку Claude прямо в браузере на сервере">Войти</Button>
        )}
        <span className="spacer" />
        {/* лимиты и «Удалить» — одна группа: не влезли рядом с заголовком → вместе уходят на строку ниже, вправо */}
        <span className="acc-head-tools">
          {p.usageSource !== undefined && p.usage !== false && <UsageMini client={client} profile={p.name} />}
          {p.modelsSource !== undefined && (
            <Button variant="ghost" icon="trash" className="acc-del-btn" disabled={client.status !== 'live' || busy !== ''}
              onClick={() => { setConfirmDel(true); setDelErr(''); }} data-tip="Удалить аккаунт с сервера вместе с ключом и настройками">Удалить</Button>
          )}
        </span>
      </div>
      {confirmDel && (
        <div className="acc-del" role="alertdialog" aria-label="Удаление аккаунта">
          <div className="acc-del-text">
            <b>Удалить аккаунт «{profileLabel(p)}»?</b>
            <span>
              {isSubscription(p) ? 'Токен входа будет удалён — чтобы вернуть аккаунт, придётся входить заново.' : 'Ключ и настройки аккаунта будут удалены с сервера.'}
              {' '}Сессий у аккаунта быть не должно — архив в том числе.
            </span>
            {delErr !== '' && <span className="err-text">{delErr}</span>}
          </div>
          <Button variant="danger" icon="trash" disabled={delBusy} onClick={() => void remove()}>Удалить</Button>
          <Button variant="ghost" disabled={delBusy} onClick={() => setConfirmDel(false)}>Отмена</Button>
        </div>
      )}
      {p.modelsSource === undefined ? (
        <Note warn>supervisor этой среды старой версии — модели, усилие и ключ здесь не настраиваются. Обновите его.</Note>
      ) : (
      <>
      <div className="acc-src-row">
        <span className="acct-src" data-tip={p.modelsFrom === 'claude-code' ? 'Провайдер не отдал список (или ключа нет — подписка) — взят список самого Claude Code' : undefined}>{source}</span>
        {!manual && p.modelsAt !== undefined && <span className="dim">обновлено {new Date(p.modelsAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>}
        <span className="spacer" />
        <span className="dim">{modelsCount(models.length + custom.length)}</span>
        {!manual && (
          <Button variant="ghost" icon="refresh" disabled={busy !== ''} onClick={() => void run('refresh', () => client.profileModels(p.name, true))} data-tip="Спросить список у провайдера (/v1/models); не ответит — у Claude Code">
            {busy === 'refresh' ? 'Обновляю…' : 'Обновить'}
          </Button>
        )}
      </div>

      {p.compact !== undefined && (
        <Note>В строке модели: <b>1M</b> — контекст модели, <b>авто</b> — её окно автокомпакта («—» — решает Claude Code; своё больше 200K включает 1M). Дойдя до окна, Claude Code сжимает историю — на 1M ставят 400–600K.</Note>
      )}
      <div className="acc-table" role="radiogroup" aria-label={`Модель по умолчанию · ${profileLabel(p)}`}>
        <div className="acc-thead" aria-hidden><span>Модель</span><span>Усилие</span><span>1M</span><span title="Автокомпакт">Авто</span><span /><span /></div>
        {custom.map((c) => (
          <div key={c.id} className={`acc-tr ${p.model === c.id ? 'on' : ''}`}>
            <label className="acc-td-model">
              <input type="radio" name={`def-${p.name}`} checked={p.model === c.id} disabled={busy !== ''} onChange={() => void save({ model: c.id })} />
              <span className="acc-mname">{customLabel(c)}</span>
              {c.label ? <span className="dim mono acc-mid">{c.base}</span> : null}
              <span className="acct-tag" data-tip={`Своя модель: ${c.base}${c.ctx > 200_000 ? ' с 1M' : ''}, Claude Code сжимает переписку, дойдя до ${ctxLabel(c.ctx)} токенов`}>своя</span>
            </label>
            <span className="acc-td-eff dim" />
            <span />
            <span className="acct-compact on is-fixed" data-tip={`Окно автокомпакта задано в самой записи — ${tokensLabel(c.ctx)}. Теперь удобнее кнопкой «авто» в строке самой модели: задайте его там, а эту запись уберите`}>
              <span className="dim">авто</span> {tokensLabel(c.ctx)}
            </span>
            <span />
            <button
              type="button"
              className="icon-btn sm"
              aria-label={`Убрать ${customLabel(c)}`}
              data-tip="Убрать свою модель"
              disabled={busy !== ''}
              onClick={(e) => { e.preventDefault(); void save({ custom: custom.filter((x) => x.id !== c.id), ...(p.model === c.id ? { model: null } : {}) }); }}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        ))}
        {models.length === 0 && (
          <div className="dim acc-empty">{manual ? 'Список пуст — добавьте модель ниже.' : 'Список ещё не получен — нажмите «Обновить».'}</div>
        )}
        {shownModels.map(modelRow)}
        {hiddenList.length > 0 && (
          <button type="button" className="acc-more" aria-expanded={showHidden} onClick={() => setShowHidden((v) => !v)} data-tip="Модели, убранные глазом в «Другие модели»">
            <Icon name={showHidden ? 'chevronDown' : 'chevronRight'} size={14} /> Скрытые <span className="dim">{hiddenList.length}</span>
          </button>
        )}
        {showHidden && hiddenList.map(modelRow)}
        {showCustomAdd && (
          <form
            className="acc-add acc-custom-add"
            onSubmit={(e) => { e.preventDefault(); if (nextCustom) { void save({ custom: nextCustom }); setCBase(''); setCK(''); setCLabel(''); } }}
          >
            <span className="dim acc-add-lbl" data-tip="Та же модель с другим окном контекста: Claude Code сжимает переписку, дойдя до него. Больше 200K — запуск с 1M">Своя модель</span>
            <input className="mono" list={`cm-${env}-${p.name}`} placeholder="модель" value={cBase} onChange={(e) => setCBase(e.target.value)} aria-label="Базовая модель" />
            <datalist id={`cm-${env}-${p.name}`}>{[...new Set(models.map((m) => baseModelId(m.id)))].map((id) => <option key={id} value={id} />)}</datalist>
            <input className="mono acc-ctx" type="number" min={100} max={1000} step={50} placeholder="окно" value={cK} onChange={(e) => setCK(e.target.value)} aria-label="Окно контекста, тысяч токенов" />
            <span className="dim">K</span>
            <input placeholder="название — необязательно" value={cLabel} onChange={(e) => setCLabel(e.target.value)} aria-label="Название своей модели" />
            <Button variant="primary" type="submit" disabled={!nextCustom || busy !== ''} data-tip="Окно 100–1000K. Появится в выборе модели этого аккаунта">Добавить</Button>
          </form>
        )}
        <button type="button" className="acc-more acc-custom-toggle" aria-expanded={showCustomAdd} onClick={() => setShowCustomAdd((v) => !v)} data-tip="Та же модель ещё раз в списке выбора, со своим окном автокомпакта — например, «короткий» и «длинный» варианты. Обычному случаю хватает кнопки «авто» в строке модели">
          <Icon name={showCustomAdd ? 'chevronDown' : 'chevronRight'} size={14} /> <span className="dim">+ свой вариант модели (другое окно)</span>
        </button>
        {manual && (
          <form className="acc-add" onSubmit={(e) => { e.preventDefault(); if (next) { void save({ models: next }); setDraft(''); } }}>
            <input className="mono" placeholder="идентификатор, например glm-5.3-air" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Новая модель" />
            <Button variant="primary" type="submit" disabled={!next || busy !== ''}>Добавить</Button>
          </form>
        )}
      </div>

      <div className="acc-defs">
        <div className="acc-def">
          <span className="acc-def-l">модель по умолчанию</span>
          <Select ariaLabel="Модель по умолчанию" value={p.model ?? ''} disabled={busy !== ''} onChange={(v) => void save({ model: v === '' ? null : v })}>
            <option value="">{manual ? '—' : 'решает Claude Code'}</option>
            {[...custom.map((c) => ({ id: c.id, label: customLabel(c) })), ...models].map((m) => <option key={m.id} value={m.id}>{m.label ?? m.id}</option>)}
          </Select>
        </div>
        <div className="acc-def">
          <span className="acc-def-l">усилие новых сессий</span>
          {anyEffort
            ? (
              <Select ariaLabel="Усилие по умолчанию" value={p.defaultEffort ?? ''} disabled={busy !== ''} onChange={(v) => void save({ defaultEffort: v === '' ? null : v as EffortLevel })}>
                <option value="">решает модель</option>
                {EFFORT_ORDER.map((l) => <option key={l} value={l}>{EFFORT_LABEL[l]}</option>)}
              </Select>
            )
            : <span className="dim">{manual ? 'шлюз не принимает усилие — в поле ввода переключателя нет' : 'у моделей аккаунта усилия нет'}</span>}
        </div>
        <div className="acc-def">
          <span className="acc-def-l">автокомпакт остальным</span>
          <Select ariaLabel="Окно автокомпакта моделям без своего" value={p.compactWindow === undefined ? '' : String(p.compactWindow)} disabled={busy !== ''} onChange={(v) => void save({ compactWindow: v === '' ? null : Number(v) })}>
            {compactOptions(p.compactWindow, 'как у Claude Code').map((o) => <option key={o.label} value={o.value === undefined ? '' : String(o.value)}>{o.label}</option>)}
          </Select>
          <span className="dim acc-def-hint">{p.compact !== undefined ? 'моделям без своего окна (кнопка «авто» в строке модели); ' : ''}у каждой сессии своё — вкладка «Контекст»</span>
        </div>
        <div className="acc-def">
          <span className="acc-def-l">модель проверок авто-режима</span>
          <Select ariaLabel="Модель проверок авто-режима" value={p.autoModeModel ?? ''} disabled={busy !== ''} onChange={(v) => void save({ autoModeModel: v === '' ? null : v })}>
            <option value="">как у Claude Code</option>
            {[...new Set([...custom.map((c) => c.id), ...models.map((m) => m.id), ...(p.autoModeModel !== undefined ? [p.autoModeModel] : [])])].map((id) => <option key={id} value={id}>{id}</option>)}
          </Select>
          <span className="dim acc-def-hint">классификатор действий в режиме «Авто»: лёгкая модель (flash, air) быстрее и дешевле, но судит грубее; не отдаёт её провайдер — каждое действие будет спрашивать</span>
          {envNote?.at === 'model' && <span className="ok-text acc-def-hint" role="status">{envNote.text}</span>}
        </div>
        <div className="acc-def acc-def-wide">
          <span className="acc-def-l">лимит ответа — потолок одного ответа целиком: размышления, текст и аргументы инструментов (по умолчанию Claude Code — 32K у моделей вне его списка, у его моделей больше); число уходит в запрос, видно во вкладке «Контекст» → «Запуск»; идущим сессиям применяется сразу</span>
          <span className="acc-def-group">
            <Select ariaLabel="Лимит ответа обычно" value={p.maxOutput === undefined ? '' : String(p.maxOutput)} disabled={busy !== ''} onChange={(v) => void save({ maxOutput: v === '' ? null : Number(v) })}>
              {normalOptions(p.maxOutput).map((o) => <option key={o.label} value={o.value === undefined ? '' : String(o.value)}>{o.label}</option>)}
            </Select>
            <span className="dim">на xhigh и max</span>
            <Select ariaLabel="Лимит ответа на xhigh и max" value={p.maxOutputHigh === undefined ? '' : String(p.maxOutputHigh)} disabled={busy !== ''} onChange={(v) => void save({ maxOutputHigh: v === '' ? null : Number(v) })}>
              {highOptions(p.maxOutputHigh).map((o) => <option key={o.label} value={o.value === undefined ? '' : String(o.value)}>{o.label}</option>)}
            </Select>
          </span>
        </div>
      </div>

      {p.usageSource !== undefined && (
        <div className="acc-usage">
          <label className="acc-check">
            <input type="checkbox" checked={p.usage !== false} disabled={busy !== ''} onChange={(e) => void save({ usage: e.target.checked })} />
            <span>показывать лимиты — {p.usageSource === 'zai' ? 'квота GLM Coding Plan (z.ai)' : 'окна подписки Claude: 5 часов и неделя'}; в строке статуса у сессий аккаунта</span>
          </label>
          {p.usage !== false && <UsageBars client={client} profile={p.name} />}
        </div>
      )}
      {p.keyEditable && <KeyRow p={p} client={client} />}
      <div className="acc-checks">
        <label className="acc-check">
          <input type="checkbox" checked={p.tasks !== false} disabled={busy !== ''} onChange={(e) => void save({ tasks: e.target.checked })} />
          <span>список задач — агент ведёт план (TaskCreate/TaskUpdate), как в Claude Code Desktop{p.tasks === false ? ' · выключен' : ''}; новым сессиям и после простоя</span>
        </label>
        {p.gatewayHost !== undefined && (
          <label className="acc-check">
            <input type="checkbox" checked={p.effortFallback !== false} disabled={busy !== ''} onChange={(e) => void save({ effortFallback: e.target.checked })} />
            <span>усилие у моделей без сведений — шлюз не сообщает, какие уровни поддерживает модель; Claude Code всё равно передаёт усилие, здесь — выбор из стандартных</span>
          </label>
        )}
        <label className="acc-check">
          <input type="checkbox" checked={p.ultracode !== false} disabled={busy !== ''} onChange={(e) => void save({ ultracode: e.target.checked })} />
          <span>ultracode — агент раздаёт работу субагентам{p.ultracode === false ? ' · выключен: кнопки в поле ввода нет' : ''}</span>
        </label>
        <label className="acc-check">
          <input type="checkbox" checked={p.autoModeServer !== false} disabled={busy !== ''} onChange={(e) => void save({ autoModeServer: e.target.checked })} />
          <span>серверная проверка авто-режима — провайдер проверяет действия на своём сервере{p.gatewayHost !== undefined ? `; ${p.gatewayHost} её не поддерживает — проверяет модель-классификатор` : ''}{p.autoModeServer === false ? ' · выключена' : ' · выключите, если в окружении аккаунта отключён «неотложный трафик» — иначе авто-режим спросит каждое действие'}</span>
        </label>
        {envNote?.at === 'server' && <div className="ok-text acc-env-note" role="status">{envNote.text}</div>}
        <label className="acc-check">
          <input type="checkbox" checked={p.delegate === true} disabled={busy !== ''} onChange={(e) => void save({ delegate: e.target.checked })} />
          <span>делегирование — агент может передавать задачи воркерам-сессиям других аккаунтов (тратится квота выбранного аккаунта){p.delegate === true ? '' : ' · выключено'}</span>
        </label>
        <label className="acc-check">
          <input type="checkbox" checked={p.nativeAgents !== false} disabled={busy !== ''} onChange={(e) => void save({ nativeAgents: e.target.checked })} />
          <span>нативные субагенты (Task) — быстрые помощники в той же сессии; у шлюзов по умолчанию выключены (моделей Anthropic нет), кросс-аккаунтные воркеры — через делегирование</span>
        </label>
      </div>
      <div className="acc-foot">
        {manual
          ? <button className="link-btn" disabled={busy !== ''} onClick={() => void save({ modelsSource: 'auto' })}>брать список у провайдера</button>
          : <button className="link-btn" disabled={busy !== ''} onClick={() => void save({ modelsSource: 'manual', models })}>задать список вручную</button>}
        {busy === 'save' && <span className="dim">сохраняю…</span>}
      </div>
      </>
      )}
      {err && <div className="err-text acc-err" role="alert">{err}</div>}
    </div>
  );
}

const SEL_KEY = 'perimeter:acct-sel';

/** Выбранный аккаунт по среде — переживает перезапуск. */
function loadSel(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(SEL_KEY) ?? '{}') as unknown;
    return typeof v === 'object' && v !== null ? v as Record<string, string> : {};
  } catch {
    return {};
  }
}

export function AccountsSettings({ clients, envs, initialEnv }: { clients: ClientSet; envs: EnvId[]; initialEnv: EnvId }) {
  const env = envs.includes(initialEnv) ? initialEnv : envs[0]!;
  const client = clients.get(env);
  // окно «Добавить аккаунт» / «Войти» (эталон 003-accounts-add)
  const [dlg, setDlg] = useState<null | { login?: ProfileInfo }>(null);
  const [selMap, setSelMap] = useState<Record<string, string>>(loadSel);
  const profiles = client.profiles;
  const selName = profiles.some((p) => p.name === selMap[env]) ? selMap[env]! : profiles[0]?.name;
  const sel = profiles.find((p) => p.name === selName);
  const pick = (name: string) => setSelMap((m) => {
    const n = { ...m, [env]: name };
    try { localStorage.setItem(SEL_KEY, JSON.stringify(n)); } catch { /* хранилище недоступно — живёт до перезапуска */ }
    return n;
  });
  // «аккаунт удалён» — карточка сменилась на соседнюю, без строки пользователь не понял бы, что вышло
  const [removed, setRemoved] = useState<string>('');
  useEffect(() => {
    if (removed === '') return;
    const t = setTimeout(() => setRemoved(''), 6000);
    return () => clearTimeout(t);
  }, [removed]);
  return (
    <div className="acc">
      <div className="spage-lead">
        <h3>Аккаунты и модели</h3>
        <p>Модели приходят от провайдера; здесь — умолчания, усилие и окно автокомпакта каждой модели. Токены живут в среде и сюда не попадают.</p>
      </div>
      {removed !== '' && <Note>Аккаунт «{removed}» удалён.</Note>}
      {client.status !== 'live' && <Note warn>Нет связи со средой «{envLabel(env)}» — показано последнее известное.</Note>}
      <div className="acc-grid">
        <div className="acc-list" role="listbox" aria-label="Аккаунты">
          {profiles.map((p) => {
            const on = p.name === selName;
            return (
              <button key={`${env}:${p.name}`} type="button" role="option" aria-selected={on} className={`acc-card ${on ? 'on' : ''}`} onClick={() => pick(p.name)}>
                <Avatar p={p} />
                <span className="acc-card-body">
                  <b>{profileLabel(p)}</b>
                  <span className="dim">{cardSub(p)}</span>
                </span>
                {on && <Icon name="check" size={14} className="acc-card-check" />}
              </button>
            );
          })}
          <button type="button" className="acc-card acc-card-add" disabled={client.status !== 'live'} onClick={() => setDlg({})} data-tip="Подписка Claude (вход на странице Anthropic) или ключ API">
            <Icon name="plus" size={14} /> Добавить аккаунт
          </button>
        </div>
        {sel
          ? <AccountDetail key={`${env}:${sel.name}`} p={sel} client={client} env={env} onLogin={(x) => setDlg({ login: x })} onRemoved={(x) => setRemoved(profileLabel(x))} />
          : <div className="acc-detail"><Note>{client.status === 'live' ? 'Аккаунтов нет — добавьте подписку Claude (токеном) или ключ API: кнопка «Добавить аккаунт».' : 'Аккаунтов нет.'}</Note></div>}
      </div>
      {dlg && (
        <AddAccountDialog client={client} env={env} {...(clients.has('local') ? { local: clients.get('local') } : {})}
          {...(dlg.login ? { loginProfile: dlg.login } : {})} onClose={() => setDlg(null)} />
      )}
    </div>
  );
}
