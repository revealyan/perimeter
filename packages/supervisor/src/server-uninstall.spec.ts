// Скрипт сервера, «убрать Perimeter с сервера» (владелец 29.11: «чистка после себя»): план и удаление — во временной
// домашней папке (PERIMETER_SVC_HOME), юнита службы нет (XDG_CONFIG_HOME — туда же), так что systemd не трогается.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const script = join(import.meta.dirname, '..', 'server', 'perimeter-server.sh');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const APP = 'ssh-ed25519 AAAAAPP perimeter@pc';
const OWNER = 'ssh-ed25519 AAAAOWNER owner@pc';

/** Домашняя папка пользователя службы с данными Perimeter, проектами и чужим добром. */
function home(minified = false): string {
  const t = mkdtempSync(join(tmpdir(), 'pm-uninstall-'));
  dirs.push(t);
  for (const d of ['.perimeter/server/runtime', '.perimeter/migrations/out', 'projects/app/src', 'rag-toy', '.claude/projects', '.local/share/docker', '.ssh', '.config']) {
    mkdirSync(join(t, d), { recursive: true });
  }
  const projects = [
    { id: 'p1', name: 'app', path: join(t, 'projects', 'app') },
    { id: 'p2', name: 'rag', path: join(t, 'rag-toy') },
    { id: 'p3', name: 'etc', path: '/etc' }, // вне домашней папки — не трогаем
    { id: 'p4', name: 'link', path: join(t, 'link') }, // ссылка — не трогаем (за ней чужое)
    { id: 'p5', name: 'home', path: t }, // сама домашняя папка — никогда
  ];
  writeFileSync(join(t, '.perimeter', 'projects.json'), minified ? JSON.stringify({ version: 1, root: join(t, 'projects'), projects }) : JSON.stringify({ version: 1, root: join(t, 'projects'), projects }, null, 2));
  writeFileSync(join(t, '.perimeter', 'state.json'), '{"version":1,"sessions":[]}');
  writeFileSync(join(t, '.perimeter', 'server', 'runtime', 'bin'), 'x');
  writeFileSync(join(t, '.perimeter', 'migrations', 'out', 'pkg.tgz'), 'x');
  writeFileSync(join(t, 'projects', 'app', 'src', 'a.ts'), 'x');
  writeFileSync(join(t, 'rag-toy', 'b.py'), 'x');
  writeFileSync(join(t, 'other.txt'), 'остаться');
  writeFileSync(join(t, '.claude', 'projects', '1.jsonl'), 'x');
  writeFileSync(join(t, '.local', 'share', 'docker', 'img'), 'x');
  symlinkSync('/etc', join(t, 'link'));
  writeFileSync(join(t, '.ssh', 'authorized_keys'), `${OWNER}\n${APP}\n`);
  return t;
}

function run(t: string, cmd: 'uninstall-plan' | 'uninstall', args: string[]) {
  const r = spawnSync('sh', [script, cmd, ...args, process.env['USER'] ?? 'yan', '1', ...(cmd === 'uninstall-plan' ? [APP] : [])], {
    env: { ...process.env, PERIMETER_SVC_HOME: t, XDG_CONFIG_HOME: join(t, '.config') }, encoding: 'utf8', timeout: 30_000,
  });
  const lines = `${r.stdout}${r.stderr}`.split(/\r?\n/).filter(Boolean);
  const kv: Record<string, string> = {};
  for (const l of lines) { const i = l.indexOf('='); if (i > 0 && /^[a-z_]+=/.test(l)) kv[l.slice(0, i)] = l.slice(i + 1); }
  return { code: r.status, lines, kv };
}

describe.skipIf(process.platform === 'win32')('perimeter-server.sh: убрать Perimeter с сервера', () => {
  it('план только читает: что есть, размеры, проекты — только настоящие папки внутри домашней', () => {
    for (const minified of [false, true]) {
      const t = home(minified);
      const r = run(t, 'uninstall-plan', []);
      expect(r.code).toBe(0);
      expect(r.kv).toMatchObject({ mode: 'user', svc_home: t, systemd: 'yes', unit: 'no', data: 'yes', projects: '2', projects_skipped: '3', claude_home: 'yes', docker_data: 'yes', app_key: 'yes', busy: 'unknown' });
      expect(r.lines.filter((l) => l.startsWith('project='))).toEqual([`project=${join(t, 'projects', 'app')}`, `project=${join(t, 'rag-toy')}`]);
      expect(r.lines.filter((l) => l.startsWith('project_skip='))).toEqual([`project_skip=/etc`, `project_skip=${join(t, 'link')}`, `project_skip=${t}`]);
      expect(Number(r.kv['data_bytes'])).toBeGreaterThan(0);
      // ничего не изменилось
      expect(existsSync(join(t, '.perimeter', 'state.json')) && existsSync(join(t, 'projects', 'app', 'src', 'a.ts'))).toBe(true);
    }
  });

  it('сухой прогон перечисляет, ничего не удаляя; флаги — только 0 или 1', () => {
    const t = home();
    const r = run(t, 'uninstall', ['1', '1', '1', '1', APP]);
    expect(r.code).toBe(0);
    expect(r.lines.at(-1)).toBe('готово: сухой прогон — ничего не удалено');
    expect(r.lines.filter((l) => l.includes('сухой прогон: удалить'))).toEqual([
      `сухой прогон: удалить ${join(t, '.perimeter')}`,
      `сухой прогон: удалить ${join(t, 'projects', 'app')}`,
      `сухой прогон: удалить ${join(t, 'rag-toy')}`,
      `сухой прогон: удалить ${join(t, '.claude')}`,
      `сухой прогон: удалить ${join(t, '.local', 'share', 'docker')}`,
    ]);
    expect(existsSync(join(t, '.perimeter', 'state.json'))).toBe(true);
    expect(run(t, 'uninstall', ['да', '0', '0', '0', '-']).code).not.toBe(0);
  });

  it('удаление со всеми галками: своё и отмеченное уходит, чужое в домашней папке остаётся, ключ владельца цел', () => {
    const t = home();
    const r = run(t, 'uninstall', ['1', '1', '1', '0', APP]);
    expect(r.code).toBe(0);
    expect(r.lines.at(-1)).toBe('готово: Perimeter убран с сервера');
    for (const gone of ['.perimeter', join('projects', 'app'), 'rag-toy', '.claude', join('.local', 'share', 'docker')]) expect(existsSync(join(t, gone))).toBe(false);
    for (const kept of ['other.txt', 'link']) expect(existsSync(join(t, kept))).toBe(true);
    expect(existsSync('/etc/hostname')).toBe(true);
    const ak = join(t, '.ssh', 'authorized_keys');
    expect(readFileSync(ak, 'utf8')).toBe(`${OWNER}\n`);
    expect(statSync(ak).mode & 0o777).toBe(0o600);
    expect(existsSync(join(t, '.ssh', '.authorized_keys.ABC'))).toBe(false); // временных файлов не остаётся
  });

  it('без галок — только данные Perimeter и ключ приложения: проекты, Claude Code и docker остаются', () => {
    const t = home();
    const r = run(t, 'uninstall', ['0', '0', '0', '0', APP]);
    expect(r.code).toBe(0);
    expect(existsSync(join(t, '.perimeter'))).toBe(false);
    for (const kept of [join('projects', 'app', 'src', 'a.ts'), join('rag-toy', 'b.py'), join('.claude', 'projects', '1.jsonl'), join('.local', 'share', 'docker', 'img')]) expect(existsSync(join(t, kept))).toBe(true);
    expect(readFileSync(join(t, '.ssh', 'authorized_keys'), 'utf8')).toBe(`${OWNER}\n`);
  });

  it('ключа приложения в authorized_keys нет (или не передан) — файл не трогаем', () => {
    const t = home();
    expect(run(t, 'uninstall', ['0', '0', '0', '0', '-']).code).toBe(0);
    const t2 = home();
    writeFileSync(join(t2, '.ssh', 'authorized_keys'), `${OWNER}\n`);
    expect(run(t2, 'uninstall', ['0', '0', '0', '0', APP]).code).toBe(0);
    expect(readFileSync(join(t2, '.ssh', 'authorized_keys'), 'utf8')).toBe(`${OWNER}\n`);
  });
});
