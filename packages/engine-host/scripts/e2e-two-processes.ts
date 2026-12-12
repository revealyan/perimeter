// Сквозная проверка двух процессов (срез 1, шаг 6): хаб и хост движков — каждый своим процессом
// (packages/hub/scripts/hub-main.ts, packages/engine-host/scripts/host-main.ts), в хосте настоящий Claude Code,
// шлюз — подставной, клиент — WSS.
//  - kill -9 хаба посреди хода: ход доходит до конца (хост его не замечает), хаб вернулся — клиент с курсором
//    догоняется, в журнале каждая запись одна;
//  - SIGTERM хосту: движки гаснут, хост вернулся — сессия остывшей из реестра на диске, wake возрождает настоящим CLI.
// Запуск: npx tsx packages/engine-host/scripts/e2e-two-processes.ts   (временный HOME и папка данных)
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { startFakeGateway } = await import('../../supervisor/scripts/fake-gateway.js');
const { TestClient, until } = await import('../src/testkit.js');

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-proc-'));
const data = join(home, 'data');
const proj = join(home, 'proj');
mkdirSync(data, { recursive: true });
mkdirSync(proj, { recursive: true });

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});

const gw = await startFakeGateway({ script: (n) => ({ delayMs: slow.has(n) ? 2500 : 0, text: `ответ #${n}` }) });
const slow = new Set<number>();
const mains = () => gw.requests.filter((r) => r.path.endsWith('/v1/messages') && r.tools.length > 0).length;
const nextSlow = () => slow.add(mains() + 1);

const hostPort = await freePort();
const hubPort = await freePort();
const baseEnv = {
  PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'),
  ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  PERIMETER_DATA: data, PERIMETER_IDLE_MS: '0',
};
const children: ChildProcess[] = [];
/** Поднять процесс и дождаться его строки готовности; возвращает накопленный вывод. */
const up = (script: string, env: Record<string, string>, ready: RegExp): Promise<{ proc: ChildProcess; out: () => string }> => {
  let text = '';
  const proc = spawn(process.execPath, [...process.execArgv, join(repo, script)], { env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(proc);
  for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { text += d.toString(); });
  return until(`${script}: готов`, () => ready.test(text), 60_000).then(() => ({ proc, out: () => text }));
};
const down = (proc: ChildProcess, signal: NodeJS.Signals): Promise<void> => new Promise((resolve) => {
  if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
  proc.once('exit', () => resolve());
  proc.kill(signal);
});

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info: string) => { results.push([name, ok, info]); };
let host: ChildProcess | null = null;
let hub: ChildProcess | null = null;
try {
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  const tokenOk = existsSync(join(data, 'host-token'));
  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/)).proc;
  check('два процесса поднялись: хост создал файл пароля канала, хаб прочитал его и подключился', tokenOk && existsSync(join(data, 'host-token')), `host-token ${String(tokenOk)}`);

  const c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  await c.hello();
  const sid = String(((await c.cmd({ type: 'cmd:session.new', cwd: proj, model: 'glm-5.4', permissionMode: 'acceptEdits' }))['data'] as { sessionId: string }).sessionId);
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
  await until('сессия готова', () => c.of('event:session.state').some((f) => f['sessionId'] === sid && f['state'] === 'idle'), 30_000);
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'быстро' });
  await until('ответ', () => c.of('event:turn.result').length === 1, 60_000);
  check('реплика через два процесса: настоящий Claude Code в хосте ответил, лента вернулась клиенту', c.items('text').length === 1 && c.items('user').length === 1, `text ${JSON.stringify(c.items('text').map((i) => (i['data'] as { text: string }).text))}`);

  // kill -9 хаба посреди медленного хода
  const before = mains();
  nextSlow();
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'медленно' });
  const cursor = c.lastSeq(sid);
  await new Promise((r) => setTimeout(r, 700));
  await down(hub, 'SIGKILL');
  // ответ шлюза (2,5 с) придёт и обработается уже без хаба; ход дойдёт до итога — записи ждут хост в буфере
  await new Promise((r) => setTimeout(r, 4500));
  check('kill -9 хаба посреди хода: хост ход не прерывал (запрос к шлюзу один, повтора нет)', mains() === before + 1, `запросов к шлюзу ${mains()} (было ${before})`);

  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/)).proc;
  const c2 = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  await c2.hello();
  const ack = await c2.cmd({ type: 'cmd:session.subscribe', sessionId: sid, since: cursor });
  await until('догон дошёл', () => c2.of('event:session.updated').length > 0 && c2.of('event:feed.sync').length >= 2, 30_000);
  await c2.shot(sid); // догон несёт элементы ленты (без дельт) и текущие факты; итог хода — элементом «ход»
  const file = join(data, 'feeds', `${sid}.jsonl`);
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  const seqs = lines.map((l) => l['seq'] as number);
  const assistant = lines.filter((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:message.assistant').length;
  check('хаб вернулся: клиент с курсором догоняется, итоги обоих ходов в ленте, в журнале каждая запись одна',
    (ack['data'] as { resume: { kind: string } }).resume.kind === 'catchup' && new Set(seqs).size === seqs.length && assistant === 2 && mains() === before + 1 && c2.items('turn').length === 2 && c2.items('text').length === 2,
    `resume ${(ack['data'] as { resume: { kind: string } }).resume.kind}; записей ${lines.length}; блоков агента ${assistant}; запросов к шлюзу ${mains()}; ходов в ленте ${c2.items('turn').length}`);

  // SIGTERM хосту: движки гаснут; реестр на диске; новый хост — сессия остывшая
  await down(host, 'SIGTERM');
  check('SIGTERM хосту: процесс вышел сам (движки погашены host.close())', host.exitCode === 0, `код ${String(host.exitCode)}`);
  const seeds = JSON.parse(readFileSync(join(data, 'sessions.json'), 'utf8')) as { sessions: Array<{ id: string; claudeSessionId?: string }> };
  check('реестр на диске: сессия с claudeSessionId', seeds.sessions.some((s) => s.id === sid && typeof s.claudeSessionId === 'string'), JSON.stringify(seeds.sessions.map((s) => [s.id === sid, typeof s.claudeSessionId])));
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  await until('сессия вернулась в реестр хаба остывшей', async () => {
    const r = await c2.cmd({ type: 'cmd:session.list' });
    return ((r['data'] as { sessions: Array<{ id: string; state: string }> }).sessions.some((s) => s.id === sid && s.state === 'dead'));
  }, 30_000);
  await c2.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
  const mark = c2.frames.length;
  const woken = await c2.cmd({ type: 'cmd:session.wake', sessionId: sid });
  await until('возобновлена', () => c2.frames.slice(mark).some((f) => f['type'] === 'event:session.state' && f['sessionId'] === sid && f['state'] === 'idle'), 60_000);
  check('новый хост при живом хабе: состояния нового воплощения доходят клиенту', c2.frames.slice(mark).some((f) => f['type'] === 'event:session.state' && f['state'] === 'initializing') && (woken['data'] as { result: string }).result === 'woken',
    `${String((woken['data'] as { result: string }).result)}; состояния ${JSON.stringify(c2.frames.slice(mark).filter((f) => f['type'] === 'event:session.state').map((f) => f['state']))}`);
  await c2.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'после рестарта хоста' });
  await until('ответ после рестарта хоста', () => c2.frames.slice(mark).filter((f) => f['type'] === 'event:turn.result' && f['sessionId'] === sid).length === 1, 60_000);
  check('новый хост: сессия остывшей из реестра, wake возродил настоящим CLI (resume), реплика отвечена',
    mains() === before + 2 && c2.frames.slice(mark).some((f) => f['type'] === 'event:feed.item' && (f['item'] as { kind: string; data: { text?: string } }).kind === 'user' && (f['item'] as { data: { text?: string } }).data.text === 'после рестарта хоста'),
    `запросов к шлюзу ${mains()} (было ${before}); реплика вторым воплощением хоста дошла`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  for (const p of children) await down(p, 'SIGKILL');
  await gw.close();
  rmSync(home, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name} — ${info}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
