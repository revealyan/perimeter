// Диалог «Перенести на другой сервер…» (этап 2, Э2-7). Цели — среды v2, переданные приложением (targets в адресе
// страницы); по выбору цели пульт соединяется с её хабом тем же транспортом (туннель приложения, Origin app://perimeter
// — локальное соединение со всеми правами) и читает проекты, профили и модели цели (cmd:project.list, ack на hello);
// подтверждение словами — что станет с источником (архив с пометкой «переехала → …») — затем перенос (lib/transfer.ts:
// куски, прогресс, отмена) и итог с предупреждениями. Ошибки — словами по кодам. Кадра в дизайн-системе нет: на строках
// диалога «Добавить проект». Телефону целей не передают — диалог туда не попадает.
// Экраны (цели, выбор на цели, ход, итог) — чистые компоненты: тесты рендером в строку, сам диалог — на стенде.
import { useEffect, useRef, useState } from 'react';
import type { ProjectInfoFrame } from '@perimeter/protocol';
import { CLIENT_INFO } from '../app/clientInfo';
import { useConsole } from '../app/Console';
import type { LiveSource } from '../data/live';
import type { SessionRow } from '../data/types';
import { HubClient, type ModelInfo, type ProfileInfo } from '../lib/client';
import { platformLabel } from '../lib/device';
import { parseProjects } from '../lib/projects';
import { bytesText, transferErrorText, transferProgressText, transferSession, TRANSFER_FEATURE, type TransferProgress, type TransferResult } from '../lib/transfer';
import type { TransferTarget } from '../lib/url';
import { cx } from '../lib/cx';
import { Icon } from './Icon';
import { useDismiss } from './Menu';
import { Btn } from './primitives';

type TargetInfo =
  | { status: 'idle' }
  | { status: 'connecting'; target: TransferTarget }
  | { status: 'failed'; target: TransferTarget; error: string }
  | { status: 'ready'; target: TransferTarget; client: HubClient; projects: ProjectInfoFrame[]; profiles: ProfileInfo[]; models: ModelInfo[]; defaultModel?: string; can: boolean; why: string };

/** Соединение с хабом цели и её списки (проекты, профили, модели) — пока выбрана эта цель; ушла цель или диалог — закрыто. */
function useTarget(target: TransferTarget | null, attempt = 0): TargetInfo {
  const [info, setInfo] = useState<TargetInfo>({ status: 'idle' });
  const key = target ? `${target.id}|${target.wsUrl}|${attempt}` : '';
  useEffect(() => {
    if (!target) { setInfo({ status: 'idle' }); return; }
    let alive = true;
    let loaded = false;
    const client = new HubClient({ url: target.wsUrl, client: { ...CLIENT_INFO, ...(typeof navigator !== 'undefined' ? { platform: platformLabel(navigator.userAgent) } : {}) } });
    setInfo({ status: 'connecting', target });
    const fail = (error: string): void => { if (alive) setInfo({ status: 'failed', target, error }); };
    // хаб не отвечает (туннель приложения не подключён, хаб не запущен): клиент повторяет сам, диалог не ждёт вечно
    const timer = setTimeout(() => { if (!loaded && !client.ready) fail(`нет связи с «${target.name}» — туннель в приложении не подключён или хаб той среды не запущен`); }, 12_000);
    const off = client.onState(() => {
      if (!alive || loaded || !client.ready) return;
      if (client.blocked !== null) { fail('это устройство не спарено с той средой или ключ не принят'); return; }
      loaded = true;
      clearTimeout(timer);
      const profiles: Promise<ProfileInfo[]> = client.profiles.length > 0 ? Promise.resolve([...client.profiles])
        : client.cmd({ type: 'cmd:profile.list' }).then((r) => { const p = (r['data'] as { profiles?: unknown } | undefined)?.profiles; return Array.isArray(p) ? (p as ProfileInfo[]) : []; }, () => []);
      void Promise.all([
        client.cmd({ type: 'cmd:project.list' }).then((r) => parseProjects((r['data'] as { projects?: unknown } | undefined)?.projects), () => []),
        profiles,
      ]).then(([projects, list]) => {
        if (!alive) return;
        const feature = client.features.includes(TRANSFER_FEATURE);
        const admin = client.rights.has('admin');
        setInfo({ status: 'ready', target, client, projects, profiles: list, models: [...client.models], ...(client.defaultModel ? { defaultModel: client.defaultModel } : {}), can: feature && admin, why: !feature ? `«${target.name}» не умеет перенос сессий (Perimeter v2 старой версии).` : !admin ? `У этого пульта нет права администратора на «${target.name}».` : '' });
      });
    });
    client.open();
    return () => { alive = false; clearTimeout(timer); off(); client.close(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return info;
}

/** Нативный select в рамке Select: закрытый список в диалоге надёжнее поповера (как в «Добавить проект»). */
function Pick({ ariaLabel, value, onChange, options }: { ariaLabel: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<[string, string]> }) {
  return (
    <label className="selwrap">
      <span>{ariaLabel}</span>
      <span className="sel pselect">
        <select aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </select>
      </span>
    </label>
  );
}

const labelOf = (models: ReadonlyArray<{ id: string; label?: string }>, id: string): string => models.find((m) => m.id === id)?.label ?? id;

/** Что известно о переносе до старта: подсказка, нельзя ли, и текст подтверждения. Чистая — тесты без браузера. */
export function transferPlan(o: { session: Pick<SessionRow, 'name' | 'state' | 'project'>; env: string; target: TransferTarget; projects: ProjectInfoFrame[]; srcProjectName?: string; project: string }): { busy: boolean; blocked: string; confirm: string; hint: string } {
  const { session, target, projects } = o;
  const busy = session.state === 'run' || session.state === 'wait';
  const name = projects.find((p) => p.id === o.project)?.name;
  const blocked = busy ? 'Сессия работает — дождитесь конца хода и перенесите после.' : '';
  // проекта сессии на цели нет (по имени) — подсказка: создать можно заранее в «Проектах» той среды, не из этого диалога
  const hint = o.srcProjectName !== undefined && !projects.some((p) => p.name === o.srcProjectName)
    ? `Проекта «${o.srcProjectName}» нет на «${target.name}» — создать его можно заранее в «Проектах» той среды. Без проекта сессия перенесётся в папку по умолчанию той среды.`
    : '';
  const confirm = `Сессия «${session.name}» переедет на «${target.name}»${name ? ` в проект «${name}»` : ' без проекта'}. На источнике («${o.env}») она станет архивной с пометкой «переехала → ${target.name}». Незакоммиченные правки поедут, если ветка на цели та же; новые файлы вне git — нет.`;
  return { busy, blocked, confirm, hint };
}

/** Итог переноса словами: куда, в какой проект, сколько; предупреждения — отдельно. */
export function transferDoneText(r: TransferResult, target: TransferTarget, projects: ProjectInfoFrame[]): string {
  const name = projects.find((p) => p.id === r.session.projectId)?.name;
  return `Сессия «${r.session.name}» перенесена на «${target.name}»${name ? ` в проект «${name}»` : r.session.projectId ? '' : ' без проекта'} — ${bytesText(r.bytes)}, остывшая: первое сообщение разбудит её там.`;
}

/** Цели — из сред, подключённых в приложении; одна — уже выбрана. */
export function TargetList({ targets, picked, onPick }: { targets: TransferTarget[]; picked: TransferTarget | null; onPick: (t: TransferTarget) => void }) {
  if (targets.length === 1) return <div className="fl">Куда: <b>{targets[0]!.name}</b></div>;
  return (
    <>
      <div className="fl">Куда</div>
      <div className="tlist" role="radiogroup" aria-label="Куда перенести">
        {targets.map((t) => (
          <button key={t.id} type="button" role="radio" aria-checked={picked?.id === t.id} className={cx('trow', picked?.id === t.id && 'on')} data-live="transfer-target" data-target={t.id} onClick={() => onPick(t)}>
            <Icon n="server" />{t.name}{picked?.id === t.id && <span className="r"><Icon n="check" s /></span>}
          </button>
        ))}
      </div>
    </>
  );
}

/** Выбор на цели: проект, профиль, модель (дефолты — проектные/целевые), подсказка о проекте и подтверждение словами. */
export function TargetPicks({ target, project, profile, model, plan, onProject, onProfile, onModel }: {
  target: { projects: ProjectInfoFrame[]; profiles: ProfileInfo[]; models: ModelInfo[]; defaultModel?: string };
  project: string; profile: string; model: string; plan: { hint: string; blocked: string; confirm: string };
  onProject: (v: string) => void; onProfile: (v: string) => void; onModel: (v: string) => void;
}) {
  const models = profile ? (target.profiles.find((p) => p.name === profile)?.models ?? []) : target.models;
  return (
    <>
      <div className="pform">
        <Pick ariaLabel="Проект на цели" value={project} onChange={onProject} options={[['', 'Без проекта'], ...target.projects.map((p): [string, string] => [p.id, p.name])]} />
        {plan.hint && <span className="hint">{plan.hint}</span>}
        <Pick ariaLabel="Профиль на цели" value={profile} onChange={onProfile} options={[['', 'По умолчанию цели'], ...target.profiles.map((p): [string, string] => [p.name, p.displayName ?? p.name])]} />
        <Pick ariaLabel="Модель на цели" value={model} onChange={onModel} options={[['', `По умолчанию${target.defaultModel ? ` (${labelOf(target.models, target.defaultModel)})` : ''}`], ...models.map((m): [string, string] => [m.id, m.label ?? m.id])]} />
      </div>
      {plan.blocked && <div className="tnote err">{plan.blocked}</div>}
      <div className="tnote" data-live="transfer-confirm">{plan.confirm}</div>
    </>
  );
}

/** Ход переноса: этап словами, байты, полоса. */
export function TransferRunView({ progress, from, to }: { progress: TransferProgress; from: string; to: string }) {
  const pct = progress.total > 0 ? Math.min(100, (progress.bytes / progress.total) * 100) : 100;
  return (
    <>
      <div className="tnote ok" role="status" aria-live="polite" data-live="transfer-progress" data-bytes={progress.bytes} data-total={progress.total}>{transferProgressText(progress, from, to)}</div>
      {progress.total > 0
        ? <div className="tbar" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={Math.min(progress.bytes, progress.total)}><i style={{ width: `${pct}%` }} /></div>
        : <div className="tbar" aria-hidden="true"><i style={{ width: '100%', opacity: 0.35 }} /></div>}
    </>
  );
}

/** Итог: куда переехала, что осталось на источнике, предупреждения (правки, новые файлы). */
export function TransferDoneView({ result, target, projects, env }: { result: TransferResult; target: TransferTarget; projects: ProjectInfoFrame[]; env: string }) {
  return (
    <>
      <div className="tdone" data-live="transfer-result">
        <b>{transferDoneText(result, target, projects)}</b>
        <div className="dim" style={{ marginTop: 6 }}>Здесь, на «{env}», сессия осталась в архиве с пометкой «переехала → {target.name}».</div>
      </div>
      {result.warnings.map((w, i) => <div key={i} className="twarn"><Icon n="warn" s /><span>{w}</span></div>)}
    </>
  );
}

export interface TransferDialogProps { session: SessionRow; onClose: () => void; onDone: (r: { result: TransferResult; target: TransferTarget }) => void }

export function TransferDialog({ session, onClose, onDone }: TransferDialogProps) {
  const c = useConsole();
  const source = c.source;
  const ref = useRef<HTMLDivElement>(null);
  const targets = c.targets;
  const [picked, setPicked] = useState<TransferTarget | null>(targets.length === 1 ? targets[0]! : null);
  const [attempt, setAttempt] = useState(0);
  const target = useTarget(picked, attempt);
  const [project, setProject] = useState('');
  const [profile, setProfile] = useState('');
  const [model, setModel] = useState('');
  const [phase, setPhase] = useState<'pick' | 'run' | 'done'>('pick');
  const [progress, setProgress] = useState<TransferProgress>({ phase: 'export', bytes: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ r: TransferResult; target: TransferTarget } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const exportedRef = useRef(false);
  // Esc и клик мимо: до старта — закрыть, в итоге — как «Готово», в ходе — ничего (отмена — кнопкой)
  useDismiss(ref, () => { if (phase === 'run') return; if (phase === 'done' && result) onDone({ result: result.r, target: result.target }); else onClose(); });
  // цель готова: дефолты — проект источника по имени, профиль и модель сессии, если они есть на цели; иначе — дефолты цели
  const readyKey = target.status === 'ready' ? `${target.target.id}|${target.target.wsUrl}` : '';
  useEffect(() => {
    if (target.status !== 'ready' || !source) return;
    const same = source.projects.find((p) => p.id === session.project)?.name;
    setProject(target.projects.find((x) => same !== undefined && x.name === same)?.id ?? '');
    setProfile(session.profileId !== undefined && target.profiles.some((x) => x.name === session.profileId) ? session.profileId : '');
    setModel(session.modelId !== undefined && target.models.some((m) => m.id === session.modelId) ? session.modelId : '');
  }, [readyKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // профиль сменился — модель перечитывается по его списку
  const readyModels = target.status === 'ready' ? target.models : [];
  const profileModels = target.status === 'ready' && profile ? (target.profiles.find((p) => p.name === profile)?.models ?? []) : readyModels;
  useEffect(() => { if (model && !profileModels.some((m) => m.id === model)) setModel(''); }, [profile]); // eslint-disable-line react-hooks/exhaustive-deps
  // dialog ушёл (сессия сменилась, экран закрылся) в ходе переноса — отменить: ручка источника будет отпущена
  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const srcProjectName = source?.projects.find((p) => p.id === session.project)?.name;
  const plan = target.status === 'ready' && source ? transferPlan({ session, env: c.env, target: target.target, projects: target.projects, srcProjectName, project }) : null;
  const canRun = target.status === 'ready' && target.can && plan !== null && !plan.busy;

  const run = (): void => {
    if (!canRun || !source || target.status !== 'ready') return;
    const t = target.target;
    const client = target.client;
    const ac = new AbortController();
    abortRef.current = ac;
    exportedRef.current = false;
    setPhase('run');
    setError(null);
    const to = { name: t.name, features: client.features, admin: client.rights.has('admin'), cmd: (f: Parameters<typeof client.cmd>[0], o?: Parameters<typeof client.cmd>[1]) => client.cmd(f, o) };
    void transferSession({
      from: source.transferSide(c.env), to, sessionId: session.id,
      target: { ...(project ? { projectId: project } : {}), ...(profile ? { profile } : {}), ...(model ? { model } : {}) },
      onProgress: (p) => { if (p.phase !== 'export') exportedRef.current = true; setProgress(p); },
      signal: ac.signal,
    }).then(
      (r) => { setResult({ r, target: t }); setPhase('done'); },
      (e: unknown) => { setError(transferErrorText(e)); setPhase('pick'); },
    );
  };

  const targetName = picked?.name ?? '';
  const archivedNote = exportedRef.current ? ` Сессия на источнике уже помечена «переехала → ${targetName}» и осталась в архиве внизу списка — после исправления её можно перенести снова.` : '';
  return (
    <div className="modal pform transfer" role="dialog" aria-modal="true" aria-label="Перенести сессию на другой сервер" ref={ref} data-live="transfer-dialog" data-phase={phase}>
      <h2>{phase === 'done' && result ? 'Сессия перенесена' : 'Перенести на другой сервер'}</h2>
      {phase !== 'done' && <p className="sub">Сессия «{session.name}» переедет на другой сервер Perimeter v2: история и настройки с собой, на цели она будет остывшей. Куда — из сред, подключённых в приложении.</p>}
      {phase === 'pick' && (
        <>
          <TargetList targets={targets} picked={picked} onPick={setPicked} />
          {target.status === 'connecting' && <div className="tnote" role="status" data-live="target-status">Связываюсь с «{target.target.name}»…</div>}
          {target.status === 'failed' && <div className="tnote err" role="alert" data-live="target-status">{target.error}</div>}
          {target.status === 'ready' && plan && (!target.can
            ? <div className="tnote err" role="alert">{target.why}</div>
            : <TargetPicks target={target} project={project} profile={profile} model={model} plan={plan} onProject={setProject} onProfile={setProfile} onModel={setModel} />)}
          {error && <div className="tnote err" role="alert" data-live="transfer-error">{error}{archivedNote}</div>}
        </>
      )}
      {phase === 'run' && <TransferRunView progress={progress} from={c.env} to={targetName} />}
      {phase === 'done' && result && target.status === 'ready' && <TransferDoneView result={result.r} target={result.target} projects={target.projects} env={c.env} />}
      <div className="mf">
        <span className="sp"></span>
        {phase === 'pick' && <Btn ghost onClick={onClose}>{error ? 'Закрыть' : 'Отмена'}</Btn>}
        {phase === 'pick' && target.status === 'failed' && <Btn onClick={() => { setError(null); setAttempt((n) => n + 1); }} data-live="transfer-retry">Повторить</Btn>}
        {phase === 'pick' && <Btn primary disabled={!canRun} onClick={run} data-live="transfer-run">Перенести</Btn>}
        {phase === 'run' && <Btn ghost onClick={() => abortRef.current?.abort()} data-live="transfer-cancel">Отменить</Btn>}
        {phase === 'done' && result && <Btn primary onClick={() => onDone({ result: result.r, target: result.target })} data-live="transfer-close">Готово</Btn>}
      </div>
    </div>
  );
}
