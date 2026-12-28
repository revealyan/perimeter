// Строка статуса (BD2) внизу центра: среда · канал · ctx % с мини-шкалой · +N −M · $ · модель · режим ·
// справа — supervisor и тёплые процессы. Данные среды живут здесь, а не в сайдбаре.
import { useEffect, useState, type CSSProperties } from 'react';
import { ports } from '../ports';
import type { SessionView, SupervisorClient } from '../supervisor';
import { envLabel } from '../supervisor';
import { sessionCtx, fmtBytes, fmtCost, fmtDuration, fmtTokens } from '../lib/toolFormat';
import { changesTotal, fileChanges, sessionCost, sessionUsage } from '../lib/feedModel';
import { tokensLabel } from '../lib/outputLimit';
import { effectiveLabel } from '../lib/compactWindow';
import { barWindows, resetIn, shortLabel, usageTone } from '../lib/usageModel';
import { updateBadge } from '../lib/updateModel';
import { useUpdate } from '../lib/useUpdate';
import { NotificationBell } from './NotificationBell';
import type { PanelTab } from '../lib/panelLayout';
import { connections } from '../connections';
import { v2LocalRunning } from './V2Console';
import { Icon } from './Icon';

export function StatusBar({ client, session, tunnel, onTab, onSettings, onNotes }: {
  client: SupervisorClient;
  session?: SessionView | undefined;
  tunnel: string;
  onTab: (t: PanelTab) => void;
  onSettings: () => void;
  /** страница уведомлений (колокольчик) */
  onNotes: () => void;
}) {
  const live = client.status === 'live';
  const env = client.environment;
  // «этот компьютер» на v2: клиент беты к нему не подключается — «на связи» значит хост и хаб запущены (V2Local)
  const v2Local = connections.get(env)?.kind === 'local' && connections.get(env)?.product === 'v2' ? connections.get(env) : undefined;
  const v2On = v2Local !== undefined && v2LocalRunning(v2Local);
  const onAir = v2Local !== undefined ? v2On : live;
  // проброшенные порты подключения — как «Ports» в строке статуса VS Code
  const [, setPt] = useState(0);
  useEffect(() => { ports.start(); return ports.subscribe(() => setPt((t) => t + 1)); }, []);
  // нагрузка машины supervisor'а — раз в 20 с (строка статуса не должна шуметь)
  const [stats, setStats] = useState<{ load1: number | null; cores: number; memTotal: number; memFree: number; uptimeSec: number; diskFree?: number } | null>(null);
  useEffect(() => {
    let live = true;
    const pull = () => { if (client.status === 'live') void client.sysStats().then((s) => { if (live && s) setStats(s); }); };
    pull();
    const t = setInterval(pull, 20_000);
    return () => { live = false; clearInterval(t); };
  }, [client, client.status]);
  const fwd = ports.of(env).length;
  const upd = updateBadge(useUpdate());
  const ctx = session ? sessionCtx(client, session) : null;
  // лимиты аккаунта активной сессии (если у аккаунта включены и известны)
  const prof = session?.profile ? client.profiles.find((p) => p.name === session.profile) : undefined;
  const usageOn = prof !== undefined && prof.usageSource !== undefined && prof.usage !== false;
  // лимиты видимого аккаунта: при переходе на сессию (если устарели) и раз в минуту, пока окно на виду
  useEffect(() => {
    if (!usageOn || !prof || client.status !== 'live') return;
    const name = prof.name;
    client.refreshUsageIfStale(name);
    const t = setInterval(() => { if (!document.hidden) client.refreshUsageIfStale(name); }, 60_000);
    return () => clearInterval(t);
  }, [usageOn, prof?.name, client.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const usage = usageOn && prof ? client.usage.get(prof.name)?.usage : undefined;
  const usageWins = usage ? barWindows(usage.windows) : [];
  const usageTip = usage ? `Лимиты аккаунта: ${usage.windows.map((w) => `${w.label} — ${Math.round(w.pct)}%${w.resetsAt ? `, сброс ${resetIn(w.resetsAt)}` : ''}`).join('; ')}` : '';
  const ch = session ? changesTotal(fileChanges(session.items)) : null;
  const cost = session ? sessionCost(session) : undefined;
  // токены сессии целиком (вход · кэш · выход) — рядом со стоимостью: владелец 28.12, «надо выводить, сколько сессия потратила»
  const tok = session ? sessionUsage(session.items) : undefined;
  const tokTip = tok
    ? `Токены сессии по итогам ходов (${tok.turns}): вход ${tok.input.toLocaleString('ru-RU')} · кэш ${tok.cacheRead.toLocaleString('ru-RU')}`
      + `${tok.cacheCreate > 0 ? ` · запись кэша ${tok.cacheCreate.toLocaleString('ru-RU')}` : ''} · выход ${tok.output.toLocaleString('ru-RU')}.`
      + ' По ответам модели в ленте; запросы классификатора авто-режима и повторы на шлюзе не входят'
    : '';
  const ipc = typeof window !== 'undefined' && window.perimeterIPC !== undefined;
  // канал до supervisor: на VPS — ssh-туннель приложения; без Electron (браузер) — прямой адрес;
  // «этот компьютер» на v2 — статус хоста и хаба из main (не ssh и не клиент беты)
  const channel = v2Local !== undefined
    ? <span className={v2On ? 'ok-text' : 'warn-text'} data-tip="Perimeter v2 на этом компьютере: хост движков и хаб — процессы приложения">{`Perimeter v2 · ${v2Local.status ?? 'не запущен'}`}</span>
    : env === 'local'
    ? <span className="dim" data-tip={client.url}>локально</span>
    : !ipc
      ? <span className="dim" data-tip={`Прямое подключение без туннеля: ${client.url}`}>напрямую</span>
      : tunnel === 'up'
        ? <span className="ok-text" data-tip={`SSH-туннель поднят · ${client.url}`}>ssh ✓</span>
        : <span className="warn-text" data-tip={client.url}>ssh {tunnel || '…'}</span>;

  return (
    <footer className="statusbar mono" role="status">
      {/* середина сжимается и режется, правая группа (обновление, уведомления, настройки) — видна всегда */}
      <div className="sb-main">
      <span className={`sb-env ${onAir ? '' : 'off'}`} data-tip={v2Local !== undefined ? (v2On ? `Perimeter v2 на этом компьютере запущен · ${v2Local.wsUrl ?? ''}` : `Perimeter v2 на этом компьютере: ${v2Local.status ?? 'не запущен'}`) : live ? `Подключено к «${envLabel(env)}»` : client.status === 'connecting' ? 'Подключаемся…' : 'Нет связи — переподключаемся'}>
        <span className={`dot dot-${onAir ? 'green' : v2Local !== undefined || client.status === 'connecting' ? 'yellow' : 'red'}`} />
        <b>{envLabel(env)}</b>
      </span>
      {channel}
      {fwd > 0 && (
        <>
          <span className="sb-sep">·</span>
          <button className="sb-item" onClick={() => onTab('ports')} data-tip={`Проброшено портов с «${envLabel(env)}»: ${fwd}`}>
            <Icon name="plug2" size={12} /> {fwd}
          </button>
        </>
      )}
      {session && (
        <>
          <span className="sb-sep">·</span>
          <button className="sb-item" onClick={() => onTab('context')} data-tip={`${ctx ? `Контекст: ${ctx.used !== undefined ? fmtTokens(ctx.used) : '?'} токенов${ctx.max !== undefined ? ` из ${fmtTokens(ctx.max)} (${ctx.pct}% окна)` : ` (${ctx.pct}% до автокомпакта)`}${ctx.compactAt !== undefined && ctx.used !== undefined ? ` · автокомпакт на ${fmtTokens(ctx.compactAt)} — ${Math.round((ctx.used / ctx.compactAt) * 100)}% пути` : ''}` : 'Контекст появится, когда процесс сессии запущен'} · автокомпакт: ${effectiveLabel(session.autoCompact)}`}>
            <span className="dim">ctx</span> {ctx ? `${ctx.pct}%` : '—'}
            <span className={`sb-meter ${ctx && (ctx.toCompact ?? ctx.pct / 100) >= 0.8 ? 'hot' : ctx && (ctx.toCompact ?? ctx.pct / 100) >= 0.6 ? 'warm' : ''}`} style={{ '--p': ctx?.pct ?? 0 } as CSSProperties}><span /></span>
            {/* окно автокомпакта, когда его задали (сессия, модель или аккаунт), — вместо абсолютных чисел: строка узкая */}
            {session.autoCompact?.window !== undefined
              ? <span className={session.autoCompact.source === 'session' ? 'sb-own' : ''}>авто {tokensLabel(session.autoCompact.window)}</span>
              : ctx?.used !== undefined && ctx.max !== undefined && <span className="dim">{fmtTokens(ctx.used)}/{fmtTokens(ctx.max)}</span>}
          </button>
          {usageWins.length > 0 && (
            <span className="sb-item sb-usage" data-tip={usageTip}>
              {usageWins.map((w) => (
                <span key={w.id} className={`sb-usage-w tone-${usageTone(w.pct)}`}>
                  <span className="dim">{shortLabel(w)}</span>
                  <span className={`sb-meter ${w.pct >= 90 ? 'hot' : w.pct >= 75 ? 'warm' : 'ok'}`} style={{ '--p': Math.min(100, w.pct) } as CSSProperties}><span /></span>
                  <span className="sb-usage-pct">{Math.round(w.pct)}%</span>
                </span>
              ))}
            </span>
          )}
          {ch && ch.files > 0 && (
            <>
              <span className="sb-sep">·</span>
              <button className="sb-item" onClick={() => onTab('changes')} data-tip="Изменения сессии" data-key="Ctrl Shift D">
                <span className="add">+{ch.added}</span> <span className="del">−{ch.removed}</span>
              </button>
            </>
          )}
          {cost !== undefined && <><span className="sb-sep">·</span><span data-tip="Стоимость сессии">{fmtCost(cost)}</span></>}
          {tok && (
            <>
              <span className="sb-sep">·</span>
              <span className="sb-tokens" data-tip={tokTip} aria-label="Токены сессии">
                <span className="dim">вход</span> {fmtTokens(tok.input)}
                {' · '}<span className="dim">кэш</span> {fmtTokens(tok.cacheRead)}
                {' · '}<span className="dim">выход</span> {fmtTokens(tok.output)}
              </span>
            </>
          )}
        </>
      )}
      <span className="spacer" />
      {stats !== null && (
        <span
          className="dim sb-server"
          data-tip={`Машина «${envLabel(env)}»: загрузка ${(stats.load1 ?? 0).toFixed(2)} из ${stats.cores} ядер · память ${fmtBytes(stats.memTotal - stats.memFree)} из ${fmtBytes(stats.memTotal)} свободно ${fmtBytes(stats.memFree)}${stats.diskFree !== undefined ? ` · диск свободно ${fmtBytes(stats.diskFree)}` : ''} · аптайм ${fmtDuration(stats.uptimeSec * 1000)}`}
        >
          <Icon name="gauge" size={12} /> {(stats.load1 ?? 0).toFixed(1)} · {fmtBytes(stats.memTotal - stats.memFree)}/{fmtBytes(stats.memTotal)}
        </span>
      )}
      {client.pool && client.pool.target > 0 && <><span className="sb-sep sb-server">·</span><span className="dim sb-server" data-tip="Пул тёплых процессов: новая сессия стартует мгновенно">тёплых {client.pool.warm}/{client.pool.target}</span></>}
      </div>
      {upd && (upd.action
        ? <button className="sb-item sb-update" onClick={() => void window.perimeterIPC?.updateInstall?.()} data-tip={upd.tip ?? 'Новая версия скачана — перезапуск поставит её тихо. Сессии на серверах не прервутся'}>{upd.text}</button>
        : <span className="sb-item dim" data-tip="Новая версия качается в фоне">{upd.text}</span>)}
      <NotificationBell onOpen={onNotes} />
      <button className="icon-btn sm" onClick={onSettings} data-tip="Настройки" data-key="Ctrl ," aria-label="Настройки"><Icon name="settings" size={14} /></button>
    </footer>
  );
}
