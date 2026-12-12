// Сквозная живая проверка хоста движков без токенов и сети: настоящий Claude Code (CLI из Agent SDK, фабрика
// @perimeter/engine) в SessionDriver + настоящий хост + настоящий хаб + подставной шлюз вместо API; клиент — WSS,
// как у пульта. Команды идут путём продукта: клиент → хаб → канал → хост → движок; поток — обратно в журнал хаба.
// Запуск: npx tsx packages/engine-host/scripts/e2e-driver.ts   (временный HOME — настоящие ~/.claude не трогает)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

if (process.env['PERIMETER_E2E_HOME'] === undefined) {
  const home = mkdtempSync(join(tmpdir(), 'pm-e2e-driver-'));
  const r = spawnSync(process.execPath, [...process.execArgv, process.argv[1]!], {
    stdio: 'inherit',
    env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), PERIMETER_E2E_HOME: home },
  });
  rmSync(home, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}

const { default: WebSocket } = await import('ws');
const { startHub } = await import('@perimeter/hub');
const { sdkFactory } = await import('@perimeter/engine');
const { startEngineHost } = await import('../src/index.js');
type SessionSeed = import('../src/index.js').SessionSeed;
const { TestClient, until } = await import('../src/testkit.js');
const { startFakeGateway } = await import('../../supervisor/scripts/fake-gateway.js');

const home = process.env['PERIMETER_E2E_HOME']!;
const dir = join(home, '.perimeter');
const proj = join(home, 'proj');
mkdirSync(dir, { recursive: true });
mkdirSync(proj, { recursive: true });
writeFileSync(join(proj, 'a.txt'), 'hello\n');

// шлюзы: обычный ответ; сначала вызов Edit (карточка разрешения), потом текст; медленный первый ответ (рестарт хаба)
const gw = await startFakeGateway({ thinking: 'думаю над ответом' });
const gwPerm = await startFakeGateway({ script: (n) => (n === 1 ? { toolUse: { name: 'Edit', input: { file_path: join(proj, 'a.txt'), old_string: 'hello', new_string: 'hello world' } } } : { text: 'готово после правки' }) });
const gwSlow = await startFakeGateway({ script: () => ({ delayMs: 2500, text: 'медленный ответ' }) });

/** Фабрика движка как у владельца хоста: настоящий Claude Code через sdkFactory, окружение аккаунта — шлюз. */
const made: Array<{ resume: boolean; claudeSessionId?: string }> = [];
const factoryFor = (base: string) => (seed: SessionSeed) => {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'),
    ANTHROPIC_BASE_URL: base, ANTHROPIC_AUTH_TOKEN: 'fake',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  };
  return sdkFactory({ cwd: seed.cwd, model: 'glm-5.4', permissionMode: 'default', env, includePartialMessages: true });
};
let nextBase = gw.url;
const token = randomBytes(8).toString('hex');
const { host, url } = await startEngineHost({
  port: 0, token,
  driver: {
    factory: (seed) => { made.push({ resume: false }); return factoryFor(nextBase)(seed); },
    resumeFactory: (seed) => { made.push({ resume: true, claudeSessionId: seed.claudeSessionId }); return sdkFactory({
      cwd: seed.cwd, model: 'glm-5.4', permissionMode: 'default', resume: seed.claudeSessionId, includePartialMessages: true,
      env: { PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'), ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' },
    }); },
    onThinking: (sid, sig, text) => { thinking.push([sid, sig, text]); },
  },
});
const thinking: Array<[string, string, string]> = [];

const startHubFor = async () => startHub({ port: 0, feedsDir: dir, version: '0.0.0-e2e', engine: { url, token } });

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info: string) => { results.push([name, ok, info]); };
let hub = await startHubFor();
try {
  const c = await TestClient.open(hub.server.url);
  await c.hello();

  // 1. реплика → ответ настоящего Claude Code: элементы ленты, состояния, журнал
  nextBase = gw.url;
  let sid = String(((await c.cmd({ type: 'cmd:session.new', cwd: proj, model: 'glm-5.4' }))['data'] as { sessionId: string }).sessionId);
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
  await until('готова', () => hub.registry.summary(sid)?.state === 'idle', 20_000);
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' });
  await until('итог хода', () => c.of('event:turn.result').length === 1, 60_000);
  await until('свободна', () => hub.registry.summary(sid)?.state === 'idle', 20_000);
  check('реплика → ответ: настоящий Claude Code через хост и хаб',
    (c.items('user')[0]?.['data'] as { status?: string } | undefined)?.status === 'sent' && c.items('text').map((i) => (i['data'] as { text: string }).text).join('|') === 'ок' && c.items('turn').length === 1
      && (hub.registry.summary(sid)?.model ?? '') === 'glm-5.4',
    `user ${JSON.stringify(c.items('user')[0]?.['data'])}; text ${JSON.stringify(c.items('text').map((i) => (i['data'] as { text: string }).text))}; сводка ${JSON.stringify(hub.registry.summary(sid))}`);
  const init = c.of('event:session.init')[0];
  check('system/init дошёл: у сессии есть claudeSessionId для resume', typeof init?.['claudeSessionId'] === 'string' && (init['claudeSessionId'] as string).length > 8, `claudeSessionId ${String(init?.['claudeSessionId'])}`);
  check('размышления — в журнал хоста (onThinking)', thinking.some(([, , t]) => /думаю над ответом/.test(t)), JSON.stringify(thinking.slice(-1)));
  const lines = readFileSync(join(dir, `${sid}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  const seqs = lines.map((l) => l['seq'] as number);
  check('журнал хаба: seq без повторов и по порядку, каждая запись с источником', new Set(seqs).size === seqs.length && JSON.stringify(seqs) === JSON.stringify([...seqs].sort((a, b) => a - b)) && lines.filter((l) => l['t'] === 'e').every((l) => typeof l['x'] === 'string'), `${lines.length} записей`);

  // 2. карточка разрешения: настоящий canUseTool → карточка клиенту → «разрешить» → Edit исполняется
  nextBase = gwPerm.url;
  const sid2 = String(((await c.cmd({ type: 'cmd:session.new', cwd: proj, model: 'glm-5.4' }))['data'] as { sessionId: string }).sessionId);
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid2 });
  await until('готова', () => hub.registry.summary(sid2)?.state === 'idle', 20_000);
  await c.cmd({ type: 'cmd:message.send', sessionId: sid2, text: 'поправь a.txt' });
  await until('карточка', () => c.frames.some((f) => f['type'] === 'event:permission.request' && f['sessionId'] === sid2), 60_000);
  await until('ждёт разрешения', () => hub.registry.summary(sid2)?.state === 'waiting_permission', 10_000);
  const card = c.frames.find((f) => f['type'] === 'event:permission.request' && f['sessionId'] === sid2)!;
  const allowed = await c.cmd({ type: 'cmd:permission.respond', sessionId: sid2, requestId: card['requestId'], behavior: 'allow' });
  await until('итог хода с правкой', () => c.frames.filter((f) => f['type'] === 'event:turn.result' && f['sessionId'] === sid2).length === 1, 60_000);
  check('карточка разрешения: настоящего Edit — клиенту, «разрешить» через хаб — правка исполнена',
    allowed['ok'] === true && readFileSync(join(proj, 'a.txt'), 'utf8') === 'hello world\n' && c.items('text').some((i) => (i['data'] as { text: string }).text === 'готово после правки'),
    `toolName ${String(card['toolName'])}; a.txt ${JSON.stringify(readFileSync(join(proj, 'a.txt'), 'utf8'))}`);

  // 3. рестарт хаба посреди хода: процесс один, клиент с курсором догоняется
  nextBase = gwSlow.url;
  const sid3 = String(((await c.cmd({ type: 'cmd:session.new', cwd: proj, model: 'glm-5.4' }))['data'] as { sessionId: string }).sessionId);
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid3 });
  await until('готова', () => hub.registry.summary(sid3)?.state === 'idle', 20_000);
  const madeBefore = made.length; // процесс сессии уже поднят (session.new): дальше — ни одного нового
  await c.cmd({ type: 'cmd:message.send', sessionId: sid3, text: 'медленно' });
  const cursor = c.lastSeq(sid3);
  await new Promise((r) => setTimeout(r, 600));
  await hub.server.close();
  await new Promise((r) => setTimeout(r, 3500)); // ход (2,5 с на шлюзе) кончился без хаба
  hub = await startHubFor();
  const c2 = await TestClient.open(hub.server.url);
  await c2.hello();
  const ack = await c2.cmd({ type: 'cmd:session.subscribe', sessionId: sid3, since: cursor });
  await until('догон: итог хода', () => c2.of('event:turn.result').length === 1, 30_000);
  check('рестарт хаба посреди хода настоящего Claude Code: движок не перезапускался, клиент догоняется',
    made.length === madeBefore && (ack['data'] as { resume: { kind: string } }).resume.kind === 'catchup' && c2.items('turn').length === 1 && gwSlow.requests.filter((r) => r.path.endsWith('/v1/messages')).length === 1,
    `процессов поднято ${made.length - madeBefore}; resume ${(ack['data'] as { resume: { kind: string } }).resume.kind}; запросов к шлюзу ${gwSlow.requests.filter((r) => r.path.endsWith('/v1/messages')).length}`);

  // 4. стоп → wake: возобновление по claudeSessionId (resume настоящим CLI) — второй ход в той же сессии
  await c2.cmd({ type: 'cmd:session.stop', sessionId: sid3 });
  await until('dead', () => hub.registry.summary(sid3)?.state === 'dead', 10_000);
  const woken = await c2.cmd({ type: 'cmd:session.wake', sessionId: sid3 });
  await until('возобновлена', () => hub.registry.summary(sid3)?.state === 'idle', 30_000);
  await c2.cmd({ type: 'cmd:message.send', sessionId: sid3, text: 'ещё раз' });
  await until('второй ход', () => c2.frames.filter((f) => f['type'] === 'event:turn.result' && f['sessionId'] === sid3).length === 2, 60_000);
  await c2.shot(sid3); // догон с курсора несёт только новое: вся лента — снапшотом, как у окна
  check('stop → wake → реплика: возобновление настоящим CLI (resume по claudeSessionId)',
    (woken['data'] as { result: string }).result === 'woken' && made.at(-1)?.resume === true && typeof made.at(-1)?.claudeSessionId === 'string' && JSON.stringify(c2.items('user').map((i) => (i['data'] as { text: string }).text).sort()) === JSON.stringify(['ещё раз', 'медленно']),
    `${JSON.stringify(made.at(-1))}; реплики ${JSON.stringify(c2.items('user').map((i) => (i['data'] as { text: string }).text))}`);

  // 5. удаление
  const del = await c2.cmd({ type: 'cmd:session.delete', sessionId: sid3 });
  await until('удалена из реестра', () => hub.registry.summary(sid3) === undefined, 10_000);
  check('удаление сессии настоящего Claude Code: реестр, клиент, журнал', del['ok'] === true && c2.of('event:session.deleted').some((f) => f['sessionId'] === sid3) && !existsSync(join(dir, `${sid3}.jsonl`)) && readdirSync(join(home, '.claude', 'projects'), { recursive: true }).length >= 1,
    `ok ${String(del['ok'])}; файлов журнала ${readdirSync(dir).filter((f) => f.endsWith('.jsonl')).length}`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  await host.close();
  await hub.server.close();
  await gw.close(); await gwPerm.close(); await gwSlow.close();
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name} — ${info}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
