// Живой прогон харнесов двумя процессами (Э3-6): хост движков (host-main.ts) и хаб (hub-main.ts) — каждый своим процессом,
// Codex — поддельный app-server (scripts/fake-codex-app-server.mjs) через PERIMETER_CODEX_BIN, клиент — уровня 2 на
// настоящем сокете: cmd:harness.probe → способности и версии; cmd:session.new { harness: 'codex' } → паспорт нити до хода;
// реплика → ход → ответ; карточка → «разрешить» → итог; SIGTERM хоста → сессия остывшей в реестре, новый хост → wake → thread/resume.
// Запуск: npx tsx packages/engine-host/scripts/e2e-harness.ts   (временный HOME и папка данных; код выхода 0 — всё сошлось)
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TestClient, until } from '../src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const fake = join(repo, 'packages/engine-host/scripts/fake-codex-app-server.mjs');
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-harness-'));
const data = join(home, 'data');
const proj = join(home, 'proj');
mkdirSync(data, { recursive: true });
mkdirSync(proj, { recursive: true });

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});

const hostPort = await freePort();
const hubPort = await freePort();
const baseEnv = {
  PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8',
  PERIMETER_DATA: data, PERIMETER_IDLE_MS: '0',
  PERIMETER_CODEX_BIN: `node "${fake}"`, FAKE_CODEX_TICK_MS: '5',
  PERIMETER_GEMINI_BIN: '',
};
const children: ChildProcess[] = [];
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
  const started = await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/);
  host = started.proc;
  // строка харнесов хост печатает после «[host] канал» — дожидаем её, а не читаем наугад
  await until('хост перечислил харнесы', () => started.out().includes('[host] харнесы:'), 10000);
  check('хост поднялся и объявил харнесы (Codex — из PERIMETER_CODEX_BIN, Gemini — не установлен)', /\[host\] харнесы: .*\bCodex\b.*Gemini CLI \(не установлен\)/.test(started.out()), started.out().split('\n').find((l) => l.includes('[host] харнесы')) ?? '');
  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/)).proc;

  const c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  const ack = await c.hello();
  check('клиент уровня 2: ack hello объявляет возможность harness', ((ack['data'] as { features?: string[] }).features ?? []).includes('harness'), JSON.stringify((ack['data'] as { features?: string[] }).features));
  const probe = await c.cmd({ type: 'cmd:harness.probe' });
  const list = (probe['data'] as { harnesses?: Array<{ id: string; installed: boolean; version?: string }> }).harnesses ?? [];
  check('harness.probe: codex установлен, версия поддельного 0.174.0; gemini не установлен', probe['ok'] === true && list.find((h) => h.id === 'codex')?.installed === true && list.find((h) => h.id === 'codex')?.version === '0.174.0' && list.find((h) => h.id === 'gemini')?.installed === false, JSON.stringify(list.map((h) => [h.id, h.installed, h.version])));
  const unknown = await c.cmd({ type: 'cmd:session.new', harness: 'nope', cwd: proj });
  check('неизвестный харнес — UNKNOWN_HARNESS', unknown['code'] === 'UNKNOWN_HARNESS', String(unknown['message']));
  const made = await c.cmd({ type: 'cmd:session.new', harness: 'codex', name: 'Codex e2e', cwd: proj });
  check('session.new { harness: codex } — заведена', made['ok'] === true, JSON.stringify(made).slice(0, 120));
  const sid = String((made['data'] as { sessionId: string }).sessionId);
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
  await until('паспорт нити', () => c.of('event:session.init').some((f) => f['sessionId'] === sid), 30000);
  check('паспорт нити до хода: harness codex, claudeSessionId — id нити', c.of('event:session.init').some((f) => f['harness'] === 'codex' && typeof f['claudeSessionId'] === 'string'), JSON.stringify(c.of('event:session.init')[0]).slice(0, 160));
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Сделай обзор и патч' });
  await until('итог хода', () => c.of('event:turn.result').filter((f) => f['sessionId'] === sid).length === 1, 60000);
  const tools = c.items('tool').map((i) => (i['data'] as { tool: string }).tool);
  check('реплика → ход → ответ через два процесса: размышления, текст, shell, apply_patch, итог', c.items('text').length >= 1 && c.items('thinking').length >= 1 && tools.includes('shell') && tools.includes('apply_patch'), `text ${c.items('text').length} · thinking ${c.items('thinking').length} · tools ${JSON.stringify(tools)}`);
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Нужно разрешение на удаление dist' });
  await until('карточка', () => c.of('event:permission.request').some((f) => f['sessionId'] === sid), 30000);
  const card = c.of('event:permission.request').find((f) => f['sessionId'] === sid)!;
  const answered = await c.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: String(card['requestId']), behavior: 'allow', decision: 'acceptForSession' });
  await until('итог хода с карточкой', () => c.of('event:turn.result').filter((f) => f['sessionId'] === sid).length === 2, 30000);
  check('карточка с вариантами Codex → acceptForSession → ход доиграл, в ленте запись о решении', answered['ok'] === true && ((card['options'] as unknown[]) ?? []).length === 3 && c.items('permission').some((i) => (i['data'] as { behavior: string }).behavior === 'allow'), `${JSON.stringify(card['options'])} · ${JSON.stringify(answered['data'] ?? answered['code'])}`);

  // SIGTERM хосту: движки погашены, нить отписана; реестр на диске с harness и claudeSessionId; новый хост — wake → thread/resume
  await down(host, 'SIGKILL');
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  await until('сессия вернулась остывшей', async () => {
    const r = await c.cmd({ type: 'cmd:session.list' });
    return ((r['data'] as { sessions: Array<{ id: string; state: string; harness?: string }> }).sessions.some((s) => s.id === sid && s.state === 'dead' && s.harness === 'codex'));
  }, 30000);
  const mark = c.frames.length;
  const woken = await c.cmd({ type: 'cmd:session.wake', sessionId: sid });
  await until('возобновлена', () => c.frames.slice(mark).some((f) => f['sessionId'] === sid && f['type'] === 'event:session.state' && f['state'] === 'idle'), 30000);
  const journal = readFileSync(join(data, 'codex', 'default', 'fake-journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { dir: string; method?: string; params?: { threadId?: string } });
  check('новый хост: сессия codex остывшей из реестра, wake возродил нить (thread/resume того же id) — без потери истории', (woken['data'] as { result?: string })?.result === 'woken' && journal.filter((e) => e.dir === 'in' && e.method === 'thread/resume').length === 1 && journal.filter((e) => e.dir === 'in' && e.method === 'initialize').length === 2, `resume ${journal.filter((e) => e.method === 'thread/resume').length} · рукопожатий ${journal.filter((e) => e.method === 'initialize').length}`);
  check('stderr процессов харнесов — в журнале хоста с префиксом [codex]', /\[codex\] fake-codex-app-server/.test(started.out()), /\[codex\]/.test(started.out()) ? 'префикс [codex] в выводе хоста' : `вывод хоста: ${started.out().split('\n').filter((l) => /codex/i.test(l)).slice(0, 3).join(' | ')}`);
  c.close();
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  for (const p of children) await down(p, 'SIGKILL');
  rmSync(home, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
