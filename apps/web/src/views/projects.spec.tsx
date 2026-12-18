// Проекты в живом режиме (рендер в строку — без браузера): экран «Проекты» (шапка, хранилище, права, пустое
// состояние, строки таблицы с папкой и git), диалог «Добавить проект» по источникам и ошибка хаба словами; новая
// сессия — выбор проекта из списка хаба или подсказка; телефон — выбор проекта. Клики — на стенде projects-shot.mts.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider } from '../app/Console';
import { LiveSource } from '../data/live';
import { ClientError } from '../lib/client';
import { emptyForm } from '../lib/projects';
import { ProjectMenu, NewSession } from './NewSession';
import { Phone } from './phone/Phone';
import { FormError, ProjectDialog, ProjectRow, Projects } from './settings/Projects';

const loc = { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', pathname: '/', search: '' };
beforeAll(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
  vi.stubGlobal('location', loc);
});

const demo = { id: 'p-demo', name: 'demo', path: '/srv/projects/demo', model: 'glm-5.4', permissionMode: 'plan' };
const shop = { id: 'p-shop', name: 'Магазин', path: '/srv/projects/shop' };
const session = (id: string, projectId?: string) => ({ id, name: `сессия ${id}`, state: 'idle', needs: null, ...(projectId ? { projectId } : {}) });

/** Источник с проектами и сессиями из «хаба»; права — как у устройства (по ключу) или все (локально). */
async function hub(o: { projects?: unknown[]; sessions?: unknown[]; rights?: string[] } = {}) {
  const sent: string[] = [];
  const client = {
    cmd: async (f: Record<string, unknown>) => {
      sent.push(String(f['type']));
      if (f['type'] === 'cmd:session.list') return { ok: true, data: { sessions: o.sessions ?? [] } };
      if (f['type'] === 'cmd:project.list') return { ok: true, data: { projects: o.projects ?? [] } };
      if (f['type'] === 'cmd:project.scan') return { ok: true, data: { storage: { root: '/srv/projects', exists: true, freeBytes: 5e9 }, projects: (o.projects as Array<{ id: string; path: string }> | undefined ?? []).map((p, i) => ({ ...p, exists: i === 0, inStorage: true, ...(i === 0 ? { git: { origin: 'git@x/demo.git', branch: 'main', changed: 2 } } : {}) })), orphans: [] } };
      if (f['type'] === 'cmd:project.inspect') return { ok: true, data: { path: String(f['path'] ?? '/srv/projects/demo'), inStorage: true, exists: true, isDir: true, empty: false, git: { origin: 'git@x/demo.git', branch: 'main', changed: 2 }, plan: 'connect' } };
      return { ok: true, data: {} };
    },
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    state: { ready: true, generation: 1, blocked: null, rights: new Set(o.rights ?? ['read', 'write', 'perm', 'admin']) },
    rights: new Set(o.rights ?? ['read', 'write', 'perm', 'admin']),
  };
  const source = new LiveSource(client as never, { keyed: o.rights !== undefined });
  await source.start();
  return { source, sent };
}
const render = (live: LiveSource, ui: React.ReactNode): string => renderToString(<ConsoleProvider live={live}>{ui}</ConsoleProvider>);

describe('экран «Проекты»', () => {
  it('живой: шапка, «Добавить проект» и «Сменить…» — по правам; обзор приходит эффектом; подсказка без права записи', async () => {
    const full = await hub({ projects: [demo, shop], rights: ['read', 'write', 'perm', 'admin'] });
    const page = render(full.source, <Projects />);
    expect(page).toContain('data-live="projects"');
    expect(page).toContain('Добавить проект');
    expect(page).toContain('Сменить…');
    expect(page).toContain('Хранилище');
    expect(page).toContain('Загружаю'); // обзор (scan) — эффектом, в строку его нет
    expect(page).not.toContain('Запускать при входе');
    expect(full.sent).not.toContain('cmd:project.scan');
    // телефон (без admin): добавлять можно, менять хранилище — нет
    const phone = await hub({ projects: [demo], rights: ['read', 'write', 'perm'] });
    const pH = render(phone.source, <Projects />);
    expect(pH).toContain('Добавить проект');
    expect(pH).not.toContain('Сменить…');
    // только чтение — подсказка вместо кнопок
    const ro = await hub({ projects: [demo], rights: ['read'] });
    const roHtml = render(ro.source, <Projects />);
    expect(roHtml).not.toContain('Добавить проект');
    expect(roHtml).not.toContain('Сменить…');
    expect(roHtml).toContain('только читает');
    // подставный режим — честная заглушка
    expect(renderToString(<ConsoleProvider live={undefined}><Projects /></ConsoleProvider>)).toContain('Проекты отдаёт хаб');
  });
  it('строка проекта: имя, путь, папка есть/нет, git-ветка; разворот — дефолты и папка', () => {
    const row = (exists: boolean | undefined, isOpen: boolean): string => renderToString(
      <table><tbody><ProjectRow p={demo} isOpen={isOpen} exists={exists} git={exists ? { origin: 'o', branch: 'main', changed: 2 } : undefined} inStorage={exists} onToggle={() => undefined}>
        {isOpen && <div className="pdetail">дефолты: zai2 · glm-5.4 · План</div>}
      </ProjectRow></tbody></table>,
    );
    const ok = row(true, false);
    expect(ok).toContain('<b>demo</b>');
    expect(ok).toContain('/srv/projects/demo');
    expect(ok).toContain('есть');
    expect(ok).toContain('main · 2 измен.');
    expect(ok).not.toContain('вне хранилища');
    const gone = row(false, false);
    expect(gone).toContain('нет');
    expect(gone).toContain('без git');
    const open = row(true, true);
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('дефолты: zai2 · glm-5.4 · План');
  });
});

describe('диалог «Добавить проект»', () => {
  it('пустая папка: название, папка из него, превью ждёт название, «Создать проект» погашена; git — ссылка и имя из неё; существующая — путь', async () => {
    const h = await hub({ projects: [] });
    const empty = renderToString(<ProjectDialog live={h.source} onClose={() => undefined} onCreated={() => undefined} />);
    expect(empty).toContain('data-live="project-dialog"');
    expect(empty).toContain('Пустая папка'); expect(empty).toContain('Из git'); expect(empty).toContain('Существующая папка');
    expect(empty).toContain('aria-label="Название проекта"');
    expect(empty).toContain('<code>project</code>');
    expect(empty).toContain('из названия латиницей');
    expect(empty).toContain('Создать проект');
    expect(empty).toMatch(/<button[^>]*class="btn primary"[^>]*disabled/);
    expect(empty).toContain('data-plan="idle"');
    expect(empty).not.toContain('Ссылка на репозиторий');
    const git = renderToString(<ProjectDialog live={h.source} initial={{ ...emptyForm(), source: 'git', gitUrl: 'git@github.com:owner/repo.git' }} onClose={() => undefined} onCreated={() => undefined} />);
    expect(git).toContain('aria-label="Ссылка на репозиторий"');
    expect(git).toContain('value="repo"'); // название — из ссылки
    expect(git).toContain('проверяю'); // превью можно спросить (эффектом) — в строку виден его запрос
    const existing = renderToString(<ProjectDialog live={h.source} initial={{ ...emptyForm(), source: 'existing', path: '/srv/ready' }} onClose={() => undefined} onCreated={() => undefined} />);
    expect(existing).toContain('aria-label="Путь на сервере"');
    expect(existing).not.toContain('из названия латиницей');
    // пустая ссылка git — не ошибка, просто превью ждёт
    const badUrl = renderToString(<ProjectDialog live={h.source} initial={{ ...emptyForm(), source: 'git', gitUrl: 'не ссылка' }} onClose={() => undefined} onCreated={() => undefined} />);
    expect(badUrl).toContain('Не похоже на ссылку git');
  });
  it('ошибка хаба — словами в форме, с role=alert', () => {
    const html = renderToString(<FormError e={new ClientError('PROJECT_EXISTS', 'PROJECT_EXISTS: проект «demo» уже есть')} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Проект с таким именем уже есть');
    expect(renderToString(<FormError e={null} />)).toBe('');
  });
});

describe('новая сессия — проект', () => {
  it('проекты хаба есть: пикер «Без проекта» и меню с проектами и числом сессий; проектов нет — подсказка со ссылкой на «Проекты»', async () => {
    const withP = await hub({ projects: [demo, shop], sessions: [session('a', 'p-demo'), session('b', 'p-demo'), session('c', 'p-shop')] });
    const html = render(withP.source, <NewSession />);
    expect(html).toContain('data-live="project"');
    expect(html).toContain('data-count="2"');
    expect(html).toContain('aria-label="Проект новой сессии"');
    expect(html).toContain('Без проекта');
    expect(html).toContain('placeholder="пусто — решит сервер"'); // без проекта — поле папки
    const menu = renderToString(<ProjectMenu projects={[demo, shop]} current="p-shop" sessions={withP.source.sessions} onPick={() => undefined} onSettings={() => undefined} />);
    expect(menu).toContain('demo'); expect(menu).toContain('Магазин');
    expect(menu).toMatch(/demo<\/b><span class="r">2 сессии/);
    expect(menu).toMatch(/Магазин<\/b><span class="r">1 сессия/);
    expect(menu).toContain('Проекты в настройках…');
    expect(menu).toContain('Без проекта');
    const none = await hub({ projects: [] });
    const html2 = render(none.source, <NewSession />);
    expect(html2).toContain('data-count="0"');
    expect(html2).toContain('data-live="projects-link"');
    expect(html2).toContain('добавить в «Проекты»');
    expect(html2).not.toContain('aria-label="Проект новой сессии"');
  });
});

describe('телефон — новая сессия с проектом', () => {
  it('выбор из списка хаба нативным списком; проектов нет — подсказка со ссылкой', async () => {
    loc.search = '?ptab=f';
    try {
      const withP = await hub({ projects: [demo, shop] });
      const html = render(withP.source, <Phone chrome={false} />);
      expect(html).toContain('aria-label="Проект новой сессии"');
      expect(html).toContain('value="p-demo"');
      expect(html).toContain('value="p-shop"');
      expect(html).toContain('Без проекта');
      expect(html).toContain('Проекты в настройках…');
      const none = await hub({ projects: [] });
      const html2 = render(none.source, <Phone chrome={false} />);
      expect(html2).toContain('data-live="projects-link"');
      expect(html2).not.toContain('aria-label="Проект новой сессии"');
    } finally { loc.search = ''; }
  });
});
