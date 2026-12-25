// Композер-«стекло»: слева плюс и три пикера (модель, усилие, доступ), справа — среда, кольцо контекста, круглая
// отправка. В сессии клик по среде — «Продолжить здесь»; в новой сессии — где она заведётся. Живой режим (25.12): в сессии —
// пикеры «аккаунт · модель», усилие, режим разрешений (SessionPickers.tsx, всё через cmd:session.settings), в новой —
// модель·аккаунт, харнес, усилие и режим.
import { useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { Access, Effort, Env, Model } from '../data/types';
import { byEnv } from '../lib/sessions';
import { harnessChoices, HARNESS_FEATURE, modelChoices, parsePick } from '../lib/liveUi';
import { DEFAULT_PERMISSION_MODE, effortsFor } from '../lib/sessionSettings';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon } from './Icon';
import { AnchoredMenu, MenuHead, MenuItem, MenuSep, useDismiss } from './Menu';
import { EffortPick, ModePick, SessionPickers } from './SessionPickers';

const MODELS: Array<[Model, string]> = [['sonnet', 'Sonnet'], ['opus', 'Opus'], ['haiku', 'Haiku']];
const EFFORTS: Array<[Effort, string]> = [['low', 'Малое'], ['mid', 'Среднее'], ['high', 'Высокое']];
const ACCESS: Array<[Access, string]> = [['auto', 'Авто'], ['normal', 'Normal'], ['bypass', 'Без спроса']];

/** Кольцо контекста: дуга занятой доли; градиент — #rg (объявлен в App). */
function Ring({ pct, onClick, open }: { pct: number; onClick: () => void; open: boolean }) {
  const len = 56.5;
  return (
    <button type="button" className="ringbtn" aria-label={`Контекст: ${pct}%`} aria-expanded={open} title="Контекст" onClick={onClick}>
      <svg className="ring" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="rgba(127,127,127,.38)" strokeWidth="2.6" />
        <circle cx="12" cy="12" r="9" fill="none" stroke="url(#rg)" strokeWidth="2.6" strokeLinecap="round"
          strokeDasharray={len} strokeDashoffset={len * (1 - pct / 100)} transform="rotate(-90 12 12)" />
      </svg>
    </button>
  );
}

function CtxPopover({ pct, onClose }: { pct: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  return (
    <div className="ctxp" ref={ref}>
      <div><b>Контекст: {pct}%</b>77 492 / 200 000 токенов</div>
      <span className="bar"><i></i></span>
      <div>Сожмётся само на 80% · по данным CLI</div>
    </div>
  );
}

function Picker({ id, icon, label, head, options, current, onPick, open, toggle, anchor }: {
  id: string; icon: 'spark' | 'gauge' | 'shield' | 'bot'; label: string; head: string; options: Array<[string, string]>; current: string;
  onPick: (k: string) => void; open: boolean; toggle: () => void; anchor: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <>
      <button ref={anchor} type="button" className={cx('pick', open && 'accent')} data-pick={id} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <Icon n={icon} />{label} <Icon n="d" />
      </button>
      {open && anchor.current && (
        <AnchoredMenu anchor={anchor.current} placement="top" width={264} onClose={() => toggle()} aria-label={head}>
          <MenuHead>{head}</MenuHead>
          {options.map(([k, text]) => <MenuItem key={k} hot={k === current} onSelect={() => onPick(k)}>{text}</MenuItem>)}
        </AnchoredMenu>
      )}
    </>
  );
}

const place = (n: number): string => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'сессия' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'сессии' : 'сессий'}`;

export function Composer({ mode }: { mode: 'session' | 'draft' }) {
  const c = useConsole();
  const [value, setValue] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  const envRef = useRef<HTMLButtonElement>(null);
  const envMenuRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<HTMLButtonElement>(null);
  const harnessRef = useRef<HTMLButtonElement>(null);
  const effortRef = useRef<HTMLButtonElement>(null);
  const accessRef = useRef<HTMLButtonElement>(null);
  // меню среды закрывается кликом мимо своего поля; прочие поповеры (модель, харнес) закрывает их собственный AnchoredMenu —
  // иначе mousedown по пункту чужого меню гасил бы его до click (Э3-6: выбор харнеса не срабатывал)
  useDismiss(envMenuRef, () => { if (c.popover === 'env') c.setPopover(null); }, envRef);
  const env: Env = mode === 'session' ? c.active?.env ?? 'vps' : c.draft.env;
  const placeholder = mode === 'draft' ? 'Начать новую сессию…' : 'Написать агенту…';
  const envOpen = c.popover === 'env';
  const here = byEnv(c.sessions, 'here').length;
  const vps = byEnv(c.sessions, 'vps').length;

  const send = () => {
    const text = value.trim();
    if (!text) return;
    c.send(text);
    setValue('');
    if (ta.current) ta.current.style.height = '';
  };
  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };
  const close = () => c.setPopover(null);
  const toggle = (id: 'env' | 'ctx' | 'model' | 'effort' | 'access' | 'mode' | 'harness') => c.setPopover(c.popover === id ? null : id);

  // живой режим: среду, вложения и контекст хаб не выбирает — подставных пикеров не показываем. Сессия (25.12, владелец:
  // «не доработан выбор аккаунта, модели, эффорта в инпуте сессии») — как в старом окне: «аккаунт · модель», усилие (если
  // модель его знает), режим разрешений — всё через cmd:session.settings, меняет открытую сессию. Новая сессия — модель и
  // аккаунт (из аккаунтов сервера), харнес, усилие и режим — уходят в cmd:session.new.
  // Идёт ход — Esc в поле (как в бете) и кнопка «Остановить» на месте отправки, пока поле пустое
  if (c.live) {
    const choices = modelChoices({ models: c.source?.models ?? [], defaultModel: c.source?.defaultModel, profiles: c.source?.profiles ?? [] });
    const labelOf = (key: string): string => choices.find((x) => x.key === key)?.label ?? key;
    const profiles = c.source?.profiles ?? [];
    const working = mode === 'session' && c.active?.state === 'run';
    const stop = (): void => { if (c.active) c.interrupt(c.active.id); };
    const keyLive = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
      if (e.key === 'Escape' && working) { e.preventDefault(); stop(); return; }
      key(e);
    };
    // новая сессия: усилие выбранной модели (ключ «профиль::модель»), режим — по умолчанию аккаунта
    const draftPick = mode === 'draft' && c.livePick ? parsePick(c.livePick) : {};
    const draftProfile = profiles.find((p) => p.name === (draftPick.profile ?? ''));
    const draftEfforts = draftProfile || draftPick.model ? effortsFor(draftProfile, draftPick.model) : [];
    return (
      <div className="comp" data-live="composer" data-working={working ? '1' : undefined} data-mode={mode}>
        <div className="cbox">
          <textarea ref={ta} className="ctext" rows={1} value={value} placeholder={placeholder} aria-label="Сообщение агенту"
            onChange={(e) => { setValue(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight}px`; }} onKeyDown={keyLive} />
          <div className="cbar">
            {mode === 'session' && c.active && c.source && (
              <SessionPickers row={c.active} profiles={profiles} popover={(c.popover === 'model' || c.popover === 'effort' || c.popover === 'mode') ? c.popover : null} setPopover={(p) => c.setPopover(p)} onPatch={c.setSessionSettings} />
            )}
            {mode === 'draft' && choices.length > 0 && (
              <Picker id="model" icon="spark" label={c.livePick ? labelOf(c.livePick) : 'По умолчанию'} head="Модель и аккаунт новой сессии — из аккаунтов сервера" options={[['', 'По умолчанию'] as [string, string], ...choices.map((x): [string, string] => [x.key, x.label])]} current={c.livePick ?? ''}
                open={c.popover === 'model'} toggle={() => toggle('model')} anchor={modelRef} onPick={(k) => { c.setLivePick(k || null); c.setLiveEffort(null); close(); }} />
            )}
            {/* харнес (Э3-6): Claude · codex · свои ACP-агенты — из harnesses сервера; есть только Claude — пикера нет */}
            {mode === 'draft' && c.source !== null && c.source.features.includes(HARNESS_FEATURE) && harnessChoices(c.source.harnesses).some((h) => h.id !== 'claude') && (
              <button ref={harnessRef} type="button" className={cx('pick', c.popover === 'harness' && 'accent')} data-pick="harness" data-harness={c.liveHarness ?? 'claude'} aria-haspopup="menu" aria-expanded={c.popover === 'harness'} aria-label="Харнес новой сессии" onClick={() => toggle('harness')}>
                <Icon n="bot" />{harnessChoices(c.source.harnesses).find((h) => h.id === (c.liveHarness ?? 'claude'))?.label ?? 'Claude'} <Icon n="d" />
              </button>
            )}
            {mode === 'draft' && c.source !== null && c.popover === 'harness' && harnessRef.current && (
              <AnchoredMenu anchor={harnessRef.current} placement="top" width={300} onClose={() => toggle('harness')} aria-label="Харнес новой сессии">
                <MenuHead>Кто крутит сессию — из харнесов сервера</MenuHead>
                {harnessChoices(c.source.harnesses).map((h) => (
                  <MenuItem key={h.id} icon="bot" hot={h.id === (c.liveHarness ?? 'claude')} right={h.installed ? (h.version ?? undefined) : 'не установлен'} onSelect={() => { if (h.installed) { c.setLiveHarness(h.id === 'claude' ? null : h.id); close(); } }}>{h.label}{h.installed ? '' : ' — не установлен'}</MenuItem>
                ))}
              </AnchoredMenu>
            )}
            {/* новая сессия (25.12): усилие выбранной модели и режим разрешений — те же пикеры, что в сессии */}
            {mode === 'draft' && c.source !== null && draftEfforts.length > 0 && (
              <EffortPick profiles={profiles} levels={draftEfforts} current={c.liveEffort} open={c.popover === 'effort'} toggle={() => toggle('effort')} anchor={effortRef} onPatch={(p) => { c.setLiveEffort(p.effort ?? null); close(); }} />
            )}
            {mode === 'draft' && c.source !== null && (
              <ModePick current={c.liveMode ?? DEFAULT_PERMISSION_MODE} open={c.popover === 'mode'} toggle={() => toggle('mode')} anchor={accessRef} onPatch={(p) => { c.setLiveMode(p.permissionMode ?? null); close(); }} />
            )}
            <span className="sp"></span>
            {working && !value.trim()
              ? <button type="button" className="send stop on" aria-label="Остановить" title="Остановить ход (Esc)" data-live="stop" onClick={stop}><Icon n="stop" /></button>
              : <button type="button" className={cx('send', value.trim() && 'on')} aria-label="Отправить" disabled={!value.trim()} onClick={send}><Icon n="up" /></button>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="comp">
      {c.popover === 'ctx' && <CtxPopover pct={38} onClose={close} />}
      <div className="cbox">
        <textarea ref={ta} className="ctext" rows={1} value={value} placeholder={placeholder} aria-label="Сообщение агенту"
          onChange={(e) => { setValue(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight}px`; }} onKeyDown={key} />
        <div className="cbar">
          <button type="button" className="plus" aria-label="Прикрепить"><Icon n="plus" /></button>
          <Picker id="model" icon="spark" label={MODELS.find(([k]) => k === c.model)?.[1] ?? ''} head="Модель сессии" options={MODELS} current={c.model}
            open={c.popover === 'model'} toggle={() => toggle('model')} anchor={modelRef} onPick={(k) => { c.setPick({ model: k as Model }); close(); }} />
          <Picker id="effort" icon="gauge" label={EFFORTS.find(([k]) => k === c.effort)?.[1] ?? ''} head="Усилие: сколько агент думает перед ответом" options={EFFORTS} current={c.effort}
            open={c.popover === 'effort'} toggle={() => toggle('effort')} anchor={effortRef} onPick={(k) => { c.setPick({ effort: k as Effort }); close(); }} />
          <Picker id="access" icon="shield" label={ACCESS.find(([k]) => k === c.access)?.[1] ?? ''} head="Доступ: что агент делает без спроса" options={ACCESS} current={c.access}
            open={c.popover === 'access'} toggle={() => toggle('access')} anchor={accessRef} onPick={(k) => { c.setPick({ access: k as Access }); close(); }} />
          <span className="sp"></span>
          <button ref={envRef} type="button" className={cx('pick', envOpen && 'accent')} aria-haspopup="menu" aria-expanded={envOpen} onClick={() => toggle('env')}>
            <Icon n={env === 'vps' ? 'server' : 'laptop'} />{env === 'vps' ? 'VPS' : 'здесь'} <Icon n="d" />
          </button>
          <Ring pct={38} open={c.popover === 'ctx'} onClick={() => toggle('ctx')} />
          <button type="button" className={cx('send', value.trim() && 'on')} aria-label="Отправить" disabled={!value.trim()} onClick={send}><Icon n="up" /></button>
        </div>
      </div>
      {envOpen && mode === 'session' && (
        <div ref={envMenuRef} className="pop menu" role="menu" aria-label="Среда сессии">
          <MenuHead>Идёт на {env === 'vps' ? 'VPS · velohost' : 'здесь · ноутбук'} · ветка <code>perimeter/s/8f2a</code></MenuHead>
          {env === 'vps' && <MenuItem icon="laptop" hot right="снапшот 14:03" onSelect={() => { close(); c.moveHere(); }}>Продолжить здесь</MenuItem>}
          <MenuItem icon="server" onSelect={close}>Продолжить на другом сервере…</MenuItem>
          <MenuSep />
          <MenuItem icon="folder" onSelect={close}>Открыть папку на {env === 'vps' ? 'VPS' : 'ноутбуке'}</MenuItem>
          <MenuItem icon="link" onSelect={close}>Поделиться ссылкой…</MenuItem>
        </div>
      )}
      {envOpen && mode === 'draft' && (
        <div ref={envMenuRef} className="pop menu" role="menu" aria-label="Где заведётся сессия">
          <MenuHead>Новая сессия идёт на…</MenuHead>
          <MenuItem icon="server" hot={env === 'vps'} right={place(vps)} onSelect={() => { c.setDraft({ env: 'vps' }); close(); }}>VPS · velohost</MenuItem>
          <MenuItem icon="laptop" hot={env === 'here'} right={place(here)} onSelect={() => { c.setDraft({ env: 'here' }); close(); }}>Здесь · ноутбук</MenuItem>
        </div>
      )}
    </div>
  );
}
