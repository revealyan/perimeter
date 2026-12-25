// Настройки → «Проекты» (живой режим, этап 2): проекты среды хаба — имя, путь, папка есть/нет, git; хранилище
// (корень, сменить — путь проверяет сервер); «Добавить проект» — пустая папка в хранилище / git / существующая
// папка + необязательные дефолты; переименовать, удалить (сессии и папка остаются), создать пропавшую папку.
// Кадра в дизайн-системе нет — на строках и таблицах соседних разделов (кадры 6, 11, 16). Ошибки хаба — словами в
// форме (lib/projects.ts · projectError). Обзор — cmd:project.scan по изменении списка проектов (event:projects);
// сведения по развороту строки — свежие из cmd:project.inspect.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ProjectInfoFrame } from '@perimeter/protocol';
import type { LiveSource } from '../../data/live';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { useDismiss } from '../../components/Menu';
import { Btn, PageHead, SecHead, Seg, SetRow } from '../../components/primitives';
import { cx } from '../../lib/cx';
import {
  MODES, SOURCES, emptyForm, formCreate, formName, formQuery, formSlug, gitText, modeLabel, planBlocked, planText, projectError, looksLikeGitUrl, sizeText, slugOk,
  type CreateData, type GitInfo, type InspectData, type ProjectForm, type ProjectSource, type ScanData,
} from '../../lib/projects';

export function Projects() {
  const c = useConsole();
  if (c.source) return <LiveProjects live={c.source} />;
  return (
    <section className="page projects" data-live="projects-mock">
      <PageHead title="Проекты" sub="Папки на сервере, где идут сессии · хранилище и дефолты" />
      <div className="dim" style={{ padding: '18px 2px', fontSize: 14 }}>Проекты отдаёт хаб: раздел работает в живом режиме — <code>?live=&lt;адрес хаба&gt;</code>, из приложения или с публичного адреса.</div>
    </section>
  );
}

/** Ошибка формы словами (по коду хаба) — с role=alert. */
export function FormError({ e }: { e: unknown }) {
  if (e === null || e === undefined) return null;
  return <div className="pairerr" role="alert">{projectError(e)}</div>;
}

type PlanState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'ok'; data: InspectData } | { kind: 'err'; text: string };

/** Превью папки для формы (cmd:project.inspect) с паузой в наборе; ответ на устаревший ввод не перетирает свежий. */
function usePlan(live: LiveSource, query: ReturnType<typeof formQuery>): PlanState {
  const [plan, setPlan] = useState<PlanState>({ kind: 'idle' });
  const key = JSON.stringify(query);
  useEffect(() => {
    if (query === null) { setPlan({ kind: 'idle' }); return; }
    let alive = true;
    setPlan({ kind: 'loading' });
    const t = setTimeout(() => {
      live.inspectProject(query).then(
        (data) => { if (alive) setPlan({ kind: 'ok', data }); },
        (e: unknown) => { if (alive) setPlan({ kind: 'err', text: projectError(e) }); },
      );
    }, 350);
    return () => { alive = false; clearTimeout(t); };
  }, [live, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return plan;
}

/** Нативный select в рамке Select из primitives: закрытый список в диалоге и на телефоне надёжнее поповера. */
function PickSelect({ ariaLabel, value, onChange, options }: { ariaLabel: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<[string, string]> }) {
  return (
    <span className="sel pselect">
      <select aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </span>
  );
}

/**
 * «Добавить проект»: имя + источник (пустая папка / git / существующая папка) + необязательные дефолты (профиль,
 * модель, режим). До «Создать» видно, что станет с папкой; отказ хаба — словами, форма остаётся.
 */
export function ProjectDialog({ live, initial, onClose, onCreated }: { live: LiveSource; initial?: ProjectForm; onClose: () => void; onCreated: (r: CreateData) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<ProjectForm>(initial ?? emptyForm);
  const [advanced, setAdvanced] = useState(false);
  const [defaults, setDefaults] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useDismiss(ref, onClose);
  const set = (patch: Partial<ProjectForm>) => setForm((f) => ({ ...f, ...patch }));
  const name = formName(form);
  const slug = formSlug(form);
  const urlOk = form.source !== 'git' || looksLikeGitUrl(form.gitUrl);
  const query = formQuery(form);
  const plan = usePlan(live, query);
  const storage = live.storageInfo;
  const profiles = live.profiles.map((p) => p.name);
  const models = live.models.map((m) => m.id);
  const create = formCreate(form);
  const planOk = plan.kind === 'ok' && !planBlocked(plan.data);
  const shownPath = plan.kind === 'ok' ? plan.data.path : form.path.trim() || (form.source !== 'existing' && storage ? `${storage.root}/${slug}` : '');
  const can = create !== null && urlOk && slugOk(slug) && planOk && !busy;
  const submit = (): void => {
    if (!create || !can) return;
    setBusy(true); setError(null);
    live.createProject(create).then((r) => { onCreated(r); onClose(); }, (e: unknown) => { setBusy(false); setError(e); });
  };
  const blocked = plan.kind === 'err' || (plan.kind === 'ok' && planBlocked(plan.data));
  return (
    <div className="modal pform" role="dialog" aria-modal="true" aria-label="Добавить проект" ref={ref} data-live="project-dialog">
      <h2>Добавить проект</h2>
      <p className="sub">Проект — папка с кодом на сервере: сессии проекта идут в ней и берут его дефолты. {form.source === 'existing' ? 'Подключим папку, которая уже есть.' : form.source === 'git' ? 'Склонируем репозиторий в хранилище.' : 'Папку создадим в хранилище — путь вводить не нужно.'}</p>
      <Seg ariaLabel="Откуда проект" options={SOURCES as unknown as ReadonlyArray<[ProjectSource, string]>} value={form.source} onChange={(source) => { set({ source }); setAdvanced(false); }} />
      {form.source === 'git' && (
        <label className="pfield">
          <span>Ссылка на репозиторий</span>
          <input className="mono" value={form.gitUrl} onChange={(e) => set({ gitUrl: e.target.value })} placeholder="git@github.com:owner/repo.git" spellCheck={false} aria-label="Ссылка на репозиторий" />
          {form.gitUrl.trim() !== '' && !urlOk && <span className="err">Не похоже на ссылку git (https://…, ssh://… или git@host:owner/repo)</span>}
        </label>
      )}
      <label className="pfield">
        <span>Название</span>
        <input value={name} onChange={(e) => set({ name: e.target.value, named: true })} placeholder={form.source === 'git' ? 'из ссылки' : 'например: demo'} aria-label="Название проекта" />
        {form.source !== 'existing' && (
          <span className="hint">
            <span className="dim">Папка</span>
            {form.slug === null
              ? <><code>{slug}</code><span className="dim">— из названия латиницей</span><button type="button" className="plink" onClick={() => set({ slug })}>Изменить</button></>
              : <><input className="mono" value={form.slug} onChange={(e) => set({ slug: e.target.value.toLowerCase() })} spellCheck={false} aria-label="Имя папки" /><button type="button" className="plink" onClick={() => set({ slug: null })}>как в названии</button>{!slugOk(slug) && <span className="err">латиница, цифры, . _ -, до 64 знаков</span>}</>}
          </span>
        )}
      </label>
      {form.source === 'existing' && (
        <label className="pfield">
          <span>Путь на сервере</span>
          <input className="mono" value={form.path} onChange={(e) => set({ path: e.target.value })} placeholder="/home/…/папка" spellCheck={false} aria-label="Путь на сервере" />
        </label>
      )}
      {form.source !== 'existing' && (
        <>
          <button type="button" className="plink" style={{ marginTop: 10 }} aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}><Icon n={advanced ? 'd' : 'r'} s /> Своя папка вместо хранилища</button>
          {advanced && (
            <label className="pfield">
              <span>Путь на сервере</span>
              <input className="mono" value={form.path} onChange={(e) => set({ path: e.target.value })} placeholder={storage ? `${storage.root}/…` : '/home/…/папка'} spellCheck={false} aria-label="Своя папка" />
            </label>
          )}
        </>
      )}
      {(form.source !== 'existing' || form.path.trim() !== '') && (
        <div className={cx('pairhold', plan.kind === 'ok' && !blocked && 'ok', blocked && 'err')} data-live="plan" data-plan={plan.kind === 'ok' ? plan.data.plan : plan.kind} aria-live="polite">
          {plan.kind === 'loading' && <>{shownPath || '…'} — проверяю…</>}
          {plan.kind === 'ok' && <><code>{plan.data.path}</code> — {planText(plan.data).text}{plan.data.git?.origin ? <><br />git: {plan.data.git.origin}{plan.data.git.branch ? ` · ${plan.data.git.branch}` : ''}{plan.data.git.changed > 0 ? ` · изменено ${plan.data.git.changed}` : ''}</> : null}</>}
          {plan.kind === 'err' && <>{shownPath ? <><code>{shownPath}</code> — </> : null}{plan.text}</>}
          {plan.kind === 'idle' && <>{shownPath ? <code>{shownPath}</code> : null}{query !== null ? ' — проверяю…' : form.source === 'git' && form.gitUrl.trim() !== '' && !urlOk ? ' — заполните ссылку на репозиторий' : form.source === 'git' && name === '' ? ' — название придёт из ссылки' : form.source === 'existing' ? '' : ' — заполните название'}</>}
        </div>
      )}
      <button type="button" className="plink" style={{ marginTop: 10 }} aria-expanded={defaults} onClick={() => setDefaults((v) => !v)}><Icon n={defaults ? 'd' : 'r'} s /> Дефолты сессий проекта <span className="dim">— профиль, модель, режим</span></button>
      {defaults && (
        <div className="row3" data-live="defaults">
          <label className="selwrap"><span>Профиль</span><PickSelect ariaLabel="Профиль по умолчанию" value={form.profile} onChange={(profile) => set({ profile })} options={[['', 'как у сессии'], ...profiles.map((p): [string, string] => [p, p])]} /></label>
          <label className="selwrap"><span>Модель</span><PickSelect ariaLabel="Модель по умолчанию" value={form.model} onChange={(model) => set({ model })} options={[['', 'как у сессии'], ...models.map((m): [string, string] => [m, m])]} /></label>
          <label className="selwrap"><span>Режим</span><PickSelect ariaLabel="Режим по умолчанию" value={form.permissionMode} onChange={(permissionMode) => set({ permissionMode })} options={[['', 'как у сессии'], ...MODES.map((m): [string, string] => [m[0], m[1]])]} /></label>
        </div>
      )}
      <FormError e={error} />
      <div className="mf">
        <span className="sp"></span>
        <Btn ghost onClick={onClose} disabled={busy}>Отмена</Btn>
        <Btn primary disabled={!can} onClick={submit} data-live="create-project">{busy ? (form.source === 'git' ? 'Клонирую…' : 'Создаю…') : 'Создать проект'}</Btn>
      </div>
    </div>
  );
}

function LiveProjects({ live }: { live: LiveSource }) {
  const c = useConsole();
  const [scan, setScan] = useState<ScanData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, InspectData | { e: unknown }>>({});
  const [dialog, setDialog] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [rootDraft, setRootDraft] = useState<string | null>(null);
  const [rootError, setRootError] = useState<unknown>(null);
  const [busy, setBusy] = useState('');
  const sub = useCallback((fn: () => void) => live.subscribe(fn), [live]);
  // третий аргумент — тот же снимок: серверному рендеру (тесты в строку) нужен getServerSnapshot
  const projects = useSyncExternalStore(sub, () => live.projects, () => live.projects);
  const access = useSyncExternalStore(sub, () => live.access, () => live.access);
  const write = live.can('write');
  const admin = live.can('admin');
  const listKey = projects.map((p) => `${p.id}:${p.name}:${p.path}`).join('\n');

  // обзор — по изменении списка проектов (здесь и в другом окне: event:projects) и по входу; зависеть от содержимого
  const refresh = useCallback(() => {
    live.scanProjects().then(setScan, (e: unknown) => setError(e));
  }, [live]);
  useEffect(() => { refresh(); }, [refresh, listKey, access]);
  // разворот строки — свежие сведения о папке (inspect): git, пустая ли, что с ней стало
  const openPath = projects.find((p) => p.id === open)?.path;
  useEffect(() => {
    if (!openPath) return;
    let alive = true;
    live.inspectProject({ source: 'existing', path: openPath }).then((d) => { if (alive) setDetails((x) => ({ ...x, [openPath]: d })); }, (e: unknown) => { if (alive) setDetails((x) => ({ ...x, [openPath]: { e } })); });
    return () => { alive = false; };
  }, [live, openPath]);

  const run = (key: string, fn: () => Promise<unknown>, done: string): void => {
    setBusy(key); setError(null);
    fn().then(() => { c.showToast(done); refresh(); }, (e: unknown) => setError(e)).finally(() => setBusy(''));
  };
  const saveRoot = (): void => {
    if (rootDraft === null || !rootDraft.trim()) return;
    setBusy('root'); setRootError(null);
    live.setStorage(rootDraft.trim()).then((s) => { setRootDraft(null); c.showToast(`Хранилище: ${s.root}`); refresh(); }, (e: unknown) => setRootError(e)).finally(() => setBusy(''));
  };
  const storage = scan?.storage ?? live.storageInfo;
  const orphans = scan?.orphans ?? [];

  return (
    <section className="page projects" style={{ paddingBottom: 14 }} data-live="projects">
      <PageHead title="Проекты" sub="Папки на сервере, где идут сессии · хранилище и дефолты">
        {write && <Btn icon="plus" onClick={() => setDialog(true)} data-live="add-project">Добавить проект</Btn>}
      </PageHead>
      <SecHead small="куда новые проекты ложатся по имени" style={{ marginTop: 4 }}>Хранилище</SecHead>
      <SetRow title={storage ? <code className="mono">{storage.root}</code> : 'Хранилище'} sub={storage ? `${storage.exists ? 'папка есть' : 'папки нет — создастся при первом проекте'}${storage.freeBytes !== undefined ? ` · свободно ${sizeText(storage.freeBytes)}` : ''}` : 'обзор ещё не получан'}>
        {admin && <Btn sm onClick={() => { setRootDraft(storage?.root ?? ''); setRootError(null); }} data-live="storage-edit">Сменить…</Btn>}
      </SetRow>
      {rootDraft !== null && (
        <div className="storage-row" data-live="storage-form">
          <input className="mono" value={rootDraft} onChange={(e) => setRootDraft(e.target.value)} placeholder="/home/…/projects" spellCheck={false} aria-label="Корень хранилища" onKeyDown={(e) => { if (e.key === 'Enter') saveRoot(); }} />
          <Btn sm primary disabled={busy === 'root' || !rootDraft.trim()} onClick={saveRoot}>Сменить</Btn>
          <Btn sm ghost onClick={() => { setRootDraft(null); setRootError(null); }}>Отмена</Btn>
        </div>
      )}
      <FormError e={rootError} />
      <FormError e={error} />
      {!write && <div className="dimnote"><Icon n="info" s /> Проекты меняет соединение с правом записи — этот пульт только читает</div>}
      <SecHead small="клик по строке — папка, git и действия">Проекты</SecHead>
      <table className="t" data-live="project-table">
        <thead><tr><th style={{ width: '20%' }}>Проект</th><th>Путь</th><th style={{ width: 84 }}>Папка</th><th style={{ width: 160 }}>Git</th><th style={{ width: 150 }} className="n">Хранилище</th></tr></thead>
        <tbody>
          {projects.map((p) => {
            const s = scan?.projects.find((x) => x.id === p.id);
            const isOpen = open === p.id;
            const d = details[p.path];
            const info = d && 'exists' in d ? d : undefined;
            const exists = info?.exists ?? s?.exists;
            const git = info?.git ?? s?.git;
            return (
              <ProjectRow key={p.id} p={p} isOpen={isOpen} exists={exists} git={git} inStorage={s?.inStorage} onToggle={() => { setOpen(isOpen ? null : p.id); setRenaming(null); setConfirmDel(null); }}>
                {isOpen && (
                  <div className="pdetail" data-live="project-detail">
                    <div className="kv">
                      <span><span className="k">дефолты:</span> {p.profile ?? 'аккаунт сессии'} · {p.model ?? 'модель сессии'} · {modeLabel(p.permissionMode)}</span>
                      {info && <span><span className="k">папка:</span> {info.exists ? (info.empty ? 'пустая' : 'есть файлы') : 'нет'}{info.inStorage ? ' · в хранилище' : ' · вне хранилища'}</span>}
                      {d && 'e' in d && <span className="perr">{projectError(d.e)}</span>}
                    </div>
                    {write && (renaming?.id === p.id ? (
                      <div className="inline">
                        <input value={renaming.name} onChange={(e) => setRenaming({ id: p.id, name: e.target.value })} aria-label="Новое имя" autoFocus
                          onKeyDown={(e) => { if (e.key === 'Enter' && renaming.name.trim()) run(p.id, () => live.renameProject(p.id, renaming.name.trim()), `Проект переименован в «${renaming.name.trim()}»`); }} />
                        <Btn sm primary disabled={busy === p.id || !renaming.name.trim()} onClick={() => renaming.name.trim() && run(p.id, () => live.renameProject(p.id, renaming.name.trim()), `Проект переименован в «${renaming.name.trim()}»`)}>Сохранить</Btn>
                        <Btn sm ghost onClick={() => setRenaming(null)}>Отмена</Btn>
                      </div>
                    ) : confirmDel === p.id ? (
                      <div className="inline">
                        <span className="confirm">Убрать «{p.name}» из списка? Сессии и папка на диске останутся.</span>
                        <Btn sm danger disabled={busy === p.id} onClick={() => run(p.id, () => live.deleteProject(p.id).then(() => setOpen(null)), `Проект «${p.name}» убран из списка — сессии и папка остались`)} data-live="delete-project">Убрать</Btn>
                        <Btn sm ghost onClick={() => setConfirmDel(null)}>Отмена</Btn>
                      </div>
                    ) : (
                      <div className="acts">
                        <Btn sm onClick={() => setRenaming({ id: p.id, name: p.name })}>Переименовать</Btn>
                        {exists === false && <Btn sm onClick={() => run(p.id, () => live.mkdirProject(p.id), `Папка «${p.name}» создана`)} data-live="mkdir-project">Создать папку</Btn>}
                        <Btn sm danger onClick={() => setConfirmDel(p.id)} data-live="confirm-delete">Удалить</Btn>
                      </div>
                    ))}
                  </div>
                )}
              </ProjectRow>
            );
          })}
          {scan && projects.length === 0 && <tr><td colSpan={5} className="dimcell" data-live="no-projects">Проектов пока нет{write ? ' — «Добавить проект»: пустая папка в хранилище, репозиторий git или готовая папка на сервере.' : ''}</td></tr>}
          {!scan && !error && <tr><td colSpan={5} className="dimcell">Загружаю…</td></tr>}
        </tbody>
      </table>
      {orphans.length > 0 && (
        <div className="orphans" data-live="orphans">Папки хранилища без проекта: {orphans.map((o) => <code key={o}>{o}</code>)} — добавить их можно источником «Существующая папка».</div>
      )}
      {dialog && <ProjectDialog live={live} onClose={() => setDialog(false)} onCreated={(r) => c.showToast(`Проект «${r.project.name}» ${r.action === 'cloned' ? 'склонирован' : r.action === 'connected' ? 'подключён' : 'создан'}: ${r.path}`)} />}
    </section>
  );
}

/** Строка проекта: клик — разворот (детали — детьми). */
export function ProjectRow({ p, isOpen, exists, git, inStorage, onToggle, children }: { p: ProjectInfoFrame; isOpen: boolean; exists: boolean | undefined; git: GitInfo | undefined; inStorage: boolean | undefined; onToggle: () => void; children?: ReactNode }) {
  return (
    <>
      <tr className={cx('row', isOpen && 'open')} onClick={onToggle} aria-expanded={isOpen} data-project={p.id} data-exists={exists}>
        <td><b>{p.name}</b></td>
        <td className="path" title={p.path}><code>{p.path}</code></td>
        <td>{exists === undefined ? <span className="dim">…</span> : exists ? <span className="st ok"><Icon n="check" s />есть</span> : <span className="st w"><Icon n="warn" s />нет</span>}</td>
        <td>{gitText(git)}</td>
        <td className="n" title={inStorage === false ? 'Папка проекта лежит вне хранилища — добавлена источником «Существующая папка»' : undefined}>{inStorage === false ? <span className="dim">вне хранилища</span> : null}</td>
      </tr>
      {isOpen && <tr className="detail"><td colSpan={5}>{children}</td></tr>}
    </>
  );
}
