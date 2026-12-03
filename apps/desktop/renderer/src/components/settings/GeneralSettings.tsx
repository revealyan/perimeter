// Настройки → «Общие»: версия и обновление, поле ввода, тема, уведомления, звук, сон, автозапуск.
import { useEffect, useState } from 'react';
import { THEME_KEY, loadTheme, type ThemeMode } from '../../lib/theme';
import { playTurnDone } from '../../lib/sound';
import { COMPOSER_STYLE_HINT, COMPOSER_STYLE_LABEL, type ComposerStyle } from '../../lib/composerModel';
import { updateText } from '../../lib/updateModel';
import { useUpdate } from '../../lib/useUpdate';

/** Версия приложения и обновление: проверить сейчас, перезапустить, когда скачано. */
function UpdateRow() {
  const u = useUpdate();
  const ipcU = window.perimeterIPC;
  const [autoSrv, setAutoSrv] = useState<boolean | null>(null);
  // main не прислал состояние обновления за 2 с (02.12, у пользователя «Общие» без версии): версию показываем всё равно
  const [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 2000); return () => clearTimeout(t); }, []);
  useEffect(() => { void ipcU?.appSettings?.().then((x) => setAutoSrv(x.autoServerUpdate)).catch(() => undefined); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!u) {
    const v = late ? ipcU?.appVersion?.() : undefined;
    return v ? <div className="field update-row"><span>Версия <b className="mono">{v}</b></span><span className="field-inline dim">обновление недоступно — main не ответил</span></div> : null;
  }
  return (
    <>
    <div className="field update-row">
      <span>Версия <b className="mono">{u.current}</b></span>
      <span className="field-inline">
        <span className={u.state === 'error' ? 'warn-text' : u.state === 'ready' ? 'ok-text' : 'dim'}>{updateText(u)}</span>
        <span className="spacer" />
        {u.state === 'ready' && <button className="btn sm primary" onClick={() => void ipcU?.updateInstall?.()}>Перезапустить и обновить</button>}
        {u.state !== 'off' && u.state !== 'ready' && u.state !== 'downloading' && (
          <button className="btn sm" disabled={u.state === 'checking'} onClick={() => void ipcU?.updateCheck?.()}>Проверить обновления</button>
        )}
        {u.state === 'off' && u.url && <button className="btn sm" onClick={() => void ipcU?.openExternal?.(u.url!)}>Страница релизов</button>}
      </span>
    </div>
    {autoSrv !== null && (
      <label className="acct-row acct-check">
        <input type="checkbox" checked={autoSrv} onChange={(e) => void ipcU?.setAppSettings?.({ autoServerUpdate: e.target.checked }).then((x) => setAutoSrv(x.autoServerUpdate))} />
        <span>Обновлять supervisor на серверах сам — после обновления приложения, при подключении и когда в сессиях нет идущих ходов</span>
      </label>
    )}
    </>
  );
}

export function GeneralSettings({ composerStyle, onComposerStyle }: { composerStyle: ComposerStyle; onComposerStyle: (v: ComposerStyle) => void }) {
  const [theme, setTheme] = useState<ThemeMode>(loadTheme(localStorage));
  const [notifyOn, setNotifyOn] = useState(localStorage.getItem('perimeter:notify') !== 'off');
  const [turnSound, setTurnSound] = useState(localStorage.getItem('perimeter:turn-sound') ?? 'bg');
  const [keepAwake, setKeepAwake] = useState(localStorage.getItem('perimeter:keep-awake') === 'on');
  const [autoLaunch, setAutoLaunch] = useState<boolean | null>(null);
  useEffect(() => {
    void window.perimeterIPC?.autoLaunch?.().then(setAutoLaunch).catch(() => setAutoLaunch(null));
  }, []);
  const applyMode = (t: ThemeMode) => {
    setTheme(t);
    localStorage.setItem(THEME_KEY, t);
    // сам класс на <html> ставит App (слушает и системную тему для «auto») — здесь только сигнал
    window.dispatchEvent(new Event('perimeter:theme'));
  };
  return (
    <div className="spage-form">
      <UpdateRow />
      <div className="field">
        <span>Поле ввода</span>
        <div className="seg env-seg" role="radiogroup" aria-label="Поле ввода">
          {(['card', 'panel'] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={composerStyle === v} className={composerStyle === v ? 'on' : ''} onClick={() => onComposerStyle(v)}>
              {COMPOSER_STYLE_LABEL[v]}
            </button>
          ))}
        </div>
        <span className="dim field-hint">{COMPOSER_STYLE_HINT[composerStyle]}</span>
      </div>
      <div className="field-row">
        <label className="field">
          <span>Тема</span>
          <select value={theme} onChange={(e) => applyMode(e.target.value as ThemeMode)}>
            <option value="dark">тёмная</option>
            <option value="light">светлая</option>
            <option value="auto">как в системе</option>
          </select>
        </label>
        <label className="field">
          <span>Уведомления ОС</span>
          <select value={notifyOn ? 'on' : 'off'} onChange={(e) => { const on = e.target.value === 'on'; setNotifyOn(on); localStorage.setItem('perimeter:notify', on ? 'on' : 'off'); }}>
            <option value="on">включены</option>
            <option value="off">выключены</option>
          </select>
        </label>
        <label className="field">
          <span>Звук по завершении хода</span>
          <select value={turnSound} onChange={(e) => { setTurnSound(e.target.value); localStorage.setItem('perimeter:turn-sound', e.target.value); if (e.target.value !== 'off') playTurnDone(); }}>
            <option value="bg">когда окно не в фокусе</option>
            <option value="always">всегда</option>
            <option value="off">выключен</option>
          </select>
        </label>
      </div>
      <label className="field">
        <span>Не давать компьютеру спать</span>
        <select value={keepAwake ? 'on' : 'off'} onChange={(e) => { const on = e.target.value === 'on'; setKeepAwake(on); localStorage.setItem('perimeter:keep-awake', on ? 'on' : 'off'); }}>
          <option value="off">как обычно</option>
          <option value="on">пока идёт работа сессий</option>
        </select>
        <span className="dim field-hint">Держит систему бодрой, пока хоть одна сессия работает или ждёт ответа</span>
      </label>
      <label className="field">
        <span>Запускать вместе с системой</span>
        <select
          value={autoLaunch === null ? 'unknown' : autoLaunch ? 'on' : 'off'}
          onChange={(e) => { const on = e.target.value === 'on'; setAutoLaunch(on); void window.perimeterIPC?.setAutoLaunch?.(on); }}
        >
          {autoLaunch === null && <option value="unknown">—</option>}
          <option value="on">да</option>
          <option value="off">нет</option>
        </select>
      </label>
    </div>
  );
}
