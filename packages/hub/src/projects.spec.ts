// Хранилище проектов v2 (этап 2, Э2-4): файл (создание, чтение, права 0600, битый — пусто), список (CRUD), папки
// (mkdir, превью, создание пустой и готовой папки), обзор, корень хранилища; git — на поддельном раннере (настоящий
// git здесь не нужен: пользователю он может быть не ставлен, а поведение хаба зависит только от ответов раннера).
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { expectMode } from '../../../test/fs.js';
import { ProjectStore, defaultProjectsRoot, type GitResult, type GitRunner } from './index.js';

const dirs: string[] = [];
const tmp = (prefix = 'hub-projects-'): string => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ok = (stdout: string, code = 0): GitResult => ({ code, stdout, stderr: '', timedOut: false });

/** Подставной git: помнит вызовы; clone создаёт папку (или падает/не укладывается по сценарию); сведения о папке — из origin. */
function fakeGit(o: { clone?: 'fail' | 'timeout'; origin?: string; changed?: number } = {}) {
  const calls: string[][] = [];
  const runner: GitRunner = async (args) => {
    calls.push(args);
    if (args[0] === 'clone') {
      if (o.clone === 'fail') return { code: 128, stdout: '', stderr: 'fatal: could not read from https://user:secret@github.com/o/r.git', timedOut: false };
      if (o.clone === 'timeout') return { code: null, stdout: '', stderr: '', timedOut: true };
      mkdirSync(args[args.length - 1]!, { recursive: true });
      return ok('Cloning into \'x\'…\n');
    }
    const sub = args.slice(2).join(' ');
    if (sub === 'remote get-url origin') return o.origin === undefined ? ok('', 2) : ok(`${o.origin}\n`);
    if (sub === 'symbolic-ref --short HEAD') return ok('main\n');
    if (sub === 'rev-parse HEAD') return ok('abc123\n');
    if (sub === 'status --porcelain') return ok(o.changed ? ' M a.ts\n?? b\n' : '');
    return ok('', 1);
  };
  return { runner, calls };
}

/** Папка, которую inspect посчитает git-репозиторием (сведения — от раннера). */
const gitDir = (path: string): string => { mkdirSync(join(path, '.git'), { recursive: true }); return path; };

describe('ProjectStore: файл', () => {
  it('нет файла — пусто; первая запись создаёт файл 0600 в папке 0700 формой беты { version: 1, projects: [...] }; перечитывается', () => {
    const dir = tmp();
    const file = join(dir, 'data', 'projects.json');
    const s = new ProjectStore(file, { defaultRoot: join(dir, 'projects'), git: fakeGit().runner });
    expect(s.list()).toEqual([]);
    expect(s.root()).toBe(join(dir, 'projects'));
    const p = s.newProject({ name: 'периметр', path: join(dir, 'perimeter'), model: 'glm-5.4', permissionMode: 'acceptEdits', profile: 'zai' });
    expect(p.ok).toBe(true);
    expectMode(join(dir, 'data'), 0o700);
    expectMode(file, 0o600);
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { version: number; projects: unknown[]; root?: string };
    expect(raw).toEqual({ version: 1, projects: [{ id: expect.any(String), name: 'периметр', path: join(dir, 'perimeter'), profile: 'zai', model: 'glm-5.4', permissionMode: 'acceptEdits' }] });
    expect(raw.root).toBeUndefined();
    const again = new ProjectStore(file, { defaultRoot: '/другой', git: fakeGit().runner });
    expect(again.list()).toEqual([p.ok && p.data.project]);
    // корень в файле не писался (storage.set не звали) — у нового хранилища умолчание своё
    expect(again.root()).toBe('/другой');
  });

  it('битый файл и не той формы — пусто с линией в журнале, до первого сохранения не перезаписывается; записи не той формы пропускаются', () => {
    const dir = tmp();
    const file = join(dir, 'projects.json');
    const lines: string[] = [];
    writeFileSync(file, '{"version": 1, "projects": [');
    const broken = new ProjectStore(file, { defaultRoot: dir, git: fakeGit().runner, log: (l) => lines.push(l) });
    expect(broken.list()).toEqual([]);
    expect(lines.some((l) => l.includes('битый'))).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('{"version": 1, "projects": [');
    writeFileSync(file, JSON.stringify({ version: 2, projects: [] }));
    expect(new ProjectStore(file, { defaultRoot: dir, git: fakeGit().runner, log: (l) => lines.push(l) }).list()).toEqual([]);
    expect(lines.some((l) => l.includes('не той формы'))).toBe(true);
    writeFileSync(file, JSON.stringify({ version: 1, projects: [
      { id: 'a', name: 'A', path: '/a', extra: 'выбросится' },
      { id: 'b', name: 'B' },
      { id: 'c', name: 'C', path: '/c', model: 7 },
    ] }));
    const s = new ProjectStore(file, { defaultRoot: dir, git: fakeGit().runner, log: (l) => lines.push(l) });
    expect(s.list()).toEqual([{ id: 'a', name: 'A', path: '/a' }]);
    expect(lines.some((l) => l.includes('пропущено: 2'))).toBe(true);
  });

  it('права файла сохраняются (0644 так и остаётся); корень из файла (storage.set) переживает рестарт; PERIMETER_PROJECTS_ROOT — умолчание', () => {
    const dir = tmp();
    const file = join(dir, 'projects.json');
    const s = new ProjectStore(file, { defaultRoot: join(dir, 'projects'), git: fakeGit().runner });
    s.newProject({ name: 'A', path: join(dir, 'a') });
    chmodSync(file, 0o644);
    s.rename(s.list()[0]!.id, 'A2');
    expectMode(file, 0o644); // права реестра установщика (0644) при атомарной записи сохраняются
    expect(s.setRoot('относительный/путь')).toMatchObject({ ok: false, code: 'STORAGE_PATH' });
    const r = s.setRoot(join(dir, 'store'));
    expect(r.ok).toBe(true);
    expect(r.ok && r.data.storage).toEqual({ root: join(dir, 'store'), exists: true, freeBytes: expect.any(Number) });
    const again = new ProjectStore(file, { defaultRoot: '/другой', git: fakeGit().runner });
    expect(again.root()).toBe(join(dir, 'store'));
    expect((JSON.parse(readFileSync(file, 'utf8')) as { root?: string }).root).toBe(join(dir, 'store'));
    const env = process.env['PERIMETER_PROJECTS_ROOT'];
    process.env['PERIMETER_PROJECTS_ROOT'] = '/из/окружения';
    try {
      expect(defaultProjectsRoot()).toBe('/из/окружения');
      process.env['PERIMETER_PROJECTS_ROOT'] = '  ';
      expect(defaultProjectsRoot()).toBe(join(homedir(), 'projects'));
    } finally {
      if (env === undefined) delete process.env['PERIMETER_PROJECTS_ROOT']; else process.env['PERIMETER_PROJECTS_ROOT'] = env;
    }
  });

  it('запись не роняет хаб: папка не создаётся (файл на месте папки) — отказ в журнал, список в памяти цел', () => {
    const dir = tmp();
    const notDir = join(dir, 'файл');
    writeFileSync(notDir, 'x');
    const lines: string[] = [];
    const s = new ProjectStore(join(notDir, 'projects.json'), { defaultRoot: dir, git: fakeGit().runner, log: (l) => lines.push(l) });
    expect(s.newProject({ name: 'A', path: join(dir, 'a') }).ok).toBe(true);
    expect(s.list()).toHaveLength(1);
    expect(lines.some((l) => l.includes('не записан'))).toBe(true);
  });
});

describe('ProjectStore: список', () => {
  const open = (dir: string, git: GitRunner = fakeGit().runner) => new ProjectStore(join(dir, 'projects.json'), { defaultRoot: join(dir, 'projects'), git });

  it('cmd:project.new: папки нет — создаём; относительный путь и файл на месте — PROJECT_PATH, проект не создаём; get/byName/byPath; list — копии', () => {
    const dir = tmp();
    const s = open(dir);
    const r = s.newProject({ name: ' периметр ', path: join(dir, 'perimeter') });
    expect(r.ok && statSync(join(dir, 'perimeter')).isDirectory()).toBe(true);
    expect(s.newProject({ name: 'относительный', path: 'projects/x' })).toMatchObject({ ok: false, code: 'PROJECT_PATH', message: expect.stringContaining('абсолютным') });
    const notDir = join(dir, 'файл');
    writeFileSync(notDir, 'x');
    expect(s.newProject({ name: 'файл', path: notDir })).toMatchObject({ ok: false, code: 'PROJECT_PATH', message: expect.stringContaining('это файл') });
    expect(s.list()).toHaveLength(1);
    const p = s.list()[0]!;
    expect(s.get(p.id)).toEqual(p);
    expect(s.get('нет')).toBeUndefined();
    expect(s.byName('ПЕРИМЕТР')?.id).toBe(p.id);
    expect(s.byPath(join(dir, 'perimeter'))?.id).toBe(p.id);
    const copy = s.list();
    copy[0]!.name = 'испорчено';
    expect(s.list()[0]!.name).toBe(' периметр ');
  });

  it('rename/remove: неизвестный id — false; rename меняет только имя, remove убирает запись; слушатели слышат список, а не сохранения', () => {
    const dir = tmp();
    const s = open(dir);
    let heard = 0;
    const off = s.listen(() => heard++);
    const id = s.list()[0]?.id ?? '';
    expect(s.rename('нет', 'x')).toBe(false);
    expect(s.remove('нет')).toBe(false);
    const p = s.newProject({ name: 'A', path: join(dir, 'a') });
    const pid = p.ok ? p.data.project.id : '';
    expect(heard).toBe(1);
    s.setRoot(join(dir, 'store'));
    expect(heard).toBe(1);
    expect(s.rename(pid, 'B')).toBe(true);
    expect(s.get(pid)?.name).toBe('B');
    expect(heard).toBe(2);
    expect(s.remove(pid)).toBe(true);
    expect(s.list()).toEqual([]);
    expect(heard).toBe(3);
    off();
    s.newProject({ name: 'C', path: join(dir, 'c') });
    expect(heard).toBe(3);
    expect(JSON.parse(readFileSync(join(dir, 'projects.json'), 'utf8')).projects).toEqual([expect.objectContaining({ name: 'C' })]);
  });
});

describe('ProjectStore: папки, git, обзор', () => {
  const open = (dir: string, git?: GitRunner) => new ProjectStore(join(dir, 'projects.json'), { defaultRoot: join(dir, 'projects'), git });

  it('inspect: путь <корень>/<slug> или свой; не из чего собрать и относительный — PROJECT_PATH; plan create/connect/conflict/missing', async () => {
    const dir = tmp();
    const s = open(dir);
    expect(await s.inspect({ source: 'empty' })).toMatchObject({ ok: false, code: 'PROJECT_PATH', message: expect.stringContaining('нужна папка') });
    expect(await s.inspect({ source: 'empty', path: 'относительный' })).toMatchObject({ ok: false, code: 'PROJECT_PATH', message: expect.stringContaining('абсолютным') });
    const fresh = await s.inspect({ source: 'empty', slug: 'demo' });
    expect(fresh).toMatchObject({ ok: true, data: { path: join(dir, 'projects', 'demo'), inStorage: true, exists: false, isDir: false, empty: true, plan: 'create' } });
    mkdirSync(join(dir, 'projects', 'demo'), { recursive: true });
    expect(await s.inspect({ source: 'empty', slug: 'demo' })).toMatchObject({ ok: true, data: { exists: true, isDir: true, empty: true, plan: 'connect' } });
    writeFileSync(join(dir, 'projects', 'demo', 'README.md'), '# demo');
    const outside = join(dir, 'ready');
    mkdirSync(outside);
    mkdirSync(join(outside, 'src'));
    expect(await s.inspect({ source: 'existing', path: outside })).toMatchObject({ ok: true, data: { path: outside, inStorage: false, exists: true, empty: false, plan: 'connect' } });
    expect(await s.inspect({ source: 'existing', path: join(dir, 'нет') })).toMatchObject({ ok: true, data: { plan: 'missing', reason: 'такой папки нет' } });
    expect(await s.inspect({ source: 'git', slug: 'demo', gitUrl: 'https://github.com/o/r' })).toMatchObject({ ok: true, data: { plan: 'conflict', reason: 'папка уже есть и не пуста, но это не git-репозиторий' } });
    const notDir = join(dir, 'файл');
    writeFileSync(notDir, 'x');
    expect(await s.inspect({ source: 'git', path: notDir, gitUrl: 'https://github.com/o/r' })).toMatchObject({ ok: true, data: { plan: 'conflict', reason: 'по этому пути файл, а не папка' } });
    expect(await s.inspect({ source: 'git', path: notDir })).toMatchObject({ ok: true, data: { plan: 'conflict', reason: 'по этому пути файл, а не папка' } });
    expect(await s.inspect({ source: 'existing', path: notDir })).toMatchObject({ ok: true, data: { plan: 'missing', reason: 'по этому пути файл, а не папка' } });
    expect(await s.inspect({ source: 'git', slug: 'x', gitUrl: '-o ProxyCommand=oops' })).toMatchObject({ ok: false, code: 'GIT_URL' });
    expect(await s.inspect({ source: 'git', slug: 'x', gitUrl: 'https://user:secret@github.com/o/r' })).toMatchObject({ ok: true, data: { plan: 'clone' } });
  });

  it('create: пустая папка → created (папка на диске); готовая → connected; имя занято или пусто — PROJECT_EXISTS; existing без папки — PROJECT_PATH; дефолты в записи', async () => {
    const dir = tmp();
    const s = open(dir);
    expect(await s.create({ name: '  ', source: 'empty', slug: 'x' })).toMatchObject({ ok: false, code: 'PROJECT_EXISTS', message: 'у проекта нужно имя' });
    const made = await s.create({ name: ' demo ', source: 'empty', slug: 'demo', model: 'glm-5.4', permissionMode: 'plan', profile: 'zai' });
    expect(made).toMatchObject({ ok: true, data: { action: 'created', path: join(dir, 'projects', 'demo'), project: { name: 'demo', path: join(dir, 'projects', 'demo'), model: 'glm-5.4', permissionMode: 'plan', profile: 'zai' } } });
    expect(statSync(join(dir, 'projects', 'demo')).isDirectory()).toBe(true);
    expect(await s.create({ name: 'DEMO', source: 'empty', slug: 'demo2' })).toMatchObject({ ok: false, code: 'PROJECT_EXISTS', message: 'проект «DEMO» уже есть' });
    const ready = join(dir, 'ready');
    mkdirSync(ready);
    expect(await s.create({ name: 'готовая', source: 'existing', path: ready })).toMatchObject({ ok: true, data: { action: 'connected', path: ready } });
    expect(await s.create({ name: 'нет-папки', source: 'existing', path: join(dir, 'нет') })).toMatchObject({ ok: false, code: 'PROJECT_PATH', message: expect.stringContaining('такой папки нет') });
    expect(await s.create({ name: 'без-пути', source: 'empty' })).toMatchObject({ ok: false, code: 'PROJECT_PATH' });
    expect(await s.create({ name: 'git-без-адреса', source: 'git', slug: 'g' })).toMatchObject({ ok: false, code: 'GIT_URL', message: 'нужен адрес репозитория' });
    expect(await s.create({ name: 'git-плохой-адрес', source: 'git', slug: 'g', gitUrl: 'не адрес' })).toMatchObject({ ok: false, code: 'GIT_URL', message: 'не похоже на адрес репозитория: не адрес' });
    expect(s.list().map((p) => p.name)).toEqual(['demo', 'готовая']);
  });

  it('create из git на поддельном раннере: клон → cloned (git clone -- <url> <path>); неудача → GIT_FAILED без токена; не уложился — «10 минут»', async () => {
    const dir = tmp();
    const url = 'https://user:secret@github.com/o/r.git';
    const git = fakeGit();
    const s = open(dir, git.runner);
    const r = await s.create({ name: 'r', source: 'git', slug: 'r', gitUrl: ` ${url} ` });
    expect(r).toMatchObject({ ok: true, data: { action: 'cloned', path: join(dir, 'projects', 'r') } });
    expect(git.calls[0]).toEqual(['clone', '--', url, join(dir, 'projects', 'r')]);
    const bad = fakeGit({ clone: 'fail' });
    const failed = await open(dir, bad.runner).create({ name: 'fail', source: 'git', slug: 'fail', gitUrl: url });
    expect(failed).toMatchObject({ ok: false, code: 'GIT_FAILED', message: 'не удалось склонировать https://***@github.com/o/r.git: fatal: could not read from https://***@github.com/o/r.git' });
    const slow = fakeGit({ clone: 'timeout' });
    expect(await open(dir, slow.runner).create({ name: 'slow', source: 'git', slug: 'slow', gitUrl: url })).toMatchObject({ ok: false, code: 'GIT_FAILED', message: expect.stringContaining('клон не уложился в 10 минут') });
    expect(s.list()).toHaveLength(1);
  });

  it('create из git в занятую папку: тот же origin (другая запись) → connected + sameOrigin; другой репозиторий → conflict с замаскированным origin; без origin — conflict', async () => {
    const dir = tmp();
    const path = gitDir(join(dir, 'projects', 'r'));
    const same = open(dir, fakeGit({ origin: 'git@github.com:o/r.git' }).runner);
    expect(await same.create({ name: 'r', source: 'git', path, gitUrl: 'https://github.com/o/r' })).toMatchObject({ ok: true, data: { action: 'connected' } });
    expect(await same.inspect({ source: 'git', path, gitUrl: 'https://github.com/o/r' })).toMatchObject({ ok: true, data: { plan: 'connect', sameOrigin: true, git: { origin: 'git@github.com:o/r.git', branch: 'main', head: 'abc123', changed: 0 } } });
    const other = open(dir, fakeGit({ origin: 'https://user:secret@github.com/other/r.git' }).runner);
    expect(await other.create({ name: 'r2', source: 'git', path, gitUrl: 'https://github.com/o/r' })).toMatchObject({ ok: false, code: 'PROJECT_PATH', message: expect.stringContaining('в папке другой репозиторий: https://***@github.com/other/r.git') });
    expect(await open(dir, fakeGit().runner).create({ name: 'r3', source: 'git', path, gitUrl: 'https://github.com/o/r' })).toMatchObject({ ok: false, message: expect.stringContaining('git-репозиторий без origin') });
    expect(same.list().map((p) => p.name)).toEqual(['r']);
  });

  it('mkdir: неизвестный проект — UNKNOWN_PROJECT; пропавшая папка создаётся, на пути файл — PROJECT_PATH', () => {
    const dir = tmp();
    const s = open(dir);
    expect(s.mkdir('нет')).toMatchObject({ ok: false, code: 'UNKNOWN_PROJECT', message: 'проекта нет нет' });
    const made = s.newProject({ name: 'A', path: join(dir, 'a') });
    const id = made.ok ? made.data.project.id : '';
    expect(s.mkdir(id)).toMatchObject({ ok: true, data: { project: { id, name: 'A' } } });
    const file = join(dir, 'b');
    writeFileSync(file, 'x');
    const b = s.newProject({ name: 'B', path: join(dir, 'b') });
    // newProject не создаёт папку поверх файла — проект B не заведён; проверяем mkdir на записи с файлом в пути
    expect(b.ok).toBe(false);
    const c = s.newProject({ name: 'C', path: join(dir, 'c') });
    const cid = c.ok ? c.data.project.id : '';
    rmSync(join(dir, 'c'), { recursive: true });
    writeFileSync(join(dir, 'c'), 'x');
    expect(s.mkdir(cid)).toMatchObject({ ok: false, code: 'PROJECT_PATH', message: expect.stringContaining('это файл') });
  });

  it('scan: папка есть ли, в хранилище ли, git с origin без токена; папки хранилища без проекта — orphans; storage в ответе', async () => {
    const dir = tmp();
    const s = open(dir, fakeGit({ origin: 'https://user:secret@github.com/o/r.git', changed: 2 }).runner);
    const inStore = s.newProject({ name: 'r', path: gitDir(join(dir, 'projects', 'r')) });
    const gone = s.newProject({ name: 'gone', path: join(dir, 'projects', 'gone') });
    rmSync(join(dir, 'projects', 'gone'), { recursive: true }); // папку удалили руками — проект «пропал»
    const outside = s.newProject({ name: 'out', path: join(dir, 'out') });
    mkdirSync(join(dir, 'projects', 'orphan'));
    mkdirSync(join(dir, 'projects', '.hidden'));
    writeFileSync(join(dir, 'projects', 'file.txt'), 'x');
    const scan = await s.scan();
    expect(scan.storage).toEqual({ root: join(dir, 'projects'), exists: true, freeBytes: expect.any(Number) });
    expect(scan.projects).toEqual([
      { id: inStore.ok ? inStore.data.project.id : '', name: 'r', path: join(dir, 'projects', 'r'), exists: true, inStorage: true, git: { origin: 'https://***@github.com/o/r.git', branch: 'main', head: 'abc123', changed: 2 } },
      { id: gone.ok ? gone.data.project.id : '', name: 'gone', path: join(dir, 'projects', 'gone'), exists: false, inStorage: true },
      { id: outside.ok ? outside.data.project.id : '', name: 'out', path: join(dir, 'out'), exists: true, inStorage: false },
    ]);
    expect(scan.orphans).toEqual(['orphan']);
    const empty = await open(tmp()).scan();
    expect(empty).toMatchObject({ storage: { exists: false }, projects: [], orphans: [] });
    expect(empty.storage.freeBytes).toBeUndefined();
  });
});
