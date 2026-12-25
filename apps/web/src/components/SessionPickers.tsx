// Пикеры композера существующей сессии в живом режиме (25.12, владелец: «не доработан выбор аккаунта, модели, эффорта
// и т.д. в инпуте сессии») — как в старом окне (apps/desktop SessionPickers.tsx): «аккаунт · модель» (модели аккаунтов
// сервера — cmd:profile.list / profile.models, из источника), усилие (если модель его знает), режим разрешений.
// Всё меняет открытую сессию через cmd:session.settings (что бета умеет на ходу: модель, усилие, режим — сразу, со
// следующего шага; аккаунт — только между ходами, хаб ответит BUSY словами → тост «для новых сессий»); чужая правка
// (другое окно, старый интерфейс) приходит event:session.updated — строка списка меняется, пикеры следуют за ней.
// Клавиатурой: кнопка-пикер — Tab/Enter, меню — стрелки вверх/вниз, Home/End, Enter, Esc (фокус возвращается к кнопке).
// В «новой сессии» те же пикеры (усилие и режим — в cmd:session.new) через onPatch с patch без сверки.
import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { SessionRow } from '../data/types';
import type { ProfileInfo } from '../lib/client';
import { baseModelId, DEFAULT_PERMISSION_MODE, EFFORT_LABEL, effortsFor, findModel, modeLabel, PERMISSION_MODES, profileLabel, profileModels, settingsPatch, type EffortLevel, type SettingsPatch } from '../lib/sessionSettings';
import { cx } from '../lib/cx';
import { Icon, type IconName } from './Icon';
import { AnchoredMenu, MenuHead, MenuItem } from './Menu';

/** Открытый поповер пикеров: тот же стор, что у композера (Popover: 'model' | 'effort' | 'mode'). */
export type PickId = 'model' | 'effort' | 'mode';

/** Усилие коротко на кнопке: «оч. высокое» вместо «очень высокое». */
export const effortShort = (e: string): string => (e === 'xhigh' ? 'оч. высокое' : EFFORT_LABEL[e as EffortLevel] ?? e);

/** Кнопка-пикер + меню над ней (меню композера открывается вверх). */
export function Pick({ id, icon, label, head, open, toggle, anchor, ariaLabel, title, children, dataLive }: {
  id: PickId; icon: IconName; label: string; head: string; open: boolean; toggle: () => void; anchor: RefObject<HTMLButtonElement | null>;
  ariaLabel?: string; title?: string; children: ReactNode; dataLive?: string;
}) {
  return (
    <>
      <button ref={anchor} type="button" className={cx('pick', open && 'accent')} data-pick={id} data-live={dataLive} aria-haspopup="menu" aria-expanded={open} aria-label={ariaLabel ?? label} title={title} onClick={toggle}>
        <Icon n={icon} /><span className="pick-nm">{label}</span> <Icon n="d" />
      </button>
      {open && anchor.current && (
        <AnchoredMenu anchor={anchor.current} placement="top" width={320} onClose={() => toggle()} aria-label={head}>
          <MenuHead>{head}</MenuHead>
          {children}
        </AnchoredMenu>
      )}
    </>
  );
}

/** Стрелки вверх/вниз — по пунктам меню (не отключённым), Home/End — первый/последний; Esc и клик мимо — AnchoredMenu. */
export function menuKeys(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled), input, .menu-gtoggle')].filter((el) => el.offsetParent !== null);
  if (items.length === 0) return;
  e.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
}

/**
 * «Аккаунт · модель» сессии: группы аккаунтов сервера (текущий развёрнут, прочие свёрнуты до заголовка — кликом
 * разворачиваются), модели аккаунта — пункты (справа диапазон усилия или описание); «Своя модель» — именем. Выбор модели —
 * на лету; выбор другого аккаунта — между ходами (занятой — хаб откажет, тост словами). Подпись — как в старом окне: «yan · sonnet».
 */
export function AccountModelPick({ row, profiles, open, toggle, anchor, onPatch }: { row: SessionRow; profiles: readonly ProfileInfo[]; open: boolean; toggle: () => void; anchor: RefObject<HTMLButtonElement | null>; onPatch: (p: SettingsPatch) => void }) {
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const [custom, setCustom] = useState('');
  const currentProfile = row.profileId;
  const cur = profiles.find((p) => p.name === currentProfile);
  const currentModel = baseModelId(row.modelId ?? cur?.model ?? '');
  const model = findModel(cur, currentModel);
  // подпись — как в старом окне и в строке списка: «yan · sonnet» (имя сессии, а не полный id из списка аккаунта)
  const text = `${cur ? profileLabel(cur) : currentProfile ?? 'аккаунт'} · ${model?.label ?? (currentModel || 'модель по умолчанию')}`;
  const single = profiles.length <= 1;
  const pick = (profile: string, m: string): void => {
    toggle();
    const next = settingsPatch({ profile: currentProfile, model: row.modelId }, { profile, model: m });
    if (next) onPatch(next);
  };
  return (
    <Pick id="model" icon="bot" label={text} head="Аккаунт и модель сессии — из аккаунтов сервера; модель меняется на лету, аккаунт — между ходами" open={open} toggle={toggle} anchor={anchor} ariaLabel={`Аккаунт и модель: ${text}`} dataLive="pick-account" title={text}>
      <div onKeyDown={menuKeys}>
        {profiles.map((p) => {
          const groupOpen = single || (p.name === currentProfile) !== flipped.has(p.name);
          const title = <>{profileLabel(p)}{p.auth?.loggedIn === false ? <span className="warn-text"> · не вошёл — Настройки → Аккаунты и модели → «Войти»</span> : p.description ? <span className="dim"> · {p.description}</span> : null}</>;
          const curHere = p.name === currentProfile ? findModel(p, currentModel) : undefined;
          return (
            <div key={p.name} className="menu-group" data-profile={p.name} data-open={groupOpen ? '1' : '0'}>
              {single
                ? <div className="menu-title">{title}</div>
                : (
                  <button type="button" className="menu-gtoggle" aria-expanded={groupOpen} onClick={() => setFlipped((s) => { const n = new Set(s); if (n.has(p.name)) n.delete(p.name); else n.add(p.name); return n; })}>
                    <Icon n={groupOpen ? 'd' : 'r'} s /><span className="menu-gtitle">{title}</span>{!groupOpen && <span className="dim">{profileModels(p).length}</span>}
                  </button>
                )}
              {groupOpen && profileModels(p).map((m) => {
                const isCur = curHere !== undefined && m.id === curHere.id;
                const eff = m.efforts && m.efforts.length > 0 ? m.efforts.join(' · ') : '';
                return <MenuItem key={m.id} icon="spark" hot={isCur} right={isCur ? <Icon n="check" s /> : (m.description ?? (eff || undefined))} onSelect={() => pick(p.name, m.id)} title={m.description ?? undefined}>{m.label ?? m.id}</MenuItem>;
              })}
            </div>
          );
        })}
        {profiles.length === 0 && <div className="menu-title">Аккаунты сервера ещё не получаны</div>}
        <div className="menu-group">
          <div className="menu-title">Своя модель</div>
          <form className="picker-custom" onSubmit={(e) => { e.preventDefault(); const m = custom.trim(); if (m) pick(currentProfile ?? '', m); }}>
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="имя или glm-5.3@400k" aria-label="Своя модель" />
            <button className="btn sm" type="submit" disabled={!custom.trim()}>ОК</button>
          </form>
        </div>
      </div>
    </Pick>
  );
}

/**
 * Усилие: только если у модели сессии оно настраивается (или аккаунту положены стандартные уровни). Сессия (row) —
 * меняется на лету, со следующего сообщения; «по умолчанию» — решает модель. Без row (новая сессия) — выбор уходит в создание.
 */
export function EffortPick({ row, profiles, open, toggle, anchor, onPatch, levels, current }: { row?: SessionRow; profiles: readonly ProfileInfo[]; open: boolean; toggle: () => void; anchor: RefObject<HTMLButtonElement | null>; onPatch: (p: SettingsPatch) => void; levels?: EffortLevel[]; current?: string | null }) {
  const cur = row ? profiles.find((p) => p.name === row.profileId) : undefined;
  const list = levels ?? effortsFor(cur, row?.modelId);
  if (list.length === 0) return null;
  const eff = current ?? row?.effort ?? null;
  const pick = (e: EffortLevel | null): void => {
    toggle();
    if (row) { const next = settingsPatch({ effort: row.effort }, { effort: e }); if (next) onPatch(next); }
    else onPatch({ effort: e });
  };
  const label = eff ? effortShort(eff) : 'по умолчанию';
  return (
    <Pick id="effort" icon="gauge" label={label} head="Усилие: сколько агент думает перед ответом — меняется на лету, со следующего сообщения" open={open} toggle={toggle} anchor={anchor} ariaLabel={`Усилие: ${label}`} title={`Усилие: ${label}`} dataLive="pick-effort">
      <div onKeyDown={menuKeys}>
        <MenuItem hot={eff === null} right={eff === null ? <Icon n="check" s /> : undefined} onSelect={() => pick(null)}>По умолчанию<span className="menu-hint">решает модель</span></MenuItem>
        {list.map((l) => <MenuItem key={l} hot={eff === l} right={eff === l ? <Icon n="check" s /> : undefined} onSelect={() => pick(l)}>{EFFORT_LABEL[l]}</MenuItem>)}
        <MenuHead>Чем выше, тем дольше думает и дороже ход.</MenuHead>
      </div>
    </Pick>
  );
}

/** Режим разрешений сессии — как в старом окне: Спрашивать · Правки без спроса · План · Авто · Без ограничений; на лету. */
export function ModePick({ row, open, toggle, anchor, onPatch, current }: { row?: SessionRow; open: boolean; toggle: () => void; anchor: RefObject<HTMLButtonElement | null>; onPatch: (p: SettingsPatch) => void; current?: string | null }) {
  const cur = current ?? row?.permissionMode ?? DEFAULT_PERMISSION_MODE;
  const pick = (id: string): void => {
    toggle();
    if (row) { const next = settingsPatch({ permissionMode: row.permissionMode ?? DEFAULT_PERMISSION_MODE }, { permissionMode: id }); if (next) onPatch(next); }
    else onPatch({ permissionMode: id });
  };
  const info = PERMISSION_MODES.find((m) => m.id === cur);
  const label = info?.label ?? modeLabel(cur);
  return (
    <Pick id="mode" icon="shield" label={label} head="Режим: что агент делает без спроса — меняется на лету" open={open} toggle={toggle} anchor={anchor} ariaLabel={`Режим: ${label}`} dataLive="pick-mode" title={info?.hint}>
      <div onKeyDown={menuKeys}>
        {PERMISSION_MODES.map((m) => <MenuItem key={m.id} hot={cur === m.id} right={cur === m.id ? <Icon n="check" s /> : undefined} onSelect={() => pick(m.id)} title={m.hint}>{m.label}<span className="menu-hint">{m.hint}</span></MenuItem>)}
      </div>
    </Pick>
  );
}

/** Все пикеры композера сессии: «аккаунт · модель», усилие (если модель знает), режим. popover — стор композера (null — закрыто). */
export function SessionPickers({ row, profiles, popover, setPopover, onPatch }: { row: SessionRow; profiles: readonly ProfileInfo[]; popover: PickId | null; setPopover: (p: PickId | null) => void; onPatch: (p: SettingsPatch) => void }) {
  const modelRef = useRef<HTMLButtonElement>(null);
  const effortRef = useRef<HTMLButtonElement>(null);
  const modeRef = useRef<HTMLButtonElement>(null);
  const toggle = (id: PickId) => (): void => setPopover(popover === id ? null : id);
  return (
    <div className="spicks" data-live="session-pickers" data-account={row.profileId ?? ''} data-model={row.modelId ?? ''} data-effort={row.effort ?? ''} data-mode={row.permissionMode ?? ''}>
      <AccountModelPick row={row} profiles={profiles} open={popover === 'model'} toggle={toggle('model')} anchor={modelRef} onPatch={onPatch} />
      <EffortPick row={row} profiles={profiles} open={popover === 'effort'} toggle={toggle('effort')} anchor={effortRef} onPatch={onPatch} />
      <ModePick row={row} open={popover === 'mode'} toggle={toggle('mode')} anchor={modeRef} onPatch={onPatch} />
    </div>
  );
}
