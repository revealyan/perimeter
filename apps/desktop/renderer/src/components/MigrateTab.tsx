// «Переезд» — мастер (макет 08 «Смесь»; владелец 2026-11-26): что везём → куда → превью на цели → импорт → проверка →
// убрать старый. Галками — что взять с этого сервера; дальше либо на другой сервер (пакет идёт через приложение,
// на цели ничего не затирается: что уже есть — не трогаем), либо архивом к себе на компьютер. И обратно: архив сюда.
// Превью на цели считает supervisor цели — до импорта видно, что встанет, что уже есть, что заново.
import { useEffect, useRef, useState } from 'react';
import type { Inventory } from '@perimeter/protocol';
import type { ClientSet, EnvId, MigrateDecision, MigrateSelection, SupervisorClient } from '../supervisor';
import type { Conn } from '../connections';
import { fmtBytes, GROUP_TITLE, migrationPlan, type PlanGroup, type PlanItem } from '../lib/migrationPlan';
import { archiveName, download, relay, sha256Hex, upload } from '../lib/migrateTransfer';
import { Icon, type IconName } from './Icon';
import { Button, Note, Pill } from './ds/kit';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const oldSup = (e: unknown) => (/неизвестн|unknown|BAD_FRAME|схем/i.test(errText(e)) ? 'supervisor старой версии — обновите его (вкладка «Серверы»)' : errText(e));
const EMPTY: Inventory = {
  server: { host: '', user: '', home: '', platform: '', version: '', storageRoot: '' }, accounts: [], mcpShared: [], projects: [],
  sessions: { total: 0, archived: 0, withoutProject: 0, noTranscript: 0, byAccount: {} }, thinking: { bytes: 0 }, browserProfile: { exists: false, bytes: 0 },
  git: { name: null, email: null }, github: { keyComment: null, fingerprint: null }, extras: { crontab: false, userUnits: [], dockerData: false },
};
const PICKABLE = new Set(['copy', 'clone', 'bundle', 'archive']);
const OUT_GROUPS: PlanGroup[] = ['projects', 'accounts', 'sessions', 'data', 'todo'];
const GROUP_ICON: Record<MigrateDecision['group'], IconName> = { accounts: 'lock', mcp: 'plug', projects: 'folder', sessions: 'sparkles', data: 'listChecks' };
const BADGE = { add: ['добавится', 'ok'], rename: ['рядом', 'go'], login: ['вход заново', 'warn'], nokey: ['без ключа', 'warn'], exists: ['уже есть', 'dim'], skip: ['пропускается', 'dim'] } as const;
const STEPS = ['Что везём', 'Куда', 'Превью', 'Импорт', 'Проверка', 'Убрать старый'] as const;

/** Галки плана → что положить в пакет. */
export function selectionOf(items: PlanItem[], on: (i: PlanItem) => boolean, secrets: boolean): MigrateSelection {
  const picked = (prefix: string) => items.filter((i) => i.id.startsWith(prefix) && PICKABLE.has(i.action) && on(i)).map((i) => i.id.slice(prefix.length));
  const has = (id: string) => items.some((i) => i.id === id && on(i));
  return {
    accounts: picked('acc:'), mcp: picked('mcp:'), projects: picked('prj:'),
    sessions: has('ses:archived') ? 'all' : has('ses:active') ? 'active' : 'none',
    thinking: has('data:thinking'), browser: has('data:browser'), gitIdentity: has('data:gitid'), secrets,
  };
}

type Phase = { step: string; done?: number; total?: number } | null;
type Stage = 'select' | 'preview' | 'done';
/** Что везём и куда: на другой сервер (пакет через приложение), архивом на компьютер, архив сюда (файл). */
type Path = 'server' | 'archive' | 'file';

/** Степпер: сделано ✓ / идёт (номер на акценте) / ждёт. На первом экране активны «Что везём» и «Куда» вместе. */
function Steps({ stage, busy }: { stage: Stage; busy: boolean }) {
  const run: Array<number> = busy ? [3] : stage === 'select' ? [0, 1] : stage === 'preview' ? [2] : [4];
  return (
    <ol className="mg-steps" aria-label="Шаги переезда">
      {STEPS.map((label, i) => {
        const st = run.includes(i) ? 'run' : i < Math.min(...run) ? 'done' : 'wait';
        return (
          <li key={label} className={`mg-step is-${st}`} aria-current={st === 'run' ? 'step' : undefined}>
            <span className="mg-step-n">{st === 'done' ? <Icon name="check" size={12} /> : i + 1}</span>
            {label}
            {i < STEPS.length - 1 && <span className={`mg-step-line ${st === 'done' ? 'is-done' : ''}`} aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

/** Превью на цели: что добавится / уже есть (не трогаем) / встанет рядом / вход заново. Галками — что импортировать. */
function Preview({ targetName, decisions, picked, setPicked }: { targetName: string; decisions: MigrateDecision[]; picked: Record<string, boolean>; setPicked: (f: (p: Record<string, boolean>) => Record<string, boolean>) => void }) {
  const can = (d: MigrateDecision) => d.action !== 'exists' && d.action !== 'skip';
  const on = (d: MigrateDecision) => picked[d.id] ?? d.on;
  const counts = { add: decisions.filter((d) => can(d) && on(d)).length, exists: decisions.filter((d) => d.action === 'exists').length, skip: decisions.filter((d) => d.action === 'skip').length };
  const groups: Array<MigrateDecision['group']> = ['projects', 'accounts', 'mcp', 'sessions', 'data'];
  return (
    <div className="ui-card mg-card" aria-label={`Превью на ${targetName}`}>
      <div className="ui-h"><span>Превью на {targetName}</span><span className="n">{[counts.add && `${counts.add} добавится`, counts.exists && `${counts.exists} уже есть`, counts.skip && `${counts.skip} пропускается`].filter(Boolean).join(' · ') || 'пусто'}</span></div>
      {decisions.length === 0 && <Note>В пакете нечего ставить — всё уже есть или пусто.</Note>}
      {groups.map((g) => {
        const ds = decisions.filter((d) => d.group === g);
        if (ds.length === 0) return null;
        return (
          <div key={g} className="mg-group">
            <div className="dim mg-gtitle">{GROUP_TITLE[g]}</div>
            {ds.map((d) => {
              const [text, tone] = BADGE[d.action];
              return (
                <label key={d.id} className={`mg-row ${can(d) && on(d) ? 'on' : ''}`}>
                  {can(d)
                    ? <input type="checkbox" checked={on(d)} onChange={(e) => setPicked((p) => ({ ...p, [d.id]: e.target.checked }))} aria-label={d.title} />
                    : <span className="mg-row-ico"><Icon name={d.action === 'exists' ? 'check' : 'circleDashed'} size={14} /></span>}
                  <span className="mg-row-ico"><Icon name={GROUP_ICON[g]} size={14} /></span>
                  <span className="mg-row-body"><b>{d.title}</b>{d.detail && <span className="dim">{d.detail}</span>}</span>
                  <span className={`mg-badge ${tone}`}>{text}</span>
                </label>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export function MigrateTab({ clients, conns, here, onServers }: { clients: ClientSet; conns: Conn[]; here: EnvId; onServers?: () => void }) {
  const me = clients.get(here);
  const live = me.status === 'live';
  const others = conns.filter((c) => c.id !== here && c.enabled);
  const hereName = conns.find((c) => c.id === here)?.name ?? 'этот сервер';
  const [inv, setInv] = useState<Inventory | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [secrets, setSecrets] = useState(true);
  const [dest, setDest] = useState<string>(others[0]?.id ?? 'archive');
  const [phase, setPhase] = useState<Phase>(null);
  const [stage, setStage] = useState<Stage>('select');
  const [path, setPath] = useState<Path>('server');
  const [pkg, setPkg] = useState<{ bytes: number; sha256: string } | null>(null);
  const [review, setReview] = useState<{ target: SupervisorClient; targetName: string; pkg: string; decisions: MigrateDecision[]; picked: Record<string, boolean> } | null>(null);
  const [report, setReport] = useState<Array<{ id: string; ok: boolean; text: string }> | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () => { setErr(null); me.migrateInventory().then(setInv, (e: unknown) => setErr(oldSup(e))); };
  useEffect(() => { if (live) load(); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps

  const plan = inv ? migrationPlan(inv, EMPTY) : [];
  const on = (i: PlanItem) => picked[i.id] ?? i.on;
  const sel = selectionOf(plan, on, secrets);
  const empty = sel.accounts.length + sel.mcp.length + sel.projects.length === 0 && sel.sessions === 'none' && !sel.thinking && !sel.browser && !sel.gitIdentity;
  const busy = phase !== null;
  const chosenItems = plan.filter((i) => PICKABLE.has(i.action) && on(i));
  const pickedBytes = chosenItems.reduce((n, i) => n + (i.bytes ?? 0), 0);
  const destName = dest === 'archive' ? 'архив' : conns.find((c) => c.id === dest)?.name ?? dest;

  const fail = (e: unknown) => { setErr(oldSup(e)); setPhase(null); setStage('select'); setReview(null); };
  const exportAnd = async (then: (pkg: string, bytes: number, sha256: string) => Promise<void>) => {
    setErr(null); setSaved(null); setReport(null);
    setPhase({ step: 'собираю пакет на этом сервере' });
    const ex = await me.migrateExport(sel);
    setPkg({ bytes: ex.bytes, sha256: ex.sha256 });
    try { await then(ex.pkg, ex.bytes, ex.sha256); } finally { me.migrateDrop(ex.pkg); }
  };
  const toServer = () => {
    const target = clients.get(dest);
    void exportAnd(async (pkgId, _b, sha) => {
      const name = conns.find((c) => c.id === dest)?.name ?? dest;
      const dstPkg = await relay(me, pkgId, target, (done, total) => setPhase({ step: `передаю на «${name}»`, done, total }));
      setPhase({ step: `«${name}» проверяет, что встанет` });
      const pv = await target.migratePreview(dstPkg, sha);
      setReview({ target, targetName: name, pkg: dstPkg, decisions: pv.decisions, picked: {} });
      setPath('server');
      setStage('preview');
      setPhase(null);
    }).catch(fail);
  };
  const toArchive = () => {
    void exportAnd(async (pkgId) => {
      const blob = await download(me, pkgId, (done, total) => setPhase({ step: 'скачиваю архив', done, total }));
      const name = archiveName(inv?.server.host ?? 'server');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      setSaved(`${name} · ${fmtBytes(blob.size)}${sel.secrets ? ' — внутри ключи и токены: храните как пароль' : ''}`);
      setPath('archive');
      setStage('done');
      setPhase(null);
    }).catch(fail);
  };
  const fromFile = (file: File) => {
    setErr(null); setSaved(null); setReport(null); setPicked({});
    void (async () => {
      setPhase({ step: 'проверяю архив' });
      const sha = await sha256Hex(file);
      const pkgId = await upload(me, file, (done, total) => setPhase({ step: 'загружаю архив на сервер', done, total }));
      setPhase({ step: 'смотрю, что встанет' });
      const pv = await me.migratePreview(pkgId, sha);
      setReview({ target: me, targetName: hereName, pkg: pkgId, decisions: pv.decisions, picked: {} });
      setPath('file');
      setPkg({ bytes: file.size, sha256: sha });
      setStage('preview');
      setPhase(null);
    })().catch(fail);
  };
  const back = () => {
    if (review) review.target.migrateDrop(review.pkg);
    setReview(null);
    setPkg(null);
    setStage('select');
  };
  const runImport = () => {
    if (!review) return;
    const r = review;
    const can = (d: MigrateDecision) => d.action !== 'exists' && d.action !== 'skip';
    const chosen = r.decisions.filter((d) => can(d) && (r.picked[d.id] ?? d.on)).map((d) => d.id);
    setPhase({ step: `«${r.targetName}» ставит пакет` });
    r.target.migrateImport(r.pkg, chosen).then((l) => {
      setReport(l);
      r.target.migrateDrop(r.pkg);
      setReview(null);
      setStage('done');
      load();
    }, (e: unknown) => fail(e)).finally(() => setPhase(null));
  };
  const reviewWarn = review?.decisions.some((d) => d.needs === 'git')
    ? `На «${review.targetName}» нет git — проекты из git не встанут, сессии приехали бы «без проекта». Поставьте «Git» в возможностях подключения и повторите.`
    : review?.decisions.some((d) => d.action === 'nokey')
    ? `На «${review.targetName}» нет ключа GitHub — push из перенесённых сессий не уйдёт, пока не создашь.`
    : review?.decisions.some((d) => d.action === 'login') ? 'Вход в подписку на цели заново — OAuth-токен не переносится (два сервера выбили бы друг друга).' : null;

  if (stage === 'preview' && review) {
    const can = (d: MigrateDecision) => d.action !== 'exists' && d.action !== 'skip';
    const chosen = review.decisions.filter((d) => can(d) && (review.picked[d.id] ?? d.on)).length;
    return (
      <div className="mg">
        <div className="spage-lead">
          <h3>Переезд</h3>
          <p>{path === 'file' ? `Архив на «${hereName}». Пакет идёт через приложение по частям, своё здесь не затирается.` : `С «${hereName}» на «${review.targetName}». Пакет идёт через приложение по частям, на цели ничего не затирается.`}</p>
        </div>
        <Steps stage={stage} busy={busy} />
        {err && <Note warn>{err}</Note>}
        <div className="mg-grid">
          <PackageCard items={chosenItems} bytes={pkg?.bytes ?? 0} shaVerified secrets={secrets} />
          <Preview targetName={review.targetName} decisions={review.decisions} picked={review.picked} setPicked={(f) => setReview((r) => (r ? { ...r, picked: f(r.picked) } : r))} />
        </div>
        <div className="mg-foot">
          <Pill tone="ok">Пакет на месте</Pill>
          {reviewWarn && <span className="mg-warn"><Icon name="alert" size={14} /> {reviewWarn}</span>}
          <span className="spacer" />
          {busy ? <Progress phase={phase} /> : (
            <>
              <Button variant="secondary" icon="arrowLeft" onClick={back}>Назад</Button>
              <Button variant="primary" disabled={chosen === 0} onClick={runImport}>Импортировать</Button>
            </>
          )}
        </div>
      </div>
    );
  }

  if (stage === 'done') {
    return (
      <div className="mg">
        <div className="spage-lead">
          <h3>Переезд</h3>
          <p>{path === 'archive' ? 'Архив скачан на этот компьютер.' : path === 'file' ? `Архив развёрнут на «${hereName}».` : `Пакет перенесён на «${destName}».`}</p>
        </div>
        <Steps stage={stage} busy={busy} />
        {err && <Note warn>{err}</Note>}
        <div className="mg-grid">
          <PackageCard items={chosenItems} bytes={pkg?.bytes ?? 0} shaVerified={path !== 'archive'} secrets={secrets} />
          <div className="ui-card mg-card" aria-label="Что проверить">
            <div className="ui-h"><span>Что проверить</span></div>
            {report && (
              <ul className="mg-report">
                {report.map((l, i) => <li key={i} className={`mg-row ${l.ok ? '' : 'is-todo'}`}><span className={`mg-row-ico ${l.ok ? 'ok' : 'warn'}`}><Icon name={l.ok ? 'check' : 'alert'} size={13} /></span><span className="mg-row-body"><span>{l.text}</span></span></li>)}
              </ul>
            )}
            {report && report.length === 0 && <Note>Нечего было переносить — всё уже есть.</Note>}
            {report && report.some((l) => !l.ok) && (
              <Note warn>
                Не вышло: {report.filter((l) => !l.ok).length} — строки с «!» выше. Исправьте причину и повторите переезд: своё на цели не затирается,
                «уже есть» пропускается, сессии «без проекта» привяжутся к проектам.
              </Note>
            )}
            {saved && <Note>Сохранено: {saved}</Note>}
            {path !== 'archive' && (
              <Note>Откройте перенесённую сессию и проверьте ключи: «Серверы» → «С сервера» — ключ для GitHub на месте.</Note>
            )}
            {path === 'server' && onServers && (
              <div className="mg-row">
                <span className="mg-row-ico"><Icon name="arrowLeftRight" size={14} /></span>
                <span className="mg-row-body"><b>Убрать Perimeter с «{hereName}»</b><span className="dim wrap">когда всё перенесено и проверено — «Серверы» → этот сервер → «Убрать Perimeter»</span></span>
                <Button variant="secondary" onClick={onServers}>К серверам</Button>
              </div>
            )}
          </div>
        </div>
        <div className="mg-foot">
          <Pill tone="ok">Готово</Pill>
          <span className="spacer" />
          <Button variant="primary" onClick={() => { setReport(null); setSaved(null); setPkg(null); setStage('select'); }}>Дальше</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mg">
      <div className="spage-lead">
        <h3>Переезд</h3>
        <p>С «{hereName}» на {dest === 'archive' ? 'этот компьютер архивом' : `«${destName}»`}. Пакет идёт через приложение по частям, на цели ничего не затирается.</p>
      </div>
      <Steps stage={stage} busy={busy} />
      {!live && <Note warn>Нет связи с этим сервером — отметки и перенос недоступны, показано последнее известное.</Note>}
      {err && <Note warn>{err}</Note>}
      <div className="mg-grid">
        <div className="ui-card mg-card" aria-label="Что везём">
          <div className="ui-h"><span>Что везём</span><span className="n">{chosenItems.length ? `${chosenItems.length} позиций${pickedBytes ? ` · ~${fmtBytes(pickedBytes)}` : ''}` : 'ничего не отмечено'}</span></div>
          {!inv && !err && <Note>{live ? 'собираю опись…' : ''}</Note>}
          {inv && OUT_GROUPS.map((g) => {
            const items = plan.filter((i) => i.group === g && i.action !== 'skip');
            if (items.length === 0) return null;
            return (
              <div key={g} className="mg-group">
                <div className="dim mg-gtitle">{GROUP_TITLE[g]}</div>
                {items.map((i) => (
                  <label key={i.id} className={`mg-row ${PICKABLE.has(i.action) && on(i) ? 'on' : ''}`}>
                    {PICKABLE.has(i.action)
                      ? <input type="checkbox" checked={on(i)} disabled={busy} onChange={(e) => setPicked((p) => ({ ...p, [i.id]: e.target.checked }))} aria-label={i.title} />
                      : <span className="mg-row-ico"><Icon name="pointer" size={13} /></span>}
                    <span className="mg-row-ico"><Icon name={GROUP_ICON[g === 'todo' ? 'data' : g]} size={14} /></span>
                    <span className="mg-row-body"><b>{i.title}</b><span className="dim" title={i.detail}>{i.detail}</span>{i.warn && <span className="warn-text">{i.warn}</span>}</span>
                    {i.bytes !== undefined && i.bytes > 0 && <span className="mg-row-size">{fmtBytes(i.bytes)}</span>}
                  </label>
                ))}
              </div>
            );
          })}
          {inv && (
            <label className="mg-opt"><input type="checkbox" checked={secrets} disabled={busy} onChange={(e) => setSecrets(e.target.checked)} /> с ключами и токенами аккаунтов и MCP <span className="dim">— без них аккаунты переедут пустыми, ключи впишете на новом</span></label>
          )}
        </div>
        <div className="ui-card mg-card" aria-label="Куда">
          <div className="ui-h"><span>Куда</span></div>
          {others.map((c) => {
            const onDest = dest === c.id;
            const up = clients.get(c.id).status === 'live';
            return (
              <label key={c.id} className={`mg-row mg-dest ${onDest ? 'on' : ''}`}>
                <input type="radio" name="mg-dest" checked={onDest} disabled={busy} onChange={() => setDest(c.id)} />
                <span className="mg-row-ico"><Icon name="server" size={14} /></span>
                <span className="mg-row-body"><b>на сервер «{c.name}»</b><span className="dim">{up ? 'подключён — пакет пойдёт через приложение' : 'нет связи'}</span></span>
                <span className={`mg-badge ${up ? 'ok' : 'dim'}`}>{up ? 'готов' : 'ждёт связи'}</span>
              </label>
            );
          })}
          <label className={`mg-row mg-dest ${dest === 'archive' ? 'on' : ''}`}>
            <input type="radio" name="mg-dest" checked={dest === 'archive'} disabled={busy} onChange={() => setDest('archive')} />
            <span className="mg-row-ico"><Icon name="archive" size={14} /></span>
            <span className="mg-row-body"><b>архивом на этот компьютер</b><span className="dim">.tgz — развёрнете на любом сервере отсюда же</span></span>
          </label>
          <div className="mg-sep" />
          <div className="mg-row">
            <span className="mg-row-ico"><Icon name="archiveRestore" size={14} /></span>
            <span className="mg-row-body"><b>Вернуть архив сюда</b><span className="dim">архив переезда с другого сервера: покажу, что встанет, — галками и импорт</span></span>
            <input ref={fileRef} type="file" accept=".tgz,.tar.gz,application/gzip" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) fromFile(f); }} />
            <Button variant="secondary" icon="folderOpen" disabled={busy || !live} onClick={() => fileRef.current?.click()}>Выбрать архив…</Button>
          </div>
        </div>
      </div>
      <div className="mg-foot">
        {busy ? (
          <>
            <Pill tone="run">идёт</Pill>
            <Progress phase={phase} />
          </>
        ) : (
          <>
            <Pill tone={empty ? 'dim' : 'ok'}>{empty ? 'ничего не отмечено' : `выбрано: ${chosenItems.length}`}</Pill>
            {inv && !secrets && <span className="mg-warn"><Icon name="alert" size={14} /> без ключей аккаунты переедут пустыми</span>}
            <span className="spacer" />
            {dest === 'archive'
              ? <Button variant="primary" icon="archive" disabled={empty || !live} onClick={toArchive}>Скачать архив</Button>
              : <Button variant="primary" icon="arrowRight" disabled={empty || !live || clients.get(dest).status !== 'live'} onClick={toServer}>Перенести на «{destName}»</Button>}
          </>
        )}
      </div>
    </div>
  );
}

/** «Что в пакете»: отмеченное — как в левом столбце первого экрана, но итогом (размер, sha256 сверен на цели). */
function PackageCard({ items, bytes, shaVerified, secrets }: { items: PlanItem[]; bytes: number; shaVerified: boolean; secrets: boolean }) {
  const groups = OUT_GROUPS.filter((g) => items.some((i) => i.group === g));
  return (
    <div className="ui-card mg-card" aria-label="Что в пакете">
      <div className="ui-h"><span>Что в пакете</span><span className="n">{bytes ? fmtBytes(bytes) : ''}{shaVerified ? ' · sha256 сверен' : ''}</span></div>
      {groups.map((g) => (
        <div key={g} className="mg-group">
          <div className="dim mg-gtitle">{GROUP_TITLE[g]}</div>
          {items.filter((i) => i.group === g).map((i) => (
            <div key={i.id} className="mg-row on">
              <span className="mg-row-ico ok"><Icon name="check" size={13} /></span>
              <span className="mg-row-ico"><Icon name={GROUP_ICON[g === 'todo' ? 'data' : g]} size={14} /></span>
              <span className="mg-row-body"><b>{i.title}</b><span className="dim">{i.detail}</span></span>
              {i.bytes !== undefined && i.bytes > 0 && <span className="mg-row-size">{fmtBytes(i.bytes)}</span>}
            </div>
          ))}
        </div>
      ))}
      {secrets && <div className="dim mg-opt-note">с ключами и токенами аккаунтов и MCP</div>}
    </div>
  );
}

function Progress({ phase }: { phase: Phase }) {
  if (!phase) return null;
  const pct = phase.total ? Math.round((100 * (phase.done ?? 0)) / phase.total) : null;
  return (
    <div className="mg-progress" role="status">
      <span className="dim">{phase.step}{pct !== null ? ` · ${fmtBytes(phase.done ?? 0)} из ${fmtBytes(phase.total ?? 0)}` : '…'}</span>
      {pct !== null && <span className="usage-bar" aria-hidden><span style={{ width: `${Math.max(2, pct)}%` }} /></span>}
    </div>
  );
}
