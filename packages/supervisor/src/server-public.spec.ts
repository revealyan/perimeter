// Скрипт сервера, «публичный адрес» (23.12): `public <домен>` ставит Caddy (архив — из кэша стенда, sha256 сверяется
// с закреплённым), пишет Caddyfile (наружу только /hooks/*) и юнит perimeter-caddy, переменные слушателя — в юнит
// supervisor'а (перезапуск — только он), `status` отдаёт public=…; `public off` снимает. Всё во временной домашней папке
// (PERIMETER_SVC_HOME, XDG_CONFIG_HOME), systemctl/ss/curl/node — заглушки на PATH: настоящий systemd не трогается.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { POSIX, rmTmp, tmpDir } from '../../../test/fs.js';

const script = join(import.meta.dirname, '..', 'server', 'perimeter-server.sh');
const pins = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'deploy', 'v2', 'caddy.json'), 'utf8')) as { version: string; sha256: string };
/** Настоящий архив закреплённого Caddy — в кэше стенда (apps/web/scripts/fetch-caddy.mts); нет — полный прогон пропускается. */
const ARCHIVE = join(process.env['PERIMETER_STAND_CACHE'] ?? join(homedir(), '.cache/tmp/perimeter-stand'), 'caddy', `caddy_${pins.version}_linux_amd64.tar.gz`);
const dirs: string[] = [];
afterEach(async () => { for (const d of dirs.splice(0)) await rmTmp(d); });

/** Заглушки команд на PATH временной папки: systemctl пишет команды в журнал, ss — занятые порты, curl — код ответа, node — hello. */
function home(opts: { busy?: number[]; curlCode?: string } = {}): string {
  const t = tmpDir('pm-public-');
  dirs.push(t);
  const bin = join(t, 'bin');
  const cfg = join(t, '.config', 'systemd', 'user');
  const base = join(t, '.perimeter', 'server');
  for (const d of [bin, cfg, join(base, 'current'), join(base, '0.1.0-test', 'node', 'bin')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(base, 'current', 'start.sh'), '#!/bin/sh\n');
  writeFileSync(join(base, 'current', '.ok'), '0.1.0-test\n');
  // юнит supervisor'а «из установщика»: порт и ExecStart current/start.sh
  writeFileSync(join(cfg, 'perimeter.service'), [
    '[Unit]', 'Description=perimeter supervisor (Claude Code sessions)', '', '[Service]', 'Type=simple',
    `WorkingDirectory=${t}`, 'Environment=PERIMETER_PORT=8790', 'Environment=PERIMETER_HOST=127.0.0.1', 'Environment=PATH=/usr/local/bin:/usr/bin:/bin',
    `ExecStart=${base}/current/start.sh`, 'Restart=always', 'RestartSec=3', '', '[Install]', 'WantedBy=default.target', '',
  ].join('\n'));
  writeFileSync(join(base, '0.1.0-test', 'node', 'bin', 'node'), '#!/bin/sh\nprintf "0.1.0-test\\n0\\n"\n');
  symlinkSync('../0.1.0-test/node', join(base, 'current', 'node')); // как prepare: current/node → ../runtime/…
  writeFileSync(join(bin, 'systemctl'), `#!/bin/sh
[ "$1" = "--user" ] && shift
case "$1" in
  is-active) if [ -f "${cfg}/$2.service" ]; then echo active; else echo inactive; fi ;;
  *) echo "$*" >> "${t}/systemctl.log" ;;
esac
exit 0
`);
  writeFileSync(join(bin, 'ss'), `#!/bin/sh\n${(opts.busy ?? []).map((p) => `echo "LISTEN 0 128 127.0.0.1:${p} 0.0.0.0:*"`).join('\n')}\n`);
  writeFileSync(join(bin, 'curl'), `#!/bin/sh\nprintf '%s' '${opts.curlCode ?? '405'}'\n`);
  writeFileSync(join(bin, 'wget'), '#!/bin/sh\nexit 1\n');
  for (const f of ['systemctl', 'ss', 'curl', 'wget']) chmodSync(join(bin, f), 0o755);
  chmodSync(join(base, '0.1.0-test', 'node', 'bin', 'node'), 0o755);
  return t;
}

function run(t: string, cmd: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('sh', [script, cmd, ...args], {
    env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env['PATH'] ?? ''}`, HOME: t, PERIMETER_SVC_HOME: t, XDG_CONFIG_HOME: join(t, '.config'), ...env },
    encoding: 'utf8', timeout: 60_000,
  });
  const lines = `${r.stdout}${r.stderr}`.split(/\r?\n/).filter(Boolean);
  const kv: Record<string, string> = {};
  for (const l of lines) { const i = l.indexOf('='); if (i > 0 && /^[a-z_]+=/.test(l)) kv[l.slice(0, i)] = l.slice(i + 1); }
  return { code: r.status, lines, kv };
}
const user = process.env['USER'] ?? 'yan';
const systemctlLog = (t: string): string[] => (existsSync(join(t, 'systemctl.log')) ? readFileSync(join(t, 'systemctl.log'), 'utf8').split('\n').filter(Boolean) : []);

describe.skipIf(process.platform === 'win32')('perimeter-server.sh: публичный адрес (Caddy за /hooks/*)', () => {
  it('закрепление Caddy — как в deploy/v2/caddy.json (версия и sha256 в скрипте те же); caddyfile печатает шаблон с доменом и портом', () => {
    const text = readFileSync(script, 'utf8');
    expect(text).toContain(`CADDY_VERSION=${pins.version}`);
    expect(text).toContain(`CADDY_SHA256=${pins.sha256}`);
    const r = run(home(), 'caddyfile', ['Perimeter.Example', '8799']);
    expect(r.code).toBe(0);
    const out = r.lines.join('\n');
    expect(r.lines).toContain('perimeter.example {');
    expect(out).toContain('handle /hooks/* {\n\t\treverse_proxy 127.0.0.1:8799');
    expect(out).toContain('handle {\n\t\trespond 404');
    expect(out).toContain('admin off');
    expect(out).toContain('-Server');
    expect(out).not.toContain('__');
    expect(out).toContain('{$PERIMETER_CADDY_GLOBAL:}');
    // без аргументов — пример и порт по умолчанию
    expect(run(home(), 'caddyfile', []).lines.join('\n')).toContain('reverse_proxy 127.0.0.1:8797');
  });

  it('домен не годится / supervisor не установлен / без systemd-like — отказ словами', () => {
    const t = home();
    let r = run(t, 'public', ['Bad Domain!', user, '8790']);
    expect(r.code).not.toBe(0);
    expect(r.lines.at(-1)).toContain('не годится');
    r = run(t, 'public', ['https://x.example', user, '8790']);
    expect(r.code).not.toBe(0);
    const bare = home();
    rmSync(join(bare, '.perimeter', 'server', 'current'), { recursive: true, force: true });
    rmSync(join(bare, '.perimeter', 'server', '0.1.0-test'), { recursive: true, force: true });
    r = run(bare, 'public', ['perimeter.example', user, '8790']);
    expect(r.code).not.toBe(0);
    expect(r.lines.at(-1)).toContain('сначала «Установить»');
    // public off при выключенном — «не включён», код 0, ничего не делал
    r = run(t, 'public', ['off', user, '8790']);
    expect(r.code).toBe(0);
    expect(r.lines.at(-1)).toBe('публичный адрес не включён');
    expect(systemctlLog(t)).toEqual([]);
  });

  it('архив с чужой суммой не ставится: отказ словами, Caddyfile и юнит не записаны, переменные в юнит supervisor не попали', () => {
    const t = home();
    const bogus = join(t, 'bogus.tgz');
    writeFileSync(bogus, 'not caddy');
    const r = run(t, 'public', ['perimeter.example', user, '8790'], { PERIMETER_CADDY_TGZ: bogus });
    expect(r.code).not.toBe(0);
    expect(r.lines.at(-1)).toContain('контрольная сумма Caddy не совпала');
    expect(existsSync(join(t, '.perimeter', 'server', 'caddy', 'caddy'))).toBe(false);
    expect(existsSync(join(t, '.config', 'systemd', 'user', 'perimeter-caddy.service'))).toBe(false);
    expect(existsSync(join(t, '.perimeter', 'server', 'public.env'))).toBe(false);
    expect(readFileSync(join(t, '.config', 'systemd', 'user', 'perimeter.service'), 'utf8')).not.toContain('PERIMETER_HOOKS_');
    expect(existsSync(join(t, '.perimeter', 'server', 'caddy.tgz'))).toBe(false);
  });

  it.skipIf(!existsSync(ARCHIVE))('public <домен>: Caddy из настоящего архива (sha256 сходится), Caddyfile и юнит Caddy, PERIMETER_HOOKS_* в юнит supervisor, перезапуск только supervisor → затем Caddy; status → public=; public off снимает', () => {
    // заняты 8797 и 8798 → слушатель на 8799
    const t = home({ busy: [8797, 8798] });
    const base = join(t, '.perimeter', 'server');
    const cfg = join(t, '.config', 'systemd', 'user');
    const r = run(t, 'public', ['Perimeter.Example', user, '8790'], { PERIMETER_CADDY_TGZ: ARCHIVE });
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.lines.at(-1)).toBe('готово: публичный адрес https://perimeter.example — наружу только /hooks/*; вебхук GitHub: https://perimeter.example/hooks/github');
    expect(r.lines).toContain('публичный адрес отвечает: https://perimeter.example (сертификат получен, слушатель за Caddy)');
    expect(r.lines.some((l) => l.startsWith('ВНИМАНИЕ: Caddy не откроет 80/443'))).toBe(true); // режим пользователя без setcap
    expect(readFileSync(join(base, 'caddy', 'VERSION'), 'utf8').trim()).toBe(pins.version);
    if (POSIX) expect(((spawnSync('stat', ['-c', '%a', join(base, 'caddy', 'caddy')]).stdout ?? '').toString().trim())).toBe('755');
    const caddyfile = readFileSync(join(base, 'Caddyfile'), 'utf8');
    expect(caddyfile).toContain('perimeter.example {');
    expect(caddyfile).toContain('reverse_proxy 127.0.0.1:8799');
    expect(caddyfile).toContain('respond 404');
    expect(readFileSync(join(base, 'public.env'), 'utf8')).toBe('PERIMETER_PUBLIC_DOMAIN=perimeter.example\nPERIMETER_HOOKS_PORT=8799\n');
    const cunit = readFileSync(join(cfg, 'perimeter-caddy.service'), 'utf8');
    expect(cunit).toContain(`ExecStart=${base}/caddy/caddy run --config ${base}/Caddyfile --adapter caddyfile`);
    expect(cunit).toContain(`Environment=XDG_DATA_HOME=${base}/caddy-data/data`);
    expect(cunit).not.toContain('User='); // режим пользователя — служба самого пользователя
    expect(cunit).not.toContain('AmbientCapabilities');
    // юнит supervisor'а переписан: порт как был, переменные слушателя добавлены, прочие Environment= сохранены
    const unit = readFileSync(join(cfg, 'perimeter.service'), 'utf8');
    expect(unit).toContain('Environment=PERIMETER_PORT=8790');
    expect(unit).toContain('Environment=PERIMETER_HOOKS_PORT=8799');
    expect(unit).toContain('Environment=PERIMETER_HOOKS_URL=https://perimeter.example/hooks/github');
    expect(unit).toContain('Environment=PATH=/usr/local/bin:/usr/bin:/bin');
    // порядок команд systemd: supervisor перезапущен (и ответил) ДО старта Caddy; Caddy — enable + restart
    const log = systemctlLog(t);
    const restartSup = log.indexOf('restart perimeter');
    const restartCaddy = log.indexOf('restart perimeter-caddy');
    expect(restartSup).toBeGreaterThan(-1);
    expect(restartCaddy).toBeGreaterThan(restartSup);
    expect(log).toContain('daemon-reload');
    expect(log).toContain('enable perimeter-caddy');
    // status
    const st = run(t, 'status', [user, '8790']);
    expect(st.kv).toMatchObject({ public: 'perimeter.example', public_port: '8799', caddy: 'yes', caddy_active: 'active', unit_managed: 'yes', running: '0.1.0-test' });
    // повторный public с другим доменом: порт слушателя прежний (за ним уже стоит вебхук в GitHub)
    const again = run(t, 'public', ['a1b2c3.185.119.17.62.sslip.io', user, '8790'], { PERIMETER_CADDY_TGZ: ARCHIVE });
    expect(again.code, again.lines.join('\n')).toBe(0);
    expect(readFileSync(join(base, 'public.env'), 'utf8')).toContain('PERIMETER_HOOKS_PORT=8799');
    expect(readFileSync(join(base, 'Caddyfile'), 'utf8')).toContain('a1b2c3.185.119.17.62.sslip.io {');
    expect(readFileSync(join(cfg, 'perimeter.service'), 'utf8')).toContain('PERIMETER_HOOKS_URL=https://a1b2c3.185.119.17.62.sslip.io/hooks/github');
    // public off: служба Caddy остановлена и выключена, файлы убраны (бинарь остаётся), юнит supervisor — без слушателя
    const off = run(t, 'public', ['off', user, '8790']);
    expect(off.code, off.lines.join('\n')).toBe(0);
    expect(off.lines.at(-1)).toBe('готово: публичный адрес выключен — сокет supervisor\'а снова только за ssh-туннелем');
    expect(existsSync(join(cfg, 'perimeter-caddy.service'))).toBe(false);
    expect(existsSync(join(base, 'Caddyfile'))).toBe(false);
    expect(existsSync(join(base, 'public.env'))).toBe(false);
    expect(existsSync(join(base, 'caddy', 'caddy'))).toBe(true);
    const unit2 = readFileSync(join(cfg, 'perimeter.service'), 'utf8');
    expect(unit2).not.toContain('PERIMETER_HOOKS_');
    expect(unit2).toContain('Environment=PERIMETER_PORT=8790');
    const log2 = systemctlLog(t);
    expect(log2).toContain('stop perimeter-caddy');
    expect(log2).toContain('disable perimeter-caddy');
    const st2 = run(t, 'status', [user, '8790']);
    expect(st2.kv).toMatchObject({ public: '', public_port: '', caddy: 'yes', caddy_active: 'inactive' });
  });

  it('системный режим (root): юнит Caddy с User=<svc> и правом на 80/443 — только CAP_NET_BIND_SERVICE (по тексту скрипта; сам режим в спеке не запускается)', () => {
    const text = readFileSync(script, 'utf8');
    expect(text).toContain('AmbientCapabilities=CAP_NET_BIND_SERVICE\nCapabilityBoundingSet=CAP_NET_BIND_SERVICE');
    expect(text).toContain('"After=network-online.target $UNIT.service" "Wants=network-online.target $UNIT.service"');
    expect(text).toContain('"ProtectSystem=strict" "ReadWritePaths=$BASE/caddy-data"');
  });
});
