// Живой прогон установщика v2 под настоящим root и systemd — то, что без root не проверить никак: install под
// служебным пользователем (создаётся установщиком), системные юниты в /etc/systemd/system, службы поднимает и
// перезапускает сам systemd (enable, Restart=always), прокси с AmbientCapabilities и песочницей юнита, окружение
// аккаунта 0600 и drop-in, pair из терминала root, повторная установка с доменом (данные на месте), rollback, таймер
// автообновления, uninstall. Рассчитан на CI ubuntu-latest (sudo без пароля); без sudo — пропуск с кодом 0
// (REQUIRE_ROOT_E2E=1 — пропуск считается провалом). На машине с настоящей системной установкой — отказывается.
// Запуск: npx tsx packages/hub/scripts/e2e-install-root.ts   (порты 8791/8792/8443, пользователь службы pv2e2e)
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get as httpsGet } from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { buildV2 } from '../../../deploy/v2/build.mjs';
import { CADDY_TGZ, fetchCaddy } from '../../../apps/web/scripts/fetch-caddy.mjs';
import { deviceFingerprint, exportDeviceKey, generateDeviceKey, parsePairLink, signDeviceNonce } from '@perimeter/protocol';

const SVC = 'pv2e2e';
const SVC_HOME = `/home/${SVC}`;
const BASE = `${SVC_HOME}/.perimeter-v2`;
const SHIM = `${BASE}/bin/perimeter-v2`;
const SYS = '/etc/systemd/system';
const HUB_PORT = 8792;
const HTTPS_PORT = 8443;
const DOMAIN = `localhost:${HTTPS_PORT}`;
const U = { host: 'perimeter-v2-host', hub: 'perimeter-v2-hub', proxy: 'perimeter-v2-proxy', update: 'perimeter-v2-update' };
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 60_000): Promise<void> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await test()) return; await sleep(1000); }
  throw new Error(`не дождался: ${what} за ${Math.round(ms / 1000)} с`);
};
const tail = (text: string, n = 3): string => text.trim().split('\n').slice(-n).join(' | ').slice(0, 300);
const kv = (text: string): Map<string, string> => new Map(text.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as [string, string]));

/** Команда от root (sudo без пароля; переменные — через env, чтобы не зависеть от setenv в sudoers). */
function sudo(args: string[], env: Record<string, string> = {}, timeoutMs = 15 * 60_000, user?: string): { code: number | null; text: string } {
  const kvs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const r = spawnSync('sudo', ['-n', ...(user ? ['-u', user] : []), ...(kvs.length ? ['env', ...kvs] : []), ...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, text: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const unit = (name: string): string | null => (existsSync(join(SYS, `${name}.service`)) ? readFileSync(join(SYS, `${name}.service`), 'utf8') : null);
const unitEnv = (text: string | null, key: string): string | undefined => text?.split('\n').find((l) => l.startsWith(`Environment=${key}=`))?.slice(key.length + 13);
const owner = (p: string): string => sudo(['stat', '-c', '%U', p]).text.trim();
const link = (p: string): string => sudo(['readlink', p]).text.trim();
/** Есть ли что-то по пути (домашняя папка пользователя службы обычному пользователю может быть закрыта) — от root. */
const there = (...expr: string[]): boolean => sudo(['test', ...expr]).code === 0;
const active = (name: string): string => sudo(['systemctl', 'is-active', name]).text.trim();
const enabled = (name: string): string => sudo(['systemctl', 'is-enabled', name]).text.trim();

/** Здоровье хаба: версия и число занятых сессий — той же проверкой, что у установщика. */
function hello(): { version: string; busy: number } | null {
  const p = spawnSync(process.execPath, ['-e', `
    const ws = new WebSocket("ws://127.0.0.1:${HUB_PORT}"); const busy = "creating initializing working waiting_permission waiting_input".split(" ");
    const t = setTimeout(() => process.exit(2), 4000); let version = "", listed = false;
    ws.onopen = () => ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: "h", type: "cmd:hello", proto: 2, lastSeq: {} }));
    ws.onmessage = (e) => { const f = JSON.parse(String(e.data));
      if (f.type === "event:hello") { version = f.server.version; return; }
      if (f.id === "h" && f.ok && !listed) { listed = true; ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: "l", type: "cmd:session.list" })); return; }
      if (f.id === "l") { console.log(version + "\\n" + ((f.data || {}).sessions || []).filter((s) => busy.includes(s.state)).length); clearTimeout(t); ws.close(); process.exit(0); } };
    ws.onerror = () => process.exit(1);`], { encoding: 'utf8' });
  const [version, n] = p.stdout.trim().split('\n');
  return version ? { version, busy: Number(n) } : null;
}
const httpsStatus = (path: string): Promise<number> => new Promise((resolve) => {
  httpsGet(`https://${DOMAIN}${path}`, { rejectUnauthorized: false, headers: { Host: DOMAIN } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', () => resolve(0));
});

// ─── условия прогона: sudo без пароля, systemd, чистая машина ───────────────────────────────────────────────────
const canSudo = spawnSync('sudo', ['-n', 'true']).status === 0;
const systemd = process.platform === 'linux' && spawnSync('ps', ['-p', '1', '-o', 'comm=']).stdout?.toString().trim() === 'systemd';
if (!canSudo || !systemd) {
  console.log(`ПРОПУСК: нужны linux с systemd и sudo без пароля (sudo: ${canSudo ? 'есть' : 'нет'}, systemd: ${systemd ? 'есть' : 'нет'}) — прогон живёт в CI (release-v2.yml)`);
  process.exit(process.env['REQUIRE_ROOT_E2E'] ? 1 : 0);
}
const foreign = unit(U.host);
if (foreign && !/^User=pv2e2e$/m.test(foreign)) {
  console.log(`ОТКАЗ: на этой машине уже стоит системный Perimeter v2 (${SYS}/${U.host}.service) — прогон только на чистой машине или в CI`);
  process.exit(1);
}
if (!existsSync(CADDY_TGZ)) await fetchCaddy();

const cache = join(homedir(), '.cache/tmp/perimeter-stand');
mkdirSync(cache, { recursive: true });
const T = mkdtempSync(join(cache, 'install-root-'));
let pairChild: ChildProcess | null = null;
process.on('exit', () => { if (pairChild && pairChild.exitCode === null) pairChild.kill('SIGKILL'); });
process.on('uncaughtException', (e) => { console.error('сценарий упал:', e); if (pairChild && pairChild.exitCode === null) pairChild.kill('SIGKILL'); process.exit(1); });

/** Сборка релиза (пульт — прод-сборка из первой; дальше та же папка). */
async function build(version: string): Promise<string> {
  const webDist = join(T, 'out', 'web-dist');
  const { dir } = await buildV2({ outRoot: join(T, 'out'), version, ...(existsSync(webDist) ? { webDist } : {}) }) as { dir: string };
  if (!existsSync(webDist)) cpSync(join(dir, 'web'), webDist, { recursive: true });
  return dir;
}
const installer = (stage: string, domain: string, envfile = '-'): { code: number | null; text: string } =>
  sudo(['sh', join(stage, 'perimeter-v2-server.sh'), 'install', stage, SVC, domain, envfile], { PERIMETER_CADDY_TGZ: CADDY_TGZ });
const shim = (...args: string[]): { code: number | null; text: string } => sudo([SHIM, ...args]);

try {
  // предыдущий прогон (пользовательский — в том же задании release-v2) глушит свой прокси на 8443: даём порту освободиться
  for (const port of [8791, HUB_PORT, HTTPS_PORT]) {
    await until(`порт ${port} свободен`, () => listening(port).length === 0, 30_000).catch(() => { throw new Error(`порт ${port} занят — на машине уже что-то работает (остановить по PID: ss -ltnp | grep ":${port} ")`); });
  }
  // остатки прошлого неудачного прогона на этой же машине: убрать тем, что уже стоит
  if (there('-x', SHIM) || foreign) { sudo(['systemctl', 'disable', '--now', 'perimeter-v2-host.service', 'perimeter-v2-hub.service', 'perimeter-v2-proxy.service', 'perimeter-v2-update.timer']); if (there('-x', SHIM)) shim('uninstall', '0', '0'); }
  if (spawnSync('getent', ['passwd', SVC]).status === 0) sudo(['userdel', '-r', SVC]);
  const first = await build('2.0.0-pre.1');
  check('релиз собран: бандлы, lock, установщик, шаблон прокси, пульт', ['hub.mjs', 'host.mjs', 'pair.mjs', 'update.mjs', 'package-lock.json', 'perimeter-v2-server.sh', 'Caddyfile', 'web/index.html'].every((f) => existsSync(join(first, f))), first);
  const account = join(T, 'account.env');
  writeFileSync(account, ['# прогон установщика под root', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1', ''].join('\n'), { mode: 0o600 });

  // ─── установка без домена: служебный пользователь создаётся, сцена копируется ему, службы поднимает systemd ───
  let r = installer(first, '-', account);
  check('install под root: создан пользователь службы, Node, npm ci, Caddy, юниты, хаб отвечает', r.code === 0 && /создан пользователь службы pv2e2e/.test(r.text) && /готово: Perimeter v2 2\.0\.0-pre\.1/.test(r.text), tail(r.text));
  check('каталог и данные принадлежат пользователю службы (root — только ссылки и юниты)', [BASE, `${BASE}/data`, `${BASE}/app`, `${BASE}/app/2.0.0-pre.1`, `${BASE}/runtime`, `${BASE}/current`].every((p) => owner(p) === SVC), [BASE, `${BASE}/data`, `${BASE}/app`, `${BASE}/current`].map((p) => `${p.slice(SVC_HOME.length)}:${owner(p)}`).join(' '));
  check('сцена не осталась в каталоге, окружение аккаунта — 0600 пользователя службы', there('!', '-e', `${BASE}/.stage`) && owner(`${BASE}/data/account.env`) === SVC && sudo(['stat', '-c', '%a', `${BASE}/data/account.env`]).text.trim() === '600');
  const host = unit(U.host); const hub = unit(U.hub);
  check('юниты системные: User=служебный пользователь, свои Node и бандлы, старт с multi-user.target, аккаунт — drop-in', !!host && !!hub && /^User=pv2e2e$/m.test(host) && /^ExecStart=.*\/current\/node\/bin\/node .*\/current\/host\.mjs$/m.test(host) && /^User=pv2e2e$/m.test(hub) && /^After=perimeter-v2-host\.service /m.test(hub) && /^WantedBy=multi-user\.target$/m.test(host) && unitEnv(hub, 'PERIMETER_VERSION') === '2.0.0-pre.1' && readFileSync(join(SYS, `${U.host}.service.d`, '90-account.conf'), 'utf8').includes('EnvironmentFile=/home/pv2e2e/.perimeter-v2/data/account.env'), [host, hub].map((t) => (t ?? '').split('\n').filter((l) => /^(User|ExecStart|After|WantedBy)=/.test(l)).join('; ')).join(' || ').slice(0, 260));
  check('прокси без домена не пишется, публичного адреса у хаба нет', unit(U.proxy) === null && unitEnv(hub, 'PERIMETER_PUBLIC_ORIGIN') === undefined);
  check('службы включены и работают от имени пользователя службы', [U.host, U.hub].every((u) => enabled(u) === 'enabled' && active(u) === 'active') && [U.host, U.hub].every((u) => spawnSync('ps', ['-o', 'user=', '-p', sudo(['systemctl', 'show', '-p', 'MainPID', '--value', u]).text.trim()]).stdout.toString().trim() === SVC), [U.host, U.hub].map((u) => `${u}: ${enabled(u)}/${active(u)}`).join(' '));
  check('хаб на 127.0.0.1 отвечает версией релиза, порты хоста и хаба только локальные', hello()?.version === '2.0.0-pre.1' && [8791, HUB_PORT].every((port) => listening(port).length > 0 && listening(port).every((a) => /^(127\.0\.0\.1|\[::1\]):\d+$/.test(a))), `8791: ${listening(8791).join(',') || '-'} · 8792: ${listening(HUB_PORT).join(',') || '-'}`);
  r = shim('status');
  const st = kv(r.text);
  check('perimeter-v2 status от root: системный режим, пользователь службы, версия, службы активны', r.code === 0 && st.get('mode') === 'system' && st.get('ssh_user') === 'root' && st.get('svc_user') === SVC && st.get('running') === '2.0.0-pre.1' && st.get('active_hub') === 'active' && st.get('active_host') === 'active' && st.get('unit_perimeter-v2-proxy') === 'no' && st.get('autoupdate') === 'off', tail(r.text, 16).slice(0, 260));
  r = sudo([SHIM, 'status'], { HOME: SVC_HOME }, 60_000, SVC);
  check('пользователь службы без root получает отказ с подсказкой (командует root)', r.code !== 0 && /sudo \/home\/pv2e2e\/\.perimeter-v2\/bin\/perimeter-v2 status/.test(r.text), tail(r.text, 1));
  r = sudo(['systemctl', 'kill', '-s', 'KILL', U.hub]);
  await until('хаб перезапущен systemd', () => hello()?.version === '2.0.0-pre.1', 30_000).catch(() => undefined);
  check('убитый процесс хаба systemd поднимает сам (Restart=always)', r.code === 0 && hello()?.version === '2.0.0-pre.1' && active(U.hub) === 'active', `is-active: ${active(U.hub)}`);

  // ─── установка с доменом: прокси на 8443 с AmbientCapabilities и песочницей, pair из терминала root ───
  r = installer(first, DOMAIN, account);
  const proxy = unit(U.proxy);
  check('install с доменом: прокси-юнит записан (пользователь службы, право на привилегированные порты), Caddyfile, proxy.env, публичный адрес хаба', r.code === 0 && !!proxy && /^User=pv2e2e$/m.test(proxy) && /^AmbientCapabilities=CAP_NET_BIND_SERVICE$/m.test(proxy) && /^NoNewPrivileges=true$/m.test(proxy) && /^ProtectSystem=strict$/m.test(proxy) && /^ReadWritePaths=\/home\/pv2e2e\/\.perimeter-v2$/m.test(proxy) && unitEnv(proxy, 'PERIMETER_DOMAIN') === DOMAIN && unitEnv(unit(U.hub), 'PERIMETER_PUBLIC_ORIGIN') === `https://${DOMAIN}` && sudo(['cat', `${BASE}/proxy.env`]).text.includes(`PERIMETER_DOMAIN=${DOMAIN}`) && owner(`${BASE}/Caddyfile`) === 'root', tail(r.text, 2));
  check('прокси работает от имени пользователя службы, включён, порт 8443 слушает он', enabled(U.proxy) === 'enabled' && active(U.proxy) === 'active' && spawnSync('ps', ['-o', 'user=', '-p', sudo(['systemctl', 'show', '-p', 'MainPID', '--value', U.proxy]).text.trim()]).stdout.toString().trim() === SVC, `${enabled(U.proxy)}/${active(U.proxy)}; журнал: ${sudo(['journalctl', '-u', U.proxy, '-n', '5', '--no-pager', '-o', 'cat']).text.trim().split('\n').slice(-2).join(' | ').slice(0, 240)}`);
  const certs = sudo(['find', `${BASE}/caddy/data`, '-name', '*.crt']).text.trim().split('\n').filter(Boolean);
  check('прокси в песочнице юнита выдал себе сертификат и записал его в свой каталог (ReadWritePaths)', certs.length > 0, certs[0]?.slice(SVC_HOME.length) ?? 'сертификатов нет');
  let code = 0;
  for (let i = 0; i < 30 && code !== 200; i++) { code = await httpsStatus('/pair'); if (code !== 200) await sleep(1000); }
  check('пульт отдаётся по HTTPS через прокси (/pair → статика)', code === 200, `HTTP ${code}`);
  const viaProxy = await new Promise<{ code: number; first: string }>((resolve) => {
    const w = new WebSocket(`wss://${DOMAIN}/ws`, { origin: `https://${DOMAIN}`, rejectUnauthorized: false });
    w.on('error', () => undefined);
    const t = setTimeout(() => resolve({ code: -1, first: '' }), 8000);
    w.on('message', (d) => { if (JSON.parse(String(d)).type === 'event:auth.challenge') { clearTimeout(t); w.on('close', (c) => resolve({ code: c, first: 'challenge' })); w.send(JSON.stringify({ v: 1, ts: Date.now(), id: 'h', type: 'cmd:hello', proto: 2, lastSeq: {} })); } });
  });
  check('сокет через прокси: вызов первым кадром, без ключа — 4401', viaProxy.first === 'challenge' && viaProxy.code === 4401, `код ${viaProxy.code}`);
  r = shim('link', '--json');
  check('perimeter-v2 link от root: ссылка с публичным адресом и код сверки', r.code === 0 && kv(r.text).get('pair.url')?.startsWith(`https://${DOMAIN}/pair#p=`) === true && /^\d{6}$/.test(kv(r.text).get('pair.code') ?? ''), tail(r.text, 2));

  // спаривание: pair ждёт подтверждения (--yes), устройство входит снаружи через прокси и TLS
  const phoneKeys = await generateDeviceKey();
  const pubkey = await exportDeviceKey(phoneKeys.publicKey);
  const fingerprint = await deviceFingerprint(pubkey);
  pairChild = spawn('sudo', ['-n', SHIM, 'pair', '--json', '--yes', 'Телефон владельца'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const pair = pairChild;
  const pairKv = new Map<string, string>();
  let pairText = '';
  pair.stdout!.on('data', (d: Buffer) => { pairText += d.toString(); for (const l of d.toString().split('\n')) { const i = l.indexOf('='); if (i > 0) pairKv.set(l.slice(0, i), l.slice(i + 1)); } });
  pair.stderr!.on('data', (d: Buffer) => { pairText += d.toString(); });
  // «close», а не «exit»: последние строки вывода приходят в поток после exit
  const pairDone = new Promise<number | null>((res) => pair.once('close', (code) => res(code)));
  await until('pair дал ссылку', () => pairKv.has('pair.url') || /error=/.test(pairText), 30_000).catch((e: unknown) => { throw new Error(`${(e as Error).message}; вывод pair: ${pairText.slice(0, 240)}`); });
  const ticket = parsePairLink(pairKv.get('pair.url') ?? '')!;
  check('perimeter-v2 pair от root: ссылка и код', pairKv.get('pair.url')?.startsWith(`https://${DOMAIN}/pair#p=`) === true && /^\d{6}$/.test(pairKv.get('pair.code') ?? ''), (pairKv.get('pair.code') ?? pairText).slice(0, 80));
  const external = new WebSocket(`wss://${DOMAIN}/ws`, { origin: `https://${DOMAIN}`, rejectUnauthorized: false });
  external.on('error', () => undefined);
  const joined = new Promise<Record<string, unknown>>((res) => {
    external.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      if (f['type'] === 'event:auth.challenge') external.send(JSON.stringify({ v: 1, ts: Date.now(), id: 'j', type: 'cmd:device.pair.join', pairId: ticket.pairId, secret: ticket.secret, pubkey, name: 'Телефон владельца', platform: 'iOS · Safari' }));
      if (f['id'] === 'j') res(f);
    });
  });
  check('внешнее устройство присоединилось по ссылке из терминала (через прокси и TLS)', (await joined)['ok'] === true);
  const pairCode = await pairDone;
  r = shim('devices', '--json');
  const regFile = `${BASE}/data/devices.json`;
  // хаб сливает записи реестра на диск окном коалесценции (200 мс) — ждём файл, а не ловим момент
  await until('реестр устройств записан на диск', () => there('-f', regFile), 10_000).catch(() => undefined);
  const pc = { code: pairCode, done: pairKv.get('pair.done'), origin: pairKv.get('pair.origin'), count: kv(r.text).get('devices.count'), platform: (kv(r.text).get('device') ?? '').includes('iOS · Safari'), reg: `${owner(regFile)}:${sudo(['stat', '-c', '%a', regFile]).text.trim()}` };
  check('подтверждено из терминала: устройство в реестре (файл пользователя службы, 0600), в списке с платформой', pc.code === 0 && pc.done === 'ok' && pc.origin === `https://${DOMAIN}` && pc.count === '1' && pc.platform && pc.reg === `${SVC}:600`, JSON.stringify(pc).slice(0, 260));
  external.close();

  // ─── новая версия и откат: обе установки с тем же доменом, данные и реестр на месте ───
  const second = await build('2.0.0-pre.2');
  r = installer(second, DOMAIN, account);
  check('install новой версии: current → pre.2, previous → pre.1, юниты переписаны, пульт на месте', r.code === 0 && link(`${BASE}/current`) === 'app/2.0.0-pre.2' && link(`${BASE}/previous`) === 'app/2.0.0-pre.1' && unitEnv(unit(U.hub), 'PERIMETER_VERSION') === '2.0.0-pre.2' && there('-f', `${BASE}/app/2.0.0-pre.2/web/index.html`), tail(r.text, 2));
  check('после обновления хаб отвечает новой версией, прокси работает, реестр устройств на месте', hello()?.version === '2.0.0-pre.2' && active(U.proxy) === 'active' && kv(shim('devices', '--json').text).get('devices.count') === '1');
  // приложение может попросить другого пользователя службы — на сервере, где v2 уже стоит, продолжаем под прежним;
  // та же версия заново: прежняя (для отката) остаётся — иначе повторный «обновить» сжигал путь отката
  r = sudo(['sh', join(second, 'perimeter-v2-server.sh'), 'install', second, 'pv2other', DOMAIN, '-'], { PERIMETER_CADDY_TGZ: CADDY_TGZ });
  check('install с другим пользователем службы не заводит вторую установку: продолжает под прежним, нового пользователя нет', r.code === 0 && /уже стоит под пользователем pv2e2e/.test(r.text) && /^User=pv2e2e$/m.test(unit(U.host) ?? '') && spawnSync('id', ['pv2other']).status !== 0, tail(r.text, 2));
  check('install той же версии заново: current и прежняя версия для отката на месте', link(`${BASE}/current`) === 'app/2.0.0-pre.2' && link(`${BASE}/previous`) === 'app/2.0.0-pre.1', `${link(`${BASE}/current`)} / ${link(`${BASE}/previous`)}`);
  r = shim('rollback');
  check('rollback: current → pre.1, previous → pre.2, юниты переписаны, домен и прокси на месте', r.code === 0 && link(`${BASE}/current`) === 'app/2.0.0-pre.1' && link(`${BASE}/previous`) === 'app/2.0.0-pre.2' && unitEnv(unit(U.hub), 'PERIMETER_VERSION') === '2.0.0-pre.1' && unitEnv(unit(U.hub), 'PERIMETER_PUBLIC_ORIGIN') === `https://${DOMAIN}` && unit(U.proxy) !== null, tail(r.text, 1));
  check('после отката хаб отвечает прежней версией, все три службы активны', hello()?.version === '2.0.0-pre.1' && [U.host, U.hub, U.proxy].every((u) => active(u) === 'active'), [U.host, U.hub, U.proxy].map(active).join(' '));

  // ─── автообновление: таймер и служба update от root ───
  r = shim('autoupdate', 'on');
  const timer = unit(U.update); const timerFile = join(SYS, `${U.update}.timer`);
  check('autoupdate on: таймер раз в час включён, служба update от root со сценарием установщика, статус — on', r.code === 0 && existsSync(timerFile) && /OnCalendar=hourly/.test(readFileSync(timerFile, 'utf8')) && enabled(`${U.update}.timer`) === 'enabled' && active(`${U.update}.timer`) === 'active' && !!timer && /^User=root$/m.test(timer) && /perimeter-v2-server\.sh update$/m.test(timer) && kv(shim('status').text).get('autoupdate') === 'on', `${enabled(`${U.update}.timer`)}/${active(`${U.update}.timer`)}; ${tail(r.text, 1)}`);
  r = shim('autoupdate', 'off');
  check('autoupdate off: таймер убран, статус — off', r.code === 0 && !existsSync(timerFile) && active(`${U.update}.timer`) === 'inactive' && kv(shim('status').text).get('autoupdate') === 'off', tail(r.text, 1));

  // ─── уход с сервера ───
  r = shim('uninstall-plan');
  const plan = kv(r.text);
  check('uninstall-plan: юниты, прокси, реестр устройств, что уйдёт всегда и что по флажку', r.code === 0 && plan.get(`unit_${U.host}`) === 'yes' && plan.get(`unit_${U.proxy}`) === 'yes' && plan.get('devices') === '1' && /always=/.test(r.text) && /optional=/.test(r.text), tail(r.text, 8).slice(0, 220));
  r = shim('uninstall', '0', '1');
  check('uninstall сухой: перечислил, ничего не тронул', r.code === 0 && /сухой прогон/.test(r.text) && active(U.hub) === 'active' && there('-d', `${BASE}/app`));
  await sleep(300);
  r = shim('uninstall', '0', '0');
  const left = spawnSync('ls', [SYS]).stdout.toString().split('\n').filter((f) => f.startsWith('perimeter-v2-'));
  check('uninstall: юниты, таймер и drop-in убраны, службы остановлены, каталога нет, пользователь службы оставлен', r.code === 0 && left.length === 0 && [U.host, U.hub, U.proxy, `${U.update}.timer`].every((u) => active(u) === 'inactive') && there('!', '-e', BASE) && /Perimeter v2 убран с сервера/.test(r.text) && /пользователь службы pv2e2e оставлен/.test(r.text), `${left.join(',')}; ${tail(r.text, 2)}`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  // что бы ни случилось — на машине не остаётся служб и пользователя прогона
  if (there('-x', SHIM)) { sudo(['systemctl', 'stop', 'perimeter-v2-proxy.service', 'perimeter-v2-hub.service', 'perimeter-v2-host.service', 'perimeter-v2-update.timer']); try { shim('uninstall', '0', '0'); } catch { /* уже нет */ } }
  sudo(['rm', '-f', `${SYS}/perimeter-v2-*.service`, `${SYS}/perimeter-v2-*.timer`]);
  sudo(['rm', '-rf', `${SYS}/perimeter-v2-host.service.d`]);
  sudo(['systemctl', 'daemon-reload']);
  if (spawnSync('getent', ['passwd', SVC]).status === 0) sudo(['userdel', '-r', SVC]);
  rmSync(T, { recursive: true, force: true });
}
for (const [name, ok, info] of results) if (!ok) console.log(`   ✗ ${name}${info ? ` — ${info}` : ''}`);
console.log(`папка прогона удалена: ${T}`);
process.exit(results.every((x) => x[1]) ? 0 : 1);

/** Кто слушает порт: столбец «Local Address:Port» (заголовок прочь). */
function listening(port: number): string[] { return spawnSync('ss', ['-ltn', `sport = :${port}`]).stdout.toString().trim().split('\n').slice(1).map((l) => l.trim().split(/\s+/)[3] ?? ''); }
