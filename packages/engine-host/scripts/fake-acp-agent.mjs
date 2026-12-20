#!/usr/bin/env node
// Поддельный ACP-агент для тестов и стенда (harness/acp/client.spec.ts; дальше — рантайм и маппинг Gemini, «Вне
// Perimeter», свои агенты среза 6): настоящий `gemini --acp` на сервер не ставят — только установщик с релизом
// (docs/design/stories-harness.md §0). Имена методов и полей — research/acp-recon.md (режимы и модели — §3
// gemini-cli-recon.md); чего в разборе нет, — предположение, сверить на настоящем бинарнике (R2): обёртка уведомлений
// session/update {sessionId, update {sessionUpdate}}, content чанков {type: 'text', text}, kind и rawOutput
// инструмента, формы plan / compaction_update / subagent_update / requestedSchema, options {optionId, name}, поле
// requestId у $/cancel_request и то, как приходит вопрос ask_user (переключатель FAKE_ACP_ASK ниже).
//   `--version` → `gemini-cli 0.72.0`; иначе первый аргумент — `--acp`.
// Сессии — JSON внутри FAKE_ACP_HOME (fake-sessions.json): session/load работает после рестарта процесса. Журнал —
// fake-journal.jsonl там же: всё пришедшее и ушедшее (запросы, уведомления, решения) — тесты сверяют, что реально ушло;
// ключи в журнале затёрты. Без FAKE_ACP_HOME не работает: не писать в настоящий ~/.gemini.
// Сценарий — по слову в первом текстовом блоке промпта: «разреш» — session/request_permission на run_shell_command с
// четырьмя вариантами; «диф» — tool_call write_file с content.diff и запрос разрешения на правку; «вопрос» — вопрос
// инструмента ask_user (elicitation/create или request_permission с rawInput.questions); «долго» — ход на FAKE_ACP_LONG_MS
// с нарастающим выводом; «отмена» — то же, что «разреш»: ждёт session/cancel → $/cancel_request своего запроса и
// stopReason cancelled; «ошибк» — max_turn_requests; «план» — plan; «лимит» — usage_update {used, size, cost}; «сжат» —
// compaction_update и compaction_summary_chunk; «дочерн» — subagent_update; «чуж» — служебное: зовёт клиентские методы,
// которых Perimeter не объявлял (fs, terminal, elicitation); иначе — обзор: agent_thought_chunk, agent_message_chunk,
// tool_call и tool_call_update (run_shell_command, write_file с дифом), current_mode_update.
// Темп: FAKE_ACP_TICK_MS (пауза между чанками, 25), FAKE_ACP_LONG_MS (60 000), FAKE_ACP_HANG (методы через запятую —
// не отвечать вовсе). Вход: FAKE_ACP_AUTH=1 — auth_required (-32000) на session/* до authenticate; FAKE_ACP_NAME — имя в
// agentInfo (на стенде — gemini-cli); FAKE_ACP_ASK=elicitation|permission (форма вопроса, по умолчанию permission);
// FAKE_ACP_INIT_BROKEN=1 — initialize без protocolVersion (клиент должен отвергнуть такой ответ).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const VERSION = '0.72.0'; // пин Gemini CLI (stories-harness.md, H2.10): версия поддельного в --version и initialize
const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  process.stdout.write(`gemini-cli ${VERSION}\n`);
  process.exit(0);
}
if (argv[0] !== '--acp') {
  process.stderr.write(`fake-acp-agent: не знаю «${argv.join(' ')}» (ожидаю --acp или --version)\n`);
  process.exit(2);
}
const ACP_HOME = process.env.FAKE_ACP_HOME;
if (!ACP_HOME) {
  process.stderr.write('fake-acp-agent: нужен FAKE_ACP_HOME — без него не работаю (не пишу в настоящий ~/.gemini)\n');
  process.exit(2);
}
mkdirSync(ACP_HOME, { recursive: true });

const SESSIONS_FILE = join(ACP_HOME, 'fake-sessions.json');
const JOURNAL_FILE = join(ACP_HOME, 'fake-journal.jsonl');
const TICK = Number(process.env.FAKE_ACP_TICK_MS ?? 25);
const LONG_MS = Number(process.env.FAKE_ACP_LONG_MS ?? 60_000);
const HANG = new Set((process.env.FAKE_ACP_HANG ?? '').split(',').map((s) => s.trim()).filter(Boolean));
const AUTH = process.env.FAKE_ACP_AUTH === '1';
const AGENT_NAME = process.env.FAKE_ACP_NAME || 'fake-acp-agent';
const ASK = process.env.FAKE_ACP_ASK === 'elicitation' ? 'elicitation' : 'permission';
const INIT_BROKEN = process.env.FAKE_ACP_INIT_BROKEN === '1';

// ─── провод и журнал ─────────────────────────────────────────────────────────

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const journal = (dir, kind, extra) => {
  try { appendFileSync(JOURNAL_FILE, `${JSON.stringify({ ts: Date.now(), dir, kind, ...extra })}\n`); } catch { /* журнал не главное */ }
};
/** Секреты в журнале — только последние 4 символа: _meta['api-key'] и значения _meta.gateway.headers (журнал читают тесты и стенд). */
const tail4 = (v) => `…${v.slice(-4)}`;
const redact = (params) => {
  const meta = params?._meta;
  if (!params || typeof params !== 'object' || !meta || typeof meta !== 'object') return params;
  const out = { ...meta };
  if (typeof out['api-key'] === 'string') out['api-key'] = tail4(out['api-key']);
  if (out.gateway && typeof out.gateway === 'object' && out.gateway.headers && typeof out.gateway.headers === 'object') {
    out.gateway = { ...out.gateway, headers: Object.fromEntries(Object.entries(out.gateway.headers).map(([k, v]) => [k, typeof v === 'string' ? tail4(v) : v])) };
  }
  return { ...params, _meta: out };
};
const notify = (method, params) => { journal('out', 'notification', { method, params }); send({ jsonrpc: '2.0', method, params }); };
const respond = (id, method, result) => { journal('out', 'response', { id, method, result }); send({ jsonrpc: '2.0', id, result }); };
const respondError = (id, method, code, message) => { journal('out', 'response', { id, method, error: { code, message } }); send({ jsonrpc: '2.0', id, error: { code, message } }); };
let serverId = 0;
const serverRequest = (method, params) => { const id = ++serverId; journal('out', 'request', { id, method, params }); send({ jsonrpc: '2.0', id, method, params }); return id; };
const fail = (code, message) => Object.assign(new Error(message), { rpcCode: code });

// ─── состояние ────────────────────────────────────────────────────────────────

const readJson = (file, fallback) => {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback; } catch { return fallback; }
};
const store = readJson(SESSIONS_FILE, null) ?? { version: 1, sessions: {} };
const save = () => writeFileSync(SESSIONS_FILE, JSON.stringify(store));

let initialized = false;
let authenticated = !AUTH; // без FAKE_ACP_AUTH вход не нужен
const active = new Map(); // sessionId → идущий промпт
const asks = new Map();   // id запроса агента → {resolve, reject, method, sessionId} | {method, sessionId, cancelled}
let tcSeq = 0;

const now = () => Date.now();
const uid = () => randomUUID();
const iso = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function* chunks(s, n) { for (let i = 0; i < s.length; i += n) yield s.slice(i, i + n); }

const AUTH_METHODS = [{ id: 'gemini-api-key', name: 'Gemini API key' }, { id: 'oauth-personal', name: 'Sign in with Google' }];
const MODES = [{ id: 'default', name: 'Default' }, { id: 'auto_edit', name: 'Auto Edit' }, { id: 'yolo', name: 'Yolo' }, { id: 'plan', name: 'Plan' }];
const MODELS = [
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }, { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' }, { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite' },
];
/** session/new и session/load отвечают режимами и моделями (gemini-cli-recon.md §3) — историю по ACP прочитать нельзя. */
const sessionOptions = (s) => ({ modes: { availableModes: MODES, currentModeId: s.modeId }, models: { availableModels: MODELS, currentModelId: s.modelId } });
const sessionOf = (sessionId) => { const s = store.sessions[sessionId]; if (!s) throw fail(-32602, `session not found: ${sessionId}`); return s; };
const requireAuth = () => { if (AUTH && !authenticated) throw fail(-32000, 'auth_required'); };

const AGENT_CAPABILITIES = {
  loadSession: true,
  promptCapabilities: { image: true, audio: false, embeddedContext: true },
  mcpCapabilities: { http: true, sse: true },
  sessionCapabilities: { list: false, resume: false, close: false, delete: false, systemPrompt: false, additionalDirectories: false },
};

// ─── промпт ──────────────────────────────────────────────────────────────────

function newRun(sessionId, requestId) {
  const run = { id: requestId, sessionId, cancelled: false };
  active.set(sessionId, run);
  return run;
}
/** Промпт ещё идёт и его не прерывали — после каждого await сценарий проверяет это и молча выходит. */
const live = (run) => active.get(run.sessionId) === run && !run.cancelled;
async function tick(run) { await sleep(TICK); return live(run); }

const update = (run, u) => notify('session/update', { sessionId: run.sessionId, update: u });
const chunk = (run, sessionUpdate, text) => update(run, { sessionUpdate, content: { type: 'text', text } });
async function say(run, text, sessionUpdate = 'agent_message_chunk') {
  for (const piece of chunks(text, 9)) {
    if (!(await tick(run))) return false;
    chunk(run, sessionUpdate, piece);
  }
  return true;
}
const think = (run, text) => say(run, text, 'agent_thought_chunk');

/** tool_call в работе → toolCallId; конец — toolUpdate. */
function toolCall(run, fields) {
  const toolCallId = `tc_${++tcSeq}`;
  update(run, { sessionUpdate: 'tool_call', toolCallId, status: 'in_progress', locations: [], rawOutput: null, ...fields });
  return toolCallId;
}
const toolUpdate = (run, toolCallId, patch) => update(run, { sessionUpdate: 'tool_call_update', toolCallId, ...patch });

async function runShell(run, command, output) {
  const tc = toolCall(run, { title: `Shell: ${command}`, kind: 'execute', rawInput: { command }, content: null });
  if (!(await tick(run))) return null;
  toolUpdate(run, tc, { status: 'completed', rawOutput: { output, exitCode: 0 }, isError: false });
  return tc;
}

const OLD_TEXT = 'export function greet(name: string) {\n  return `Привет, ${name}`;\n}\n';
const NEW_TEXT = 'export function greet(name: string) {\n  return `Привет, ${name}!`;\n}\n';
const DIFF = { type: 'diff', path: 'src/app.ts', oldText: OLD_TEXT, newText: NEW_TEXT };

async function writeFile(run) {
  const tc = toolCall(run, { title: 'write_file src/app.ts', kind: 'edit', rawInput: { file_path: 'src/app.ts', content: NEW_TEXT }, content: DIFF });
  if (!(await tick(run))) return null;
  toolUpdate(run, tc, { status: 'completed', rawOutput: { written: true }, isError: false });
  return tc;
}

const usage = (run, used, cost = { amount: 0.0021, currency: 'USD' }) => update(run, { sessionUpdate: 'usage_update', used, size: 1_048_576, cost });

/** Конец промпта: открытые запросы сессии гасим (карточка без ответа у клиента не висит) и отвечаем на session/prompt. */
function finish(run, stopReason) {
  if (!live(run)) return;
  for (const id of [...asks.keys()]) if (!asks.get(id).cancelled && asks.get(id).sessionId === run.sessionId) closeAsk(id, false);
  const s = store.sessions[run.sessionId];
  if (s) { s.updatedAt = iso(); save(); }
  active.delete(run.sessionId);
  respond(run.id, 'session/prompt', { stopReason });
}
/** Закрыть свой запрос: cancelNotification — шлём клиенту $/cancel_request (отмена промпта). Запись оставляем отмеченной:
 *  поздний ответ клиента на отменённый запрос только журналим (с методом), в сценарий не отдаём. */
function closeAsk(id, cancelNotification) {
  const a = asks.get(id);
  if (!a || a.cancelled) return;
  if (cancelNotification) notify('$/cancel_request', { requestId: id });
  asks.set(id, { sessionId: a.sessionId, method: a.method, cancelled: true });
  a.reject(Object.assign(new Error('cancelled'), { cancelled: true }));
}
/** session/cancel: идущий промпт отвечает cancelled, его запросы агент отзывает сам. */
function cancelPrompt(sessionId) {
  const run = active.get(sessionId);
  if (!run) return false;
  run.cancelled = true;
  for (const id of [...asks.keys()]) if (!asks.get(id).cancelled && asks.get(id).sessionId === sessionId) closeAsk(id, true);
  active.delete(sessionId);
  respond(run.id, 'session/prompt', { stopReason: 'cancelled' });
  return true;
}

// ─── запросы агента → клиенту ───────────────────────────────────────────────

/** Обещание снимается ответом клиента, отменой промпта или нашим $/cancel_request. */
function ask(run, method, params) {
  const id = serverRequest(method, params);
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  asks.set(id, { resolve, reject, method, sessionId: run.sessionId });
  return { id, promise };
}
/** Ответ на request_permission: {outcome: {selected {optionId}}} | {outcome: {cancelled}} → optionId | 'cancelled' | null. */
const outcomeOf = (r) => (typeof r?.outcome?.selected?.optionId === 'string' ? r.outcome.selected.optionId : r?.outcome?.cancelled === true ? 'cancelled' : null);

const PERMISSION_OPTIONS = [
  { optionId: 'allow_once', name: 'Разрешить' }, { optionId: 'allow_always', name: 'Всегда разрешать' },
  { optionId: 'reject_once', name: 'Отклонить' }, { optionId: 'reject_always', name: 'Всегда отклонять' },
];

/** Разрешение на tool_call: запрос → решение клиента → результат инструмента. undefined — промпт отменён; null — без решения (отказ). */
async function withPermission(run, tc, toolCall, texts) {
  if (!(await tick(run))) return undefined;
  const { promise } = ask(run, 'session/request_permission', { sessionId: run.sessionId, toolCall: { toolCallId: tc, status: 'pending', ...toolCall }, options: PERMISSION_OPTIONS });
  let decision = null;
  try { decision = outcomeOf(await promise); } catch { /* промпт отменён или клиент ответил ошибкой — ниже разберёмся */ }
  if (!live(run)) return undefined;
  const ok = decision === 'allow_once' || decision === 'allow_always';
  toolUpdate(run, tc, ok ? texts.onAllow : texts.onDeny);
  if (!(await say(run, ok ? texts.allowed : texts.denied))) return undefined;
  return decision;
}

const SHELL = { title: 'Shell: rm -rf dist', kind: 'execute', rawInput: { command: 'rm -rf dist' }, content: null };

async function scPermission(run) {
  if (!(await think(run, 'Нужно удалить папку dist — спрошу разрешение.'))) return;
  const tc = toolCall(run, SHELL);
  const d = await withPermission(run, tc, SHELL, {
    onAllow: { status: 'completed', rawOutput: { output: 'removed 2 files', exitCode: 0 }, isError: false },
    onDeny: { status: 'failed', rawOutput: { output: 'Command rejected by user', exitCode: 1 }, isError: true },
    allowed: 'Готово: dist удалён.', denied: 'Команда отклонена — dist остался на месте.',
  });
  if (d === undefined) return;
  usage(run, 900);
  finish(run, 'end_turn');
}

const EDIT = { title: 'write_file src/app.ts', kind: 'edit', rawInput: { file_path: 'src/app.ts', content: NEW_TEXT }, content: DIFF };

async function scDiff(run) {
  if (!(await think(run, 'Поправлю greet в src/app.ts — покажу диф и спрошу разрешение.'))) return;
  const tc = toolCall(run, EDIT);
  const d = await withPermission(run, tc, EDIT, {
    onAllow: { status: 'completed', rawOutput: { written: true }, isError: false },
    onDeny: { status: 'failed', rawOutput: { written: false }, isError: true },
    allowed: 'Правка применена: greet теперь с восклицательным знаком.', denied: 'Правка отклонена — файл не тронут.',
  });
  if (d === undefined) return;
  usage(run, 700);
  finish(run, 'end_turn');
}

/** Вопрос инструмента ask_user — форма по ACP неизвестна (R2): две гипотезы, переключатель FAKE_ACP_ASK. */
const QUESTIONS = [{ question: 'Какие файлы включить в обзор?', options: ['Только src', 'Весь проект'] }];
async function scQuestion(run) {
  if (!(await think(run, 'Прежде чем делать обзор, спрошу про файлы.'))) return;
  const tc = toolCall(run, { title: 'ask_user', kind: 'other', rawInput: { questions: QUESTIONS }, content: null });
  if (!(await tick(run))) return;
  const req = ASK === 'elicitation'
    ? ask(run, 'elicitation/create', { message: QUESTIONS[0].question, requestedSchema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] } })
    : ask(run, 'session/request_permission', { sessionId: run.sessionId, toolCall: { toolCallId: tc, title: 'ask_user', kind: 'other', status: 'pending', rawInput: { questions: QUESTIONS }, content: null }, options: PERMISSION_OPTIONS });
  let answer = null; // что ответил клиент — в журнал и в rawOutput как есть
  try { answer = await req.promise; } catch (e) { if (!live(run)) return; answer = { error: e.rpcCode !== undefined ? { code: e.rpcCode, message: e.message } : { message: e.message } }; }
  if (!live(run)) return;
  toolUpdate(run, tc, { status: 'completed', rawOutput: { answer }, isError: false });
  const text = ASK === 'elicitation' ? answer?.action?.content?.answer ?? answer?.action?.type : answer?.outcome?.selected?.optionId ?? answer?.outcome?.cancelled;
  if (!(await say(run, `Ответ учтён: ${text ?? 'нет ответа'}. Делаю обзор по нему.`))) return;
  usage(run, 600);
  finish(run, 'end_turn');
}

async function scLong(run) {
  const started = now();
  if (!(await think(run, 'Запускаю сборку — это надолго.'))) return;
  const tc = toolCall(run, { title: 'Shell: npm run build', kind: 'execute', rawInput: { command: 'npm run build' }, content: null });
  if (!(await tick(run))) return;
  let lines = '';
  while (now() - started < LONG_MS) {
    if (!(await tick(run))) return;
    lines += `строка: компиляция…\n`;
    toolUpdate(run, tc, { status: 'in_progress', content: { type: 'content', content: lines } }); // живой вывод — содержимым tool_call_update
  }
  toolUpdate(run, tc, { status: 'completed', rawOutput: { lines: lines.split('\n').length - 1, exitCode: 0 }, isError: false });
  if (!(await say(run, 'Сборка закончена.'))) return;
  usage(run, 1500);
  finish(run, 'end_turn');
}

async function scError(run) {
  if (!(await think(run, 'Начинаю ход…'))) return;
  if (!(await tick(run))) return;
  usage(run, 1_040_000);
  finish(run, 'max_turn_requests');
}

const PLAN = ['Найти компоненты', 'Проверить снимок контекста', 'Поправить имена полей', 'Пересобрать и снять снимок'];
async function scPlan(run) {
  for (let done = 0; done <= PLAN.length; done++) {
    if (!(await tick(run))) return;
    update(run, {
      sessionUpdate: 'plan',
      entries: PLAN.map((content, i) => ({ content, priority: i === done ? 'high' : 'medium', status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending' })),
    });
  }
  if (!(await say(run, 'План выполнен: имена полей поправлены, снимок пересобран.'))) return;
  usage(run, 1100);
  finish(run, 'end_turn');
}

async function scLimit(run) {
  if (!(await think(run, 'Контекст почти полон — покажу расход.'))) return;
  if (!(await tick(run))) return;
  update(run, { sessionUpdate: 'usage_update', used: 990_000, size: 1_048_576, cost: { amount: 0.0842, currency: 'USD' } });
  if (!(await say(run, 'Использовано 990 000 из 1 048 576 токенов, за ход — 8 центов.'))) return;
  finish(run, 'end_turn');
}

async function scCompact(run) {
  if (!(await think(run, 'Контекст почти полон — сжимаю.'))) return;
  if (!(await tick(run))) return;
  update(run, { sessionUpdate: 'compaction_update', status: 'in_progress' });
  for (const piece of ['Цель: ', 'обзор клиента; ', 'текущий шаг: ', 'сборка.']) {
    if (!(await tick(run))) return;
    chunk(run, 'compaction_summary_chunk', piece);
  }
  if (!(await tick(run))) return;
  update(run, { sessionUpdate: 'compaction_update', status: 'completed' });
  update(run, { sessionUpdate: 'usage_update', used: 12_000, size: 1_048_576, cost: null });
  if (!(await say(run, 'Контекст сжат: оставил цель и текущий шаг, подробности — в истории.'))) return;
  finish(run, 'end_turn');
}

async function scChild(run) {
  if (!(await think(run, 'Разведку отдам субагенту.'))) return;
  const child = { sessionUpdate: 'subagent_update', sessionId: uid(), title: 'codebase_investigator', cwd: store.sessions[run.sessionId]?.cwd ?? process.cwd(), capabilities: {} };
  if (!(await tick(run))) return;
  update(run, { ...child, state: 'running' });
  if (!(await tick(run) && await tick(run))) return;
  update(run, { ...child, state: 'completed' });
  if (!(await say(run, 'Субагент вернул: README.md, package.json, src/app.ts.'))) return;
  usage(run, 1300);
  finish(run, 'end_turn');
}

/** Служебное: агент зовёт клиентские методы, которых Perimeter не объявлял (fs, terminal, elicitation) — каждое получает отказ,
 *  ход продолжается. Заодно — отмена запроса, которого клиент не знает (молча), и запрос, отменённый тут же (клиент гасит
 *  обработчик, даже если отмена пришла одним куском с запросом). */
const CLIENT_CALLS = [
  ['fs/read_text_file', { path: 'README.md', line: null, limit: null }],
  ['fs/write_text_file', { path: 'notes.txt', content: 'заметка' }],
  ['terminal/create', { command: 'echo hi' }],
  ['elicitation/create', { message: 'Продолжить?', requestedSchema: { type: 'object', properties: {} } }],
];
async function scClientCalls(run) {
  const answers = [];
  notify('$/cancel_request', { requestId: 'нет-такого-запроса' });
  if (!(await tick(run))) return;
  const { id, promise } = ask(run, 'fs/read_text_file', { path: 'package.json', line: null, limit: null });
  closeAsk(id, true); // отмена следом за запросом: $/cancel_request уходит той же пачкой строк
  try { await promise; answers.push('сразу-отменённый: ответился'); } catch { answers.push('сразу-отменённый: отменён'); }
  for (const [method, params] of CLIENT_CALLS) {
    if (!(await tick(run))) return;
    let refusal = null;
    try { await ask(run, method, params).promise; } catch (e) { refusal = e.rpcCode ?? null; }
    if (!live(run)) return;
    answers.push(refusal === null ? `${method}: ответился` : `${method}: ${refusal}`);
  }
  if (!(await say(run, `Клиент ответил: ${answers.join('; ')}.`))) return;
  finish(run, 'end_turn');
}

async function scOverview(run) {
  if (!(await think(run, 'Пользователь просит обзор: посмотрю состав папки и расскажу, что вижу.'))) return;
  update(run, { sessionUpdate: 'current_mode_update', currentModeId: store.sessions[run.sessionId]?.modeId ?? 'default' });
  if (!(await say(run, 'Посмотрю, что в папке.'))) return;
  if (!(await runShell(run, 'ls -la', 'total 24\ndrwxr-xr-x 3 yan yan 4096 Dec  6 12:00 .\n-rw-r--r-- 1 yan yan  312 Dec  6 11:58 README.md\n-rw-r--r-- 1 yan yan 1200 Dec  6 11:58 package.json'))) return;
  if (!(await writeFile(run))) return;
  if (!(await say(run, 'В папке README.md и package.json — небольшой проект на Node. Поправил greet в src/app.ts: теперь с восклицательным знаком.'))) return;
  usage(run, 1200);
  finish(run, 'end_turn');
}

const SCENARIOS = [[/разреш/i, scPermission], [/диф/i, scDiff], [/вопрос/i, scQuestion], [/долго/i, scLong], [/отмен/i, scPermission], [/ошибк/i, scError],
  [/план/i, scPlan], [/лимит/i, scLimit], [/сжат/i, scCompact], [/дочерн/i, scChild], [/чуж/i, scClientCalls]];
const runScenario = (text, run) => (SCENARIOS.find(([re]) => re.test(text))?.[1] ?? scOverview)(run)
  .catch((e) => process.stderr.write(`fake-acp: сценарий упал: ${e?.stack ?? e}\n`));

const promptText = (prompt) => Array.isArray(prompt) ? prompt.filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('\n') : '';

// ─── методы ───────────────────────────────────────────────────────────────────

/** Ответ придёт позже (session/prompt) — из finish()/cancelPrompt(). */
const PENDING = Symbol('pending');
const methods = {
  initialize() {
    if (initialized) throw fail(-32600, 'already initialized');
    initialized = true;
    if (INIT_BROKEN) return { agentInfo: { name: AGENT_NAME, version: VERSION } };
    return {
      protocolVersion: 1,
      agentInfo: { name: AGENT_NAME, version: VERSION },
      authMethods: AUTH ? AUTH_METHODS : [],
      agentCapabilities: AGENT_CAPABILITIES,
      _meta: { fake: true }, // незнакомый ключ: клиент должен пропустить, а не уронить
    };
  },
  authenticate(p) {
    const methodId = typeof p.methodId === 'string' ? p.methodId : '';
    if (AUTH && !AUTH_METHODS.some((m) => m.id === methodId)) throw fail(-32603, `unknown auth method: ${methodId}`);
    if (AUTH && methodId === 'gemini-api-key') {
      const key = p._meta?.['api-key'];
      if (typeof key !== 'string' || key.length < 8 || key.startsWith('bad')) throw fail(-32603, 'Invalid API key');
    }
    authenticated = true; // ключ и шлюз живут в памяти процесса (как у настоящей Gemini)
    return {};
  },
  'session/new'(p) {
    requireAuth();
    const t = iso();
    const id = uid();
    store.sessions[id] = {
      id, cwd: p.cwd ?? process.cwd(), createdAt: t, updatedAt: t, modeId: 'default', modelId: MODELS[0].id, prompts: 0, preview: '',
      mcpServers: (Array.isArray(p.mcpServers) ? p.mcpServers : []).map((m) => m?.name ?? null),
    };
    save();
    return { sessionId: id, ...sessionOptions(store.sessions[id]) };
  },
  'session/load'(p) {
    requireAuth();
    return { ...sessionOptions(sessionOf(p.sessionId)) }; // только режимы и опции — историю отдаёт журнал Perimeter
  },
  'session/prompt'(p, { id }) {
    requireAuth();
    const s = sessionOf(p.sessionId);
    if (active.has(p.sessionId)) throw fail(-32600, 'prompt already in progress for this session'); // один промпт на сессию; на настоящем — R2
    const text = promptText(p.prompt);
    s.preview = text.slice(0, 80);
    s.prompts += 1;
    s.updatedAt = iso();
    save();
    const run = newRun(p.sessionId, id);
    setTimeout(() => { if (live(run)) void runScenario(text, run); }, 0);
    return PENDING;
  },
  'session/cancel'(p) {
    sessionOf(p.sessionId);
    cancelPrompt(p.sessionId);
    return {};
  },
  'session/set_mode'(p) {
    const s = sessionOf(p.sessionId);
    if (!MODES.some((m) => m.id === p.modeId)) throw fail(-32602, `unknown mode: ${p.modeId}`);
    s.modeId = p.modeId;
    save();
    setTimeout(() => { if (store.sessions[s.id]) notify('session/update', { sessionId: s.id, update: { sessionUpdate: 'current_mode_update', currentModeId: s.modeId } }); }, 0);
    return {};
  },
  unstable_setSessionModel(p) {
    const s = sessionOf(p.sessionId);
    if (!MODELS.some((m) => m.id === p.modelId)) throw fail(-32602, `unknown model: ${p.modelId}`);
    s.modelId = p.modelId;
    save();
    return {};
  },
};

/** Клиент отменил свой запрос (например, session/prompt) — промпт этой сессии останавливаем. */
function onRequestCancelled(params) {
  const run = [...active.values()].find((r) => r.id === params?.requestId);
  if (run) cancelPrompt(run.sessionId);
}

async function handle(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { process.stderr.write('fake-acp: пропуск строки не-JSON\n'); return; }
  if (!msg || typeof msg !== 'object') return;
  if (typeof msg.method === 'string') {
    if (msg.id === undefined || msg.id === null) {
      journal('in', 'notification', { method: msg.method, params: msg.params });
      if (msg.method === '$/cancel_request') onRequestCancelled(msg.params);
      return;
    }
    const { id, method, params } = msg;
    journal('in', 'request', { id, method, params: redact(params), jsonrpc: msg.jsonrpc });
    if (HANG.has(method)) return;
    if (!initialized && method !== 'initialize') { respondError(id, method, -32600, 'not initialized'); return; }
    const fn = methods[method];
    if (!fn) { respondError(id, method, -32601, `Method not found: ${method}`); return; }
    try { const r = await fn(params ?? {}, { id }); if (r !== PENDING) respond(id, method, r); } catch (e) { respondError(id, method, e.rpcCode ?? -32603, e.message); }
    return;
  }
  if (msg.id !== undefined && msg.id !== null) {
    const a = asks.get(msg.id);
    journal('in', 'response', { id: msg.id, method: a?.method, ...(msg.error !== undefined ? { error: msg.error } : { result: msg.result }) });
    if (!a || a.cancelled) return;
    asks.delete(msg.id);
    if (msg.error !== undefined) a.reject(fail(msg.error.code, msg.error.message));
    else a.resolve(msg.result);
  }
}

// ─── главный цикл ─────────────────────────────────────────────────────────────

let queue = Promise.resolve(); // сообщения обрабатываются по порядку: ответы уходят в порядке запросов
createInterface({ input: process.stdin, crlfDelay: Infinity })
  .on('line', (line) => { const s = line.trim(); if (s) queue = queue.then(() => handle(s)); })
  .on('close', () => { process.stdout.write('', () => process.exit(0)); }); // хвост stdout сброшен — выходим
process.stderr.write(`fake-acp-agent ${VERSION}: FAKE_ACP_HOME=${ACP_HOME}\n`);
