// Э3-6: харнесы codex / ACP в драйвере хоста — на настоящих сокетах с настоящим хабом, движки — поддельные
// scripts/fake-codex-app-server.mjs и fake-acp-agent.mjs (настоящая форма app-server / ACP). Клиент уровня 2 идёт путём
// продукта: клиент → хаб (dispatch) → канал → хост → SessionDriver → SessionEngine на рантайме; поток — обратно в журнал.
// Здесь же проверяется проектор хаба на кадрах харнесов: печать, вызовы (команда, правка с хунками), итог, карточки.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import { parseFrame, parseFrameV2, type HarnessInfo } from '@perimeter/protocol';
import { AcpAgentFile, AcpRuntimes, CodexRuntimes, HarnessRegistry } from './harness/index.js';
import { SessionDriver, startEngineHost, type EngineHost, type SessionDriverOptions } from './index.js';
import { TestClient, until } from './testkit.js';

const FAKE_CODEX = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fake-codex-app-server.mjs');
const FAKE_ACP = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fake-acp-agent.mjs');

// ходы на таймерах и сокетах: запас против медленного CI
const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 30_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

type Params = Record<string, unknown>;
type J = { dir: 'in' | 'out'; kind: string; id?: number | string; method?: string; params?: unknown; result?: unknown };
function journal(home: string): J[] {
  const file = join(home, 'fake-journal.jsonl');
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (!text.endsWith('\n')) lines.pop();
  return lines.filter(Boolean).map((l) => JSON.parse(l) as J);
}

interface Rig {
  dir: string;
  token: string;
  /** адрес канала хоста (хаб подключается сам) */
  url: string;
  codexHome: string;
  acpHome: string;
  host: EngineHost;
  driver: SessionDriver;
  codex: CodexRuntimes;
  acp: AcpRuntimes;
  driverOpts: SessionDriverOptions;
}

/** Хост с драйвером, которому даны реестр харнесов и рантаймы: Codex на CODEX_HOME во временной папке, Gemini на FAKE_ACP_HOME, агент acp:fake из harness.json. */
async function rig(o: { geminiBin?: boolean; agents?: boolean } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'driver-harness-'));
  const token = randomBytes(8).toString('hex');
  const codexHome = join(dir, 'codex');
  const acpHome = join(dir, 'acp');
  const env = {
    PERIMETER_CODEX_BIN: `node "${FAKE_CODEX}"`,
    ...(o.geminiBin === false ? {} : { PERIMETER_GEMINI_BIN: `node "${FAKE_ACP}"` }),
  };
  const agentsFile = new AcpAgentFile(join(dir, 'harness.json'));
  if (o.agents !== false) writeFileSync(join(dir, 'harness.json'), JSON.stringify({ version: 1, agents: [{ id: 'fake', name: 'Фейковый ACP', command: ['node', FAKE_ACP, '--acp'], env: { FAKE_ACP_NAME: 'fake-agent' } }] }));
  const harnesses = new HarnessRegistry({ env, sdkVersion: () => undefined, agents: () => agentsFile.load() });
  const codex = new CodexRuntimes({ codexHome: () => codexHome, bin: [process.execPath, FAKE_CODEX], env: { FAKE_CODEX_TICK_MS: '5', FAKE_CODEX_LONG_MS: '30000' }, idleMs: 0, onStderr: () => undefined });
  const acp = new AcpRuntimes({
    bin: [process.execPath, FAKE_ACP], agents: () => agentsFile.load(),
    env: () => ({ FAKE_ACP_HOME: acpHome, FAKE_ACP_TICK_MS: '5', FAKE_ACP_LONG_MS: '30000' }), idleMs: 0, onStderr: () => undefined,
  });
  const runtimes = {
    get: (h: string, p: string | undefined) => codex.get(h, p) ?? acp.get(h, p),
    stop: async () => { await codex.stop(); await acp.stop(); },
  };
  const driverOpts: SessionDriverOptions = {
    factory: () => { throw new Error('сессия харнеса — фабрика Claude не нужна'); },
    harnesses, runtimes,
  };
  const started = await startEngineHost({ port: 0, token, driver: driverOpts });
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже остановлен */ } rmSync(dir, { recursive: true, force: true }); });
  return { dir, token, codexHome, acpHome, ...started, codex, acp, driverOpts };
}

/** Хаб на настоящем сокете поверх хоста стенда и клиент уровня 2 (после hello). */
async function connect(r: Rig): Promise<{ hub: HubWithHost; c: TestClient }> {
  const hub = await startHub({ port: 0, feedsDir: r.dir, version: '0.0.0-test', engine: { url: r.url, token: r.token } });
  cleanups.push(async () => { try { await hub.server.close(); } catch { /* уже остановлен */ } });
  const c = await TestClient.open(hub.server.url);
  await c.hello();
  return { hub, c };
}

async function newSession(c: TestClient, f: Record<string, unknown>): Promise<Record<string, unknown>> {
  return c.cmd({ type: 'cmd:session.new', cwd: f['cwd'] ?? '/tmp', ...f });
}
const sid = (r: Record<string, unknown>): string => String((r['data'] as { sessionId: string }).sessionId);
async function subscribe(c: TestClient, id: string): Promise<void> {
  const ack = await c.cmd({ type: 'cmd:session.subscribe', sessionId: id });
  expect(ack['ok'], JSON.stringify(ack)).toBe(true);
}
/** Все кадры клиента проходят схему протокола (как у окна). */
function expectValid(c: TestClient): void {
  for (const f of c.frames) {
    const r = parseFrameV2(f, parseFrame);
    expect(r.ok, `${String(f['type'])}: ${JSON.stringify(f).slice(0, 200)}`).toBe(true);
  }
}
const of = (c: TestClient, type: string, id?: string): Array<Record<string, unknown>> => c.frames.filter((f) => f['type'] === type && (id === undefined || f['sessionId'] === id));
const state = (c: TestClient, id: string): string[] => of(c, 'event:session.state', id).map((f) => String(f['state']));
const dataOf = (it: Record<string, unknown>): Record<string, unknown> => (it['data'] as Record<string, unknown>) ?? {};

describe('Э3-6: codex в драйвере хоста', () => {
  it('session.new {harness: codex} → сразу session.init с id нити и idle, до хода; сводка несёт harness и provider; ack hello объявляет harness', async () => {
    const r = await rig();
    const { hub, c } = await connect(r);
    const made = await newSession(c, { harness: 'codex', name: 'Codex', cwd: r.dir });
    expect(made['ok'], JSON.stringify(made)).toBe(true);
    const id = sid(made);
    await until('init до хода', () => of(c, 'event:session.init', id).length === 1);
    expect(of(c, 'event:session.init', id)[0]).toMatchObject({ harness: 'codex', claudeSessionId: expect.stringMatching(/^[0-9a-f-]{36}$/), tools: [] });
    await until('готова', () => hub.registry.summary(id)?.state === 'idle');
    expect(hub.registry.summary(id)).toMatchObject({ id, harness: 'codex', provider: 'codex', name: 'Codex' });
    expect(r.codex.forProfile(undefined)?.threadCount).toBe(1);
    c.close();
  });

  it('реплика → ход → ответ: размышления, текст, shell с результатом, apply_patch с хунками, итог; журнал без повторов', async () => {
    const r = await rig();
    const { c } = await connect(r);
    const id = sid(await newSession(c, { harness: 'codex', name: 'Обзор', cwd: r.dir }));
    await until('init', () => of(c, 'event:session.init', id).length === 1);
    await subscribe(c, id);
    // «патч» — обзор с правкой в песочнице: одной репликой даёт и shell, и apply_patch
    const sent = await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'Сделай обзор и патч' });
    expect(sent['ok'], JSON.stringify(sent)).toBe(true);
    await until('итог хода', () => of(c, 'event:turn.result', id).length === 1);
    await until('idle', () => state(c, id).at(-1) === 'idle');
    const items = c.store();
    const kinds = [...items.values()].map((x) => x['kind']);
    expect(kinds).toContain('user');
    expect(kinds).toContain('thinking');
    expect(kinds).toContain('text');
    const tools = [...items.values()].filter((x) => x['kind'] === 'tool');
    const shell = tools.find((t) => dataOf(t)['tool'] === 'shell');
    const patch = tools.find((t) => dataOf(t)['tool'] === 'apply_patch');
    expect(shell).toMatchObject({ kind: 'tool', data: expect.objectContaining({ kind: 'command', status: 'done', title: expect.any(String) }) });
    expect((dataOf(shell!)['result'] as { exitCode: number }).exitCode).toBe(0);
    expect(patch).toMatchObject({ kind: 'tool', data: expect.objectContaining({ kind: 'file_change', status: 'done' }) });
    // правка Codex — с хунками сервера (unified diff apply_patch → structuredPatch): путь из changes[0]
    const edit = dataOf(patch!)['edit'] as { path: string; hunks: Array<{ lines: Array<{ t: string }> }>; added: number; removed: number };
    expect(edit.path).toBe('src/app.ts');
    expect(edit.added).toBeGreaterThan(0);
    expect(edit.removed).toBeGreaterThan(0);
    expect(edit.hunks[0]?.lines.some((l) => l.t === 'add')).toBe(true);
    expect([...items.values()].filter((x) => x['kind'] === 'turn')).toHaveLength(1);
    const seqs = readFileSync(join(r.dir, `${id}.jsonl`), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { seq: number }).seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expectValid(c);
    c.close();
  });

  it('карточка разрешения → «разрешить» (вариант Codex acceptForSession): Codex получил решение, ход доходит до конца, в ленте — запись о решении', async () => {
    const r = await rig();
    const { hub, c } = await connect(r);
    const id = sid(await newSession(c, { harness: 'codex', name: 'Разреш', cwd: r.dir }));
    await until('init', () => of(c, 'event:session.init', id).length === 1);
    await subscribe(c, id);
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'Нужно разрешение на удаление dist' });
    await until('карточка', () => of(c, 'event:permission.request', id).length === 1);
    const card = of(c, 'event:permission.request', id)[0]!;
    expect(card).toMatchObject({ requestId: expect.any(String), toolName: 'shell', kind: 'command', title: 'Команда удаляет файлы' });
    expect((card['options'] as Array<{ id: string }>).map((o) => o.id)).toEqual(['accept', 'acceptForSession', 'decline']);
    await until('ждёт', () => hub.registry.summary(id)?.state === 'waiting_permission');
    const bad = await c.cmd({ type: 'cmd:permission.respond', sessionId: id, requestId: 'нет-такой', behavior: 'allow', decision: 'accept' });
    expect(bad['code']).toBe('PERMISSION_NOT_FOUND');
    const ok = await c.cmd({ type: 'cmd:permission.respond', sessionId: id, requestId: String(card['requestId']), behavior: 'allow', decision: 'acceptForSession' });
    expect(ok['ok'], JSON.stringify(ok)).toBe(true);
    await until('итог хода', () => of(c, 'event:turn.result', id).length === 1);
    await until('idle', () => hub.registry.summary(id)?.state === 'idle');
    expect(journal(r.codexHome).find((e) => e.dir === 'in' && e.kind === 'response' && e.method === 'item/commandExecution/requestApproval')?.result).toEqual({ decision: 'acceptForSession' });
    expect(of(c, 'event:permission.result', id)[0]).toMatchObject({ requestId: card['requestId'], behavior: 'allow' });
    const perm = [...c.store().values()].find((x) => x['kind'] === 'permission');
    expect(perm).toMatchObject({ data: { behavior: 'allow', toolName: 'shell' } });
    expect(state(c, id)).toContain('waiting_permission');
    expectValid(c);
    c.close();
  });

  it('interrupt: долгий ход → cmd:interrupt → «остановлено» (итог interrupted, сессия спокойна), Codex получил turn/interrupt; следующая реплика — новый ход', async () => {
    const r = await rig();
    const { c } = await connect(r);
    const id = sid(await newSession(c, { harness: 'codex', name: 'Долго', cwd: r.dir }));
    await until('init', () => of(c, 'event:session.init', id).length === 1);
    await subscribe(c, id);
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'долго' });
    await until('ходит', () => state(c, id).at(-1) === 'working');
    await until('turn/start ушёл', () => journal(r.codexHome).some((e) => e.dir === 'in' && e.method === 'turn/start'));
    await c.cmd({ type: 'cmd:interrupt', sessionId: id });
    await until('итог', () => of(c, 'event:turn.result', id).length === 1);
    expect(of(c, 'event:turn.result', id)[0]).toMatchObject({ interrupted: true });
    // «остановлено» тихо (как у Claude в хосте): итог хода с interrupted, сессия снова спокойна
    await until('спокойна', () => state(c, id).at(-1) === 'idle', 10000);
    expect(journal(r.codexHome).some((e) => e.dir === 'in' && e.method === 'turn/interrupt')).toBe(true);
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'Сделай обзор' });
    await until('второй ход', () => of(c, 'event:turn.result', id).length === 2);
    expectValid(c);
    c.close();
  });

  it('stop → dead и отписка; сообщение мёртвой — thread/resume того же id (новый процесс не нужен); смерть процесса → dead → сообщение поднимает новый процесс и resume', async () => {
    const r = await rig();
    const { hub, c } = await connect(r);
    const id = sid(await newSession(c, { harness: 'codex', name: 'Resume', cwd: r.dir }));
    await until('init', () => of(c, 'event:session.init', id).length === 1);
    await subscribe(c, id);
    const native = String(of(c, 'event:session.init', id)[0]!['claudeSessionId']);
    await c.cmd({ type: 'cmd:session.stop', sessionId: id });
    await until('dead', () => hub.registry.summary(id)?.state === 'dead');
    expect(journal(r.codexHome).some((e) => e.dir === 'in' && e.method === 'thread/unsubscribe' && (e.params as Params)['threadId'] === native)).toBe(true);
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'Сделай обзор' });
    await until('итог', () => of(c, 'event:turn.result', id).length === 1);
    const resumes = journal(r.codexHome).filter((e) => e.dir === 'in' && e.method === 'thread/resume');
    expect(resumes.some((e) => (e.params as Params)['threadId'] === native)).toBe(true);
    expect(hub.registry.summary(id)?.state).toBe('idle');
    // смерть процесса app-server: сессия dead с ENGINE_EXIT, сообщение поднимает новый процесс и делает thread/resume
    const rt = r.codex.forProfile(undefined)!;
    const mark = c.frames.length;
    process.kill(rt.pid!, 'SIGKILL');
    await until('dead после смерти', () => hub.registry.summary(id)?.state === 'dead', 10000);
    await until('ENGINE_EXIT у клиента', () => c.frames.slice(mark).some((f) => f['type'] === 'event:error' && f['code'] === 'ENGINE_EXIT'));
    expect(c.frames.slice(mark).filter((f) => f['type'] === 'event:error').map((f) => f['code'])).toEqual(['ENGINE_EXIT']);
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'Сделай обзор' });
    await until('итог после смерти', () => of(c, 'event:turn.result', id).length === 2);
    expect(journal(r.codexHome).filter((e) => e.dir === 'in' && e.method === 'initialize')).toHaveLength(2);
    expect(journal(r.codexHome).filter((e) => e.dir === 'in' && e.method === 'thread/resume')).toHaveLength(2);
    expectValid(c);
    c.close();
  });

  it('harness.probe → способности и версии (подставной бинарник отвечает --version); уровень 1 видит возможность harness и сессию codex по provider', async () => {
    const r = await rig({ geminiBin: false });
    const { hub, c } = await connect(r);
    const hubUrl = hub.server.url;
    const probe = await c.cmd({ type: 'cmd:harness.probe' });
    expect(probe['ok'], JSON.stringify(probe)).toBe(true);
    const list = (probe['data'] as { harnesses: HarnessInfo[] }).harnesses;
    expect(list.map((h) => h.id)).toEqual(['claude', 'codex', 'gemini', 'acp:fake']);
    const codex = list.find((h) => h.id === 'codex')!;
    expect(codex).toMatchObject({ name: 'Codex', installed: true, version: '0.174.0', caps: expect.objectContaining({ topology: 'server-per-account', queue: 'steer' }) });
    expect(list.find((h) => h.id === 'gemini')?.installed).toBe(false);
    // свой агент: установленность — сама запись harness.json (его --version не спрашиваем), в detail — команда
    const fake = list.find((h) => h.id === 'acp:fake')!;
    expect(fake).toMatchObject({ name: 'Фейковый ACP', installed: true, detail: expect.stringContaining('fake-acp-agent.mjs --acp (harness.json)') });
    const one = await c.cmd({ type: 'cmd:harness.probe', harness: 'codex' });
    expect(((one['data'] as { harnesses: HarnessInfo[] }).harnesses).map((h) => h.id)).toEqual(['codex']);
    // уровень 1 (старое окно): hello без proto — возможности с harness; сессия codex — с provider, init проходит схему v1
    const old = await TestClient.open(hubUrl);
    const ack = await old.cmd({ type: 'cmd:hello', lastSeq: {} });
    expect(((ack['data'] as { features: string[] }).features)).toContain('harness');
    const made = await old.cmd({ type: 'cmd:session.new', harness: 'codex', name: 'Старому окну', cwd: r.dir });
    expect(made['ok'], JSON.stringify(made)).toBe(true);
    const id2 = sid(made);
    await until('init уровню 1', () => of(old, 'event:session.init', id2).length === 1);
    expect(of(old, 'event:session.init', id2)[0]).toMatchObject({ harness: 'codex' });
    expectValid(old);
    old.close();
    c.close();
  });

  it('неизвестный харнес → UNKNOWN_HARNESS; известный без бинарника → HARNESS_UNAVAILABLE словами; сессия не заводится', async () => {
    const r = await rig({ geminiBin: false });
    const { c } = await connect(r);
    const unknown = await c.cmd({ type: 'cmd:session.new', harness: 'nope', cwd: r.dir });
    expect(unknown).toMatchObject({ ok: false, code: 'UNKNOWN_HARNESS' });
    const gemini = await c.cmd({ type: 'cmd:session.new', harness: 'gemini', cwd: r.dir });
    expect(gemini).toMatchObject({ ok: false, code: 'HARNESS_UNAVAILABLE' });
    expect(String(gemini['message'])).toMatch(/Gemini CLI не найден/);
    const list = await c.cmd({ type: 'cmd:session.list' });
    expect(((list['data'] as { sessions: unknown[] }).sessions)).toHaveLength(0);
    c.close();
  });
});

describe('Э3-6: ACP в драйвере хоста', () => {
  it('gemini через ACP: init с режимами, реплика → размышления, текст, run_shell_command и write_file с хунками, итог с токенами', async () => {
    const r = await rig();
    const { c } = await connect(r);
    const made = await newSession(c, { harness: 'gemini', name: 'Gemini', cwd: r.dir });
    expect(made['ok'], JSON.stringify(made)).toBe(true);
    const id = sid(made);
    await until('init с режимами', () => of(c, 'event:session.init', id).length === 1);
    expect(of(c, 'event:session.init', id)[0]).toMatchObject({ harness: 'gemini', modes: expect.arrayContaining([expect.objectContaining({ id: 'default' })]) });
    await subscribe(c, id);
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'Сделай обзор папки' });
    await until('итог хода', () => of(c, 'event:turn.result', id).length === 1);
    const items = [...c.store().values()];
    const tools = items.filter((x) => x['kind'] === 'tool');
    expect(tools.map((t) => dataOf(t)['tool'])).toEqual(expect.arrayContaining(['run_shell_command', 'write_file']));
    const write = tools.find((t) => dataOf(t)['tool'] === 'write_file')!;
    expect(dataOf(write)).toMatchObject({ kind: 'file_change', status: 'done' });
    // диф ACP (content.diff {path, oldText, newText}) → хунки сервера
    const edit = dataOf(write)['edit'] as { path: string; added: number; removed: number };
    expect(edit).toMatchObject({ path: 'src/app.ts' });
    expect(edit.added).toBeGreaterThan(0);
    expect(items.some((x) => x['kind'] === 'thinking')).toBe(true);
    expect(items.some((x) => x['kind'] === 'text')).toBe(true);
    expect(of(c, 'event:session.usage', id).length).toBeGreaterThan(0);
    expectValid(c);
    c.close();
  });

  it('карточка с вариантами ACP → allow_always → {outcome: {selected}} агенту; interrupt → «остановлено»', async () => {
    const r = await rig();
    const { hub, c } = await connect(r);
    const id = sid(await newSession(c, { harness: 'gemini', name: 'Разреш ACP', cwd: r.dir }));
    await until('init', () => of(c, 'event:session.init', id).length === 1);
    await subscribe(c, id);
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'Нужно разрешение на удаление dist' });
    await until('карточка', () => of(c, 'event:permission.request', id).length === 1);
    const card = of(c, 'event:permission.request', id)[0]!;
    expect(card).toMatchObject({ toolName: 'run_shell_command', kind: 'command' });
    expect((card['options'] as Array<{ id: string; label: string }>).map((o) => [o.id, o.label])).toEqual([['allow_once', 'Разрешить'], ['allow_always', 'Всегда разрешать'], ['reject_once', 'Отклонить'], ['reject_always', 'Всегда отклонять']]);
    await until('ждёт', () => hub.registry.summary(id)?.state === 'waiting_permission');
    await c.cmd({ type: 'cmd:permission.respond', sessionId: id, requestId: String(card['requestId']), behavior: 'allow', decision: 'allow_always' });
    await until('итог', () => of(c, 'event:turn.result', id).length === 1);
    expect(journal(r.acpHome).find((e) => e.dir === 'in' && e.kind === 'response' && e.method === 'session/request_permission')?.result).toEqual({ outcome: { selected: { optionId: 'allow_always' } } });
    // долгий ход → Esc: агент отвечает cancelled → «остановлено»
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'долго' });
    await until('ходит', () => state(c, id).at(-1) === 'working');
    await c.cmd({ type: 'cmd:interrupt', sessionId: id });
    await until('итог 2', () => of(c, 'event:turn.result', id).length === 2);
    expect(of(c, 'event:turn.result', id)[1]).toMatchObject({ interrupted: true });
    await until('остановлено', () => state(c, id).at(-1) === 'idle', 10000);
    expectValid(c);
    c.close();
  });

  it('свой агент acp:<id> из harness.json: сессия заводится, агент представился именем записи, реплика отвечает', async () => {
    const r = await rig();
    const { c } = await connect(r);
    const made = await newSession(c, { harness: 'acp:fake', name: 'Свой агент', cwd: r.dir });
    expect(made['ok'], JSON.stringify(made)).toBe(true);
    const id = sid(made);
    await until('init', () => of(c, 'event:session.init', id).length === 1);
    expect(of(c, 'event:session.init', id)[0]).toMatchObject({ harness: 'acp:fake' });
    await subscribe(c, id);
    await c.cmd({ type: 'cmd:message.send', sessionId: id, text: 'Сделай обзор папки' });
    await until('итог', () => of(c, 'event:turn.result', id).length === 1);
    // рукопожатие шло с именем из FAKE_ACP_NAME записи (env агента) — журнал поддельного помнит clientInfo, агент — agentInfo
    expect(journal(r.acpHome).some((e) => e.dir === 'in' && e.method === 'initialize')).toBe(true);
    const probe = await c.cmd({ type: 'cmd:harness.probe', harness: 'acp:fake' });
    expect(((probe['data'] as { harnesses: HarnessInfo[] }).harnesses)[0]).toMatchObject({ id: 'acp:fake', name: 'Фейковый ACP', installed: true });
    c.close();
  });

  it('второй профиль того же харнеса — свой процесс: рантаймы по «харнес × профиль»', async () => {
    const r = await rig();
    const { c } = await connect(r);
    const a = sid(await newSession(c, { harness: 'codex', profile: 'one', name: 'Один', cwd: r.dir }));
    const b = sid(await newSession(c, { harness: 'codex', profile: 'two', name: 'Два', cwd: r.dir }));
    await until('две нити', () => of(c, 'event:session.init', a).length === 1 && of(c, 'event:session.init', b).length === 1);
    expect(r.codex.forProfile('one')?.threadCount).toBe(1);
    expect(r.codex.forProfile('two')?.threadCount).toBe(1);
    expect(r.codex.forProfile('one')).not.toBe(r.codex.forProfile('two'));
    c.close();
  });
});
