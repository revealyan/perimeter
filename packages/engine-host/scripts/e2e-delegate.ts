// Живой прогон делегирования (этап 3.5, ЭП-1) двумя процессами: хаб (packages/hub/scripts/hub-main.ts) и хост движков
// (packages/engine-host/scripts/host-main.ts) — в хосте НАСТОЯЩИЙ Claude Code, API — подставной шлюз (fake-gateway):
// модель «вызывает» mcp__perimeter__delegate_to_agent по-настоящему (stop_reason tool_use), in-process MCP-сервер SDK
// зовёт обработчик драйвера, воркер — вторая настоящая сессия, её ответ возвращается родителю внутренней репликой.
// Проверки: настройки cmd:delegate.settings (файл delegate.json), инструмент в списке tools запроса родителя, карточка
// «Разрешить делегирование» → allow, session.created с agentOf/parentSessionId, tool_result «запущен», ход воркера,
// итог родителю (лента и следующий запрос родителя в шлюз), аккаунт с delegate: false — инструмента нет, реестр на диске.
// Запуск: npx tsx packages/engine-host/scripts/e2e-delegate.ts   (временный HOME и папка данных; всё убирается)
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { startFakeGateway } = await import('../../supervisor/scripts/fake-gateway.js');
const { TestClient, until } = await import('../src/testkit.js');
type Client = Awaited<ReturnType<typeof TestClient.open>>;
type Item = Record<string, unknown>;
const dataOf = (i: Item): Record<string, unknown> => i['data'] as Record<string, unknown>;

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-delegate-'));
const data = join(home, 'data');
const proj = join(home, 'proj');
mkdirSync(data, { recursive: true });
mkdirSync(proj, { recursive: true });
writeFileSync(join(proj, 'a.txt'), 'hello\n');
// реестр профилей: yan (делегирует), kodex (delegate: false); env-файлов нет — аккаунт один, окружение процесса хоста
writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'yan' }, { name: 'zai', displayName: 'z.ai · GLM' }, { name: 'kodex', delegate: false }] }));

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});

/** Кто спрашивает шлюз: родитель получает от нас «делегируй…», воркер — задачу «сделай обзор…», кодекс-сессия — «просто ответ». */
const who = (body: Record<string, unknown>): 'parent' | 'worker' | 'other' => {
  const first = (body['messages'] as Array<{ content: unknown }> | undefined)?.[0]?.content;
  const text = typeof first === 'string' ? first : Array.isArray(first) ? first.map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : '')).join('') : '';
  if (text.includes('делегируй обзор')) return 'parent';
  if (text.includes('сделай обзор')) return 'worker';
  return 'other';
};
const TOOL = 'mcp__perimeter__delegate_to_agent';
const gw = await startFakeGateway({
  script: (n, body) => {
    const kind = who(body);
    if (kind === 'parent') {
      const last = (body['messages'] as Array<{ content: unknown }>).at(-1)?.content;
      const lastText = typeof last === 'string' ? last : JSON.stringify(last ?? '');
      if (lastText.includes('[воркер')) return { text: 'итог воркера получил, спасибо' }; // ход после внутренней реплики
      if (lastText.includes('tool_result')) return { text: 'делегировал, жду результат' };
      return { toolUse: { name: TOOL, input: { prompt: 'сделай обзор папки и ответь текстом', name: 'ремонт' } } };
    }
    if (kind === 'worker') return { text: 'обзор готов: три панели, всё живое' };
    return { text: 'ок' };
  },
});

const hostPort = await freePort();
const hubPort = await freePort();
const baseEnv = {
  PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'),
  ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  PERIMETER_DATA: data, PERIMETER_IDLE_MS: '0',
};
const children: ChildProcess[] = [];
let hostOut = '';
/** Поднять процесс и дождаться его строки готовности; возвращает накопленный вывод. */
const up = (script: string, env: Record<string, string>, ready: RegExp): Promise<{ proc: ChildProcess; out: () => string }> => {
  let text = '';
  const proc = spawn(process.execPath, [...process.execArgv, join(repo, script)], { env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(proc);
  for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { text += d.toString(); });
  if (script.endsWith('host-main.ts')) for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { hostOut += d.toString(); });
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
let c: Client | null = null;
try {
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/)).proc;
  check('два процесса поднялись; хост объявил сабагентов включёнными (настройки «как у родителя», без файла)', /\[host\] сабагенты: включены · аккаунт как у родителя · режим как у родителя/.test(hostOut), hostOut.split('\n').find((l) => l.includes('сабагенты')) ?? '');

  c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  await c.hello();
  // 1. настройки сабагентов — маршрутом хоста через хаб, форма беты
  const got = await c.cmd({ type: 'cmd:delegate.settings' });
  const set = await c.cmd({ type: 'cmd:delegate.settings.set', account: 'zai', mode: 'acceptEdits' });
  const back = await c.cmd({ type: 'cmd:delegate.settings.set', account: null, mode: null });
  const bad = await c.cmd({ type: 'cmd:delegate.settings.set', mode: 'nope' });
  const prefsFile = join(data, 'delegate.json');
  const onDisk = existsSync(prefsFile) ? JSON.parse(readFileSync(prefsFile, 'utf8')) : null;
  check('cmd:delegate.settings / .set через хаб: ack формы беты, файл delegate.json, неизвестный режим — err BAD_MODE',
    JSON.stringify(got['data']) === JSON.stringify({ account: null, mode: null }) && JSON.stringify(set['data']) === JSON.stringify({ account: 'zai', mode: 'acceptEdits' })
    && JSON.stringify(back['data']) === JSON.stringify({ account: null, mode: null }) && bad['ok'] === false && bad['code'] === 'BAD_MODE' && JSON.stringify(onDisk) === JSON.stringify({ account: null, mode: null }),
    `${JSON.stringify(got['data'])} → ${JSON.stringify(set['data'])} → ${JSON.stringify(back['data'])}; ${String(bad['code'])}; файл ${JSON.stringify(onDisk)}`);

  // 2. родитель (профиль yan, режим default → карточка) — настоящий Claude Code видит инструмент и вызывает его
  const sid = String(((await c.cmd({ type: 'cmd:session.new', cwd: proj, model: 'glm-5.4', permissionMode: 'default', profile: 'yan', name: 'главная' }))['data'] as { sessionId: string }).sessionId);
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
  await until('родитель готов', () => c!.of('event:session.state').some((f) => f['sessionId'] === sid && f['state'] === 'idle'), 60_000);
  const mainsBefore = gw.requests.length;
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'делегируй обзор папки субагенту' });
  // карточка «Разрешить делегирование» (always_ask: режим default) → разрешаем
  await until('карточка делегирования', () => c!.of('event:permission.request').some((f) => f['toolName'] === TOOL), 60_000);
  const card = c.of('event:permission.request').find((f) => f['toolName'] === TOOL)!;
  // MCP-инструменты SDK-сервера Claude Code может держать за tool search (в теле запроса их имени нет) — признак
  // установки: паспорт сессии (event:session.init) с сервером perimeter connected; вызов доказывает tool_use + карточка
  const init = c.of('event:session.init').find((f) => f['sessionId'] === sid)!;
  const mcpServers = init['mcpServers'] as Array<{ name: string; status: string }>;
  const parentReq = gw.requests.slice(mainsBefore).find((r) => who(r.body) === 'parent');
  check('настоящий Claude Code получил инструмент: сервер perimeter connected в паспорте сессии, модель вызвала его (tool_use) — карточка с kind mcp и вводом задачи',
    mcpServers.some((m) => m.name === 'perimeter' && m.status === 'connected') && card['kind'] === 'mcp' && JSON.stringify(card['input']).includes('сделай обзор папки'),
    `mcp_servers ${JSON.stringify(mcpServers)}; tools в запросе ${parentReq?.tools.length} (${String(parentReq?.tools.filter((t) => /search|mcp__|Task/i.test(t)).join(','))}); карточка ${String(card['kind'])} ${JSON.stringify(card['input'])}`);
  const answered = await c.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: card['requestId'], behavior: 'allow' });
  check('карточка отвечена allow', answered['ok'] === true, JSON.stringify(answered));

  // 3. воркер создан: session.created с agentOf/parentSessionId, та же папка (вне git → read-only), тот же профиль
  await until('воркер заведён', () => c!.of('event:session.created').some((f) => (f['session'] as Record<string, unknown>)['agentOf'] === 'delegate_to_agent'), 30_000);
  const made = c.of('event:session.created').map((f) => f['session'] as Record<string, unknown>).find((s) => s['agentOf'] === 'delegate_to_agent')!;
  const childId = String(made['id']);
  const list = (await c.cmd({ type: 'cmd:session.list' }))['data'] as { sessions: Array<Record<string, unknown>> };
  check('воркер — сессия в реестре: session.created и session.list с parentSessionId и agentOf, имя, профиль и папка родителя',
    made['parentSessionId'] === sid && made['name'] === 'ремонт' && made['profile'] === 'yan' && list.sessions.some((s) => s['id'] === childId && s['parentSessionId'] === sid && s['agentOf'] === 'delegate_to_agent'),
    `${JSON.stringify({ id: childId, name: made['name'], profile: made['profile'], parentSessionId: made['parentSessionId'], agentOf: made['agentOf'] })}`);

  // 4. tool_result родителю («запущен») и ход воркера (его первый запрос в шлюз — задача «сделай обзор»)
  await until('tool_result делегирования в ленте родителя', () => c!.items('tool').some((i) => dataOf(i)['tool'] === TOOL && dataOf(i)['status'] === 'done'), 60_000);
  const call = c.items('tool').find((i) => dataOf(i)['tool'] === TOOL)!;
  const result = JSON.stringify(dataOf(call)['result']);
  await until('воркер сходил в шлюз', () => gw.requests.some((r) => who(r.body) === 'worker'), 60_000);
  const workerReq = gw.requests.find((r) => who(r.body) === 'worker')!;
  await until('паспорт воркера', () => c!.of('event:session.init').some((f) => f['sessionId'] === childId), 60_000);
  const workerServers = (c.of('event:session.init').find((f) => f['sessionId'] === childId)!)['mcpServers'] as Array<{ name: string }>;
  check('tool_result родителю — «запущен» (фоном, как в бете); воркер — настоящий Claude Code без сервера делегирования (глубина 1), прочитал задачу и ответил',
    result.includes('запущен') && result.includes('только чтение') && workerServers.length === 0,
    `${result.slice(0, 160)}; mcp_servers воркера ${JSON.stringify(workerServers)}; инструментов в запросе ${workerReq.tools.length}`);

  // 5. итог воркера — родителю внутренней репликой; родитель (idle) делает следующий ход с ней
  await until('внутренняя реплика в ленте родителя', () => c!.items('user').some((i) => dataOf(i)['internal'] === true), 60_000);
  const internal = c.items('user').find((i) => dataOf(i)['internal'] === true)!;
  const internalText = String(dataOf(internal)['text']);
  await until('родитель сделал ход с итогом', () => gw.requests.filter((r) => who(r.body) === 'parent').length >= 3, 60_000);
  const lastParent = gw.requests.filter((r) => who(r.body) === 'parent').at(-1)!;
  const lastContent = JSON.stringify((lastParent.body['messages'] as Array<{ content: unknown }>).at(-1)?.content);
  check('итог воркера вернулся родителю: элемент user с internal: true (текст воркера, статистика, сессия), родитель сделал с ним следующий ход',
    internalText.includes('[воркер «ремонт»') && internalText.includes('обзор готов: три панели') && internalText.includes(childId) && lastContent.includes('[воркер «ремонт»'),
    `${internalText.replaceAll('\n', ' ⏎ ').slice(0, 220)}; ходов родителя в шлюзе: ${gw.requests.filter((r) => who(r.body) === 'parent').length}`);
  const feeds = readFileSync(join(data, 'feeds', `${sid}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  check('журнал родителя: внутренняя реплика — записью u с internal: true, карточка — элементом permission (allow)',
    feeds.some((l) => l['t'] === 'u' && l['internal'] === true) && c.items('permission').some((i) => dataOf(i)['toolName'] === TOOL && dataOf(i)['behavior'] === 'allow'),
    `записей ${feeds.length}, internal: ${String(feeds.some((l) => l['t'] === 'u' && l['internal'] === true))}`);

  // 6. аккаунт с delegate: false — инструмент не установлен: настоящего Claude Code в tools его нет
  const kx = String(((await c.cmd({ type: 'cmd:session.new', cwd: proj, model: 'glm-5.4', permissionMode: 'default', profile: 'kodex', name: 'кодекс' }))['data'] as { sessionId: string }).sessionId);
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: kx });
  await until('кодекс-сессия готова', () => c!.of('event:session.state').some((f) => f['sessionId'] === kx && f['state'] === 'idle'), 60_000);
  const before = gw.requests.length;
  await c.cmd({ type: 'cmd:message.send', sessionId: kx, text: 'просто ответь' });
  await until('кодекс-сессия ответила', () => c!.of('event:turn.result').some((f) => f['sessionId'] === kx), 60_000);
  const kxReq = gw.requests.slice(before).find((r) => r.tools.length > 0)!;
  const kxServers = (c.of('event:session.init').find((f) => f['sessionId'] === kx)!)['mcpServers'] as Array<{ name: string }>;
  check('профиль с delegate: false: у настоящего Claude Code сервера делегирования в паспорте нет (инструмент не установлен)', kxServers.length === 0 && kxReq.tools.length > 0, `mcp_servers ${JSON.stringify(kxServers)}; tools ${kxReq.tools.length}`);
  const hello1 = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  await hello1.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
  const old = (hello1.frames[0]!['sessions'] as Array<Record<string, unknown>>).find((s) => s['id'] === childId);
  hello1.close();
  check('уровень 1 (старое окно): hello несёт воркера с parentSessionId/agentOf — вложенная строка сайдбара', old?.['parentSessionId'] === sid && old?.['agentOf'] === 'delegate_to_agent', JSON.stringify(old ? { parentSessionId: old['parentSessionId'], agentOf: old['agentOf'] } : null));

  // 7. SIGTERM хосту: реестр на диске с воркером
  await down(host, 'SIGTERM');
  const seeds = JSON.parse(readFileSync(join(data, 'sessions.json'), 'utf8')) as { sessions: Array<{ id: string; parentSessionId?: string; agentOf?: string }> };
  check('SIGTERM хосту: процесс вышел сам; в sessions.json воркер с parentSessionId/agentOf', host.exitCode === 0 && seeds.sessions.some((s) => s.id === childId && s.parentSessionId === sid && s.agentOf === 'delegate_to_agent'), `код ${String(host.exitCode)}; сессий ${seeds.sessions.length}`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  c?.close();
  for (const p of children) await down(p, 'SIGKILL');
  await gw.close();
  rmSync(home, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name} — ${info}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
