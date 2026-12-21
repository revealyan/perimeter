// Панели пульта (Э3-1: разбор ответов хоста — формы беты, пути внутри корня, подписи статусов и портов, право по
// таблице протокола, ошибки словами; Э3-2: терминал — сведения, scrollback, события потока, коды ошибок; Э3-3: браузер —
// сведения, кадры/состояние/закрытие, право admin, коды ошибок).
import { describe, expect, it } from 'vitest';
import { ClientError } from './client';
import {
  baseName, branchText, crumbs, dirName, gitStatusClass, gitStatusLabel, isImageName, joinPath, localHub, panelError, panelRight, parentPath, parseFsList, parseFsRead,
  parseGitStatus, parsePorts, parseRbEvent, parseRbInfo, parseRbList, parseSysStats, parseTermAttach, parseTermEvent, parseTermInfo, parseTermList, portIcon, portProcess, portUrl, rightLabel, rootLabel,
} from './panels';

describe('разбор ответов панелей', () => {
  it('fs.list: записи, вид, размеры; битые записи отбрасываются, total не меньше entries', () => {
    expect(parseFsList({ root: '/srv/demo', path: 'src', entries: [{ name: 'a.ts', kind: 'file', size: 21, mtimeMs: 1.5 }, { name: 'inner', kind: 'dir', size: 0, mtimeMs: 2 }, { kind: 'file' }, { name: 'x', kind: 'weird' }], truncated: true, total: 40 })).toEqual({
      root: '/srv/demo', path: 'src', entries: [{ name: 'a.ts', kind: 'file', size: 21, mtimeMs: 1.5 }, { name: 'inner', kind: 'dir', size: 0, mtimeMs: 2 }, { name: 'x', kind: 'file', size: 0, mtimeMs: 0 }], truncated: true, total: 40,
    });
    expect(parseFsList(undefined)).toEqual({ root: '', path: '', entries: [], truncated: false, total: 0 });
    expect(parseFsList({ entries: [{ name: 'a' }] }).total).toBe(1);
  });
  it('fs.read: текст с кодировкой; бинарный — без текста и без encoding; не число — 0', () => {
    expect(parseFsRead({ path: 'a.md', size: 12, mtimeMs: 3, truncated: false, binary: false, content: 'Привет', encoding: 'utf-8' })).toEqual({ path: 'a.md', size: 12, mtimeMs: 3, truncated: false, binary: false, content: 'Привет', encoding: 'utf-8' });
    expect(parseFsRead({ path: 'a.png', size: 7, binary: true, content: 'мимо', encoding: 'utf-8' })).toEqual({ path: 'a.png', size: 7, mtimeMs: 0, truncated: false, binary: true, content: '' });
    expect(parseFsRead({ path: 'a.md' })).toMatchObject({ size: 0, content: '' });
    expect(parseFsRead({}).encoding).toBeUndefined();
  });
  it('git.status: ветка, апстрим, расхождение, файлы (from у переименования); detached, truncated — только когда есть', () => {
    const g = parseGitStatus({ root: '/r', branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, files: [{ path: 'a.ts', status: 'M', xy: ' M' }, { path: 'b.ts', status: 'R', xy: 'R ', from: 'old.ts' }, { path: '' }], truncated: true });
    expect(g).toEqual({ root: '/r', branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, files: [{ path: 'a.ts', status: 'M', xy: ' M' }, { path: 'b.ts', status: 'R', xy: 'R ', from: 'old.ts' }], truncated: true });
    expect(parseGitStatus({ branch: null, files: [] })).toEqual({ root: '', branch: null, files: [] });
    expect(parseGitStatus({ branch: 'HEAD', detached: true })).toMatchObject({ branch: 'HEAD', detached: true });
    expect(parseGitStatus({ branch: 7 }).branch).toBeNull();
  });
  it('net.ports: { ports } → по возрастанию порта, без битых; sys.stats: форма беты, diskFree — только числом', () => {
    expect(parsePorts({ ports: [{ port: 3000, host: '127.0.0.1', process: 'vite', pid: 5 }, { port: 22, host: '0.0.0.0' }, { host: 'x' }, { port: 'x' }] })).toEqual([{ port: 22, host: '0.0.0.0' }, { port: 3000, host: '127.0.0.1', process: 'vite', pid: 5 }]);
    expect(parsePorts({})).toEqual([]);
    expect(parseSysStats({ load1: 0.5, cores: 4, memTotal: 1000, memFree: 400, uptimeSec: 7, diskFree: 123 })).toEqual({ load1: 0.5, cores: 4, memTotal: 1000, memFree: 400, uptimeSec: 7, diskFree: 123 });
    expect(parseSysStats({ load1: null, cores: 1 })).toEqual({ load1: null, cores: 1, memTotal: 0, memFree: 0, uptimeSec: 0 });
    expect(parseSysStats({ diskFree: 'x' }).diskFree).toBeUndefined();
    // пул тёплых процессов хоста (ЭП-6) — добавкой, когда пул есть; битый — как нет
    expect(parseSysStats({ load1: null, cores: 1, pool: { warm: 1, target: 2 } })).toEqual({ load1: null, cores: 1, memTotal: 0, memFree: 0, uptimeSec: 0, pool: { warm: 1, target: 2 } });
    expect(parseSysStats({ load1: null, cores: 1, pool: { warm: 'x', target: 2 } }).pool).toBeUndefined();
    expect(parseSysStats({ load1: null, cores: 1 }).pool).toBeUndefined();
  });
});

describe('пути внутри корня', () => {
  it('join/parent/base/dir: корень — пустая строка, выше корня — корень', () => {
    expect(joinPath('', 'src')).toBe('src');
    expect(joinPath('src/', 'a.ts')).toBe('src/a.ts');
    expect(joinPath('src/inner', 'x')).toBe('src/inner/x');
    expect(parentPath('')).toBe('');
    expect(parentPath('src')).toBe('');
    expect(parentPath('src/inner/x.ts')).toBe('src/inner');
    expect(baseName('src/inner/x.ts')).toBe('x.ts');
    expect(baseName('src')).toBe('src');
    expect(dirName('a.ts')).toBe('');
    expect(dirName('src/a.ts')).toBe('src');
  });
  it('крошки и имя корня', () => {
    expect(crumbs('')).toEqual([]);
    expect(crumbs('src/inner/x.ts')).toEqual([{ name: 'src', path: 'src' }, { name: 'inner', path: 'src/inner' }, { name: 'x.ts', path: 'src/inner/x.ts' }]);
    expect(rootLabel('/srv/projects/demo/')).toBe('demo');
    expect(rootLabel('C:\\work\\demo')).toBe('demo');
    expect(rootLabel('/')).toBe('/');
    expect(rootLabel('')).toBe('.');
    expect(isImageName('a.PNG')).toBe(true);
    expect(isImageName('a.txt')).toBe(false);
  });
});

describe('подписи', () => {
  it('статус porcelain словами и классом; ветка с расхождением, detached, не в git', () => {
    expect(gitStatusLabel('M')).toBe('изменён');
    expect(gitStatusLabel('MM')).toBe('изменён');
    expect(gitStatusLabel('A')).toBe('добавлен');
    expect(gitStatusLabel('??')).toBe('новый');
    expect(gitStatusLabel('R')).toBe('переименован');
    expect(gitStatusLabel('D')).toBe('удалён');
    expect(gitStatusLabel('!!')).toBe('игнорируется');
    expect(gitStatusLabel('UU')).toBe('конфликт');
    expect(gitStatusClass('??')).toBe('add');
    expect(gitStatusClass('A ')).toBe('add');
    expect(gitStatusClass('AM')).toBe('add');
    expect(gitStatusClass(' D')).toBe('del');
    expect(gitStatusClass('R ')).toBe('ren');
    expect(gitStatusClass(' M')).toBe('mod');
    expect(branchText({ branch: 'main' })).toBe('main');
    expect(branchText({ branch: 'main', upstream: 'o', ahead: 2, behind: 1 })).toBe('main ↑2 ↓1');
    expect(branchText({ branch: 'HEAD', detached: true })).toBe('HEAD (без ветки)');
    expect(branchText({ branch: null })).toBe('не в git');
  });
  it('порты: адрес, значок по имени процесса, подпись процесса без хвостов', () => {
    expect(portUrl({ port: 5173, host: '::1' })).toBe('http://127.0.0.1:5173');
    expect(portIcon('postgres')).toBe('db');
    expect(portIcon('api-server')).toBe('api');
    expect(portIcon('vite')).toBe('app');
    expect(portIcon(undefined)).toBe('app');
    expect(portProcess({ port: 1, host: '127.0.0.1', process: 'node (vitest 1)', pid: 42 })).toBe('node');
    expect(portProcess({ port: 1, host: '127.0.0.1', process: 'node.exe' })).toBe('node');
    expect(portProcess({ port: 1, host: '127.0.0.1', pid: 42 })).toBe('процесс 42');
    expect(portProcess({ port: 1, host: '127.0.0.1' })).toBe('процесс');
  });
  it('локальный хаб: страница с loopback не в приложении; приложение (app://) и публичный адрес — нет', () => {
    expect(localHub({ desktop: false, hostname: '127.0.0.1' })).toBe(true);
    expect(localHub({ desktop: false, hostname: 'localhost' })).toBe(true);
    expect(localHub({ desktop: true, hostname: '127.0.0.1' })).toBe(false);
    expect(localHub({ desktop: false, hostname: 'perimeter.example' })).toBe(false);
  });
  it('право панели — по таблице протокола: чтение', () => {
    for (const c of ['cmd:fs.list', 'cmd:fs.read', 'cmd:git.status', 'cmd:net.ports', 'cmd:sys.stats'] as const) expect(panelRight(c), c).toBe('read');
  });
});

describe('ошибки словами', () => {
  // сообщение — как у клиента: слова сервера без кода (код — отдельно); код в начале строки тоже терпим
  const err = (code: string, message: string) => new ClientError(code, message);
  it('коды хоста (копия беты) и транспорта — словами; неизвестный код — слова сервера', () => {
    expect(panelError(err('OUTSIDE_ROOT', 'путь вне папки сессии: ..'))).toBe('путь вне папки сессии: ..');
    expect(panelError(err('OUTSIDE_ROOT', ''))).toBe('Вне папки сессии: путь за пределами cwd.');
    expect(panelError(err('SESSION_NOT_FOUND', 'нет сессии x'))).toBe('Сессии больше нет — обновите страницу.');
    expect(panelError(err('NO_CWD', 'x'))).toBe('У сессии нет папки — панели некуда смотреть.');
    expect(panelError(err('NOT_FOUND', 'нет такого пути: nope'))).toBe('нет такого пути: nope');
    expect(panelError(err('NOT_A_DIR', 'не папка: z'))).toBe('не папка: z');
    expect(panelError(err('NOT_A_FILE', 'x'))).toBe('x');
    expect(panelError(err('ROOT_NOT_FOUND', 'x'))).toContain('Папки сессии нет на диске');
    expect(panelError(err('GIT_UNAVAILABLE', 'x'))).toBe('На сервере нет git.');
    expect(panelError(err('GIT_TIMEOUT', 'x'))).toContain('git не ответил вовремя');
    expect(panelError(err('GIT_FAILED', 'fatal'))).toBe('git не удался: fatal');
    expect(panelError(err('PORTS_FAILED', 'x'))).toContain('Порты не узнать');
    expect(panelError(err('NOT_SUPPORTED', 'список портов не реализован для darwin'))).toBe('На этой машине не поддерживается: список портов не реализован для darwin');
    expect(panelError(err('UNAUTHORIZED', 'устройству не положено право «read»'))).toContain('Недоступно по правам');
    expect(panelError(err('UNSUPPORTED', 'хост движков не исполняет cmd:fs.list'))).toContain('Хост не отдаёт панели');
    expect(panelError(err('HOST_UNAVAILABLE', 'x'))).toContain('Хост движков не подключён');
    expect(panelError(err('TIMEOUT', 'x'))).toContain('Сервер не ответил вовремя');
    expect(panelError(err('CLOSED', 'x'))).toContain('Соединение с сервером оборвалось');
    expect(panelError(err('WHATEVER', 'странное'))).toBe('странное');
    expect(panelError(new Error('не ClientError'))).toBe('не ClientError');
    expect(panelError('строка')).toBe('строка');
  });
});

describe('терминал (Э3-2): сведения, scrollback, события, права, ошибки', () => {
  const err = (code: string, message: string) => new ClientError(code, message);
  it('parseTermInfo/Attach/List: формы беты; без termId — null и в список не попадает; exitCode — число или null', () => {
    const info = { termId: 't-1', shell: '/bin/bash', cwd: 'src', mode: 'pipe', alive: true };
    expect(parseTermInfo(info)).toEqual(info);
    expect(parseTermInfo({ ...info, alive: false, exitCode: 3 })).toEqual({ ...info, alive: false, exitCode: 3 });
    expect(parseTermInfo({ ...info, exitCode: null })).toEqual({ ...info, exitCode: null });
    expect(parseTermInfo({ ...info, exitCode: 'x' })).toEqual(info);
    expect(parseTermInfo({ ...info, mode: 'pty' })).toMatchObject({ mode: 'pty' });
    expect(parseTermInfo({ ...info, mode: 'weird' })).toMatchObject({ mode: 'pipe' });
    expect(parseTermInfo({})).toBeNull();
    expect(parseTermInfo(undefined)).toBeNull();
    expect(parseTermAttach({ ...info, scrollback: 'привет\r\n$ ' })).toEqual({ ...info, scrollback: 'привет\r\n$ ' });
    expect(parseTermAttach({ termId: 't-2', scrollback: 5 })).toEqual({ termId: 't-2', shell: '', cwd: '', mode: 'pipe', alive: true, scrollback: '' });
    expect(parseTermList({ terms: [info, { nope: 1 }, { ...info, termId: 't-2', alive: false }] })).toEqual([info, { ...info, termId: 't-2', alive: false }]);
    expect(parseTermList({})).toEqual([]);
    expect(parseTermList(undefined)).toEqual([]);
  });

  it('parseTermEvent: output/exit по termId, код — число или null; без termId или чужой тип — null', () => {
    expect(parseTermEvent({ type: 'event:term.output', termId: 't-1', data: 'hi\r\n' })).toEqual({ type: 'output', termId: 't-1', data: 'hi\r\n' });
    expect(parseTermEvent({ type: 'event:term.output', termId: 't-1' })).toEqual({ type: 'output', termId: 't-1', data: '' });
    expect(parseTermEvent({ type: 'event:term.exit', termId: 't-1', code: 3 })).toEqual({ type: 'exit', termId: 't-1', code: 3 });
    expect(parseTermEvent({ type: 'event:term.exit', termId: 't-1', code: null })).toEqual({ type: 'exit', termId: 't-1', code: null });
    expect(parseTermEvent({ type: 'event:term.exit', termId: 't-1', code: '3' })).toEqual({ type: 'exit', termId: 't-1', code: null });
    expect(parseTermEvent({ type: 'event:term.output', data: 'x' })).toBeNull();
    expect(parseTermEvent({ type: 'event:session.state', termId: 't-1' })).toBeNull();
    expect(parseTermEvent({})).toBeNull();
  });

  it('право на терминал — по таблице протокола (term.* — admin, как в §3.4); подписи прав; ошибки терминала словами', () => {
    for (const c of ['cmd:term.open', 'cmd:term.attach', 'cmd:term.list', 'cmd:term.input', 'cmd:term.resize', 'cmd:term.close'] as const) expect(panelRight(c)).toBe('admin');
    expect(rightLabel('read')).toBe('чтение');
    expect(rightLabel('admin')).toBe('администрирование');
    expect(rightLabel('write')).toBe('запись');
    expect(rightLabel('perm')).toBe('разрешение');
    expect(rightLabel('custom')).toBe('custom');
    expect(panelError(err('TERM_NOT_FOUND', 'нет терминала x'))).toContain('Терминала больше нет на сервере');
    expect(panelError(err('TERM_EXITED', 'x'))).toContain('уже завершился');
    expect(panelError(err('TOO_MANY_TERMS', 'x'))).toContain('слишком много терминалов');
    expect(panelError(err('PTY_UNAVAILABLE', 'x'))).toContain('запасным путём');
    expect(panelError(err('TERM_SPAWN_FAILED', 'ENOENT'))).toBe('Не удалось запустить оболочку: ENOENT');
    expect(panelError(err('BAD_REQUEST', 'нет подписчика'))).toBe('нет подписчика');
    expect(panelError(new ClientError('UNAUTHORIZED', 'устройству «Телефон» не положено право «admin»', { right: 'admin', command: 'cmd:term.open' }))).toBe('Недоступно по правам: устройству не положено право «администрирование».');
    expect(panelError(new ClientError('UNAUTHORIZED', 'x', { right: 'read' }))).toBe('Недоступно по правам: устройству не положено право «чтение».');
    expect(panelError(err('UNAUTHORIZED', 'x'))).toBe('Недоступно по правам: у этого соединения нет нужного права.');
  });
});

describe('браузер (Э3-3): сведения, события, права, ошибки', () => {
  const err = (code: string, message: string) => new ClientError(code, message);
  const info = { rbId: 'r-1', url: 'https://example.com/', title: 'Пример', width: 1280, height: 800 };
  it('parseRbInfo/List: формы беты (open/attach/list); без rbId — null и в список не попадает', () => {
    expect(parseRbInfo(info)).toEqual(info);
    expect(parseRbInfo({ rbId: 'r-2' })).toEqual({ rbId: 'r-2', url: '', title: '', width: 0, height: 0 });
    expect(parseRbInfo({ url: 'x' })).toBeNull();
    expect(parseRbInfo(undefined)).toBeNull();
    expect(parseRbList({ browsers: [info, { nope: 1 }, { ...info, rbId: 'r-2', width: 640, height: 480 }] })).toEqual([info, { ...info, rbId: 'r-2', width: 640, height: 480 }]);
    expect(parseRbList({})).toEqual([]);
    expect(parseRbList(undefined)).toEqual([]);
  });
  it('parseRbEvent: кадр (base64, размер), состояние (адрес, заголовок, загрузка, история), закрытие (причина — только когда есть); без rbId или чужой тип — null', () => {
    expect(parseRbEvent({ type: 'event:rb.frame', rbId: 'r-1', data: '/9j/4AAQ', width: 1280, height: 800 })).toEqual({ type: 'frame', rbId: 'r-1', data: '/9j/4AAQ', width: 1280, height: 800 });
    expect(parseRbEvent({ type: 'event:rb.frame', rbId: 'r-1' })).toEqual({ type: 'frame', rbId: 'r-1', data: '', width: 0, height: 0 });
    expect(parseRbEvent({ type: 'event:rb.state', rbId: 'r-1', url: 'https://a.b/', title: 'T', loading: true, canGoBack: true, canGoForward: false })).toEqual({ type: 'state', rbId: 'r-1', url: 'https://a.b/', title: 'T', loading: true, canGoBack: true, canGoForward: false });
    const st = parseRbEvent({ type: 'event:rb.state', rbId: 'r-1', url: 'about:blank', title: '' }) as Record<string, unknown>;
    expect(st).toEqual({ type: 'state', rbId: 'r-1', url: 'about:blank', title: '', loading: false });
    expect(st['canGoBack']).toBeUndefined();
    expect(parseRbEvent({ type: 'event:rb.exit', rbId: 'r-1', reason: 'долго без зрителей' })).toEqual({ type: 'exit', rbId: 'r-1', reason: 'долго без зрителей' });
    expect(parseRbEvent({ type: 'event:rb.exit', rbId: 'r-1' })).toEqual({ type: 'exit', rbId: 'r-1' });
    expect(parseRbEvent({ type: 'event:rb.frame', data: 'x' })).toBeNull();
    expect(parseRbEvent({ type: 'event:term.output', rbId: 'r-1' })).toBeNull();
    expect(parseRbEvent({})).toBeNull();
  });
  it('право на браузер — admin по таблице протокола (rb.* — §3.4); ошибки браузера словами', () => {
    for (const c of ['cmd:rb.open', 'cmd:rb.list', 'cmd:rb.attach', 'cmd:rb.ack', 'cmd:rb.navigate', 'cmd:rb.input', 'cmd:rb.resize', 'cmd:rb.close'] as const) expect(panelRight(c)).toBe('admin');
    expect(panelError(err('RB_UNAVAILABLE', 'браузер не найден: установите Chromium'))).toBe('браузер не найден: установите Chromium');
    expect(panelError(err('RB_UNAVAILABLE', ''))).toContain('На сервере нет браузера');
    expect(panelError(err('RB_NOT_FOUND', 'x'))).toContain('закрылся');
    expect(panelError(err('RB_LIMIT', 'открыто 3 удалённых браузера'))).toBe('открыто 3 удалённых браузера');
    expect(panelError(err('RB_BAD_URL', 'адреса со схемой «javascript:» не открываются'))).toContain('javascript:');
    expect(panelError(err('RB_BAD_URL', ''))).toContain('только http, https и about');
  });
});
