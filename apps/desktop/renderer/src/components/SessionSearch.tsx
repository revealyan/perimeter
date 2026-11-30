// Палитра Ctrl+K («Смесь», экран 05): одна на всё — сессии всех сред (включая запущенные Claude Code напрямую,
// вне Perimeter), команды и настройки. Слова — в названии, репликах, папке и тексте; ↑↓ Enter — открыть/выполнить;
// справа — предпросмотр выбранной сессии; чужие — галками → «В проект» пачкой (владелец 29.11: «объединение их в проект»).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AdoptResult, ClientSet, EnvId, FoundSession } from '../supervisor';
import { envLabel } from '../connections';
import { describePlan, planAdopt } from '../lib/foreignAdopt';
import { ago } from './labels';
import { Icon, type IconName } from './Icon';
import { Button } from './ds/kit';

type Row = FoundSession & { env: EnvId };
type TabId = 'all' | 'foreign' | 'commands' | 'settings';
const TABS: Array<{ id: TabId; label: string }> = [{ id: 'all', label: 'Все' }, { id: 'foreign', label: 'вне Perimeter' }, { id: 'commands', label: 'Команды' }, { id: 'settings', label: 'Настройки' }];

export type CommandId = 'new-session' | 'new-project' | 'notifications' | 'theme' | 'compact' | 'stop' | 'settings:general' | 'settings:servers' | 'settings:accounts' | 'settings:env' | 'settings:migrate' | 'settings:new-server';
interface Cmd { id: CommandId; title: string; key?: string; icon: IconName; group: 'commands' | 'settings'; needActive?: boolean }
export const COMMANDS: Cmd[] = [
  { id: 'new-session', title: 'Новая сессия', key: 'Ctrl N', icon: 'plus', group: 'commands' },
  { id: 'new-project', title: 'Новый проект', icon: 'folderPlus', group: 'commands' },
  { id: 'notifications', title: 'Уведомления', icon: 'bell', group: 'commands' },
  { id: 'theme', title: 'Переключить тему', icon: 'eye', group: 'commands' },
  { id: 'compact', title: 'Сжать контекст текущей сессии', icon: 'minimize', group: 'commands', needActive: true },
  { id: 'stop', title: 'Остановить ход', key: 'Esc', icon: 'stop', group: 'commands', needActive: true },
  { id: 'settings:general', title: 'Общие', icon: 'settings', group: 'settings' },
  { id: 'settings:servers', title: 'Серверы', icon: 'server', group: 'settings' },
  { id: 'settings:accounts', title: 'Аккаунты и модели', icon: 'bot', group: 'settings' },
  { id: 'settings:env', title: 'Окружение', icon: 'gauge', group: 'settings' },
  { id: 'settings:migrate', title: 'Переезд', icon: 'arrowLeftRight', group: 'settings' },
  { id: 'settings:new-server', title: 'Новый сервер…', icon: 'plus', group: 'settings' },
];

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const home = (p: string | null) => (p ?? '').replace(/^\/home\/[^/]+|^\/root|^[A-Z]:\\Users\\[^\\]+/i, '~');
const who = (r: Row) => (r.account === 'desktop' ? 'Claude Desktop' : r.account);

export function SessionSearch({ clients, envs, foreignFirst, hasActive, onOpen, onCommand, onClose }: {
  clients: ClientSet;
  envs: EnvId[];
  /** открыть сразу с фильтром «вне Perimeter» (из уведомления фонового поиска) */
  foreignFirst?: boolean;
  /** есть выбранная сессия — команды «сжать контекст» и «остановить ход» доступны */
  hasActive: boolean;
  onOpen: (env: EnvId, sid: string) => void;
  onCommand: (id: CommandId) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<TabId>(foreignFirst === true ? 'foreign' : 'all');
  const foreign = tab === 'foreign';
  const [rows, setRows] = useState<Row[] | null>(null);
  const [errs, setErrs] = useState<string[]>([]);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  // галки и «В проект» — только во вкладке «вне Perimeter»; tick — перечитать список после заведения
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [report, setReport] = useState<AdoptResult | null>(null);
  const [tick, setTick] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  // запрос — с паузой: поиск по тексту читает транскрипты (сотни мс на больших)
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      const live = envs.filter((e) => clients.get(e).status === 'live');
      void Promise.allSettled(live.map((e) => clients.get(e).searchSessions(q.trim(), foreign).then((r) => r.sessions.map((s) => ({ ...s, env: e })))))
        .then((res) => {
          if (!alive) return;
          const ok = res.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
          setErrs(res.flatMap((r, i) => (r.status === 'rejected' ? [`${envLabel(live[i]!)}: ${/неизвестн|unknown|BAD_FRAME|схем/i.test(errText(r.reason)) ? 'supervisor старой версии — обновите' : errText(r.reason)}`] : [])));
          setRows(ok.sort((a, b) => b.updatedAt - a.updatedAt));
          setSel(0);
        });
    }, q === '' ? 0 : 250);
    return () => { alive = false; clearTimeout(t); };
  }, [q, foreign, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPicked(new Set()); setReport(null); setSel(0); }, [q, tab]);

  const cmds = useMemo(() => COMMANDS.filter((c) => c.group === tab && (!c.needActive || hasActive) && c.title.toLowerCase().includes(q.trim().toLowerCase())), [tab, q, hasActive]); // eslint-disable-line react-hooks/exhaustive-deps
  const isCmd = tab === 'commands' || tab === 'settings';
  const total = isCmd ? cmds.length : rows?.length ?? 0;

  const many = new Set(rows?.map((r) => r.env)).size > 1 || envs.length > 1;
  const keyOf = (r: Row) => `${r.env}:${r.claudeSessionId}`;
  const chosen = useMemo(() => (rows ?? []).filter((r) => picked.has(keyOf(r))), [rows, picked]); // eslint-disable-line react-hooks/exhaustive-deps
  const byEnv = (list: Row[]) => {
    const m = new Map<EnvId, Row[]>();
    for (const r of list) m.set(r.env, [...(m.get(r.env) ?? []), r]);
    return m;
  };
  // куда попадут отмеченные — по средам (проекты у каждой свои)
  const planText = useMemo(() => {
    const groups = [...byEnv(chosen)];
    return groups.map(([env, list]) => {
      const text = describePlan(planAdopt(list, clients.get(env).projects));
      return groups.length > 1 ? `${envLabel(env)}: ${text}` : text;
    }).join(' · ');
  }, [chosen, clients]);
  const toggle = (r: Row) => setPicked((prev) => {
    const n = new Set(prev);
    if (n.has(keyOf(r))) n.delete(keyOf(r));
    else n.add(keyOf(r));
    return n;
  });
  /** Завести в проект отмеченные (или переданный список — из предпросмотра: текущая + отмеченные, без повторов). */
  const toProject = async (explicit?: Row[]) => {
    setSending(true);
    setReport(null);
    const total: AdoptResult = { adopted: [], created: [], failed: [] };
    const uniq = [...new Map((explicit ?? chosen).map((r) => [keyOf(r), r])).values()];
    for (const [env, list] of byEnv(uniq)) {
      try {
        const r = await clients.get(env).adoptToProject(list);
        total.adopted.push(...r.adopted);
        total.created.push(...r.created);
        total.failed.push(...r.failed);
      } catch (e) {
        total.failed.push(...list.map((x) => ({ title: x.title, error: errText(e) })));
      }
    }
    setSending(false);
    setPicked(new Set());
    setTick((t) => t + 1);
    // всё получилось — закрыть: сессии видны в сайдбаре под своими проектами; иначе — показать, что не вышло
    if (total.failed.length === 0) onClose();
    else setReport(total);
  };
  const open = (r: Row) => {
    if (r.perimeterId) { onOpen(r.env, r.perimeterId); onClose(); return; }
    setBusy(r.claudeSessionId);
    clients.get(r.env).adoptSession(r.account, r.claudeSessionId, r.title)
      .then((sid) => { onOpen(r.env, sid); onClose(); }, (e: unknown) => setErrs([errText(e)]))
      .finally(() => setBusy(null));
  };
  /** клик/Enter по строке: чужая — галка (вкладка «вне Perimeter»), иначе открыть; команда — выполнить */
  const take = (i: number) => {
    if (isCmd) { const c = cmds[i]; if (c) { onCommand(c.id); onClose(); } return; }
    const r = rows?.[i];
    if (!r) return;
    if (foreign) toggle(r);
    else open(r);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (total === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(total - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (foreign && chosen.length > 0 && !sending && picked.has(keyOf(rows?.[sel] ?? ({} as Row)))) { void toProject(); return; }
      take(sel);
    }
  };
  useEffect(() => { list.current?.querySelector('.ss-row.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const foreignCount = useMemo(() => rows?.filter((r) => !r.perimeterId).length ?? 0, [rows]);
  const current: Row | undefined = isCmd ? undefined : rows?.[sel];

  return (
    <div className="modal-backdrop ss-backdrop" onMouseDown={onClose}>
      <div className="modal ss" role="dialog" aria-label="Поиск" onKeyDown={onKey} onMouseDown={(e) => e.stopPropagation()}>
        <div className="ss-top">
          <Icon name="search" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={isCmd ? 'Команда или настройка…' : 'Сессия, команда…'} aria-label="Запрос" />
          <div className="seg ss-seg" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
                {t.label}{t.id === 'foreign' && foreignCount > 0 ? ` · ${foreignCount}` : ''}
              </button>
            ))}
          </div>
          <kbd>Esc</kbd>
        </div>
        {isCmd ? (
          <ul className="ss-list" ref={list}>
            {cmds.length === 0 && <li className="dim ss-note">Ничего не нашлось</li>}
            {cmds.map((c, i) => (
              <li key={c.id} className={`ss-row ss-cmd ${i === sel ? 'on' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => take(i)} role="option" aria-selected={i === sel}>
                <div className="ss-head">
                  <Icon name={c.icon} size={14} />
                  <b className="ss-title">{c.title}</b>
                  <span className="spacer" />
                  {c.key && <kbd>{c.key}</kbd>}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="ss-grid">
            <div className="ss-main">
              {errs.map((e) => <p key={e} className="err-text ss-note">{e}</p>)}
              {rows === null && <p className="dim ss-note">ищу…</p>}
              {rows !== null && rows.length === 0 && <p className="dim ss-note">{foreign ? 'Сессий Claude Code вне Perimeter нет' : 'Ничего не нашлось'}</p>}
              {report && (
                <p className={report.failed.length > 0 ? 'warn-text ss-report' : 'ok-text ss-report'} role="status">
                  Заведено в проект: {report.adopted.length}{report.created.length > 0 ? ` · новые проекты: ${report.created.join(', ')}` : ''}
                  {report.failed.length > 0 && <> · не вышло: {report.failed.map((f) => `«${f.title}» — ${f.error}`).join('; ')}</>}
                </p>
              )}
              <ul className="ss-list" ref={list}>
                {rows?.map((r, i) => (
                  <li
                    key={`${r.env}:${r.claudeSessionId}`}
                    className={`ss-row ${i === sel ? 'on' : ''} ${foreign ? 'with-pick' : ''} ${foreign && picked.has(keyOf(r)) ? 'picked' : ''}`}
                    onMouseEnter={() => setSel(i)}
                    onClick={() => take(i)}
                    aria-selected={foreign ? picked.has(keyOf(r)) : undefined}
                  >
                    {foreign && <span className="ss-pick" aria-hidden />}
                    <div className="ss-head">
                      <b className="ss-title">{r.title}</b>
                      {!r.perimeterId && <span className="ss-badge" data-tip="Запущена Claude Code напрямую — откроется здесь с историей">{busy === r.claudeSessionId ? 'завожу…' : 'вне Perimeter'}</span>}
                      {r.archived && <span className="ss-badge dim">архив</span>}
                      <span className="spacer" />
                      <span className="dim ss-when">{ago(r.updatedAt)}</span>
                    </div>
                    <div className="dim ss-meta">
                      {many && <>{envLabel(r.env)} · </>}{who(r)} · {home(r.cwd) || '—'}{r.gitBranch ? ` · ${r.gitBranch}` : ''} · реплик {r.messages}
                    </div>
                    {(r.match ?? r.firstPrompt) && <div className="ss-snippet">{r.match ?? r.firstPrompt}</div>}
                  </li>
                ))}
              </ul>
            </div>
            <aside className="ss-preview" aria-label="Предпросмотр">
              {current ? (
                <>
                  <div className="ss-preview-h dim">ПРЕДПРОСМОТР</div>
                  <div className="ss-preview-title">{current.title}</div>
                  <dl className="ss-preview-dl">
                    <dt>где</dt><dd>{many && <>{envLabel(current.env)} · </>}<span className="mono">{home(current.cwd) || '—'}</span>{current.gitBranch && <span className="dim"> · {current.gitBranch}</span>}</dd>
                    <dt>запустила</dt><dd>{who(current)}</dd>
                    <dt>реплик</dt><dd>{current.messages} · {ago(current.updatedAt)}</dd>
                  </dl>
                  {(current.match ?? current.firstPrompt) && <div className="ss-preview-q">{current.match ?? current.firstPrompt}</div>}
                  <div className="ss-preview-actions">
                    <Button icon="externalLink" onClick={() => (foreign ? toggle(current) : open(current))}>{foreign ? (picked.has(keyOf(current)) ? 'Снять' : 'Отметить') : 'Открыть'}</Button>
                    {!current.perimeterId && <Button variant="primary" icon="folderPlus" disabled={sending} onClick={() => void toProject([...chosen, current])}>{sending ? 'Завожу…' : 'В проект →'}</Button>}
                  </div>
                </>
              ) : <div className="ss-preview-h dim">ПРЕДПРОСМОТР</div>}
            </aside>
          </div>
        )}
        {foreign && chosen.length > 0 && (
          <div className="ss-bar">
            <span>Выбрано <b>{chosen.length}</b>{chosen.length < foreignCount && <> · <button className="btn ghost sm" disabled={sending} onClick={() => setPicked(new Set((rows ?? []).filter((r) => !r.perimeterId).map(keyOf)))}>все {foreignCount}</button></>}</span>
            <span className="ss-bar-plan" data-tip={planText}>→ {planText}</span>
            <button className="btn tint sm" disabled={sending} onClick={() => void toProject()}>{sending ? 'Завожу…' : 'В проект'}</button>
          </div>
        )}
        <div className="ss-foot dim">
          <span><kbd>↑</kbd><kbd>↓</kbd> выбрать · {foreign && <><span>клик — отметить · </span></>}<kbd>Enter</kbd> {isCmd ? 'выполнить' : foreign ? 'в проект (или открыть одну)' : 'открыть'} · <kbd>Esc</kbd> закрыть</span>
          <span className="spacer" />
          {!isCmd && rows !== null && <span>{rows.length}{foreignCount ? ` · вне Perimeter: ${foreignCount}` : ''}</span>}
        </div>
      </div>
    </div>
  );
}
