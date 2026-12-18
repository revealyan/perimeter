// Проекты живого режима: папка из названия, форма → кадры inspect/create, тексты планов и ошибок хаба.
import { describe, expect, it } from 'vitest';
import { ClientError } from './client';
import { emptyForm, formCreate, formName, formQuery, formSlug, gitText, looksLikeGitUrl, modeLabel, parseProjects, parseStorage, planBlocked, planText, projectError, projectSlug, repoNameFromUrl, sizeText, slugOk } from './projects';

describe('имена', () => {
  it('папка из названия: транслит, нижний регистр, прочее — дефис, до 64; пусто — project', () => {
    expect(projectSlug('Демо проект')).toBe('demo-proekt');
    expect(projectSlug('  perimeter_v2 ')).toBe('perimeter_v2');
    expect(projectSlug('Делой')).toBe('deloy');
    expect(projectSlug('конвейер')).toBe('konveyer');
    expect(projectSlug('a.b-c')).toBe('a.b-c');
    expect(projectSlug('---')).toBe('project');
    expect(projectSlug('')).toBe('project');
    expect(slugOk(projectSlug('x'.repeat(100)))).toBe(true);
    for (const bad of ['', '-x', 'A', 'a b', 'a/b']) expect(slugOk(bad)).toBe(false);
  });
  it('имя репозитория из ссылки и похожесть на ссылку git', () => {
    expect(repoNameFromUrl('git@github.com:owner/repo.git')).toBe('repo');
    expect(repoNameFromUrl('https://github.com/owner/repo')).toBe('repo');
    expect(repoNameFromUrl('')).toBe('');
    expect(looksLikeGitUrl('git@github.com:owner/repo.git')).toBe(true);
    expect(looksLikeGitUrl('https://github.com/o/r')).toBe(true);
    expect(looksLikeGitUrl('ssh://git@h/r')).toBe(true);
    for (const bad of ['', '-x', 'a b', 'просто текст', '../x']) expect(looksLikeGitUrl(bad)).toBe(false);
  });
});

describe('форма «Добавить проект»', () => {
  it('пустая папка: превью и создание — слаг из названия; свои папка и дефолты — в кадре', () => {
    const f = { ...emptyForm(), name: 'Демо проект' };
    expect(formName(f)).toBe('Демо проект');
    expect(formSlug(f)).toBe('demo-proekt');
    expect(formQuery(f)).toEqual({ source: 'empty', slug: 'demo-proekt' });
    expect(formCreate(f)).toEqual({ source: 'empty', slug: 'demo-proekt', name: 'Демо проект' });
    const full = { ...f, path: '/srv/x', model: 'glm-5.4', profile: 'zai2', permissionMode: 'plan' };
    expect(formCreate(full)).toEqual({ source: 'empty', path: '/srv/x', name: 'Демо проект', model: 'glm-5.4', profile: 'zai2', permissionMode: 'plan' });
    // пустое имя или битый слаг — создавать нечего
    expect(formCreate(emptyForm())).toBeNull();
    expect(formCreate({ ...f, slug: 'плохо' })).toBeNull();
    expect(slugOk('плохо')).toBe(false);
  });
  it('git: название из ссылки, пока не правили; ссылка проверяется; слаг — из имени репозитория', () => {
    const f = { ...emptyForm(), source: 'git' as const, gitUrl: 'git@github.com:owner/repo.git' };
    expect(formName(f)).toBe('repo');
    expect(formQuery(f)).toEqual({ source: 'git', slug: 'repo', gitUrl: 'git@github.com:owner/repo.git' });
    expect(formQuery({ ...f, gitUrl: 'не ссылка' })).toBeNull();
    expect(formName({ ...f, named: true, name: 'Моё' })).toBe('Моё');
    expect(formQuery({ ...f, path: '/srv/custom' })).toEqual({ source: 'git', path: '/srv/custom', gitUrl: 'git@github.com:owner/repo.git' });
  });
  it('существующая папка: нужен путь; слаг и ссылка не нужны', () => {
    const f = { ...emptyForm(), source: 'existing' as const, name: 'x' };
    expect(formQuery(f)).toBeNull();
    expect(formCreate({ ...f, path: ' /srv/ready ' })).toEqual({ source: 'existing', path: '/srv/ready', name: 'x' });
  });
});

describe('тексты', () => {
  const d = (plan: string, extra: Record<string, unknown> = {}) => ({ path: '/p', inStorage: true, exists: false, isDir: false, empty: true, plan, ...extra }) as never;
  it('план — словами; conflict и missing блокируют', () => {
    expect(planText(d('create'))).toEqual({ text: 'папки нет — создам', tone: 'info' });
    expect(planText(d('clone')).text).toBe('склонирую');
    expect(planText(d('connect', { git: { origin: 'x', branch: 'main', changed: 0 } })).text).toBe('репозиторий уже здесь — подключу');
    expect(planText(d('connect', { exists: true, empty: false })).text).toBe('папка есть — подключу как есть');
    expect(planText(d('conflict', { reason: 'другой репозиторий' }))).toEqual({ text: 'занято: другой репозиторий', tone: 'err' });
    expect(planText(d('missing'))).toEqual({ text: 'готовой папки нет', tone: 'err' });
    expect(planBlocked(d('create'))).toBe(false);
    expect(planBlocked(d('conflict'))).toBe(true);
    expect(planBlocked(d('missing'))).toBe(true);
  });
  it('git строкой, размер, режим, записи из кадра хаба', () => {
    expect(gitText(undefined)).toBe('без git');
    expect(gitText({ origin: null, branch: 'main', changed: 3 })).toBe('main · 3 измен.');
    expect(gitText({ origin: null, branch: null, changed: 0 })).toBe('ветки нет');
    expect(sizeText(undefined)).toBe('');
    expect(sizeText(5_200_000_000)).toBe('5,2 ГБ');
    expect(sizeText(320_000_000)).toBe('320 МБ');
    expect(sizeText(12_300_000_000)).toBe('12 ГБ');
    expect(modeLabel(undefined)).toBe('как у сессии');
    expect(modeLabel('acceptEdits')).toBe('Правки без спроса');
    expect(modeLabel('strange')).toBe('strange');
    expect(parseProjects([{ id: 'a', name: 'A', path: '/a', model: 'm' }, { id: 'b' }, 'x', null]).map((p) => p.id)).toEqual(['a']);
    expect(parseProjects('nope')).toEqual([]);
    expect(parseStorage({ root: '/r', exists: true, freeBytes: 1 })).toEqual({ root: '/r', exists: true, freeBytes: 1 });
    expect(() => parseStorage({ root: 1 })).toThrow();
  });
  it('ошибки хаба — словами: по коду что делать, дальше слова сервера', () => {
    const e = (code: string, message: string) => new ClientError(code, message);
    expect(projectError(e('PROJECT_EXISTS', 'PROJECT_EXISTS: проект «demo» уже есть'))).toBe('Проект с таким именем уже есть — выберите другое имя.');
    expect(projectError(e('PROJECT_EXISTS', 'PROJECT_EXISTS: у проекта нужно имя'))).toBe('Проект с таким именем уже есть. у проекта нужно имя.');
    expect(projectError(e('PROJECT_PATH', 'PROJECT_PATH: /x: путь должен быть абсолютным'))).toBe('Папка не годится: /x: путь должен быть абсолютным');
    expect(projectError(e('STORAGE_PATH', 'STORAGE_PATH: нужен абсолютный путь'))).toContain('Путь хранилища не годится: нужен абсолютный путь');
    expect(projectError(e('GIT_URL', 'GIT_URL: не похоже на адрес'))).toBe('Адрес репозитория не годится: не похоже на адрес');
    expect(projectError(e('GIT_FAILED', 'GIT_FAILED: не удалось склонировать: auth fail'))).toBe('Клон не удался: не удалось склонировать: auth fail');
    expect(projectError(e('UNKNOWN_PROJECT', 'UNKNOWN_PROJECT: проекта x нет'))).toBe('Проекта больше нет в списке — обновите страницу. проекта x нет.');
    expect(projectError(e('NOT_CONFIGURED', 'NOT_CONFIGURED: x'))).toBe('На этом сервере проекты не настроены.');
    expect(projectError(e('UNAUTHORIZED', 'UNAUTHORIZED: no right'))).toContain('Нет права');
    expect(projectError(e('TIMEOUT', 'TIMEOUT: сервер не ответил'))).toContain('не ответил вовремя');
    expect(projectError(e('CLOSED', 'CLOSED: оборвалось'))).toContain('оборвалось');
    expect(projectError(e('WEIRD', 'WEIRD: странно'))).toBe('странно');
    expect(projectError(new Error('просто ошибка'))).toBe('просто ошибка');
    expect(projectError('x')).toBe('x');
  });
});
