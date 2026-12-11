// Живая проверка настоящим Claude Code (CLI из Agent SDK) без токенов и сети: чьи креды и адрес уйдут в API,
// когда они заданы в трёх местах сразу — окружение процесса, settings.json и оверлей --settings (Options.settings).
// Так настраивается GLM у владельца локально (~/.claude/settings.json → z.ai): аккаунт на ключе из profiles.json
// живёт в той же папке и без оверлея ходит с чужим токеном. Итог на CLI 2.1.319 (11.12, положено в основу
// routingEnvOverlay в profiles.ts): env из settings.json папки бьёт env процесса; $HOME/.claude/settings.json не
// читается при другом CLAUDE_CONFIG_DIR; оверлей бьёт settings.json — объектом или путём к файлу, на холодном старте
// и на prewarm; пустая строка — сброс; оверлей на ходу (усилие, лимит) его не снимает.
// Запуск: npx tsx packages/supervisor/scripts/probe-settings-env.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { prewarm } from '@anthropic-ai/claude-agent-sdk/core';

interface Hit { path: string; auth?: string; key?: string; model?: string; cfg?: string }

/** Шлюз-приманка: пишет путь и заголовки кредов каждого запроса, на /v1/messages отвечает коротким стримом. */
async function gateway(): Promise<{ url: string; hits: Hit[]; close: () => Promise<void> }> {
  const hits: Hit[] = [];
  const srv = createServer(async (req: IncomingMessage, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw || '{}') as Record<string, unknown>; } catch { /* не JSON */ }
    const path = (req.url ?? '').split('?')[0] ?? '';
    hits.push({ path: path, auth: req.headers['authorization'], key: req.headers['x-api-key'], model: typeof body['model'] === 'string' ? body['model'] : undefined, cfg: req.headers['x-cfg'] });
    if (path.endsWith('/v1/messages/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ input_tokens: 10 }));
      return;
    }
    if (!path.endsWith('/v1/messages')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: path } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const model = String(body['model'] ?? 'm');
    send('message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
    send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ок' } });
    send('content_block_stop', { type: 'content_block_stop', index: 0 });
    send('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } });
    send('message_stop', { type: 'message_stop' });
    res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
    hits,
    close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }),
  };
}

interface Case {
  name: string;
  /** settings.json с таким блоком env: 'user' — $HOME/.claude, 'config' — $CLAUDE_CONFIG_DIR */
  file?: { at: 'user' | 'config'; env: Record<string, string> };
  env?: Record<string, string>;
  /** оверлей --settings (Options.settings) */
  settings?: unknown;
  /** --model (псевдоним: уйдёт ли подмена из settings.json) */
  model?: string;
  /** тёплый процесс: prewarm с теми же опциями, затем claim */
  warm?: boolean;
  /** оверлей на ходу ПОСЛЕ старта (claim/settings либо applyFlagSettings): усилие + лимит — как делает Perimeter */
  later?: Record<string, unknown>;
}

async function run(c: Case): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), 'pm-setenv-'));
  const proj = join(home, 'proj');
  mkdirSync(proj);
  mkdirSync(join(home, '.claude'), { recursive: true });
  const cfg = join(home, 'acct'); // «папка аккаунта» — не $HOME/.claude
  mkdirSync(cfg, { recursive: true });
  if (c.file) writeFileSync(join(c.file.at === 'user' ? join(home, '.claude') : cfg, 'settings.json'), JSON.stringify({ env: c.file.env }));
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: cfg,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    ...(c.env ?? {}),
  };
  const options: Options = { cwd: proj, env, maxTurns: 1, ...(c.model !== undefined ? { model: c.model } : {}), ...(c.settings !== undefined ? { settings: c.settings as Options['settings'] } : {}) };
  type Msg = { type: string; subtype?: string; is_error?: boolean; result?: unknown };
  let q: AsyncIterable<Msg> & { close(): void; applyFlagSettings?(s: unknown): Promise<unknown> };
  if (c.warm === true) {
    const spare = await prewarm({ options });
    q = spare.claim({ prompt: 'привет', options: { cwd: proj, ...(c.model !== undefined ? { model: c.model } : {}), ...(c.later !== undefined ? { settings: c.later as never } : {}) } }) as typeof q;
  } else if (c.later !== undefined) {
    // ввод — по готовности: initialize → оверлей на ходу → реплика
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const input = (async function* () { await gate; yield { type: 'user' as const, message: { role: 'user' as const, content: 'привет' }, parent_tool_use_id: null }; })();
    q = query({ prompt: input, options }) as typeof q;
    await (q as unknown as { initializationResult(): Promise<unknown> }).initializationResult();
    await q.applyFlagSettings!(c.later);
    release();
  } else q = query({ prompt: 'привет', options });
  let outcome = 'no result';
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const messages: string[] = [];
    outcome = await Promise.race([
      (async () => {
        for await (const m of q) {
          if (m.type === 'result') return `${m.subtype}${m.is_error ? `: ${String(m.result ?? '').slice(0, 160)}` : ''}`;
          messages.push(m.type);
        }
        return `closed (${messages.slice(-4).join(',')})`;
      })(),
      new Promise<string>((_, reject) => { timer = setTimeout(() => reject(new Error('таймаут 90 с')), 90_000); }),
    ]);
  } catch (e) {
    outcome = `THROWS: ${String(e).slice(0, 200)}`;
  } finally {
    if (timer) clearTimeout(timer);
    try { q.close(); } catch { /* процесс уже вышел */ }
  }
  rmSync(home, { recursive: true, force: true });
  return outcome;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const gateways = await Promise.all(['PROC', 'SET', 'CFG', 'FLAG'].map(async (label) => ({ label, ...(await gateway()) })));
  const url = Object.fromEntries(gateways.map((g) => [g.label, g.url])) as Record<string, string>;
  const proc = { ANTHROPIC_BASE_URL: url['PROC']!, ANTHROPIC_AUTH_TOKEN: 'PROC-TOKEN' };
  const set = { ANTHROPIC_BASE_URL: url['SET']!, ANTHROPIC_AUTH_TOKEN: 'SET-TOKEN' };
  const cfg = { ANTHROPIC_BASE_URL: url['CFG']!, ANTHROPIC_AUTH_TOKEN: 'CFG-TOKEN' };
  const flag = { ANTHROPIC_BASE_URL: url['FLAG']!, ANTHROPIC_AUTH_TOKEN: 'FLAG-TOKEN' };
  const cases: Case[] = [
    { name: '1 только окружение процесса', env: proc },
    { name: '2 settings.json в CLAUDE_CONFIG_DIR + окружение', file: { at: 'config', env: cfg }, env: proc },
    { name: '3 settings.json в $HOME/.claude, CLAUDE_CONFIG_DIR рядом (пустой)', file: { at: 'user', env: set }, env: proc },
    { name: '4 оверлей --settings (объект) против settings.json папки', file: { at: 'config', env: cfg }, env: proc, settings: { env: flag } },
    { name: '5 оверлей --settings (файл) против settings.json папки', file: { at: 'config', env: cfg }, env: proc, settings: '__FILE__' },
    { name: '6 оверлей "" по адресу и токену против settings.json папки', file: { at: 'config', env: cfg }, env: proc, settings: { env: { ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '' } } },
    { name: '7 оверлей "" по токену, адрес — из оверлея; в папке другой токен', file: { at: 'config', env: { ANTHROPIC_AUTH_TOKEN: 'CFG-TOKEN' } }, env: proc, settings: { env: { ...flag, ANTHROPIC_AUTH_TOKEN: '' } } },
    { name: '8 в папке адрес + токен; окружение и оверлей без адреса (anthropic)', file: { at: 'config', env: cfg }, env: { ANTHROPIC_API_KEY: 'sk-ant-PROC' }, settings: { env: { ANTHROPIC_API_KEY: 'sk-ant-PROC', ANTHROPIC_BASE_URL: '' } } },
  ];
  // «владелец локально»: в общей папке settings.json ведёт на чужой шлюз с подменами моделей и своим заголовком;
  // аккаунт на ключе из profiles.json — другие креды; оверлей — значения аккаунта, остальное пустой строкой (сброс)
  const foreign = { ...cfg, ANTHROPIC_DEFAULT_SONNET_MODEL: 'cfg-sonnet', ANTHROPIC_DEFAULT_OPUS_MODEL: 'cfg-opus', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'cfg-haiku', ANTHROPIC_MODEL: 'cfg-model', ANTHROPIC_CUSTOM_HEADERS: 'X-Cfg: 1' };
  const reset = { ANTHROPIC_DEFAULT_SONNET_MODEL: '', ANTHROPIC_DEFAULT_OPUS_MODEL: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: '', ANTHROPIC_MODEL: '', ANTHROPIC_CUSTOM_HEADERS: '' };
  const owner: Case = { file: { at: 'config', env: foreign }, env: proc, model: 'sonnet' };
  const fileDir = mkdtempSync(join(tmpdir(), 'pm-setenv-flag-'));
  const file = join(fileDir, 'settings.json');
  writeFileSync(file, JSON.stringify({ env: flag }));
  const ownerFile = join(fileDir, 'owner.json');
  writeFileSync(ownerFile, JSON.stringify({ autoCompactWindow: 600_000, env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '128000', ...proc, ...reset } }));
  cases.push(
    { name: '9 «владелец» без оверлея:settings.json папки против env аккаунта', ...owner },
    { name: '10 «владелец» с оверлеем-объектом: значения аккаунта, чужое — пустой строкой', ...owner, settings: { env: { ...proc, ...reset } } },
    { name: '11 то же файлом (--settings <путь>) с флагами окна и лимита', ...owner, settings: ownerFile },
    { name: '12 то же файлом через тёплый процесс (prewarm + claim)', ...owner, settings: ownerFile, warm: true },
    { name: '14 тёплый: оверлей файлом на prewarm, при claim — усилие и лимит (как Perimeter)', ...owner, settings: ownerFile, warm: true, later: { effortLevel: 'xhigh', ultracode: false, env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '128000' } } },
    { name: '15 холодный: оверлей файлом на старте, затем на ходу усилие и лимит (applyFlagSettings)', ...owner, settings: ownerFile, later: { effortLevel: 'xhigh', ultracode: false, env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '128000' } } },
    { name: '13 в папке x-api-key и токен подписки; аккаунт — Bearer, чужое погашено', file: { at: 'config', env: { ...cfg, ANTHROPIC_API_KEY: 'CFG-KEY', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-CFG' } }, env: { ANTHROPIC_BASE_URL: url['FLAG']!, ANTHROPIC_AUTH_TOKEN: 'FLAG-TOKEN' },
      settings: { env: { ANTHROPIC_BASE_URL: url['FLAG']!, ANTHROPIC_AUTH_TOKEN: 'FLAG-TOKEN', ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '' } } },
  );
  const rows: Record<string, string>[] = [];
  for (const c of cases) {
    for (const g of gateways) g.hits.length = 0;
    const outcome = await run(c.settings === '__FILE__' ? { ...c, settings: file } : c);
    const where = Object.fromEntries(gateways.map((g) => {
      const main = g.hits.filter((h) => h.path.endsWith('/v1/messages'));
      return [g.label, g.hits.length === 0 ? '—' : `${g.hits.length} зап.; /v1/messages ${main.length}: ${main.map((h) => `${h.auth ?? (h.key !== undefined ? `x-api-key ${h.key}` : 'без кредов')} (модель ${h.model ?? '?'}; X-Cfg ${h.cfg === undefined ? 'нет' : 'есть'})`).join(' | ') || 'нет'}`];
    }));
    rows.push({ случай: c.name, итог: outcome, ...where });
  }
  rmSync(fileDir, { recursive: true, force: true });
  for (const g of gateways) await g.close();
  for (const r of rows) {
    console.log(`\n${r['случай']!}\n   итог: ${r['итог']}`);
    for (const k of ['PROC', 'SET', 'CFG', 'FLAG']) console.log(`   ${k}: ${r[k]}`);
  }
  process.exit(0);
}
