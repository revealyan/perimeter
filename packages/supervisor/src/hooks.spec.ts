// Вебхук GitHub → сессия (23.12): слушатель на настоящем http (127.0.0.1, ephemeral) — подпись HMAC-SHA256 (верная /
// неверная / без подписи → 401), ping, защита от повтора по X-GitHub-Delivery, каждое событие → internal-реплика нужной
// формы в поток сессии, без hooks.json → 404 на всё, подписка → секрет один раз (файл 0600), rotateSecret, unsubscribe,
// занятый порт — не падение; workflow_run completed — общий с сторожем разбор (поддельный API) и завершение сторожа.
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { expectMode, rmTmp, tmpDir } from '../../../test/fs.js';
import { HOOK_EVENTS_DEFAULT, type HookEvent } from '@perimeter/protocol';
import { SessionManager, type SessionCreateOptions } from './session/manager.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { GitHubHooks, HOOKS_BODY_MAX, hooksPortOf, issueText, pushText, signHookBody, validHookUrl } from './hooks.js';
import { ReleaseWatchers } from './watchers.js';
import { githubApi } from './github.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = [];
const stops: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const s of stops.splice(0)) await s(); for (const d of dirs.splice(0)) await rmTmp(d); });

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

interface Resp { status: number; body: Record<string, unknown>; }
/** POST на слушатель с подписью (или без — sig=false). */
function post(port: number, path: string, body: string | Buffer, headers: Record<string, string> = {}, method = 'POST'): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), ...headers } }, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => { const t = Buffer.concat(chunks).toString('utf8'); let body: Record<string, unknown> = {}; try { body = JSON.parse(t); } catch { body = { raw: t }; } resolve({ status: res.statusCode ?? 0, body }); });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const delivery = () => `d-${Math.random().toString(16).slice(2)}`;
/** Подписанный запрос GitHub: событие, тело, delivery. */
function hookCall(port: number, secret: string, event: string, payload: unknown, d = delivery(), extra: Record<string, string> = {}): Promise<Resp> {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return post(port, '/hooks/github', body, { 'x-github-event': event, 'x-github-delivery': d, 'x-hub-signature-256': signHookBody(secret, body), 'x-forwarded-for': '140.82.1.1', ...extra });
}

const repo = { full_name: 'revealyan/perimeter', html_url: 'https://github.com/revealyan/perimeter' };
const now = 1_794_200_000_000;

async function rig(opts: { file?: string; events?: HookEvent[]; watchers?: ReleaseWatchers; api?: ReturnType<typeof githubApi>; noSubscribe?: boolean; now?: () => number; replayMs?: number } = {}) {
  const manager = new SessionManager(0);
  const inputs: string[] = [];
  const id = '11111111-2222-4333-8444-555555555555';
  manager.create({ id, name: 'разработка', cwd: '/tmp/x', factory: livingFactory(inputs) });
  await sleep(30); // init
  const logs: string[] = [];
  const hooks = new GitHubHooks({
    manager, ...(opts.file ? { file: opts.file } : {}), port: 0, url: 'https://perimeter.example/hooks/github', now: opts.now ?? (() => now),
    ...(opts.watchers ? { watchers: opts.watchers } : {}), ...(opts.api ? { api: opts.api } : {}), ...(opts.replayMs !== undefined ? { replayMs: opts.replayMs } : {}),
    log: (l) => logs.push(l),
  });
  const port = await hooks.start();
  if (port === null) throw new Error('слушатель не поднялся');
  let secret = '';
  if (!opts.noSubscribe) {
    const r = hooks.subscribe(id, opts.events);
    if (!r.ok) throw new Error(r.error);
    secret = 'secret' in r.value.github ? r.value.github.secret : '';
  }
  const stop = async () => { await hooks.stop(); };
  stops.push(stop);
  return { hooks, manager, inputs, id, port, secret, logs, stop };
}

/** Поддельный API GitHub: прогон по тегу завершён успехом (или провалом — флаг), ассеты — два файла. */
async function fakeGithub(fail = false): Promise<{ api: ReturnType<typeof githubApi>; calls: () => string[]; stop: () => Promise<void> }> {
  const calls: string[] = [];
  const server: Server = createServer((req, res) => {
    calls.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'application/json' });
    if ((req.url ?? '').includes('/jobs')) return res.end(JSON.stringify({ jobs: fail
      ? [{ id: 1, name: 'windows', conclusion: 'failure', steps: [{ name: 'npm test', conclusion: 'failure' }] }, { id: 2, name: 'mac', conclusion: 'success', steps: [] }, { id: 3, name: 'release', conclusion: 'skipped', steps: [] }]
      : [{ id: 1, name: 'windows', conclusion: 'success', steps: [] }, { id: 2, name: 'mac', conclusion: 'success', steps: [] }, { id: 3, name: 'release', conclusion: 'success', steps: [] }] }));
    if ((req.url ?? '').includes('/annotations')) return res.end(JSON.stringify([{ annotation_level: 'failure', message: 'БЛОК: тесты · Expected 2503 passed · Received 1 failed', path: 'a/b/perimeter/x.spec.ts', start_line: 12 }]));
    if ((req.url ?? '').includes('/releases/tags/')) return res.end(JSON.stringify({ tag_name: 'v0.3.38', assets: [{ name: 'perimeter-setup-0.3.38.exe', size: 100_663_296 }, { name: 'latest.yml', size: 348 }] }));
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (typeof addr !== 'object' || addr === null) throw new Error('нет адреса');
  return { api: githubApi({ baseUrl: `http://127.0.0.1:${addr.port}` }), calls: () => calls, stop: () => new Promise<void>((r) => server.close(() => r())) };
}

const run = (conclusion: string, branch = 'v0.3.38', name = 'release.yml') => ({ action: 'completed', repository: repo, workflow_run: { id: 77, name, head_branch: branch, head_sha: 'a'.repeat(40), status: 'completed', conclusion, html_url: `https://github.com/revealyan/perimeter/actions/runs/77` } });

describe('подписка: hooks.json и секрет', () => {
  it('без hooks.json: подписки нет, слушатель 404 на всё; подписка создаёт файл 0600 с секретом, секрет — один раз; повтор — без секрета; чужая сессия — перепривязка; неизвестная — SESSION_NOT_FOUND; мусорный url — HOOKS_BAD_URL', async () => {
    const dir = tmpDir('hooks-'); dirs.push(dir);
    const file = join(dir, 'hooks.json');
    const r = await rig({ file, noSubscribe: true });
    expect(r.hooks.get()).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect((await post(r.port, '/hooks/github', '{}', { 'x-github-event': 'ping' })).status).toBe(404);
    expect((await post(r.port, '/', '')).status).toBe(404);
    const first = r.hooks.subscribe(r.id);
    expect(first.ok).toBe(true);
    if (!first.ok || !('secret' in first.value.github)) throw new Error('нет секрета');
    expect(first.value.created).toBe(true);
    expect(first.value.github).toMatchObject({ url: 'https://perimeter.example/hooks/github', events: [...HOOK_EVENTS_DEFAULT], secretConfigured: true, sessionId: r.id });
    expect(first.value.github.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expectMode(file, 0o600);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; github: { secret: string; events: string[]; sessionId: string } };
    expect(saved).toMatchObject({ version: 1, github: { secret: first.value.github.secret, events: [...HOOK_EVENTS_DEFAULT], sessionId: r.id } });
    // второй раз — того же секрета в ответе нет; get — без секрета
    const again = r.hooks.subscribe(r.id, ['push']);
    expect(again.ok && !('secret' in again.value.github) && again.value.created === false).toBe(true);
    expect(again.ok && again.value.github.events).toEqual(['push']);
    expect(JSON.stringify(r.hooks.get())).not.toContain(first.value.github.secret);
    // чужая сессия — подписка переходит к ней, секрет тот же (в GitHub вписан — не меняем)
    const manager = r.manager;
    const id2 = '99999999-8888-4777-8666-555555555555';
    manager.create({ id: id2, name: 'вторая', cwd: '/tmp/x', factory: livingFactory([]) });
    const moved = r.hooks.subscribe(id2);
    expect(moved.ok && moved.value.github.sessionId).toBe(id2);
    expect(r.hooks.get()?.sessionId).toBe(id2);
    // ошибки словами
    expect(r.hooks.subscribe('00000000-0000-4000-8000-000000000000')).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    expect(r.hooks.subscribe(r.id, undefined, 'javascript:alert(1)')).toMatchObject({ ok: false, code: 'HOOKS_BAD_URL' });
    expect(r.hooks.subscribe(r.id, undefined, 'http://evil.example/hooks/github')).toMatchObject({ ok: false, code: 'HOOKS_BAD_URL' });
    expect(r.hooks.subscribe(r.id, undefined, 'http://127.0.0.1:8443/hooks/github')).toMatchObject({ ok: true });
    expect(r.hooks.get()?.url).toBe('https://perimeter.example/hooks/github'); // переменная службы важнее переданного
  });

  it('рестарт: подписка и секрет читаются из файла (secretConfigured), подпись прежним секретом работает; unsubscribe удаляет файл и слушатель снова 404', async () => {
    const dir = tmpDir('hooks-'); dirs.push(dir);
    const file = join(dir, 'hooks.json');
    const r = await rig({ file });
    const secret = r.secret;
    await r.stop();
    stops.pop();
    const again = await rig({ file, noSubscribe: true });
    expect(again.hooks.get()).toMatchObject({ secretConfigured: true, sessionId: r.id, events: [...HOOK_EVENTS_DEFAULT] });
    expect((await hookCall(again.port, secret, 'ping', { zen: 'ok', repository: repo })).status).toBe(200);
    expect(again.hooks.get()?.pingedAt).toBe(now);
    const prev = again.hooks.unsubscribe();
    expect(prev?.sessionId).toBe(r.id);
    expect(again.hooks.get()).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect((await hookCall(again.port, secret, 'ping', { zen: 'ok' })).status).toBe(404);
    expect(again.hooks.unsubscribe()).toBeNull();
  });

  it('rotateSecret: новый секрет (один раз) — старая подпись 401, новая 200; без подписки — HOOKS_NOT_CONFIGURED', async () => {
    const r = await rig();
    const old = r.secret;
    const rot = r.hooks.rotateSecret();
    expect(rot.ok && rot.value.secret && rot.value.secret !== old).toBe(true);
    expect((await hookCall(r.port, old, 'ping', {})).status).toBe(401);
    expect((await hookCall(r.port, rot.ok ? rot.value.secret : '', 'ping', {})).status).toBe(200);
    expect(JSON.stringify(r.hooks.get())).not.toContain(rot.ok ? rot.value.secret : 'x');
    const bare = await rig({ noSubscribe: true });
    expect(bare.hooks.rotateSecret()).toMatchObject({ ok: false, code: 'HOOKS_NOT_CONFIGURED' });
  });

  it('порт занят — start() даёт null и строку в журнал, не падение; порт из env', async () => {
    const blocker: Server = createServer();
    await new Promise<void>((res) => blocker.listen(0, '127.0.0.1', res));
    stops.push(() => new Promise<void>((res) => blocker.close(() => res())));
    const addr = blocker.address();
    if (typeof addr !== 'object' || addr === null) throw new Error('нет адреса');
    const manager = new SessionManager(0);
    const logs: string[] = [];
    const hooks = new GitHubHooks({ manager, port: addr.port, log: (l) => logs.push(l) });
    expect(await hooks.start()).toBeNull();
    expect(hooks.listening).toBeNull();
    expect(logs.some((l) => /занят/.test(l))).toBe(true);
    expect(hooksPortOf({})).toBe(8797);
    expect(hooksPortOf({ PERIMETER_HOOKS_PORT: '0' })).toBe(0);
    expect(hooksPortOf({ PERIMETER_HOOKS_PORT: 'abc' })).toBe(8797);
    expect(hooksPortOf({ PERIMETER_HOOKS_PORT: '70000' })).toBe(8797);
    expect(hooksPortOf({ PERIMETER_HOOKS_PORT: '9001' })).toBe(9001);
    expect(validHookUrl('https://perimeter.example/hooks/github')).toBe(true);
    expect(validHookUrl('http://perimeter.example/hooks/github')).toBe(false);
    expect(validHookUrl('http://127.0.0.1:8443/hooks/github')).toBe(true);
    expect(validHookUrl('https://a b/')).toBe(false);
    expect(validHookUrl('not a url')).toBe(false);
  });
});

describe('слушатель POST /hooks/github', () => {
  it('без подписи и с неверной — 401; верная — 200; GET — 405; чужой путь — 404; без X-GitHub-Event — 400; не JSON — 400; слишком большое тело — 413', async () => {
    const r = await rig();
    const body = JSON.stringify({ zen: 'ok', repository: repo });
    expect((await post(r.port, '/hooks/github', body, { 'x-github-event': 'ping' })).status).toBe(401);
    expect((await post(r.port, '/hooks/github', body, { 'x-github-event': 'ping', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) })).status).toBe(401);
    expect((await post(r.port, '/hooks/github', body, { 'x-github-event': 'ping', 'x-hub-signature-256': 'sha1=abc' })).status).toBe(401);
    expect((await post(r.port, '/hooks/github', body + ' ', { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(r.secret, body) })).status).toBe(401); // тело меняли
    expect((await post(r.port, '/hooks/github', body, { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(r.secret, body).toUpperCase() })).status).toBe(200); // hex в любом регистре
    expect((await post(r.port, '/hooks/github', body, { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(r.secret, body) })).status).toBe(200);
    expect((await post(r.port, '/hooks/github', body, { 'x-hub-signature-256': signHookBody(r.secret, body) })).status).toBe(400);
    expect((await post(r.port, '/hooks/github', body, { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(r.secret, body) }, 'GET')).status).toBe(405);
    expect((await post(r.port, '/hooks/other', body, { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(r.secret, body) })).status).toBe(404);
    expect((await post(r.port, '/', body, { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(r.secret, body) })).status).toBe(404);
    expect((await post(r.port, '/hooks/github', 'not json', { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(r.secret, 'not json') })).status).toBe(400);
    const big = JSON.stringify({ big: 'x'.repeat(HOOKS_BODY_MAX + 10) });
    expect((await post(r.port, '/hooks/github', big, { 'x-github-event': 'ping', 'x-hub-signature-256': signHookBody(r.secret, big) })).status).toBe(413);
    // реплики — только от двух подписанных ping (остальные запросы подпись не прошли)
    for (let i = 0; i < 40 && r.inputs.length < 2; i++) await sleep(25);
    await sleep(100);
    expect(r.inputs).toHaveLength(2);
    for (const t of r.inputs) expect(t).toContain('[github · ping]');
  });

  it('ping → 200 и реплика «GitHub ping» в сессию; pingedAt — в get()', async () => {
    const r = await rig();
    expect((await hookCall(r.port, r.secret, 'ping', { zen: 'ok', hook: { name: 'web' }, repository: repo })).status).toBe(200);
    for (let i = 0; i < 40 && r.inputs.length === 0; i++) await sleep(25);
    expect(r.inputs[0]).toContain('[github · ping]');
    expect(r.inputs[0]).toContain('GitHub ping — вебхук доставлен: revealyan/perimeter («web»)');
    expect(r.hooks.get()?.pingedAt).toBe(now);
  });

  it('повтор доставки (тот же X-GitHub-Delivery) — 200 duplicate и одна реплика; без delivery-заголовка каждый запрос считается новым', async () => {
    const r = await rig();
    const d = delivery();
    const payload = { ref: 'refs/heads/main', after: 'b'.repeat(40), pusher: { name: 'yan' }, commits: [{ id: 'c'.repeat(40), message: 'один', author: { name: 'Yan' } }], repository: repo, compare: 'https://github.com/revealyan/perimeter/compare/a...b' };
    expect((await hookCall(r.port, r.secret, 'push', payload, d)).status).toBe(200);
    const dup = await hookCall(r.port, r.secret, 'push', payload, d);
    expect(dup).toMatchObject({ status: 200, body: { ok: true, duplicate: true } });
    for (let i = 0; i < 40 && r.inputs.length < 1; i++) await sleep(25);
    await sleep(100);
    expect(r.inputs).toHaveLength(1);
    expect(r.logs.some((l) => /повторена/.test(l))).toBe(true);
  });

  it('память delivery-идов — 10 минут: после истечения тот же id обрабатывается заново', async () => {
    let clock = now;
    const r = await rig({ now: () => clock, replayMs: 1000 });
    const d = delivery();
    const payload = { ref: 'refs/heads/main', pusher: { name: 'yan' }, commits: [{ id: 'c'.repeat(40), message: 'один' }], repository: repo };
    await hookCall(r.port, r.secret, 'push', payload, d);
    for (let i = 0; i < 40 && r.inputs.length < 1; i++) await sleep(25);
    expect((await hookCall(r.port, r.secret, 'push', payload, d)).body).toMatchObject({ duplicate: true });
    clock += 1001;
    await hookCall(r.port, r.secret, 'push', payload, d);
    for (let i = 0; i < 40 && r.inputs.length < 2; i++) await sleep(25);
    expect(r.inputs).toHaveLength(2);
  });

  it('темп: больше 120 запросов в минуту с адреса — 429 ещё до проверки подписи', async () => {
    const r = await rig();
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await post(r.port, '/hooks/github', '{}', { 'x-forwarded-for': '1.2.3.4' })).status;
    expect(last).toBe(429);
    expect((await post(r.port, '/hooks/github', '{}', { 'x-forwarded-for': '1.2.3.4' })).status).toBe(429);
    expect((await post(r.port, '/hooks/github', '{}', { 'x-forwarded-for': '5.6.7.8' })).status).toBe(401);
  });
});

describe('события → реплики', () => {
  it('push: ветка — коммиты списком с авторами и ссылкой; тег; удаление ветки', async () => {
    const r = await rig();
    const commits = [
      { id: 'a1b2c3d'.padEnd(40, '0'), message: 'первая строка\nвторая', author: { name: 'Yan' } },
      { id: 'f'.repeat(40), message: 'вторая', author: { username: 'yan' } },
      { id: 'e'.repeat(40), message: 'третья' },
    ];
    expect((await hookCall(r.port, r.secret, 'push', { ref: 'refs/heads/main', size: 3, pusher: { name: 'yan' }, commits, repository: repo, compare: 'https://github.com/revealyan/perimeter/compare/x...y' })).status).toBe(200);
    for (let i = 0; i < 40 && r.inputs.length < 1; i++) await sleep(25);
    expect(r.inputs[0]).toBe('[github · push · main]\n3 коммита от yan:\n- a1b2c3d первая строка (Yan)\n- fffffff вторая (yan)\n- eeeeeee третья\nhttps://github.com/revealyan/perimeter/compare/x...y');
    expect((await hookCall(r.port, r.secret, 'push', { ref: 'refs/tags/v0.3.38', pusher: { name: 'yan' }, repository: repo })).status).toBe(200);
    for (let i = 0; i < 40 && r.inputs.length < 2; i++) await sleep(25);
    expect(r.inputs[1]).toBe('[github · push · тег v0.3.38]\nТег v0.3.38 создан — yan\nhttps://github.com/revealyan/perimeter/releases/tag/v0.3.38');
    expect((await hookCall(r.port, r.secret, 'push', { ref: 'refs/heads/feat/x', deleted: true, pusher: { name: 'yan' }, repository: repo })).status).toBe(200);
    for (let i = 0; i < 40 && r.inputs.length < 3; i++) await sleep(25);
    expect(r.inputs[2]).toBe('[github · push · feat/x]\nВетка feat/x удалена — yan\nhttps://github.com/revealyan/perimeter');
    // формы текста — чистые функции
    const many = pushText({ ref: 'refs/heads/main', size: 12, pusher: { name: 'y' }, commits: Array.from({ length: 12 }, (_, i) => ({ id: String(i).repeat(40), message: `c${i}` })), repository: repo }, repo.full_name);
    expect(many).toContain('12 коммитов от y:');
    expect(many).toContain('…ещё 2');
    expect(pushText({ ref: 'refs/heads/main', size: 0, pusher: { name: 'y' }, commits: [], head_commit: { id: 'abc12345'.padEnd(40, '0'), message: 'head' }, repository: repo }, repo.full_name)).toContain('- abc1234 head');
    expect(pushText({ ref: 'weird', repository: repo }, repo.full_name)).toContain('[github · push · weird]');
  });

  it('release published → реплика с ассетами и release-пометкой; иные action — без реплики', async () => {
    const r = await rig();
    const release = { tag_name: 'v0.3.38', name: 'Perimeter 0.3.38', html_url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.38', author: { login: 'yan' }, assets: [{ name: 'perimeter-setup-0.3.38.exe', size: 100_663_296 }, { name: 'latest.yml', size: 348 }] };
    expect((await hookCall(r.port, r.secret, 'release', { action: 'edited', release, repository: repo })).status).toBe(200);
    for (let i = 0; i < 10; i++) await sleep(20);
    expect(r.inputs).toEqual([]);
    expect((await hookCall(r.port, r.secret, 'release', { action: 'published', release, repository: repo })).status).toBe(200);
    for (let i = 0; i < 40 && r.inputs.length < 1; i++) await sleep(25);
    expect(r.inputs[0]).toBe('[github · релиз v0.3.38 · опубликован]\nv0.3.38 «Perimeter 0.3.38» — @yan: ассеты: perimeter-setup-0.3.38.exe · 96 МБ; latest.yml · 348 Б\nhttps://github.com/revealyan/perimeter/releases/tag/v0.3.38');
    expect((await hookCall(r.port, r.secret, 'release', { action: 'published', release: { ...release, prerelease: true, assets: [] }, repository: repo })).status).toBe(200);
    for (let i = 0; i < 40 && r.inputs.length < 2; i++) await sleep(25);
    expect(r.inputs[1]).toContain('(пре-релиз): без ассетов');
  });

  it('issues / pull_request: opened, closed (PR влит), assigned, reopened, комментарий (issue_comment → issues или pull_request); иные action — без реплики', async () => {
    const r = await rig();
    const issue = { number: 12, title: 'Падает на Windows', user: { login: 'yan' }, html_url: 'https://github.com/revealyan/perimeter/issues/12' };
    const pr = { number: 13, title: 'Исправление', user: { login: 'yan' }, html_url: 'https://github.com/revealyan/perimeter/pull/13', head: { ref: 'fix' }, base: { ref: 'main' } };
    expect((await hookCall(r.port, r.secret, 'issues', { action: 'opened', issue, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issues', { action: 'closed', issue, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issues', { action: 'assigned', issue, assignee: { login: 'dev' }, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issues', { action: 'labeled', issue, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'pull_request', { action: 'opened', pull_request: pr, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'pull_request', { action: 'closed', pull_request: { ...pr, merged: true }, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'pull_request', { action: 'reviewed', pull_request: pr, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issue_comment', { action: 'created', issue, comment: { body: 'первая строка\nвторая', user: { login: 'dev' } }, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issue_comment', { action: 'created', issue: { ...pr, pull_request: { url: 'x' } }, comment: { body: 'ok', user: { login: 'dev' } }, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issue_comment', { action: 'deleted', issue, comment: { body: 'x', user: { login: 'dev' } }, repository: repo })).status).toBe(200);
    for (let i = 0; i < 60 && r.inputs.length < 7; i++) await sleep(25);
    expect(r.inputs).toEqual([
      '[github · issues · #12 · opened]\n#12 Падает на Windows — @yan\nhttps://github.com/revealyan/perimeter/issues/12',
      '[github · issues · #12 · closed]\n#12 Падает на Windows — @yan\nhttps://github.com/revealyan/perimeter/issues/12',
      '[github · issues · #12 · assigned → @dev]\n#12 Падает на Windows — @yan\nhttps://github.com/revealyan/perimeter/issues/12',
      '[github · pull_request · #13 · opened]\n#13 Исправление (fix → main) — @yan\nhttps://github.com/revealyan/perimeter/pull/13',
      '[github · pull_request · #13 · влит]\n#13 Исправление (fix → main) — @yan\nhttps://github.com/revealyan/perimeter/pull/13',
      '[github · issues · #12 · commented]\n@dev: первая строка\nвторая\nhttps://github.com/revealyan/perimeter/issues/12',
      '[github · pull_request · #13 · commented]\n@dev: ok\nhttps://github.com/revealyan/perimeter/pull/13',
    ]);
    expect(issueText(false, 'reopened', issue, {}, repo.full_name)).toContain('· reopened]');
  });

  it('фильтр событий: подписка на push — release и issues проходят 200, но реплик нет; комментарий к PR не приходит, если pull_request не выбран', async () => {
    const r = await rig({ events: ['push', 'issues'] });
    const issue = { number: 1, title: 't', user: { login: 'u' }, html_url: 'https://github.com/revealyan/perimeter/issues/1' };
    expect((await hookCall(r.port, r.secret, 'release', { action: 'published', release: { tag_name: 'v1', html_url: 'u' }, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issues', { action: 'opened', issue, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issue_comment', { action: 'created', issue: { ...issue, pull_request: {} }, comment: { body: 'x', user: { login: 'd' } }, repository: repo })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'issue_comment', { action: 'created', issue, comment: { body: 'y', user: { login: 'd' } }, repository: repo })).status).toBe(200);
    for (let i = 0; i < 60 && r.inputs.length < 2; i++) await sleep(25);
    await sleep(100);
    expect(r.inputs).toHaveLength(2);
    expect(r.inputs[0]).toContain('[github · issues · #1 · opened]');
    expect(r.inputs[1]).toContain('[github · issues · #1 · commented]');
  });

  it('workflow_run completed release.yml по тегу — итог прогона общим разбором (джобы и ассеты из API), шапка github, release-пометка; провал — шаги и аннотации; иной workflow — строкой; не completed — без реплики', async () => {
    const gh = await fakeGithub(false);
    const r = await rig({ api: gh.api });
    expect((await hookCall(r.port, r.secret, 'workflow_run', { ...run('success'), action: 'started' })).status).toBe(200);
    expect((await hookCall(r.port, r.secret, 'workflow_run', run('success'))).status).toBe(200);
    for (let i = 0; i < 60 && r.inputs.length < 1; i++) await sleep(25);
    expect(r.inputs[0]).toBe('[github · релиз v0.3.38 · собран]\nv0.3.38 собран: windows ✓ mac ✓\nассеты: perimeter-setup-0.3.38.exe · 96 МБ; latest.yml · 348 Б\nhttps://github.com/revealyan/perimeter/releases/tag/v0.3.38');
    expect(gh.calls()).toEqual(['/repos/revealyan/perimeter/actions/runs/77/jobs?per_page=50', '/repos/revealyan/perimeter/releases/tags/v0.3.38']);
    // иной workflow — одной строкой
    expect((await hookCall(r.port, r.secret, 'workflow_run', run('failure', 'main', 'test-windows.yml'))).status).toBe(200);
    for (let i = 0; i < 60 && r.inputs.length < 2; i++) await sleep(25);
    expect(r.inputs[1]).toBe('[github · workflow_run · test-windows.yml · failure]\ntest-windows.yml на main: failure\nhttps://github.com/revealyan/perimeter/actions/runs/77');
    await gh.stop();
    const bad = await fakeGithub(true);
    const r2 = await rig({ api: bad.api });
    expect((await hookCall(r2.port, r2.secret, 'workflow_run', run('failure'))).status).toBe(200);
    for (let i = 0; i < 60 && r2.inputs.length < 1; i++) await sleep(25);
    expect(r2.inputs[0]).toContain('[github · релиз v0.3.38 · провал]');
    expect(r2.inputs[0]).toContain('windows: failure · mac: success · release: skipped');
    expect(r2.inputs[0]).toContain('windows — шаг: npm test');
    expect(r2.inputs[0]).toContain('- windows · x.spec.ts:12: БЛОК: тесты · Expected 2503 passed · Received 1 failed');
    expect(r2.inputs[0]).toContain('аннотации и логи: https://github.com/revealyan/perimeter/actions/runs/77');
    await bad.stop();
  });

  it('API недоступен — реплика всё равно уходит (итог из события словами); сторож на теге — завершается той же репликой в свою сессию', async () => {
    const dead = githubApi({ baseUrl: 'http://127.0.0.1:9' }); // ничего не слушает
    const r = await rig({ api: dead });
    expect((await hookCall(r.port, r.secret, 'workflow_run', run('success'))).status).toBe(200);
    for (let i = 0; i < 80 && r.inputs.length < 1; i++) await sleep(25);
    expect(r.inputs[0]).toContain('[github · релиз v0.3.38 · собран]');
    expect(r.inputs[0]).toContain('v0.3.38: success (API недоступен — джобы и аннотации неизвестны)');
    // сторож: сессия-проситель — другая; реплика уйдёт ей, сторож снят, опроса не было
    const gh = await fakeGithub(false);
    const manager = new SessionManager(0);
    const inputsA: string[] = []; const inputsB: string[] = [];
    const a = 'aaaaaaaa-0000-4000-8000-000000000001'; const b = 'bbbbbbbb-0000-4000-8000-000000000002';
    manager.create({ id: a, name: 'A', cwd: '/tmp/x', factory: livingFactory(inputsA) });
    manager.create({ id: b, name: 'B', cwd: '/tmp/x', factory: livingFactory(inputsB) });
    await sleep(30);
    const watchers = new ReleaseWatchers({ manager, repo: 'revealyan/perimeter', baseUrl: 'http://127.0.0.1:10', autoPoll: false, log: () => undefined });
    expect(watchers.start('v0.3.38', a).ok).toBe(true);
    const hooks = new GitHubHooks({ manager, port: 0, url: '', watchers, api: gh.api, log: () => undefined });
    const port = await hooks.start();
    if (port === null) throw new Error('слушатель не поднялся');
    stops.push(async () => { await hooks.stop(); await gh.stop(); });
    const sub = hooks.subscribe(b);
    if (!sub.ok) throw new Error(sub.error);
    const secret = 'secret' in sub.value.github ? sub.value.github.secret : '';
    expect((await hookCall(port, secret, 'workflow_run', run('success'))).status).toBe(200);
    for (let i = 0; i < 80 && inputsA.length < 1; i++) await sleep(25);
    expect(inputsA[0]).toContain('[github · релиз v0.3.38 · собран]');
    expect(inputsB).toEqual([]);
    expect(watchers.get('v0.3.38')).toBeUndefined();
    expect(watchers.list()).toEqual([]);
  });
});
