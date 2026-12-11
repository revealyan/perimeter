// Сквозная живая проверка без токенов: настоящий supervisor (startSupervisor) + настоящий Claude Code (CLI из SDK)
// + подставной шлюз вместо API; клиент — WSS, как у приложения. Проверяет, что реально уходит в API:
// лимит ответа по усилию (и на ходу), инструменты списка задач, усилие модели шлюза; и что размышления
// возвращаются из журнала supervisor'а, когда транскрипт хранит их без текста.
// Запуск: npx tsx packages/supervisor/scripts/e2e-gateway.ts   (сам перезапускается с временным HOME —
// настоящие ~/.claude и ~/.perimeter не трогает)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env['PERIMETER_E2E_HOME'] === undefined) {
  const home = mkdtempSync(join(tmpdir(), 'pm-e2e-'));
  const r = spawnSync(process.execPath, [...process.execArgv, process.argv[1]!], {
    stdio: 'inherit',
    env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), PERIMETER_E2E_HOME: home, PERIMETER_POOL_SIZE: '0' },
  });
  rmSync(home, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}

const { default: WebSocket } = await import('ws');
const { startSupervisor } = await import('../src/supervisor.js');
const { startFakeGateway } = await import('./fake-gateway.js');
type CapturedRequest = import('./fake-gateway.js').CapturedRequest;

const home = process.env['PERIMETER_E2E_HOME']!;
const nowSec = Math.floor(Date.now() / 1000);
// заголовки лимитов подписки, как у api.anthropic.com: Claude Code (вход токеном подписки) шлёт по ним rate_limit_event
const gwq = await startFakeGateway({ script: (n) => (n === 1 ? { delayMs: 2500, toolUse: { name: 'Read', input: { file_path: join(process.env['PERIMETER_E2E_HOME']!, 'proj', 'a.txt') } } } : { delayMs: 200, text: `ответ #${n}` }) });
const gw = await startFakeGateway({ thinking: 'думаю над ответом', headers: {
  'anthropic-ratelimit-unified-status': 'allowed', 'anthropic-ratelimit-unified-representative-claim': 'five_hour', 'anthropic-ratelimit-unified-reset': String(nowSec + 3600),
  'anthropic-ratelimit-unified-5h-status': 'allowed', 'anthropic-ratelimit-unified-5h-utilization': '0.42', 'anthropic-ratelimit-unified-5h-reset': String(nowSec + 3600),
  'anthropic-ratelimit-unified-7d-status': 'allowed', 'anthropic-ratelimit-unified-7d-utilization': '0.17', 'anthropic-ratelimit-unified-7d-reset': String(nowSec + 86400),
} });
// «По умолчанию» — Claude Code пользователя с шлюзом в settings.json (так у владельца локально: первый аккаунт z.ai);
// второй аккаунт — ключ из profiles.json без своей папки. До 11.12 общий settings.json ложился поверх env процесса,
// и все сессии второго аккаунта уходили на первый — поэтому чужой settings.json здесь есть у всех сценариев.
const gwBase = await startFakeGateway();
const gw2 = await startFakeGateway();
const gw2w = await startFakeGateway(); // тот же второй аккаунт из тёплого процесса (пул)
const dir = join(home, '.perimeter');
const proj = join(home, 'proj');
mkdirSync(dir, { recursive: true });
mkdirSync(proj, { recursive: true });
mkdirSync(join(home, '.claude'), { recursive: true });
writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: {
  ANTHROPIC_BASE_URL: gwBase.url, ANTHROPIC_AUTH_TOKEN: 'token-first', ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-first', API_TIMEOUT_MS: '3000000',
} }));
writeFileSync(join(dir, 'profiles.json'), JSON.stringify({ version: 1, profiles: [
  { name: 'gw', env: { ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    modelsSource: 'manual', models: [{ id: 'glm-5.4', efforts: [] }], maxOutput: 64000, maxOutputHigh: 128000 },
  // реплика посреди хода: шлюз сначала отвечает вызовом инструмента с задержкой (ход длинный)
  { name: 'gwq', env: { ANTHROPIC_BASE_URL: gwq.url, ANTHROPIC_AUTH_TOKEN: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, modelsSource: 'manual', models: [{ id: 'glm-5.4', efforts: [] }] },
  // «подписка» — токен подписки (как claude setup-token), API — тот же подставной шлюз
  { name: 'sub', env: { ANTHROPIC_BASE_URL: gw.url, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    modelsSource: 'manual', models: [{ id: 'claude-sonnet-5-5', efforts: [] }] },
  // второй аккаунт на ключе: другой шлюз и другой токен; псевдоним sonnet — чтобы видно было, снялась ли чужая подмена
  { name: 'gw2', env: { ANTHROPIC_BASE_URL: gw2.url, ANTHROPIC_AUTH_TOKEN: 'token-2', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    modelsSource: 'manual', models: [{ id: 'glm-5.4', efforts: [] }, { id: 'sonnet', efforts: [] }] },
  // второй аккаунт с тёплым процессом: оверлей должен сидеть в процессе с prewarm
  { name: 'gw2w', env: { ANTHROPIC_BASE_URL: gw2w.url, ANTHROPIC_AUTH_TOKEN: 'token-2w', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    modelsSource: 'manual', models: [{ id: 'glm-5.4', efforts: [] }, { id: 'sonnet', efforts: [] }] },
] }));

const sup = await startSupervisor({
  port: 0, host: '127.0.0.1', permissionMode: 'acceptEdits', poolSize: 0, poolProfiles: 'gw2w', poolProfileSize: 1, refreshModels: false, rbProfileDir: 'temp',
  stateFile: join(dir, 'state.json'), profilesFile: join(dir, 'profiles.json'), projectsFile: join(dir, 'projects.json'),
});
const ws = new WebSocket(`ws://127.0.0.1:${sup.port}`);
await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j); });
type F = Record<string, unknown> & { type: string };
const frames: F[] = [];
const waiters: Array<{ test: (f: F) => boolean; resolve: (f: F) => void }> = [];
ws.on('message', (d) => {
  const f = JSON.parse(String(d)) as F;
  frames.push(f);
  for (const w of [...waiters]) if (w.test(f)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(f); }
});
const waitFor = (test: (f: F) => boolean, ms = 60_000) => new Promise<F>((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('таймаут ожидания кадра')), ms);
  waiters.push({ test, resolve: (f) => { clearTimeout(t); resolve(f); } });
});
let n = 0;
const cmd = async (c: Record<string, unknown>) => {
  const id = `c${++n}`;
  const p = waitFor((f) => f['id'] === id && (f.type === 'ack' || f.type === 'error' || f.type === 'reply' || 'ok' in f));
  ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...c }));
  const r = await p;
  if (r['ok'] === false || r.type === 'error') throw new Error(`${String(c['type'])}: ${JSON.stringify(r).slice(0, 300)}`);
  return r;
};
const turn = async (sid: string, text: string) => {
  const done = waitFor((f) => f.type === 'event:turn.result' && f['sessionId'] === sid);
  await cmd({ type: 'cmd:message.send', sessionId: sid, text });
  await done;
};

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info: string) => { results.push([name, ok, info]); };
try {
  await cmd({ type: 'cmd:hello', lastSeq: {} });
  const created = await cmd({ type: 'cmd:session.new', profile: 'gw', model: 'glm-5.4', effort: 'high', cwd: proj });
  const sid = String(((created['data'] as Record<string, unknown>)['sessionId'] ?? (created['data'] as { session?: { id?: string } }).session?.id));
  await turn(sid, 'раз');
  await cmd({ type: 'cmd:session.settings', sessionId: sid, effort: 'xhigh' });
  await turn(sid, 'два');
  await cmd({ type: 'cmd:profile.update', profile: 'gw', maxOutput: null, maxOutputHigh: null });
  await turn(sid, 'три');

  const main = gw.requests.filter((r) => r.path.endsWith('/v1/messages') && r.tools.length > 0);
  const mt = main.map((r) => r.maxTokens);
  check('лимит ответа: high 64K → xhigh 128K → снят (по умолчанию 32K)', JSON.stringify(mt) === JSON.stringify([64000, 128000, 32000]), `max_tokens ${JSON.stringify(mt)}`);
  const eff = main.map((r) => (r.extra['output_config'] as { effort?: string } | undefined)?.effort);
  check('усилие уходит модели шлюза', JSON.stringify(eff) === JSON.stringify(['high', 'xhigh', 'xhigh']), `effort ${JSON.stringify(eff)}`);
  const body = JSON.stringify(main[0]?.body ?? {});
  const taskTools = ['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'].filter((t) => body.includes(t));
  check('список задач: инструменты есть у glm', taskTools.length === 4, taskTools.join(',') || '—');
  const hello = frames.find((f) => f.type === 'event:hello') as { profiles?: Array<{ name: string; models?: Array<{ id: string; efforts?: string[] }> }> } | undefined;
  const glm = hello?.profiles?.find((p) => p.name === 'gw')?.models?.find((m) => m.id === 'glm-5.4');
  check('усилие у модели шлюза видно клиенту (стандартные уровни)', JSON.stringify(glm?.efforts) === JSON.stringify(['low', 'medium', 'high', 'xhigh', 'max']), JSON.stringify(glm?.efforts));
  const disp = main.map((r) => (r.thinking as { display?: string } | undefined)?.display);
  check('размышления просим текстом (summarized, не updates)', disp.every((d) => d === 'summarized') && !main.some((r) => /thinking-display-updates/.test(r.betas)), JSON.stringify(disp));

  // автокомпакт на сессию: окно у самого Claude Code (getContextUsage) — на старте и после смены между ходами
  const c2 = await cmd({ type: 'cmd:session.new', profile: 'gw', model: 'glm-5.4[1m]', compactWindow: 400_000, cwd: proj });
  const sid2 = String(((c2['data'] as Record<string, unknown>)['sessionId'] ?? (c2['data'] as { session?: { id?: string } }).session?.id));
  await turn(sid2, 'окно');
  const ctx1 = ((await cmd({ type: 'cmd:session.context', sessionId: sid2 }))['data'] as Record<string, unknown>)['maxTokens'];
  await cmd({ type: 'cmd:session.settings', sessionId: sid2, compactWindow: 600_000 });
  await turn(sid2, 'окно 2');
  const ctx2 = ((await cmd({ type: 'cmd:session.context', sessionId: sid2 }))['data'] as Record<string, unknown>)['maxTokens'];
  check('автокомпакт на сессию: 400K на старте, 600K после смены между ходами', ctx1 === 400_000 && ctx2 === 600_000, `окно ${String(ctx1)} → ${String(ctx2)}`);

  // лимиты подписки: настоящий Claude Code по заголовкам ответа → rate_limit_event → event:usage клиенту
  const c3 = await cmd({ type: 'cmd:session.new', profile: 'sub', model: 'claude-sonnet-5-5', cwd: proj });
  const sid3 = String(((c3['data'] as Record<string, unknown>)['sessionId'] ?? (c3['data'] as { session?: { id?: string } }).session?.id));
  const usageEv = waitFor((f) => f.type === 'event:usage' && f['profile'] === 'sub', 60_000);
  await turn(sid3, 'лимиты');
  const ue = await usageEv.catch(() => null);
  const wins = ((ue?.['usage'] as { windows?: Array<{ id: string; pct: number }> } | undefined)?.windows ?? []).map((w) => `${w.id}:${w.pct}`);
  check('лимиты подписки из ответов API доходят до клиента (event:usage)', JSON.stringify(wins) === JSON.stringify(['five_hour:42', 'seven_day:17']), JSON.stringify(wins));

  // реплика посреди хода: Claude Code подмешивает её в следующий запрос того же хода — без отдельного хода
  // (23.11 без parent_tool_use_id: null она откладывалась/терялась, а потом отвечалась вторым ходом)
  const gq = gwq;
  writeFileSync(join(proj, 'a.txt'), 'hello');
  const c4 = await cmd({ type: 'cmd:session.new', profile: 'gwq', model: 'glm-5.4', cwd: proj }).catch(() => null);
  if (c4) {
    const sid4 = String(((c4['data'] as Record<string, unknown>)['sessionId'] ?? (c4['data'] as { session?: { id?: string } }).session?.id));
    const done4 = waitFor((f) => f.type === 'event:turn.result' && f['sessionId'] === sid4);
    await cmd({ type: 'cmd:message.send', sessionId: sid4, text: 'раз' });
    await new Promise((r) => setTimeout(r, 1200));
    await cmd({ type: 'cmd:message.send', sessionId: sid4, text: 'два' });
    await done4;
    await new Promise((r) => setTimeout(r, 3000));
    const qm = gq.requests.filter((r) => r.tools.length > 0).map((r) => (JSON.stringify(r.body['messages']).includes('два') ? 'с «два»' : 'без «два»'));
    check('реплика посреди хода — в том же ходе, без лишнего хода', JSON.stringify(qm) === JSON.stringify(['без «два»', 'с «два»']), JSON.stringify(qm));
    // строка активности: имя инструмента приходит окну в начале вызова, до готового блока (вход ещё пишется)
    const toolStart = frames.findIndex((f) => f.type === 'event:stream.delta' && f['sessionId'] === sid4 && f['tool'] === 'Read');
    const toolDone = frames.findIndex((f) => f.type === 'event:message.assistant' && f['sessionId'] === sid4 && (f['block'] as { type?: string } | undefined)?.type === 'tool_use');
    check('активность: «готовит Read» приходит до готового вызова', toolStart >= 0 && toolDone > toolStart, `кадр имени #${toolStart}, готовый вызов #${toolDone}`);
  } else {
    check('реплика посреди хода — в том же ходе, без лишнего хода', false, 'не создалась сессия на профиле gwq');
  }
  await gq.close();

  // креды аккаунтов (11.12): общий settings.json («По умолчанию» — первый аккаунт) не должен подменять аккаунт на ключе
  // без своей папки. До правки все сессии таких аккаунтов уходили на первый аккаунт с его подменой моделей
  const mains = (g: { requests: CapturedRequest[] }) => g.requests.filter((r) => r.path.endsWith('/v1/messages') && r.tools.length > 0);
  const creds = (g: typeof gw) => mains(g).map((r) => `${r.auth ?? (r.key !== undefined ? `x-api-key ${r.key}` : 'без кредов')} · ${r.model ?? '?'}`).join(' | ');
  const c5 = await cmd({ type: 'cmd:session.new', profile: 'gw2', model: 'sonnet', cwd: proj });
  const sid5 = String(((c5['data'] as Record<string, unknown>)['sessionId'] ?? (c5['data'] as { session?: { id?: string } }).session?.id));
  await turn(sid5, 'второй аккаунт');
  const own = mains(gw2);
  check('второй аккаунт (ключ без своей папки): свой токен и адрес, чужая подмена sonnet снята',
    own.length > 0 && own.every((r) => r.auth === 'Bearer token-2' && r.model !== 'glm-first'), creds(gw2) || 'нет запросов');
  // gw принимает и аккаунт на ключе (Bearer fake), и «подписку» на токене (Bearer sk-ant-oat01-fake): чужого токена среди них нет
  const others = [...mains(gw), ...mains(gwq)];
  check('прочие аккаунты — со своими токенами (общий settings.json их не подменяет)',
    others.length >= 4 && others.every((r) => r.auth === 'Bearer fake' || r.auth === 'Bearer sk-ant-oat01-fake'), [...new Set(others.map((r) => r.auth))].join(', '));
  const leaked = mains(gwBase).length;
  check('шлюз первого аккаунта («По умолчанию») не получил ни одного запроса сессий других аккаунтов', leaked === 0, `${leaked} зап.`);
  // «По умолчанию» пользуется своим settings.json как раньше: адрес, токен и подмена модели первого аккаунта
  const c6 = await cmd({ type: 'cmd:session.new', model: 'sonnet', cwd: proj });
  const sid6 = String(((c6['data'] as Record<string, unknown>)['sessionId'] ?? (c6['data'] as { session?: { id?: string } }).session?.id));
  await turn(sid6, 'первый аккаунт');
  const baseMain = mains(gwBase).slice(leaked);
  check('«По умолчанию» — как раньше: адрес и токен своего settings.json, подмена модели на месте',
    baseMain.length > 0 && baseMain.every((r) => r.auth === 'Bearer token-first' && r.model === 'glm-first'), creds(gwBase) || 'нет запросов');
  // токен второго аккаунта — не в командной строке процесса (видна через ps): CLI получает путь к файлу оверлея (0600)
  const overlay = join(dir, 'launch', `${sid5}.json`);
  const overlayText = existsSync(overlay) ? readFileSync(overlay, 'utf8') : '';
  const overlayEnv = JSON.parse(overlayText || '{}').env as Record<string, string> | undefined;
  check('оверлей запуска — файл 0600 в <данные>/launch: токен аккаунта и сброс чужой подмены',
    overlayEnv?.['ANTHROPIC_AUTH_TOKEN'] === 'token-2' && overlayEnv?.['ANTHROPIC_DEFAULT_SONNET_MODEL'] === '' && (process.platform === 'win32' || (statSync(overlay).mode & 0o777) === 0o600),
    existsSync(overlay) ? `env ${JSON.stringify(overlayEnv)}` : `нет файла ${overlay}`);
  if (process.platform === 'linux') {
    const cmdlines = readdirSync('/proc').filter((p) => /^\d+$/.test(p)).map((p) => { try { return readFileSync(`/proc/${p}/cmdline`, 'utf8'); } catch { return ''; } });
    const withToken = cmdlines.filter((c) => c.includes('token-2')).length;
    const withFile = cmdlines.filter((c) => c.includes(`${join(dir, 'launch')}${process.platform === 'win32' ? '\\' : '/'}`)).length;
    check('токен второго аккаунта не в командной строке процессов, оверлей — путём к файлу', withToken === 0 && withFile >= 1, `с токеном ${withToken}, с файлом оверлея ${withFile}`);
  }
  // тот же аккаунт из тёплого процесса: оверлей ложится в процесс на prewarm (файл pool-<аккаунт>.json), claim его не снимает
  for (let i = 0; i < 200 && (sup.pool?.warm ?? 0) < 1; i++) await new Promise((r) => setTimeout(r, 100));
  const warmBefore = sup.pool?.warm ?? 0;
  const c7 = await cmd({ type: 'cmd:session.new', profile: 'gw2w', model: 'sonnet', cwd: proj });
  const sid7 = String(((c7['data'] as Record<string, unknown>)['sessionId'] ?? (c7['data'] as { session?: { id?: string } }).session?.id));
  await turn(sid7, 'второй аккаунт, тёплый');
  const warmOwn = mains(gw2w);
  check('второй аккаунт из тёплого процесса: свой токен, чужая подмена снята (оверлей с prewarm)',
    warmBefore === 1 && warmOwn.length > 0 && warmOwn.every((r) => r.auth === 'Bearer token-2w' && r.model !== 'glm-first'), `тёплых до сессии ${warmBefore}; ${creds(gw2w) || 'нет запросов'}`);
  await gw2.close();
  await gw2w.close();

  // размышления: что записал Claude Code в транскрипт, и что отдаёт supervisor
  const projects = join(home, '.claude', 'projects');
  const files = readdirSync(projects, { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl'));
  const tr = files.map((f) => readFileSync(join(projects, f), 'utf8')).join('\n');
  const inTranscript = [...tr.matchAll(/"type":"thinking","thinking":"([^"]*)"/g)].map((m) => m[1]);
  // справка: подставной шлюз отдаёт текст — Claude Code его и пишет; пустым он бывает в режиме updates (Anthropic)
  console.log(`  (в транскрипте Claude Code thinking: ${JSON.stringify(inTranscript)})`);
  const got = await cmd({ type: 'cmd:transcript.get', sessionId: sid });
  const items = ((got['data'] as { items?: Array<{ kind: string; data: { text?: string } }> }).items ?? []).filter((i) => i.kind === 'thinking');
  check('после ресинка размышления на месте (из журнала supervisor\'а)', items.length === 3 && items.every((i) => /думаю над ответом #\d/.test(i.data.text ?? '')), JSON.stringify(items.map((i) => i.data.text)));

  // сон без шва: остывшую будим заранее (окно открыло) — процесс поднимается с историей без хода и сам становится
  // «готова» (init CLI без ввода не шлёт — по initialize); сообщение идёт в этот же процесс, без второго запуска
  await cmd({ type: 'cmd:session.stop', sessionId: sid });
  const reqBefore = gw.requests.length;
  const mark = frames.length;
  const t0 = Date.now();
  const idleAgain = waitFor((f) => f.type === 'event:session.state' && f['sessionId'] === sid && f['state'] === 'idle', 30_000);
  const wr = ((await cmd({ type: 'cmd:session.wake', sessionId: sid }))['data'] as { result?: string }).result;
  await idleAgain;
  const wakeMs = Date.now() - t0;
  const reqDuringWake = gw.requests.length - reqBefore;
  const again = ((await cmd({ type: 'cmd:session.wake', sessionId: sid }))['data'] as { result?: string }).result;
  const t1 = Date.now();
  await turn(sid, 'после сна');
  const turnMs = Date.now() - t1;
  const states = frames.slice(mark).filter((f) => f.type === 'event:session.state' && f['sessionId'] === sid).map((f) => String(f['state']));
  check('пробуждение заранее: woken → «готова» без хода, потом alive; ход — в том же процессе',
    wr === 'woken' && again === 'alive' && reqDuringWake === 0 && JSON.stringify(states) === JSON.stringify(['initializing', 'idle', 'working', 'idle']),
    `${String(wr)}/${String(again)}, готова через ${wakeMs} мс, запросов к API при пробуждении ${reqDuringWake}, ход ${turnMs} мс, состояния ${states.join('→')}`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  ws.close();
  await sup.stop();
  await gw.close();
  await gwBase.close();
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name} — ${info}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
