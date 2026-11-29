// Поиск сессий (Ctrl+K) — как /resume в Claude Code: все сессии всех сред, включая запущенные Claude Code напрямую
// (вне Perimeter — из терминала или во вкладке Code приложения Claude Desktop). Слова — в названии, репликах, папке и тексте; ↑↓ Enter — открыть; чужую — завести в Perimeter.
// Вкладка «вне Perimeter» (владелец 29.11: «объединение их в проект»): галки → «В проект» — пачкой, каждая в проект
// своей папки, для папок без проекта он создаётся.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AdoptResult, ClientSet, EnvId, FoundSession } from '../supervisor';
import { envLabel } from '../connections';
import { describePlan, planAdopt } from '../lib/foreignAdopt';
import { ago } from './labels';
import { Icon } from './Icon';

type Row = FoundSession & { env: EnvId };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const home = (p: string | null) => (p ?? '').replace(/^\/home\/[^/]+|^\/root|^[A-Z]:\\Users\\[^\\]+/i, '~');

export function SessionSearch({ clients, envs, foreignFirst, onOpen, onClose }: {
  clients: ClientSet;
  envs: EnvId[];
  /** открыть сразу с фильтром «вне Perimeter» (из уведомления фонового поиска) */
  foreignFirst?: boolean;
  onOpen: (env: EnvId, sid: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [foreign, setForeign] = useState(foreignFirst === true);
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
  useEffect(() => { setPicked(new Set()); setReport(null); }, [q, foreign]);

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
  const toProject = async () => {
    setSending(true);
    setReport(null);
    const total: AdoptResult = { adopted: [], created: [], failed: [] };
    for (const [env, list] of byEnv(chosen)) {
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
  const click = (r: Row) => (foreign ? toggle(r) : open(r));
  const open = (r: Row) => {
    if (r.perimeterId) { onOpen(r.env, r.perimeterId); onClose(); return; }
    setBusy(r.claudeSessionId);
    clients.get(r.env).adoptSession(r.account, r.claudeSessionId, r.title)
      .then((sid) => { onOpen(r.env, sid); onClose(); }, (e: unknown) => setErrs([errText(e)]))
      .finally(() => setBusy(null));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (!rows || rows.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(rows.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (foreign && chosen.length > 0 && !sending) { void toProject(); return; }
      const r = rows[sel];
      if (r) open(r);
    }
  };
  useEffect(() => { list.current?.querySelector('.ss-row.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const foreignCount = useMemo(() => rows?.filter((r) => !r.perimeterId).length ?? 0, [rows]);

  return (
    <div className="modal-backdrop ss-backdrop" onMouseDown={onClose}>
      <div className="modal ss" role="dialog" aria-label="Поиск сессий" onKeyDown={onKey} onMouseDown={(e) => e.stopPropagation()}>
        <div className="ss-top">
          <Icon name="search" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти сессию: название, реплика, папка, текст…" aria-label="Запрос" />
          <div className="seg ss-seg" role="tablist">
            <button type="button" role="tab" aria-selected={!foreign} className={!foreign ? 'on' : ''} onClick={() => setForeign(false)}>все</button>
            <button type="button" role="tab" aria-selected={foreign} className={foreign ? 'on' : ''} onClick={() => setForeign(true)}>вне Perimeter</button>
          </div>
        </div>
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
              onClick={() => click(r)}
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
                {many && <>{envLabel(r.env)} · </>}{r.account === 'desktop' ? 'Claude Desktop' : r.account} · {home(r.cwd) || '—'}{r.gitBranch ? ` · ${r.gitBranch}` : ''} · реплик {r.messages}
              </div>
              {(r.match ?? r.firstPrompt) && <div className="ss-snippet">{r.match ?? r.firstPrompt}</div>}
            </li>
          ))}
        </ul>
        {foreign && chosen.length > 0 && (
          <div className="ss-bar">
            <span>Выбрано <b>{chosen.length}</b>{chosen.length < foreignCount && <> · <button className="btn ghost sm" disabled={sending} onClick={() => setPicked(new Set((rows ?? []).filter((r) => !r.perimeterId).map(keyOf)))}>все {foreignCount}</button></>}</span>
            <span className="ss-bar-plan" data-tip={planText}>→ {planText}</span>
            <button className="btn tint sm" disabled={sending} onClick={() => void toProject()}>{sending ? 'Завожу…' : 'В проект'}</button>
          </div>
        )}
        <div className="ss-foot dim">
          <span><kbd>↑</kbd><kbd>↓</kbd> выбрать · {foreign && <><span>клик — отметить · </span></>}<kbd>Enter</kbd> {foreign ? 'в проект (или открыть одну)' : 'открыть'} · <kbd>Esc</kbd> закрыть</span>
          <span className="spacer" />
          {rows !== null && <span>{rows.length}{foreignCount ? ` · вне Perimeter: ${foreignCount}` : ''}</span>}
        </div>
      </div>
    </div>
  );
}
