// Стенд «публичный адрес беты» (23.12): настоящий Caddy (бинарь кэша стенда — fetch-caddy.mts, версия и суммы
// закреплены в deploy/v2/caddy.json) с ТОЙ ЖЕ Caddyfile, что пишет установщик (`perimeter-server.sh caddyfile <домен>
// <порт>` — печать шаблона), tls internal на localhost:<порт> (стенд: без прав на 80-й и без системного хранилища
// доверия — PERIMETER_CADDY_GLOBAL='auto_https disable_redirects', как pair-shot.mts), прокси на слушатель вебхуков
// supervisor'а (GitHubHooks + сессия с подставной фабрикой). HTTPS-запросы с подписью HMAC и без — «всё сошлось».
// Всё на 127.0.0.1, останавливает себя по PID, код выхода 1 — что-то не сошлось. Прод не касается.
//   npx tsx apps/desktop/scripts/hooks-stand.mts [порт https=18443]
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CADDY_BIN, caddyReady, fetchCaddy } from '../../web/scripts/fetch-caddy.mjs';
import { SessionManager, type SessionCreateOptions } from '../../../packages/supervisor/src/session/manager.js';
import type { EngineHooks } from '../../../packages/supervisor/src/session/engine.js';
import type { SdkMsg, SdkUserInput } from '../../../packages/supervisor/src/session/types.js';
import { GitHubHooks, signHookBody } from '../../../packages/supervisor/src/hooks.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const HTTPS_PORT = Number(process.argv[2] ?? 18443);
const ORIGIN = `https://localhost:${HTTPS_PORT}`;
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : '/tmp', 'pm-hooks-stand-'));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let failed = false;
let passed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true; else passed++;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ` — ${detail}` : ''}`);
};
// слушает ли кто-то порт на loopback
const listening = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const until = async (what: string, test: () => Promise<unknown> | unknown, ms = 30_000): Promise<unknown> => {
  const end = Date.now() + ms;
  for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(200); }
};

// ─── процессы стенда ───
const procs: Array<{ name: string; proc: ChildProcess | null }> = [];
const stopAll = (): void => {
  for (const { name, proc } of procs.reverse()) {
    if (!proc || proc.exitCode !== null) continue;
    try { proc.kill('SIGTERM'); console.log(`   остановлен ${name} (pid ${proc.pid})`); } catch { /* уже вышел */ }
  }
};

/** Фабрика-мок: init; на каждую реплику — итог хода; тексты реплик — в inputs. */
function livingFactory(inputs: string[]): NonNullable<SessionCreateOptions['factory']> {
  return (input: AsyncIterable<SdkUserInput>, _hooks: EngineHooks) => {
    const received: SdkUserInput[] = [];
    let closed = false;
    void (async () => {
      for await (const x of input) { received.push(x); const c = x.message.content; inputs.push(typeof c === 'string' ? c : JSON.stringify(c)); }
    })().catch(() => undefined);
    return {
      [Symbol.asyncIterator]: async function* () {
        yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
        let n = 0;
        while (!closed) {
          while (received.length <= n) { if (closed) return; await sleep(5); }
          n++;
          yield { type: 'result', subtype: 'success', total_cost_usd: 0, num_turns: 1, duration_ms: 1 } as SdkMsg;
        }
      },
      interrupt: async () => undefined,
      close: async () => { closed = true; },
    };
  };
}

interface Resp { status: number; headers: Record<string, string | string[] | undefined>; body: string }
/** HTTPS-запрос как curl -k: сертификат локального центра Caddy не проверяем (как настоящий GitHub не поверил бы) — стенд. */
const req = (method: string, path: string, body = '', headers: Record<string, string> = {}): Promise<Resp> => new Promise((resolve, reject) => {
  const r = httpsRequest(`${ORIGIN}${path}`, { method, rejectUnauthorized: false, headers: { 'user-agent': 'curl/8.0 (stand)', ...(body ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {}), ...headers }, timeout: 8000 }, (res) => {
    const chunks: Buffer[] = [];
    res.on('data', (d: Buffer) => chunks.push(d));
    res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
  });
  r.on('timeout', () => r.destroy(new Error('таймаут')));
  r.on('error', reject);
  r.end(body);
});

try {
  // 1. слушатель вебхуков (как у службы: 127.0.0.1, порт свободный) + подписка сессии; URL — публичный адрес стенда
  const manager = new SessionManager(0);
  const inputs: string[] = [];
  manager.create({ id: '11111111-2222-4333-8444-555555555555', name: 'разработка', cwd: '/tmp/x', factory: livingFactory(inputs) });
  await sleep(50);
  const hooks = new GitHubHooks({ manager, port: 0, url: `${ORIGIN}/hooks/github`, log: () => undefined });
  const hooksPort = await hooks.start();
  if (hooksPort === null) throw new Error('слушатель вебхуков не поднялся');
  const sub = hooks.subscribe('11111111-2222-4333-8444-555555555555');
  if (!sub.ok) throw new Error(sub.error);
  const secret = 'secret' in sub.value.github ? sub.value.github.secret : '';
  console.log(`слушатель вебхуков: 127.0.0.1:${hooksPort} (секрет ${secret.length} знаков, показан один раз)`);

  // 2. Caddyfile — шаблон установщика (тот же файл, что writes `perimeter public`), домен стенда — localhost:<порт>
  const caddyfile = join(dir, 'Caddyfile');
  const rendered = execFileSync('sh', [join(repo, 'packages/supervisor/server/perimeter-server.sh'), 'caddyfile', `localhost:${HTTPS_PORT}`, String(hooksPort)], { encoding: 'utf8' });
  writeFileSync(caddyfile, rendered);
  check('Caddyfile — шаблон установщика (perimeter-server.sh caddyfile): домен и порт слушателя подставлены', rendered.includes(`localhost:${HTTPS_PORT} {`) && rendered.includes(`reverse_proxy 127.0.0.1:${hooksPort}`) && !rendered.includes('__'));
  check('наружу только /hooks/*: handle /hooks/* → reverse_proxy, остальное — respond 404', rendered.includes('handle /hooks/* {') && rendered.includes('respond 404') && rendered.includes('admin off'));

  // 3. настоящий Caddy: бинарь кэша стенда (две контрольные суммы — при загрузке), tls internal для localhost, без 80-го
  const caddyBin = caddyReady() ? CADDY_BIN : await fetchCaddy();
  const version = execFileSync(caddyBin, ['version'], { encoding: 'utf8' }).split('\n')[0]?.trim() ?? '?';
  const caddyHome = join(dir, 'caddy-home');
  for (const d of ['data', 'config', 'cache', 'home']) mkdirSync(join(caddyHome, d), { recursive: true });
  let caddyLog = '';
  const caddy: ChildProcess = spawn(caddyBin, ['run', '--config', caddyfile, '--adapter', 'caddyfile'], {
    cwd: dir,
    env: { ...process.env, HOME: join(caddyHome, 'home'), XDG_DATA_HOME: join(caddyHome, 'data'), XDG_CONFIG_HOME: join(caddyHome, 'config'), XDG_CACHE_HOME: join(caddyHome, 'cache'), PERIMETER_CADDY_GLOBAL: 'auto_https disable_redirects' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push({ name: 'caddy', proc: caddy });
  caddy.stdout?.setEncoding('utf8');
  caddy.stderr?.setEncoding('utf8');
  caddy.stdout?.on('data', (d: string) => { caddyLog = (caddyLog + d).slice(-8000); });
  caddy.stderr?.on('data', (d: string) => { caddyLog = (caddyLog + d).slice(-8000); });
  await until(`Caddy на ${HTTPS_PORT}`, () => listening(HTTPS_PORT), 20_000).catch((e: unknown) => { throw new Error(`${(e as Error).message}; журнал Caddy: ${caddyLog.split('\n').filter((l) => /error|warn/i.test(l)).slice(-4).join(' | ').slice(0, 600) || caddyLog.slice(-400)}`); });
  check(`настоящий Caddy поднялся (${version}) с TLS на localhost:${HTTPS_PORT}, 80-й порт не занят`, !(await listening(80)));

  // 4. запросы через Caddy → слушатель
  const root = await req('GET', '/');
  check('GET / → 404 от Caddy (наружу только /hooks/*)', root.status === 404, `${root.status}`);
  const other = await req('GET', '/hooks/other');
  check('GET /hooks/other → 404 (слушатель знает только /hooks/github)', other.status === 404, `${other.status}`);
  const wsTry = await req('GET', '/ws');
  check('GET /ws → 404: сокет supervisor\'а наружу не смотрит', wsTry.status === 404, `${wsTry.status}`);
  const get = await req('GET', '/hooks/github');
  check('GET /hooks/github (без подписи, curl-подобно) → 405: за Caddy отвечает слушатель, а не Caddy', get.status === 405, `${get.status} ${get.body}`);
  const noSig = await req('POST', '/hooks/github', JSON.stringify({ zen: 'ok' }), { 'x-github-event': 'ping' });
  check('POST без X-Hub-Signature-256 → 401', noSig.status === 401, `${noSig.status}`);
  const badSig = await req('POST', '/hooks/github', JSON.stringify({ zen: 'ok' }), { 'x-github-event': 'ping', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) });
  check('POST с неверной подписью → 401', badSig.status === 401, `${badSig.status}`);
  const pingBody = JSON.stringify({ zen: 'ok', hook: { name: 'web' }, repository: { full_name: 'revealyan/perimeter' } });
  const ping = await req('POST', '/hooks/github', pingBody, { 'x-github-event': 'ping', 'x-github-delivery': 'stand-1', 'x-hub-signature-256': signHookBody(secret, pingBody) });
  check('POST ping с верной подписью HMAC-SHA256 → 200', ping.status === 200, `${ping.status} ${ping.body}`);
  const pushBody = JSON.stringify({ ref: 'refs/heads/main', size: 2, pusher: { name: 'yan' }, commits: [{ id: 'a1b2c3d'.padEnd(40, '0'), message: 'публичный адрес: Caddy за /hooks/*', author: { name: 'Yan' } }, { id: 'f'.repeat(40), message: 'hooks.ts: слушатель', author: { name: 'Yan' } }], repository: { full_name: 'revealyan/perimeter' }, compare: 'https://github.com/revealyan/perimeter/compare/x...y' });
  const push = await req('POST', '/hooks/github', pushBody, { 'x-github-event': 'push', 'x-github-delivery': 'stand-2', 'x-hub-signature-256': signHookBody(secret, pushBody) });
  check('POST push с верной подписью → 200', push.status === 200, `${push.status} ${push.body}`);
  const dup = await req('POST', '/hooks/github', pushBody, { 'x-github-event': 'push', 'x-github-delivery': 'stand-2', 'x-hub-signature-256': signHookBody(secret, pushBody) });
  check('повтор доставки (тот же X-GitHub-Delivery) → 200 duplicate, второй реплики не будет', dup.status === 200 && /"duplicate":true/.test(dup.body), `${dup.status} ${dup.body}`);
  const sec = root.headers;
  check('заголовки безопасности от Caddy: без Server, HSTS, nosniff', sec['server'] === undefined && String(sec['strict-transport-security']).includes('max-age=31536000') && sec['x-content-type-options'] === 'nosniff', JSON.stringify({ server: sec['server'], hsts: sec['strict-transport-security'] }));
  // запрос настоящим curl (если есть) — как в подсказке установщику
  if (spawnSync('curl', ['--version']).status === 0) {
    const code = execFileSync('curl', ['-k', '-s', '-o', '/dev/null', '-w', '%{http_code}', `${ORIGIN}/hooks/github`], { encoding: 'utf8' }).trim();
    check('curl -k GET /hooks/github → 405', code === '405', code);
  }
  // 5. реплики дошли до сессии (фабрика получила)
  await until('обе реплики в сессии', () => inputs.length >= 2, 10_000).catch(() => undefined);
  check('реплики в сессию: [github · ping] и [github · push · main] (через Caddy → слушатель → manager.send internal)', inputs[0]?.startsWith('[github · ping]') === true && inputs[1]?.startsWith('[github · push · main]') === true && inputs[1]?.includes('2 коммита от yan:') === true, JSON.stringify(inputs.map((t) => t.split('\n')[0])));
  check('ping учтён в подписке (pingedAt)', hooks.get()?.pingedAt !== undefined);
  await sleep(300);
  check('Caddy не ругался в журнал', !/[" ]error[" ]|level":"error"/.test(caddyLog), caddyLog.split('\n').filter((l) => /error/i.test(l)).slice(0, 2).join(' | ').slice(0, 300));
  check('прод-порт 8790 стенд не трогал: слушатель только на свободном порту loopback', hooksPort !== 8790 && hooks.listening === hooksPort);
  // отписка: слушатель пуст — за Caddy теперь 404 на всё
  hooks.unsubscribe();
  const off = await req('POST', '/hooks/github', pingBody, { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(secret, pingBody) });
  check('после отписки слушатель «пустой»: POST с прежним секретом → 404', off.status === 404, `${off.status}`);
  await hooks.stop();
  caddy.kill('SIGTERM');
  await sleep(500);
} catch (e) {
  failed = true;
  console.log(`FAIL  стенд упал: ${(e as Error).message}`);
} finally {
  stopAll();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `не сошлось: ${passed} проверок прошло, есть провалы` : `всё сошлось: ${passed} проверок`);
process.exit(failed ? 1 : 0);
