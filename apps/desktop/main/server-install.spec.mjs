// Установщик supervisor'а по ssh (АДР 004): разбор статуса, план, итог; установка и откат — на поддельном ssh2-клиенте
// (что уходит на сервер, построчный ход, защита от двух установок разом).
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerInstaller, appKeyArg, parseStatus, parseUninstallPlan, planOf, publicOf, resultMessage, serviceUserArg, shq } from './server-install.mjs';

const FILES = ['supervisor.mjs', 'package.json', 'package-lock.json', 'manifest.json', 'server.env', 'perimeter-server.sh', 'start.sh', 'stdio-relay.mjs'];
const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fakeBundle(version = '0.1.0-aaaaaaaa') {
  const dir = mkdtempSync(join(tmpdir(), 'cc-inst-'));
  dirs.push(dir);
  for (const f of FILES) writeFileSync(join(dir, f), f === 'perimeter-server.sh' ? '#!/bin/sh\necho скрипт\n' : f);
  return { version, dir };
}

/** Поддельный ssh2-клиент: ответы на exec по правилам, запись sftp-загрузок. */
function fakeClient(rules) {
  const c = { execs: [], puts: [], ended: false };
  c.exec = (cmd, cb) => {
    const stream = new EventEmitter();
    stream.stderr = new EventEmitter();
    stream.end = (stdin) => {
      c.execs.push({ cmd, stdin });
      const rule = rules.find((r) => r.match.test(cmd)) ?? { out: '', code: 0 };
      setTimeout(() => {
        if (rule.out) stream.emit('data', Buffer.from(rule.out));
        if (rule.err) stream.stderr.emit('data', Buffer.from(rule.err));
        stream.emit('close', rule.code ?? 0);
      }, rule.delay ?? 0);
    };
    cb(undefined, stream);
  };
  c.sftp = (cb) => cb(undefined, {
    fastPut: (local, remote, done) => { c.puts.push({ local, remote }); done(); },
    end: () => undefined,
  });
  c.end = () => { c.ended = true; };
  return c;
}

const conn = { id: 'c-1', host: 'h', port: 22, user: 'root', remotePort: 8790, serviceUser: 'yan' };

describe('разбор статуса и план', () => {
  const text = 'mode=system\nssh_user=root\nsvc_user=yan\nsvc_home=/home/yan\narch=x86_64\nsystemd=yes\nunit=yes\nunit_user=yan\nunit_managed=yes\nactive=active\ncurrent=0.1.0-aaaaaaaa\nprevious=0.1.0-bbbbbbbb\nrunning=0.1.0-aaaaaaaa\nbusy=2\n';
  it('строки ключ=значение → статус', () => {
    expect(parseStatus(text)).toEqual({
      mode: 'system', sshUser: 'root', serviceUser: 'yan', serviceHome: '/home/yan', arch: 'x86_64', systemd: true, unit: true,
      unitUser: 'yan', managed: true, active: 'active', current: '0.1.0-aaaaaaaa', previous: '0.1.0-bbbbbbbb', running: '0.1.0-aaaaaaaa', busy: 2,
      packagesMissing: [], pkgManager: 'none', publicDomain: '', caddy: false, caddyActive: '',
    });
    expect(parseStatus('mode=user\nlinger=no\nbusy=\n')).toMatchObject({ mode: 'user', linger: 'no', busy: 0, managed: false });
    // публичный адрес (23.12): домен, порт слушателя, Caddy и его служба; старый скрипт строк не шлёт — выключен
    expect(parseStatus('public=perimeter.example\npublic_port=8797\ncaddy=yes\ncaddy_active=active\n')).toMatchObject({ publicDomain: 'perimeter.example', publicPort: 8797, caddy: true, caddyActive: 'active' });
    expect(parseStatus('public=\npublic_port=\ncaddy=no\ncaddy_active=inactive\n')).toMatchObject({ publicDomain: '', caddy: false, caddyActive: 'inactive' });
    expect(publicOf({})).toEqual({ publicDomain: '', publicPort: undefined, caddy: false, caddyActive: '' });
  });
  it('план: служба из исходников — установить; другая версия — обновить; та же — ок; та же, но молчит — перезапуск', () => {
    expect(planOf(parseStatus('unit=yes\nunit_managed=no\nrunning=0.1.0'), 'v1')).toBe('install');
    expect(planOf(parseStatus('unit=no'), 'v1')).toBe('install');
    expect(planOf(parseStatus('unit_managed=yes\ncurrent=v0\nrunning=v0'), 'v1')).toBe('update');
    expect(planOf(parseStatus('unit_managed=yes\ncurrent=v1\nrunning=v1'), 'v1')).toBe('ok');
    expect(planOf(parseStatus('unit_managed=yes\ncurrent=v1\nrunning='), 'v1')).toBe('restart');
  });
  it('итог — строка «ОШИБКА:» при неудаче, иначе последняя непустая', () => {
    expect(resultMessage(['ставлю…', 'ОШИБКА: npm ci не прошёл', ''], false)).toBe('npm ci не прошёл');
    expect(resultMessage(['ставлю…', 'готово: supervisor v1 отвечает', ''], true)).toBe('готово: supervisor v1 отвечает');
    expect(resultMessage([], true)).toBe('готово');
  });
  it('пользователь службы: под root — из подключения, иначе — сам ssh-пользователь; кавычки sh', () => {
    expect(serviceUserArg({ user: 'root', serviceUser: 'yan' })).toBe('yan');
    expect(serviceUserArg({ user: 'root' })).toBe('');
    expect(serviceUserArg({ user: 'dev', serviceUser: 'yan' })).toBe('dev');
    expect(shq("a'b c")).toBe(`'a'\\''b c'`);
  });
});

describe('ServerInstaller на поддельном ssh', () => {
  it('статус: скрипт уходит через stdin, аргументы — пользователь и порт; соединение закрывается', async () => {
    const b = fakeBundle();
    const c = fakeClient([{ match: /status/, out: 'mode=system\nunit=yes\nunit_managed=yes\ncurrent=0.1.0-aaaaaaaa\nrunning=0.1.0-aaaaaaaa\nprevious=0.1.0-bbbbbbbb\n' }]);
    const inst = new ServerInstaller({ getBundle: async () => b, connect: async () => c });
    const st = await inst.status(conn);
    expect(st).toMatchObject({ ok: true, appVersion: b.version, plan: 'ok', previous: '0.1.0-bbbbbbbb', installing: false });
    expect(c.execs[0].cmd).toMatch(/sh -c .*cat >"\$f".* sh 'status' 'yan' '8790'$/);
    expect(c.execs[0].stdin).toContain('echo скрипт');
    expect(c.ended).toBe(true);
  });

  it('установка: временная папка, все файлы сборки по sftp, install с папкой/пользователем/портом, ход построчно', async () => {
    const b = fakeBundle('0.1.0-cccccccc');
    const c = fakeClient([
      { match: /^mktemp/, out: '/tmp/perimeter-install.AbC123\n' },
      { match: /perimeter-server\.sh' install/, out: 'Node уже есть\nготово: supervisor 0.1.0-cccccccc отвечает\n', err: 'npm warn что-то\n' },
    ]);
    const inst = new ServerInstaller({ getBundle: async () => b, connect: async () => c });
    const lines = [];
    const r = await inst.install(conn, (l) => lines.push(l));
    expect(r).toEqual({ ok: true, version: '0.1.0-cccccccc', message: 'готово: supervisor 0.1.0-cccccccc отвечает' });
    expect(c.puts.map((p) => p.remote)).toEqual(FILES.map((f) => `/tmp/perimeter-install.AbC123/${f}`));
    const cmd = c.execs[1].cmd;
    expect(cmd).toContain(`sh '/tmp/perimeter-install.AbC123/perimeter-server.sh' install '/tmp/perimeter-install.AbC123' 'yan' '8790'`);
    expect(cmd).toContain(`rm -rf '/tmp/perimeter-install.AbC123'`);
    expect(lines).toEqual(expect.arrayContaining(['сборка 0.1.0-cccccccc', 'Node уже есть', 'npm warn что-то']));
  });

  it('неудача на сервере — итог из «ОШИБКА:»; странная временная папка — ничего не грузим', async () => {
    const b = fakeBundle();
    const bad = fakeClient([{ match: /^mktemp/, out: '/tmp/perimeter-install.X\n' }, { match: /install/, out: 'ОШИБКА: supervisor не запускается под root — укажите обычного пользователя\n', code: 1 }]);
    const r1 = await new ServerInstaller({ getBundle: async () => b, connect: async () => bad }).install({ ...conn, serviceUser: '' });
    expect(r1).toMatchObject({ ok: false, message: 'supervisor не запускается под root — укажите обычного пользователя' });
    const odd = fakeClient([{ match: /^mktemp/, out: '/home/x\n' }]);
    const r2 = await new ServerInstaller({ getBundle: async () => b, connect: async () => odd }).install(conn);
    expect(r2.ok).toBe(false);
    expect(odd.puts).toEqual([]);
  });

  it('вторая установка на тот же сервер, пока идёт первая, — отказ; откат — rollback через stdin', async () => {
    const b = fakeBundle();
    const c = fakeClient([{ match: /^mktemp/, out: '/tmp/perimeter-install.Q\n' }, { match: /install/, out: 'готово\n', delay: 50 }, { match: /rollback/, out: 'готово: supervisor 0.1.0-bbbbbbbb отвечает\n' }]);
    const inst = new ServerInstaller({ getBundle: async () => b, connect: async () => c });
    const first = inst.install(conn);
    expect(await inst.install(conn)).toEqual({ ok: false, message: 'установка на этот сервер уже идёт' });
    expect((await inst.status(conn)).installing).toBe(true);
    expect((await first).ok).toBe(true);
    const r = await inst.rollback(conn);
    expect(r).toEqual({ ok: true, message: 'готово: supervisor 0.1.0-bbbbbbbb отвечает' });
    expect(c.execs.at(-1).cmd).toMatch(/sh 'rollback' 'yan' '8790'$/);
  });

  it('чистка после себя: план разбирается и уходит uninstall-plan с ключом приложения; uninstall — флаги, сухой прогон, чужой ключ не передаётся', async () => {
    const text = [
      'mode=user', 'svc_user=yan', 'svc_home=/home/yan', 'systemd=yes', 'unit=yes', 'unit_managed=yes', 'active=active',
      'data=yes', 'data_bytes=1000', 'project=/home/yan/projects/app', 'project_skip=/etc', 'projects=1', 'projects_bytes=2000', 'projects_skipped=1',
      'claude_home=yes', 'claude_home_bytes=3000', 'docker_data=no', 'docker_bytes=0', 'app_key=yes', 'running=0.1.0-x', 'busy=0',
    ].join('\n');
    const p = parseUninstallPlan(text);
    expect(p).toMatchObject({
      mode: 'user', serviceUser: 'yan', serviceHome: '/home/yan', unit: true, managed: true, data: true, dataBytes: 1000,
      projects: 1, projectsBytes: 2000, projectPaths: ['/home/yan/projects/app'], projectSkipped: ['/etc'],
      claudeHome: true, claudeHomeBytes: 3000, dockerData: false, appKey: true, busy: 0,
    });
    expect(parseUninstallPlan('mode=system\nbusy=unknown')).toMatchObject({ mode: 'system', busy: null });

    const key = 'ssh-ed25519 AAAABBBB perimeter@pc';
    const c = fakeClient([
      { match: /uninstall-plan/, out: text },
      { match: /uninstall/, out: 'сухой прогон: удалить /home/yan/.perimeter\nготово: сухой прогон — ничего не удалено\n' },
      { match: /uninstall/, out: 'ОШИБКА: служба системная (ставили под root) — убрать её можно только тем же входом (root)\n' , code: 1 },
    ]);
    const inst = new ServerInstaller({ getBundle: async () => fakeBundle(), connect: async () => c });
    const plan = await inst.uninstallPlan(conn, key);
    expect(plan.ok).toBe(true);
    expect(plan.projectPaths).toEqual(['/home/yan/projects/app']);
    expect(c.execs[0].cmd).toMatch(/sh 'uninstall-plan' 'yan' '8790' 'ssh-ed25519 AAAABBBB perimeter@pc'$/);
    expect(c.ended).toBe(true);
    expect(await inst.uninstall(conn, { projects: true, dry: true, appKey: key })).toEqual({ ok: true, message: 'готово: сухой прогон — ничего не удалено' });
    expect(c.execs[1].cmd).toMatch(/sh 'uninstall' '1' '0' '0' '1' 'ssh-ed25519 AAAABBBB perimeter@pc' 'yan' '8790'$/);
    // ключ не той формы (или свой ключ владельца) на сервер не уходит; ошибка сервера — словами
    expect(appKeyArg('ssh-rsa AAAA own@pc; rm -rf /')).toBe('-');
    await inst.uninstall(conn, { appKey: 'ssh-rsa AAAA own@pc; rm -rf /' });
    expect(c.execs[2].cmd).toMatch(/sh 'uninstall' '0' '0' '0' '0' '-' 'yan' '8790'$/);
    const bad = fakeClient([{ match: /uninstall/, out: 'ОШИБКА: служба системная (ставили под root) — убрать её можно только тем же входом (root)\n', code: 1 }]);
    const inst2 = new ServerInstaller({ getBundle: async () => fakeBundle(), connect: async () => bad });
    expect(await inst2.uninstall(conn, { docker: true })).toEqual({ ok: false, message: 'служба системная (ставили под root) — убрать её можно только тем же входом (root)' });
    expect(bad.execs[0].cmd).toMatch(/sh 'uninstall' '0' '0' '1' '0' '-' 'yan' '8790'$/);
  });

  it('публичный адрес (23.12): publicEnable — свой домен чистится, sslip — <имя>.<ip>.sslip.io по адресу сервера (или запомненный); скрипту — public <домен> <пользователь> <порт>; publicDisable — public off; publicStatus — из статуса', async () => {
    const c = fakeClient([
      { match: /status/, out: 'mode=system\nunit_managed=yes\ncurrent=0.1.0-aaaaaaaa\nrunning=0.1.0-aaaaaaaa\npublic=\ncaddy=no\ncaddy_active=inactive\n' },
      { match: /'public' 'off'/, out: 'Caddy остановлен, юнит и Caddyfile убраны\nготово: публичный адрес выключен — сокет supervisor\'а снова только за ssh-туннелем\n' },
      { match: /'public' '/, out: 'Caddy 2.11.9 поставлен\nпубличный адрес отвечает: https://perimeter.example\nготово: публичный адрес https://perimeter.example — наружу только /hooks/*; вебхук GitHub: https://perimeter.example/hooks/github\n' },
    ]);
    const inst = new ServerInstaller({ getBundle: async () => fakeBundle(), connect: async () => c });
    // статус до включения: выключен
    expect(await inst.publicStatus(conn)).toMatchObject({ ok: true, publicDomain: '', caddy: false, caddyActive: 'inactive', managed: true });
    // свой домен: схема, путь, пробелы и регистр убираются; скрипту — 'public' 'домен' 'пользователь' 'порт' через stdin
    const r = await inst.publicEnable(conn, { domain: ' HTTPS://Perimeter.Example/hooks/github ' });
    expect(r).toEqual({ ok: true, message: 'готово: публичный адрес https://perimeter.example — наружу только /hooks/*; вебхук GitHub: https://perimeter.example/hooks/github', domain: 'perimeter.example' });
    expect(c.execs.at(-1).cmd).toMatch(/sh 'public' 'perimeter.example' 'yan' '8790'$/);
    expect(c.execs.at(-1).stdin).toContain('echo скрипт');
    // автоматический: по IP сервера — <имя>.<ip>.sslip.io (случайное имя — 6 hex), запомненный домен подключения важнее
    const s1 = await inst.publicEnable({ ...conn, host: '185.119.17.62' }, { sslip: true });
    expect(s1).toMatchObject({ ok: true });
    expect(s1.domain).toMatch(/^[0-9a-f]{6}\.185\.119\.17\.62\.sslip\.io$/);
    const s2 = await inst.publicEnable({ ...conn, host: '185.119.17.62', publicDomain: 'abc123.185.119.17.62.sslip.io' }, { sslip: true });
    expect(s2.domain).toBe('abc123.185.119.17.62.sslip.io');
    expect(c.execs.at(-1).cmd).toMatch(/sh 'public' 'abc123\.185\.119\.17\.62\.sslip\.io' 'yan' '8790'$/);
    // ни домена, ни адреса — отказ словами, на сервер ничего не ушло
    const before = c.execs.length;
    expect(await inst.publicEnable({ ...conn, host: 'мой сервер' }, { sslip: true })).toMatchObject({ ok: false, message: expect.stringContaining('не собрать автоматический адрес') });
    expect(await inst.publicEnable(conn, { domain: 'не домен!' })).toMatchObject({ ok: false, message: expect.stringContaining('домен не годится') });
    expect(c.execs.length).toBe(before);
    // выключить: public off
    expect(await inst.publicDisable(conn)).toEqual({ ok: true, message: 'готово: публичный адрес выключен — сокет supervisor\'а снова только за ssh-туннелем' });
    expect(c.execs.at(-1).cmd).toMatch(/sh 'public' 'off' 'yan' '8790'$/);
    // статус после (другой сервер с тем же подключением): домен, порт, Caddy и его служба
    const after = fakeClient([{ match: /status/, out: 'mode=system\nunit_managed=yes\ncurrent=0.1.0-aaaaaaaa\nrunning=0.1.0-aaaaaaaa\npublic=perimeter.example\npublic_port=8797\ncaddy=yes\ncaddy_active=active\n' }]);
    expect(await new ServerInstaller({ getBundle: async () => fakeBundle(), connect: async () => after }).publicStatus(conn)).toMatchObject({ ok: true, publicDomain: 'perimeter.example', publicPort: 8797, caddy: true, caddyActive: 'active', managed: true, plan: 'ok' });
    // статус не получен — ok=false словами
    expect(await new ServerInstaller({ getBundle: async () => fakeBundle(), connect: async () => { throw new Error('нет связи'); } }).publicStatus(conn)).toEqual({ ok: false, message: 'нет связи' });
    // две операции разом — вторая отказывает
    const slow = fakeClient([{ match: /public'/, out: 'готово\n', delay: 40 }]);
    const inst2 = new ServerInstaller({ getBundle: async () => fakeBundle(), connect: async () => slow });
    const first = inst2.publicEnable(conn, { domain: 'perimeter.example' });
    expect(await inst2.publicDisable(conn)).toEqual({ ok: false, message: 'на этом сервере уже идёт установка' });
    expect((await first).ok).toBe(true);
  });

  it('нет ssh — ошибка словами, не исключение', async () => {
    const inst = new ServerInstaller({ getBundle: async () => fakeBundle(), connect: async () => { throw new Error('ключ не подошёл — сервер не пустил'); } });
    expect(await inst.status(conn)).toEqual({ ok: false, message: 'ключ не подошёл — сервер не пустил' });
    expect(await inst.install(conn)).toEqual({ ok: false, message: 'ключ не подошёл — сервер не пустил' });
  });

  it('status разбирает недостающие пакеты; packages шлёт список скрипту', async () => {
    const st = parseStatus(['mode=system', 'packages_missing=git xvfb gcc', 'pkg_manager=apt'].join('\n'));
    expect(st.packagesMissing).toEqual(['git', 'xvfb', 'gcc']);
    expect(st.pkgManager).toBe('apt');
    const none = parseStatus('pkg_manager=none');
    expect(none.packagesMissing).toEqual([]);
    expect(none.pkgManager).toBe('none');

    const c2 = fakeClient([{ match: /packages/, out: 'ставлю пакеты: git xvfb\nготово: пакеты поставлены (git xvfb)\n' }]);
    const inst = new ServerInstaller({ getBundle: async () => fakeBundle(), connect: async () => c2 });
    const r = await inst.packages(conn, ['git', 'xvfb']);
    expect(r).toEqual({ ok: true, message: 'готово: пакеты поставлены (git xvfb)' });
    expect(c2.execs[0].cmd).toMatch(/sh 'packages' 'git' 'xvfb'$/);
  });
});
