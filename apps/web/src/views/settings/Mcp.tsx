// Настройки → «MCP» (этап 3.5, ЭП-5; живой режим при хосте с возможностью `mcp`). Подставного кадра нет — заметка.
// Данные — cmd:mcp.shared (общий список среды: строки-серверы, у каких целей включены; check — статусы `claude mcp list`,
// до минуты; без проверки известные статусы не затираются — иначе список моргает) и event:mcp (перечитать: здесь или из
// другого окна). В шапке — выбор аккаунта (цели: «По умолчанию» — аккаунт службы, записи реестра; аккаунты с общим файлом
// настроек — одна цель): карточка «Серверы аккаунта» (включён/выключен переключателем → cmd:mcp.toggle, состояние сервера,
// «Войти» для needs-auth → cmd:mcp.login.start, «прочие» — из проекта/плагина, только видны) и «Доступные общие» (включить).
// «Общие серверы» — каждая строка с переключателями по аккаунтам и «Удалить у всех» с подтверждением (cmd:mcp.shared.remove);
// набор z.ai — «Поставить» (cmd:mcp.preset). «Добавить MCP-сервер» — диалог McpInstall.tsx (каталог / из документации /
// вручную) аккаунту или всем (cmd:mcp.add / shared.add); секреты — только в кадре. Подсказка: серверы аккаунта видны его
// сессиям, перезапускать ничего не нужно — Claude Code читает их при старте сессии. Телефон — только чтение.
// Форма и слова — как в бете (McpSettings.tsx). Клики — на стенде scripts/mcp-shot.mts в настоящем Chromium.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { LiveSource } from '../../data/live';
import { useConsole } from '../../app/Console';
import { usePhone } from '../../app/layout';
import { DEFAULT_ACCOUNT } from './Accounts';
import { accountLabelOf, mcpError, needsAuthAt, resultsProblem, rowStatus, serversCount, STATUS, transportLabel, type McpServer, type McpShared, type McpSharedRow, type McpSharedResult } from '../../lib/mcp';
import { cx } from '../../lib/cx';
import { Icon } from '../../components/Icon';
import { Btn, PageHead, RowCard, SecHead, Select, SetRow } from '../../components/primitives';
import { AddMcpDialog, type AddTarget } from './McpInstall';

export function Mcp() {
  const c = useConsole();
  if (c.source) return <LiveMcp live={c.source} />;
  return (
    <section className="page mcp" data-live="mcp-mock">
      <PageHead title="MCP" sub="Серверы аккаунтов: кто что видит из инструментов · настройки остаются на сервере" />
      <div className="dim" style={{ padding: '18px 2px', fontSize: 14 }}>MCP-серверы читает и правит хост: раздел работает в живом режиме — <code>?live=&lt;адрес хаба&gt;</code>, из приложения или с публичного адреса.</div>
    </section>
  );
}

/** Отказ хоста / хаба словами (по кодам беты) — с role=alert; ничего не было — ничего. */
export function McpErrorNote({ e, kind }: { e: unknown; kind?: string }) {
  if (e === null || e === undefined || e === '') return null;
  return <div className="tnote err" role="alert" data-live={kind ?? 'mcp-error'}>{mcpError(e)}</div>;
}

/** Состояние сервера значком и словом («подключён», «нужен вход», «не подключается», «не проверялся»). */
export function McpState({ status, text }: { status: McpSharedRow['on'][string] | undefined; text?: boolean }) {
  const st = STATUS[status?.status ?? 'unknown'];
  return <span className={cx('st', st.tone === 'dim' ? 'dim' : st.tone === 'ok' ? 'ok' : st.tone === 'warn' ? 'w' : 'err')} data-live="mcp-state" data-tone={st.tone} title={status?.statusText}><Icon n={st.tone === 'ok' ? 'check' : st.tone === 'dim' ? 'dash' : 'warn'} s />{text ? status?.statusText ?? st.text : st.text}</span>;
}

/** Строка сервера аккаунта: имя, транспорт, состояние, адрес и имена заголовков/переменных (без значений), переключатель, «Войти». */
export function ServerRow({ name, transport, target, headerNames, envNames, on, status, admin, busy, onToggle, onLogin }: {
  name: string; transport: McpSharedRow['transport']; target: string; headerNames?: string[]; envNames?: string[]; on: boolean;
  status: McpSharedRow['on'][string] | undefined; admin: boolean; busy: boolean; onToggle?: (on: boolean) => void; onLogin?: () => void;
}) {
  const needAuth = status?.status === 'needs-auth';
  const ro = !admin || onToggle === undefined;
  return (
    <div className="mcp-row" data-live="mcp-server" data-name={name} data-on={on}>
      <McpState status={status} />
      <div className="mcp-main">
        <div><b>{name}</b> <span className="dim mcp-tr">{transportLabel(transport)}</span>{status?.statusText !== undefined && status.status !== 'unknown' && <span className={cx('mcp-st', `tone-${STATUS[status.status].tone}`)}>{status.statusText}</span>}</div>
        <div className="dim mono mcp-target" title={target}>{target}{headerNames?.length ? ` · заголовки: ${headerNames.join(', ')}` : ''}{envNames?.length ? ` · переменные: ${envNames.join(', ')}` : ''}</div>
      </div>
      {needAuth && admin && onLogin !== undefined && <Btn sm icon="ext" onClick={onLogin} disabled={busy} data-live="mcp-login">Войти</Btn>}
      {ro
        ? <span className="st dim" data-live="mcp-switch-ro">{on ? 'включён' : 'выключен'}</span>
        : <button type="button" role="switch" aria-checked={on} aria-label={`${on ? 'Выключить' : 'Включить'} ${name}`} className={cx('sw', !on && 'off', busy && 'busy')} disabled={busy} onClick={() => onToggle(!on)} data-live="mcp-toggle" />}
    </div>
  );
}

/** Карточка «Серверы аккаунта»: включённые (переключатель, состояние, «Войти»), доступные общие (включить), прочие — только видны. SSR — готовые данные. */
export function AccountServers({ account, label, servers, available, other, admin, busy, onToggle, onLogin }: {
  /** id цели (по нему — включён/статус) и подпись аккаунта словами */
  account: string; label: string; servers: McpSharedRow[]; available: McpSharedRow[]; other: McpShared['other']; admin: boolean; busy: boolean;
  onToggle?: (r: McpSharedRow, on: boolean) => void; onLogin?: (r: McpSharedRow) => void;
}) {
  return (
    <div className="acc-detail mcp-account" aria-label={`Серверы аккаунта ${label}`} data-live="mcp-account" data-account={account}>
      <div className="acc-head"><h3>Серверы аккаунта «{label}»</h3><span className="dim" data-live="mcp-count">{serversCount(servers.length)}</span></div>
      {servers.length === 0 && <div className="dim acct-note" data-live="mcp-account-empty">У этого аккаунта своих MCP-серверов нет.{available.length ? ' Ниже — общие серверы среды: включите нужные.' : ''}</div>}
      {servers.length > 0 && <div className="mcp-list">{servers.map((r) => <ServerRow key={r.name} name={r.name} transport={r.transport} target={r.target} headerNames={r.headerNames} envNames={r.envNames} on status={r.on[account] ?? undefined} admin={admin} busy={busy} onToggle={onToggle ? (on) => onToggle(r, on) : undefined} onLogin={onLogin ? () => onLogin(r) : undefined} />)}</div>}
      {available.length > 0 && (
        <>
          <SecHead small="включите — Claude Code аккаунта возьмёт их при старте сессии">Доступные общие</SecHead>
          <div className="mcp-list" data-live="mcp-available">{available.map((r) => <ServerRow key={r.name} name={r.name} transport={r.transport} target={r.target} headerNames={r.headerNames} envNames={r.envNames} on={false} status={undefined} admin={admin} busy={busy} onToggle={onToggle ? (on) => onToggle(r, on) : undefined} />)}</div>
        </>
      )}
      {other.length > 0 && (
        <>
          <div className="dim acct-note">Ещё доступны сессиям — из проекта, плагина или claude.ai (здесь не переключаются):</div>
          <div className="mcp-list" data-live="mcp-other">{other.map((o) => (
            <div key={o.name} className="mcp-row" data-live="mcp-other-row" data-name={o.name}><span className="st dim"><Icon n="dash" s />прочий</span>
              <div className="mcp-main"><div><b>{o.name}</b> <span className="dim mcp-tr">{transportLabel(o.transport)}</span></div><div className="dim mono mcp-target" title={o.target}>{o.target}</div></div>
            </div>
          ))}</div>
        </>
      )}
      <div className="dim acc-foot" data-live="mcp-hint">Серверы аккаунта видны его сессиям; перезапускать ничего не нужно — Claude Code читает их при старте сессии, новые сессии увидят сервер сразу.</div>
    </div>
  );
}

/** Строка общего сервера: точка-статус (худший по аккаунтам), адрес, переключатели по аккаунтам, «Удалить у всех» с подтверждением. */
export function SharedRow({ r, targets, labelOf, admin, busy, confirm, onToggle, onLogin, onConfirm, onRemove }: {
  r: McpSharedRow; targets: McpShared['targets']; labelOf: (id: string) => string; admin: boolean; busy: boolean; confirm: boolean;
  /** включить/выключить у аккаунта (первый аккаунт цели) */
  onToggle?: (profile: string, on: boolean) => void; onLogin?: (profile: string) => void; onConfirm?: () => void; onRemove?: () => void;
}) {
  const st = rowStatus(r);
  const needAuth = needsAuthAt(r);
  return (
    <div className="mcp-row mcp-shared-row" data-live="mcp-shared-row" data-name={r.name}>
      <McpState status={st ? { status: st, statusText: STATUS[st].text } : undefined} />
      <div className="mcp-main">
        <div><b>{r.name}</b> <span className="dim mcp-tr">{transportLabel(r.transport)}</span>{r.accountKey && <span className="mcp-keytag" title="У каждого аккаунта-шлюза — его собственный ключ; у остальных — ключ, с которым сервер добавили">ключ аккаунта</span>}</div>
        <div className="dim mono mcp-target" title={r.target}>{r.target}{r.headerNames?.length ? ` · заголовки: ${r.headerNames.join(', ')}` : ''}{r.envNames?.length ? ` · переменные: ${r.envNames.join(', ')}` : ''}</div>
        <div className="mcp-accts" role="group" aria-label={`Аккаунты · ${r.name}`}>
          {targets.map((t) => {
            const s = r.on[t.id];
            const ro = !admin || onToggle === undefined;
            return (
              <span key={t.id} className="mcp-acct-wrap">
                {ro
                  ? <span className={cx('mcp-acct', s && 'on')} data-live="mcp-acct" data-target={t.id} data-on={!!s} title={s ? `Включён у «${labelOf(t.id)}»` : `Выключен у «${labelOf(t.id)}»`}>{s ? <McpState status={s} text={false} /> : <Icon n="plus" s />}{labelOf(t.id)}</span>
                  : <button type="button" className={cx('mcp-acct', s && 'on')} aria-pressed={!!s} disabled={busy} onClick={() => onToggle(t.profiles[0]!, !s)} data-live="mcp-acct" data-target={t.id} data-on={!!s}
                      title={s ? `Включён у «${labelOf(t.id)}»: ${STATUS[s.status].text}. Нажмите, чтобы выключить — уберётся из настроек Claude Code этого аккаунта` : `Выключен у «${labelOf(t.id)}». Нажмите, чтобы включить`}>{s ? <McpState status={s} text={false} /> : <Icon n="plus" s />}{labelOf(t.id)}</button>}
              </span>
            );
          })}
          {admin && onLogin !== undefined && needAuth.map((id) => <Btn key={`login-${id}`} sm ghost icon="ext" disabled={busy} onClick={() => onLogin(targets.find((t) => t.id === id)?.profiles[0] ?? id)} data-live="mcp-shared-login" data-target={id} className="mcp-login-btn">Войти · {labelOf(id)}</Btn>)}
        </div>
      </div>
      {admin && onRemove !== undefined && (
        <Btn sm danger={confirm} ghost={!confirm} disabled={busy} onClick={() => (confirm ? onRemove() : onConfirm?.())} data-live="mcp-shared-remove" data-confirm={confirm} title="Убрать у всех аккаунтов и из общего списка">{confirm ? 'Точно удалить у всех?' : 'Удалить'}</Btn>
      )}
    </div>
  );
}

/** Телефон: только чтение — общие серверы строками-карточками (состояние, у кого включён), выбранного аккаунта — сначала его. */
export function McpPhone({ shared, labelOf }: { shared: McpShared | null; labelOf: (id: string) => string }) {
  return (
    <div data-live="mcp-phone">
      <div className="dimnote"><Icon n="info" s />Только чтение: MCP-серверы правятся в окне пульта</div>
      {shared === null && <div className="dim acct-note">Читаю настройки аккаунтов…</div>}
      {shared !== null && shared.servers.length === 0 && <div className="dim acct-note">MCP-серверов пока нет.</div>}
      {shared !== null && shared.servers.length > 0 && shared.servers.map((r) => {
        const st = rowStatus(r);
        const where = Object.keys(r.on).map(labelOf).join(', ');
        return (
          <RowCard key={r.name} icon="api" name={r.name} data-name={r.name} data-live="mcp-row" note={<>{transportLabel(r.transport)} · {r.target}{where ? ` · ${where}` : ' · выключен у всех'}</>}>
            <span className={cx('st', st === 'connected' ? 'ok' : st === 'failed' || st === 'needs-auth' ? 'w' : undefined)} data-live="mcp-state" data-tone={st ?? 'off'}><Icon n={st === 'connected' ? 'check' : st === 'failed' || st === 'needs-auth' ? 'warn' : 'dash'} s />{st ? STATUS[st].text : 'выключен'}</span>
          </RowCard>
        );
      })}
      {shared !== null && shared.other.length > 0 && <div className="dim acct-note">Ещё доступны сессиям (проект, плагин): {shared.other.map((o) => o.name).join(', ')}.</div>}
    </div>
  );
}

/** Живой раздел: список по входу (быстро по файлам, затем статусы), правки — команды хоста, телефон — только чтение. */
export function LiveMcp({ live }: { live: LiveSource }) {
  const c = useConsole();
  const phone = usePhone();
  const sub = useCallback((fn: () => void) => live.subscribe(fn), [live]);
  const shared = useSyncExternalStore(sub, () => live.mcp, () => live.mcp);
  useSyncExternalStore(sub, () => live.mcpStamp, () => live.mcpStamp);
  const [sel, setSel] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | { kind: 'add'; target: AddTarget } | { kind: 'login'; profile: string; name: string }>(null);
  const [loaded, setLoaded] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState('');
  const admin = live.can('admin');
  const generation = live.connGeneration;
  const profiles = live.profiles;
  const labelOf = useCallback((id: string) => accountLabelOf(profiles, id), [profiles]);
  const load = async (check: boolean): Promise<void> => {
    setErr('');
    if (check) setChecking(true);
    try { await live.loadMcp(check); }
    catch (e) { setErr(mcpError(e)); }
    finally { if (check) setChecking(false); }
  };
  // сначала быстро (по файлам настроек), затем со статусами; другая среда / переподключение — список с нуля
  useEffect(() => {
    let alive = true;
    setLoaded(false);
    void live.loadMcp(false).then(() => (alive ? live.loadMcp(true).catch(() => undefined) : undefined)).catch((e: unknown) => { if (alive) setErr(mcpError(e)); }).finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [live, generation]); // eslint-disable-line react-hooks/exhaustive-deps
  if (phone) return <section className="page mcp accounts-phone" data-live="mcp"><McpPhone shared={shared} labelOf={labelOf} /></section>;
  const targets = shared?.targets ?? [];
  const accounts = targets.flatMap((t) => t.profiles);
  const selected = sel !== null && accounts.includes(sel) ? sel : accounts[0] ?? null;
  const target = targets.find((t) => t.profiles.includes(selected ?? '')) ?? null;
  const servers = shared?.servers ?? [];
  const mine = target ? servers.filter((r) => r.on[target.id] !== undefined) : [];
  const available = target ? servers.filter((r) => r.on[target.id] === undefined) : [];
  const taken = new Set(servers.map((r) => r.name));
  // подсказка «ключ аккаунта» при добавлении: профиль выбранного аккаунта (у аккаунта службы записи нет — без подсказки);
  // «добавить всем» — первый шлюз с ключом среди целей (как в бете)
  const gatewayProfile = profiles.find((p) => p.keyEditable === true && p.keyHint !== undefined && p.gatewayHost !== undefined && accounts.includes(p.name));
  const keyProfile = dialog?.kind === 'add' && dialog.target.kind === 'shared' ? gatewayProfile : profiles.find((p) => p.name === selected);
  const run = (what: string, fn: () => Promise<unknown>): void => { setBusy(what); setErr(''); fn().catch((e: unknown) => setErr(mcpError(e))).finally(() => setBusy('')); };
  // как в бете: после переключения — список по файлам, затем статусы
  const toggle = (profile: string, name: string, on: boolean): void => run(`${profile}:${name}`, async () => { await live.mcpToggle(profile, name, on); await load(false); void load(true); });
  const removeEverywhere = (name: string): void => {
    setConfirm('');
    run(`rm:${name}`, async () => {
      const results: McpSharedResult[] = await live.mcpSharedRemove(name);
      const problem = resultsProblem(results, labelOf);
      if (problem) setErr(`Не удалился. ${problem}`);
    });
  };
  // набор ставится по каждому аккаунту (до минуты): после — список заново и статусы
  const installPreset = (): void => run('preset', async () => {
    const r = await live.mcpPreset();
    const bad = Object.entries(r.results).flatMap(([n, res]) => res.filter((x) => !x.ok).map((x) => `${n} у ${labelOf(x.profile)} — ${x.error ?? 'ошибка'}`));
    if (bad.length > 0) setErr(`Не всё встало: ${bad.join('; ')}`);
    await load(false).then(() => load(true));
  });
  const onAdded = (names: string[], auth: string[], sharedAdd: boolean): void => {
    setDialog(null);
    if (names.length > 0) c.showToast(`${sharedAdd ? 'Общий сервер' : 'Сервер'} «${names[0]}» добавлен${names.length > 1 ? ` и ещё ${names.length - 1}` : ''}`);
    void load(false).then(() => load(true));
    if (auth.length > 0 && target) setDialog({ kind: 'login', profile: auth.length === 1 && selected ? selected : target.profiles[0]!, name: auth[0]! });
  };
  return (
    <section className="page mcp" style={{ paddingBottom: 14 }} data-live="mcp">
      <PageHead title="MCP" sub="Серверы аккаунтов: кто что видит из инструментов · ключи и заголовки остаются на сервере">
        <Btn sm ghost icon="refresh" disabled={checking || busy !== ''} onClick={() => void load(true)} title="Claude Code проверит каждый сервер у каждого аккаунта — до минуты" data-live="mcp-check">{checking ? 'Проверяю…' : 'Проверить'}</Btn>
        {admin && <Btn primary icon="plus" disabled={targets.length === 0} onClick={() => setDialog({ kind: 'add', target: { kind: 'account', profile: selected ?? DEFAULT_ACCOUNT } })} data-live="add-mcp">Добавить MCP-сервер</Btn>}
      </PageHead>
      {!admin && <div className="dimnote"><Icon n="info" s />Только чтение: у этого устройства нет права администратора — MCP-серверы меняет администратор</div>}
      {targets.length > 1 && (
        <SetRow title="Аккаунт" sub="чьи серверы показывать; аккаунты с общим файлом настроек — вместе">
          <Select ariaLabel="Аккаунт" value={selected ?? ''} options={accounts.map((n): [string, string] => [n, labelOf(n)])} onChange={setSel} width={260} data-live="mcp-account-select" />
        </SetRow>
      )}
      <McpErrorNote e={err} />
      {checking && shared !== null && <div className="dim acct-note" data-live="mcp-checking"><Icon n="refresh" s className="spin" /> Claude Code проверяет серверы…</div>}
      {shared === null && loaded && err === '' && <div className="dim acct-note" data-live="mcp-empty">Хост не отдал список MCP-серверов.</div>}
      {shared !== null && targets.length === 0 && <div className="dim acct-note" data-live="mcp-empty">Нет аккаунтов, в которые выполнен вход, — сначала добавьте аккаунт.</div>}
      {target && <AccountServers account={target.id} label={labelOf(selected ?? target.profiles[0]!)} servers={mine} available={available} other={shared?.other ?? []} admin={admin} busy={busy !== ''} onToggle={(r, on) => toggle(selected ?? target.profiles[0]!, r.name, on)} onLogin={(r) => setDialog({ kind: 'login', profile: selected ?? target.profiles[0]!, name: r.name })} />}
      {shared !== null && (
        <>
          {shared.presets?.map((pr) => (
            <div key={pr.id} className="mcp-preset" data-live="mcp-preset">
              <Icon n="spark" s />
              <span>Стандартные MCP-серверы z.ai — поиск, чтение страниц, zread (репозитории GitHub), распознавание изображений: <span className="dim mono">{pr.missing.join(', ')}</span></span>
              <span className="sp" />
              {admin && <Btn sm primary disabled={busy !== ''} onClick={installPreset} title="Всем аккаунтам, с ключом z.ai; у аккаунта z.ai — его собственный ключ" data-live="mcp-preset-install">{busy === 'preset' ? 'Ставлю…' : 'Поставить'}</Btn>}
            </div>
          ))}
          <SecHead small="одни на всех: включайте и выключайте у каждого аккаунта" style={{ marginTop: 16 }}>Общие серверы</SecHead>
          {servers.length === 0
            ? <div className="dim acct-note" data-live="mcp-shared-empty">{loaded ? 'MCP-серверов пока нет. «Добавить MCP-сервер» — из каталога MCP, вставкой из документации сервера или вручную.' : 'Читаю настройки аккаунтов…'}</div>
            : <div className="mcp-list" data-live="mcp-shared-list">{servers.map((r) => <SharedRow key={r.name} r={r} targets={targets} labelOf={labelOf} admin={admin} busy={busy !== ''} confirm={confirm === r.name}
                onToggle={admin ? (profile, on) => toggle(profile, r.name, on) : undefined}
                onLogin={admin ? (profile) => setDialog({ kind: 'login', profile, name: r.name }) : undefined}
                onConfirm={admin ? () => setConfirm(r.name) : undefined}
                onRemove={admin ? () => removeEverywhere(r.name) : undefined} />)}</div>}
        </>
      )}
      {dialog && (
        <>
          <div className="scrim"></div>
          {dialog.kind === 'add' && <AddMcpDialog live={live} target={dialog.target} servers={mine.map((r): McpServer => ({ name: r.name, transport: r.transport, target: r.target, status: 'unknown', statusText: '', scope: 'user' }))} taken={taken} keyProfile={keyProfile} onClose={() => setDialog(null)} onAdded={onAdded} />}
          {dialog.kind === 'login' && <AddMcpDialog live={live} target={{ kind: 'account', profile: dialog.profile }} servers={[]} taken={taken} keyProfile={keyProfile} login={{ profile: dialog.profile, name: dialog.name, onDone: () => { setDialog(null); void load(false).then(() => load(true)); } }} onClose={() => setDialog(null)} onAdded={() => undefined} />}
        </>
      )}
    </section>
  );
}
