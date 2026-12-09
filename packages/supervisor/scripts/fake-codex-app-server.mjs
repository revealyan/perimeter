#!/usr/bin/env node
// Поддельный `codex app-server` для тестов и стенда (harness/codex/client.spec.ts; дальше — рантайм и маппинг Codex):
// настоящий на сервер не ставят — только установщик с релизом (docs/design/stories-harness.md §0). Имена методов и полей —
// research/codex-recon.md; чего в разборе нет (обёртки уведомлений threadId/turnId/itemId, ответы account/*, формы
// вопросов, codexErrorInfo строкой) — предположение, сверить на настоящем бинарнике (R1).
//   `--version` → `codex-cli 0.174.0`; иначе первый аргумент — `app-server`.
// Нити — JSON внутри CODEX_HOME (fake-threads.json): thread/resume переживает рестарт процесса. Журнал —
// fake-journal.jsonl там же: всё пришедшее и ушедшее (запросы, уведомления, решения) — тесты сверяют, что реально ушло;
// apiKey в журнале затёрт. Без CODEX_HOME не работает: не писать в настоящий ~/.codex.
// Сценарий — по слову в тексте turn/start: «разреш» — item/commandExecution/requestApproval; «правк» — fileChange с дифами
// и item/fileChange/requestApproval; «сеть» — запрос с networkApprovalContext; «вопрос» — item/tool/requestUserInput;
// «закрыл» — сам шлёт serverRequest/resolved; «долго» — ход на минуту (FAKE_CODEX_LONG_MS) с outputDelta; «ошибк» —
// turn/completed failed с codexErrorInfo: UsageLimitExceeded; «план» — turn/plan/updated; «диф» — turn/diff/updated;
// «сжат» — элемент contextCompaction; «дочерн» — collabAgentToolCall и subAgentActivity; «патч» — обзор с правкой в
// песочнице (без спроса): одной репликой даёт и shell, и apply_patch (лента Codex, H1.2); иначе — обзор.
// Темп: FAKE_CODEX_TICK_MS (пауза между дельтами, 25), FAKE_CODEX_LONG_MS (60 000), FAKE_CODEX_RESOLVE_MS (500 — через
// сколько «закрыл» шлёт serverRequest/resolved), FAKE_CODEX_LOGIN_MS (1500 — вход кодом устройства),
// FAKE_CODEX_HANG (методы через запятую — не отвечать вовсе).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const VERSION = '0.174.0';
const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  process.stdout.write(`codex-cli ${VERSION}\n`);
  process.exit(0);
}
if (argv[0] !== 'app-server') {
  process.stderr.write(`fake-codex-app-server: не знаю «${argv.join(' ')}» (ожидаю app-server или --version)\n`);
  process.exit(2);
}
const CODEX_HOME = process.env.CODEX_HOME;
if (!CODEX_HOME) {
  process.stderr.write('fake-codex-app-server: нужен CODEX_HOME — без него не работаю (не пишу в настоящий ~/.codex)\n');
  process.exit(2);
}
mkdirSync(CODEX_HOME, { recursive: true });

const THREADS_FILE = join(CODEX_HOME, 'fake-threads.json');
const JOURNAL_FILE = join(CODEX_HOME, 'fake-journal.jsonl');
const CONFIG_FILE = join(CODEX_HOME, 'fake-config.json');
const AUTH_FILE = join(CODEX_HOME, 'auth.json');
const TICK = Number(process.env.FAKE_CODEX_TICK_MS ?? 25);
const LONG_MS = Number(process.env.FAKE_CODEX_LONG_MS ?? 60_000);
const RESOLVE_MS = Number(process.env.FAKE_CODEX_RESOLVE_MS ?? 500);
const LOGIN_MS = Number(process.env.FAKE_CODEX_LOGIN_MS ?? 1500);
const HANG = new Set((process.env.FAKE_CODEX_HANG ?? '').split(',').map((s) => s.trim()).filter(Boolean));

// ─── провод и журнал ─────────────────────────────────────────────────────────

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const journal = (dir, kind, extra) => {
  try { appendFileSync(JOURNAL_FILE, `${JSON.stringify({ ts: Date.now(), dir, kind, ...extra })}\n`); } catch { /* журнал не главное */ }
};
/** apiKey в журнале — только последние 4 символа: журнал читают тесты и стенд. */
const redact = (params) => params && typeof params === 'object' && typeof params.apiKey === 'string' ? { ...params, apiKey: `…${params.apiKey.slice(-4)}` } : params;
const notify = (method, params) => { journal('out', 'notification', { method, params }); send({ method, params }); };
const respond = (id, method, result) => { journal('out', 'response', { id, method, result }); send({ id, result }); };
const respondError = (id, method, code, message) => { journal('out', 'response', { id, method, error: { code, message } }); send({ id, error: { code, message } }); };
let serverId = 0;
const serverRequest = (method, params) => { const id = ++serverId; journal('out', 'request', { id, method, params }); send({ id, method, params }); return id; };
const fail = (code, message) => Object.assign(new Error(message), { rpcCode: code });

// ─── состояние ────────────────────────────────────────────────────────────────

const readJson = (file, fallback) => {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback; } catch { return fallback; }
};
const store = readJson(THREADS_FILE, null) ?? { version: 1, threads: {}, turns: {} };
const save = () => writeFileSync(THREADS_FILE, JSON.stringify(store));

let initialized = false;
const asks = new Map();    // id запроса сервера → {resolve, reject, method, turn}
const active = new Map();  // threadId → идущий ход
const usage = new Map();   // threadId → {inputTokens, outputTokens} за нить (в памяти: после рестарта заново)
let itemSeq = 0;

const now = () => Date.now();
const uid = () => randomUUID();
const iso = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function* chunks(s, n) { for (let i = 0; i < s.length; i += n) yield s.slice(i, i + n); }
const inputText = (input) => typeof input === 'string' ? input : Array.isArray(input) ? input.filter((x) => x?.type === 'text').map((x) => x.text ?? '').join('\n') : '';

function newThread(p = {}) {
  const id = uid();
  const t = iso();
  return {
    id, sessionId: id, forkedFromId: null, parentThreadId: null, attachedToThreadId: null, preview: '', ephemeral: !!p.ephemeral,
    modelProvider: p.modelProviderId ?? 'openai', model: p.model ?? 'gpt-5-codex', reasoningEffort: null,
    createdAt: t, updatedAt: t, recencyAt: t, status: 'idle', path: null, cwd: p.cwd ?? process.cwd(), cliVersion: VERSION,
    source: 'appServer', canAcceptDirectInput: true, section: null, projectId: null, historyMode: null,
  };
}
const threadOf = (threadId) => { const t = store.threads[threadId]; if (!t) throw fail(-32000, `thread not found: ${threadId}`); return t; };
const cwdOf = (turn) => store.threads[turn.threadId]?.cwd ?? process.cwd();

function newTurn(threadId) {
  const turn = { id: uid(), threadId, status: 'inProgress', items: [], error: null, cancelled: false, steers: [] };
  active.set(threadId, turn);
  return turn;
}
const publicTurn = (turn) => ({ id: turn.id, status: turn.status, items: turn.items, error: turn.error });
const ctx = (turn) => ({ threadId: turn.threadId, turnId: turn.id });
/** Ход ещё идёт и его не прерывали — после каждого await сценарий проверяет это и молча выходит. */
const live = (turn) => active.get(turn.threadId) === turn && !turn.cancelled;
async function tick(turn) { await sleep(TICK); return live(turn); }
const status = (threadId, s) => notify('thread/status/changed', { threadId, status: s });

// ─── элементы хода ────────────────────────────────────────────────────────────

function itemStart(turn, fields) {
  if (!live(turn)) return null;
  const it = { ...fields, id: `item_${++itemSeq}`, startedAtMs: now(), completedAtMs: null };
  turn.items.push(it);
  notify('item/started', { ...ctx(turn), item: it });
  return it;
}
function itemDone(turn, it, patch = {}) {
  Object.assign(it, patch, { completedAtMs: now() });
  notify('item/completed', { ...ctx(turn), item: it });
}
const commandItem = (turn, command) => ({ type: 'commandExecution', command, cwd: cwdOf(turn), status: 'inProgress', commandActions: null, aggregatedOutput: '', exitCode: null, durationMs: null });

/** Сообщение агента: item/started с пустым текстом → дельты → item/completed с целым текстом. */
async function say(turn, text, phase = 'final_answer') {
  const it = itemStart(turn, { type: 'agentMessage', text: '', phase });
  if (!it) return null;
  for (const piece of chunks(text, 7)) {
    if (!(await tick(turn))) return null;
    it.text += piece;
    notify('item/agentMessage/delta', { ...ctx(turn), itemId: it.id, delta: piece });
  }
  itemDone(turn, it);
  return it;
}
/** Сводка размышлений: item/reasoning/summaryTextDelta по summaryIndex 0. */
async function think(turn, text) {
  const it = itemStart(turn, { type: 'reasoning', summary: [], content: null });
  if (!it) return null;
  for (const piece of chunks(text, 14)) {
    if (!(await tick(turn))) return null;
    notify('item/reasoning/summaryTextDelta', { ...ctx(turn), itemId: it.id, summaryIndex: 0, delta: piece });
  }
  itemDone(turn, it, { summary: [text] });
  return it;
}
async function run(turn, command, output, opts = {}) {
  const started = now();
  const it = itemStart(turn, commandItem(turn, command));
  if (!it) return null;
  if (opts.stream) {
    for (const piece of chunks(output, 30)) {
      if (!(await tick(turn))) return null;
      it.aggregatedOutput += piece;
      notify('item/commandExecution/outputDelta', { ...ctx(turn), itemId: it.id, delta: piece });
    }
  } else if (!(await tick(turn))) return null;
  itemDone(turn, it, { status: 'completed', aggregatedOutput: output, exitCode: opts.exitCode ?? 0, durationMs: now() - started });
  return it;
}
async function compactItem(turn) {
  const it = itemStart(turn, { type: 'contextCompaction' });
  if (!(it && await tick(turn) && await tick(turn) && await tick(turn))) return null;
  itemDone(turn, it);
  return it;
}

function addUsage(turn, inputTokens, outputTokens) {
  const u = usage.get(turn.threadId) ?? { inputTokens: 0, outputTokens: 0 };
  u.inputTokens += inputTokens;
  u.outputTokens += outputTokens;
  notify('thread/tokenUsage/updated', {
    ...ctx(turn),
    tokenUsage: {
      total: { inputTokens: u.inputTokens, outputTokens: u.outputTokens, totalTokens: u.inputTokens + u.outputTokens },
      last: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      model_context_window: 272_000,
    },
  });
}

// ─── запросы сервера → клиенту ───────────────────────────────────────────────

function ask(turn, method, params, opts = {}) {
  const id = serverRequest(method, params);
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  // selfClosing: сервер закроет запрос сам — ответ клиента (даже «метод не поддерживаю») только журналим
  asks.set(id, { resolve, reject, method, turn, selfClosing: !!opts.selfClosing });
  return { id, promise };
}
/** Закрыть запрос самим (serverRequest/resolved): обещание снимается с отвержением — сценарий идёт дальше как с отказом. */
function resolveAsk(requestId) {
  const a = asks.get(requestId);
  if (!a) return;
  asks.delete(requestId);
  notify('serverRequest/resolved', { threadId: a.turn.threadId, requestId });
  a.reject(Object.assign(new Error('resolved'), { resolved: true }));
}
const accepted = (r) => typeof r?.decision === 'string' ? r.decision.startsWith('accept')
  : typeof r?.decision === 'object' && r.decision !== null && 'acceptWithExecpolicyAmendment' in r.decision;

// ─── конец хода ──────────────────────────────────────────────────────────────

function finish(turn, status_, error = null) {
  if (active.get(turn.threadId) !== turn) return;
  // запросы конца хода гасим сами (так делает настоящий) — иначе карточка у клиента висит без ответа
  for (const [id, a] of [...asks]) if (a.turn === turn) resolveAsk(id);
  turn.status = status_;
  turn.error = error;
  (store.turns[turn.threadId] ??= []).push(publicTurn(turn));
  if (store.threads[turn.threadId]) store.threads[turn.threadId].updatedAt = iso();
  save();
  notify('turn/completed', { threadId: turn.threadId, turn: publicTurn(turn) });
  status(turn.threadId, { type: 'idle' });
  active.delete(turn.threadId);
}

// ─── сценарии ────────────────────────────────────────────────────────────────

async function scOverview(turn) {
  if (!(await think(turn, 'Пользователь просит обзор: посмотрю состав папки и расскажу, что вижу.'))) return null;
  if (!(await say(turn, 'Посмотрю, что в папке.', 'commentary'))) return null;
  if (!(await run(turn, 'ls -la', 'total 24\ndrwxr-xr-x  3 yan yan 4096 Dec  6 12:00 .\n-rw-r--r--  1 yan yan  312 Dec  6 11:58 README.md\n-rw-r--r--  1 yan yan 1200 Dec  6 11:58 package.json'))) return null;
  if (!(await say(turn, 'В папке README.md и package.json — небольшой проект на Node. Ничего необычного, можно работать.'))) return null;
  addUsage(turn, 1200, 340);
  finish(turn, 'completed');
  return true;
}

/**
 * Обзор с правкой в песочнице (слово «патч», H1.2): как обзор, но после команды — fileChange без запроса. «Обзор» менять
 * нельзя: client.spec.ts сверяет состав его элементов по типам.
 */
async function scPatch(turn) {
  if (!(await think(turn, 'Пользователь просит обзор с правкой: посмотрю состав папки и поправлю greet.'))) return null;
  if (!(await say(turn, 'Посмотрю, что в папке, и поправлю greet.', 'commentary'))) return null;
  if (!(await run(turn, 'ls -la', 'total 24\ndrwxr-xr-x  3 yan yan 4096 Dec  6 12:00 .\n-rw-r--r--  1 yan yan  312 Dec  6 11:58 README.md\n-rw-r--r--  1 yan yan 1200 Dec  6 11:58 package.json'))) return null;
  const it = itemStart(turn, { type: 'fileChange', changes: [{ path: 'src/app.ts', kind: 'update', diff: DIFF }], status: 'inProgress' });
  if (!(it && await tick(turn))) return null;
  itemDone(turn, it, { status: 'completed' }); // в песочнице — без спроса
  if (!(await say(turn, 'В папке README.md и package.json — небольшой проект на Node. greet теперь с восклицательным знаком, правка применена.'))) return null;
  addUsage(turn, 1200, 340);
  finish(turn, 'completed');
  return true;
}

/** Команда или правка под запросом на разрешение: item/started → запрос сервера → решение клиента (или serverRequest/resolved). */
async function withApproval(turn, item, method, params, texts) {
  const it = itemStart(turn, item);
  if (!(it && await tick(turn))) return null;
  status(turn.threadId, { type: 'active', activeFlags: ['waitingOnApproval'] });
  const { id, promise } = ask(turn, method, { itemId: it.id, threadId: turn.threadId, turnId: turn.id, ...params }, { selfClosing: texts.selfCloseMs !== undefined });
  const selfClose = texts.selfCloseMs !== undefined ? setTimeout(() => resolveAsk(id), texts.selfCloseMs) : undefined;
  let result = null;
  try { result = await promise; } catch { /* закрыт самим или прерван */ }
  if (selfClose) clearTimeout(selfClose);
  if (!live(turn)) return null;
  const ok = accepted(result);
  itemDone(turn, it, ok ? texts.onAccept : texts.onDecline);
  if (!(await tick(turn))) return null;
  status(turn.threadId, { type: 'active', activeFlags: [] });
  if (!(await say(turn, ok ? texts.accepted : texts.declined))) return null;
  addUsage(turn, 900, 210);
  finish(turn, 'completed');
  return true;
}

const DIFF = '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -10,7 +10,7 @@\n export function greet(name: string) {\n-  return `Привет, ${name}`;\n+  return `Привет, ${name}!`;\n }\n';

const scApproval = (turn) => withApproval(turn, commandItem(turn, 'rm -rf dist'), 'item/commandExecution/requestApproval',
  { reason: 'Команда удаляет файлы', command: 'rm -rf dist', cwd: cwdOf(turn), availableDecisions: ['accept', 'acceptForSession', 'decline'] },
  { onAccept: { status: 'completed', aggregatedOutput: 'removed 2 files', exitCode: 0, durationMs: 15 },
    onDecline: { status: 'declined', aggregatedOutput: '', exitCode: null, durationMs: 3 },
    accepted: 'Готово: dist удалён.', declined: 'Команда отклонена — dist остался на месте.' });

const scFileChange = (turn) => withApproval(turn, { type: 'fileChange', changes: [{ path: 'src/app.ts', kind: 'update', diff: DIFF }], status: 'inProgress' },
  'item/fileChange/requestApproval',
  { reason: 'Правка файлов в рабочей папке', grantRoot: cwdOf(turn) },
  { onAccept: { status: 'completed' }, onDecline: { status: 'declined' },
    accepted: 'Правка применена: greet теперь с восклицательным знаком.', declined: 'Правка отклонена — файл не тронут.' });

const scNetwork = (turn) => withApproval(turn, commandItem(turn, 'curl -s https://api.example.com/v1/models'), 'item/commandExecution/requestApproval',
  { reason: 'Команде нужен доступ к сети', command: 'curl -s https://api.example.com/v1/models', cwd: cwdOf(turn),
    networkApprovalContext: { host: 'api.example.com', protocol: 'https' }, availableDecisions: ['accept', 'acceptForSession', 'decline'] },
  { onAccept: { status: 'completed', aggregatedOutput: '{"data":[]}', exitCode: 0, durationMs: 120 },
    onDecline: { status: 'declined', aggregatedOutput: '', exitCode: null, durationMs: 1 },
    accepted: 'Сеть разрешена — список моделей получен.', declined: 'Доступ к сети отклонён — запрос не выполнен.' });

const scResolved = (turn) => withApproval(turn, commandItem(turn, 'sleep 30'), 'item/commandExecution/requestApproval',
  { reason: 'Долгая команда', command: 'sleep 30', cwd: cwdOf(turn), availableDecisions: ['accept', 'acceptForSession', 'decline'] },
  { selfCloseMs: RESOLVE_MS,
    onAccept: { status: 'completed', aggregatedOutput: '', exitCode: 0, durationMs: RESOLVE_MS },
    onDecline: { status: 'declined', aggregatedOutput: '', exitCode: null, durationMs: RESOLVE_MS },
    accepted: 'Команда выполнена.', declined: 'Codex сам закрыл запрос — команда не выполнена.' });

async function scQuestion(turn) {
  if (!(await think(turn, 'Прежде чем делать обзор, спрошу про файлы.'))) return null;
  if (!(await tick(turn))) return null;
  const itemId = `item_${++itemSeq}`;
  status(turn.threadId, { type: 'active', activeFlags: ['waitingOnApproval'] });
  const { promise } = ask(turn, 'item/tool/requestUserInput', {
    itemId, threadId: turn.threadId, turnId: turn.id,
    questions: [{ id: 'q1', header: 'Файлы', question: 'Какие файлы включить в обзор?',
      options: [{ label: 'Только src', description: 'Без тестов и документации' }, { label: 'Всё', description: 'Весь проект' }],
      isOther: true, autoResolutionMs: 60_000 }],
  });
  let answers = {};
  try { answers = (await promise)?.answers ?? {}; } catch { if (!live(turn)) return null; }
  if (!live(turn)) return null;
  status(turn.threadId, { type: 'active', activeFlags: [] });
  if (!(await say(turn, `Ответ учтён: ${Object.values(answers).join(', ') || 'нет ответа'}. Делаю обзор по нему.`))) return null;
  addUsage(turn, 700, 160);
  finish(turn, 'completed');
  return true;
}

async function scLong(turn) {
  const started = now();
  const it = itemStart(turn, commandItem(turn, 'npm run build'));
  if (!(it && await tick(turn))) return null;
  let line = 0;
  while (now() - started < LONG_MS) {
    if (!(await tick(turn))) return null;
    for (const s of turn.steers.splice(0)) notify('item/commandExecution/outputDelta', { ...ctx(turn), itemId: it.id, delta: `[подмешано в ход] ${s}\n` });
    notify('item/commandExecution/outputDelta', { ...ctx(turn), itemId: it.id, delta: `строка ${++line}: компиляция…\n` });
  }
  itemDone(turn, it, { aggregatedOutput: `${line} строк вывода`, exitCode: 0, durationMs: now() - started });
  if (!(await say(turn, 'Сборка закончена.'))) return null;
  addUsage(turn, 1500, 900);
  finish(turn, 'completed');
  return true;
}

async function scError(turn) {
  if (!(await think(turn, 'Начинаю ход…'))) return null;
  if (!(await tick(turn))) return null;
  const error = { message: 'The usage limit has been exceeded. Try again later.', codexErrorInfo: 'UsageLimitExceeded', additionalDetails: null };
  notify('error', { ...ctx(turn), willRetry: false, error });
  finish(turn, 'failed', error);
  return true;
}

const PLAN = ['Найти компоненты', 'Проверить снимок контекста', 'Поправить имена полей', 'Пересобрать и снять снимок'];
async function scPlan(turn) {
  if (!(await think(turn, 'Составлю план: сначала осмотрюсь, потом правки.'))) return null;
  for (let done = 0; done <= PLAN.length; done++) {
    if (!(await tick(turn))) return null;
    notify('turn/plan/updated', {
      ...ctx(turn),
      plan: PLAN.map((step, i) => ({ step, status: i < done ? 'completed' : i === done ? 'inProgress' : 'pending' })),
      explanation: done === 0 ? 'План готов, начинаю' : done < PLAN.length ? `Шаг ${done} выполнен, перехожу к следующему` : 'Все шаги выполнены',
    });
  }
  if (!(await say(turn, 'План выполнен: имена полей поправлены, снимок пересобран.'))) return null;
  addUsage(turn, 1100, 280);
  finish(turn, 'completed');
  return true;
}

async function scDiff(turn) {
  if (!(await think(turn, 'Поправлю greet и покажу диф за ход.'))) return null;
  const it = itemStart(turn, { type: 'fileChange', changes: [{ path: 'src/app.ts', kind: 'update', diff: DIFF }], status: 'inProgress' });
  if (!(it && await tick(turn))) return null;
  itemDone(turn, it, { status: 'completed' }); // в песочнице — без спроса
  if (!(await tick(turn))) return null;
  notify('turn/diff/updated', { ...ctx(turn), diff: DIFF });
  if (!(await say(turn, 'За ход: +1 −1 в src/app.ts.'))) return null;
  addUsage(turn, 800, 200);
  finish(turn, 'completed');
  return true;
}

async function scCompact(turn) {
  if (!(await think(turn, 'Контекст почти полон — сжимаю.'))) return null;
  if (!(await compactItem(turn))) return null;
  if (!(await say(turn, 'Контекст сжат: оставил цель и текущий шаг, подробности — в истории.'))) return null;
  addUsage(turn, 100, 50);
  finish(turn, 'completed');
  return true;
}

/** Сжатие по RPC (thread/compact/start): ход сжатия с элементом contextCompaction. */
async function compact(threadId) {
  const turn = newTurn(threadId);
  status(threadId, { type: 'active', activeFlags: [] });
  notify('turn/started', { threadId, turn: publicTurn(turn) });
  if (await compactItem(turn)) finish(turn, 'completed');
}

async function scChild(turn) {
  if (!(await think(turn, 'Разведку отдам субагенту.'))) return null;
  const childId = uid();
  const call = itemStart(turn, { type: 'collabAgentToolCall', senderThreadId: turn.threadId, receiverThreadId: null, newThreadId: childId,
    prompt: 'Разведай структуру папки и верни список файлов', agentStatus: 'pendingInit' });
  if (!(call && await tick(turn))) return null;
  itemDone(turn, call, { agentStatus: 'running' });
  // дочерняя нить — отдельная, без прямого ввода (sessionId — корень дерева); thread/started для неё не шлём: как настоящий — вопрос (R1)
  const root = store.threads[turn.threadId]?.sessionId ?? turn.threadId;
  store.threads[childId] = { ...newThread({ cwd: cwdOf(turn) }), id: childId, sessionId: root, parentThreadId: turn.threadId,
    preview: 'Разведай структуру папки и верни список файлов', source: 'subAgent', canAcceptDirectInput: false };
  save();
  if (!(await tick(turn))) return null;
  const act = itemStart(turn, { type: 'subAgentActivity', threadId: childId, status: 'started' });
  if (!(act && await tick(turn) && await tick(turn))) return null;
  itemDone(turn, act, { status: 'completed' });
  if (!(await say(turn, 'Субагент вернул: README.md, package.json, src/app.ts.'))) return null;
  addUsage(turn, 1300, 420);
  finish(turn, 'completed');
  return true;
}

const SCENARIOS = [[/разреш/i, scApproval], [/правк/i, scFileChange], [/сеть/i, scNetwork], [/вопрос/i, scQuestion], [/закрыл/i, scResolved],
  [/долго/i, scLong], [/ошибк/i, scError], [/план/i, scPlan], [/диф/i, scDiff], [/сжат/i, scCompact], [/дочерн/i, scChild], [/патч/i, scPatch]];
const runScenario = (text, turn) => (SCENARIOS.find(([re]) => re.test(text))?.[1] ?? scOverview)(turn)
  .catch((e) => process.stderr.write(`fake-codex: сценарий упал: ${e?.stack ?? e}\n`));

// ─── аккаунт, модели, конфиг, MCP ─────────────────────────────────────────────

const MODELS = [
  { id: 'gpt-5-codex', model: 'gpt-5-codex', displayName: 'GPT-5 Codex', hidden: false, defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Быстрее' }, { reasoningEffort: 'medium', description: 'Баланс скорости и продуманности' },
      { reasoningEffort: 'high', description: 'Продуманнее' }, { reasoningEffort: 'xhigh', description: 'Ещё продуманнее, дольше' }],
    inputModalities: ['text', 'image'], isDefault: true, upgrade: null },
  { id: 'gpt-5-codex-max', model: 'gpt-5-codex-max', displayName: 'GPT-5 Codex Max', hidden: false, defaultReasoningEffort: 'high',
    supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Быстрее' }, { reasoningEffort: 'medium', description: 'Баланс' },
      { reasoningEffort: 'high', description: 'Продуманнее' }, { reasoningEffort: 'xhigh', description: 'Ещё продуманнее' },
      { reasoningEffort: 'ultra', description: 'Максимум размышлений' }],
    inputModalities: ['text', 'image'], isDefault: false, upgrade: null },
  // скрытая: в model/list попадает только с includeHidden
  { id: 'gpt-5-codex-mini', model: 'gpt-5-codex-mini', displayName: 'GPT-5 Codex Mini', hidden: true, defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'medium', description: '' }], inputModalities: ['text', 'image'], isDefault: false, upgrade: null },
];

const rateLimits = () => {
  const lim = { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: iso() }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: iso() } };
  return { rateLimits: lim, rateLimitsByLimitId: { codex: lim }, rateLimitResetCredits: { availableCount: 0 } };
};

function loginStart(p) {
  const loginId = uid();
  // варианты: {apiKey} | {type: 'apiKey'} | {chatgptDeviceCode} | {type: 'chatgptDeviceCode'} | {chatgpt} — обе формы терпим
  const variant = typeof p.apiKey === 'string' || p.type === 'apiKey' ? 'apiKey'
    : p.chatgptDeviceCode !== undefined || p.type === 'chatgptDeviceCode' ? 'chatgptDeviceCode'
      : p.chatgpt !== undefined || p.type === 'chatgpt' ? 'chatgpt' : undefined;
  if (variant === 'apiKey') {
    const key = typeof p.apiKey === 'string' ? p.apiKey : '';
    const ok = key.length >= 8 && !key.startsWith('bad');
    setTimeout(() => {
      if (ok) writeFileSync(AUTH_FILE, JSON.stringify({ type: 'apiKey', apiKey: key }));
      notify('account/login/completed', { loginId, success: ok, error: ok ? null : 'Invalid API key' });
    }, TICK);
    return { loginId };
  }
  if (variant === 'chatgptDeviceCode') {
    setTimeout(() => {
      writeFileSync(AUTH_FILE, JSON.stringify({ type: 'chatgpt', email: 'alex@example.com', planType: 'plus' }));
      notify('account/login/completed', { loginId, success: true, error: null });
    }, LOGIN_MS);
    return { loginId, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-EFGH' };
  }
  if (variant === 'chatgpt') {
    return { loginId, authUrl: 'https://auth.openai.com/oauth/authorize?client_id=fake&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=1' };
  }
  throw fail(-32602, 'unsupported login variant');
}

// ─── методы ───────────────────────────────────────────────────────────────────

const methods = {
  initialize() {
    if (initialized) throw fail(-32000, 'already initialized');
    initialized = true;
    return {}; // форма ответа — на настоящем бинарнике (R1)
  },
  'thread/start'(p) {
    const thread = newThread(p);
    store.threads[thread.id] = thread;
    save();
    setTimeout(() => notify('thread/started', { threadId: thread.id, thread }), 0); // после ответа
    return { thread };
  },
  'thread/resume'(p) {
    const thread = threadOf(p.threadId);
    setTimeout(() => notify('thread/started', { threadId: thread.id, thread }), 0);
    return { thread };
  },
  'thread/fork'(p) {
    const parent = threadOf(p.threadId);
    const thread = { ...newThread({ cwd: parent.cwd, model: parent.model }), forkedFromId: parent.id, sessionId: parent.sessionId, preview: parent.preview };
    store.threads[thread.id] = thread;
    store.turns[thread.id] = [...(store.turns[parent.id] ?? [])];
    save();
    setTimeout(() => notify('thread/started', { threadId: thread.id, thread }), 0);
    return { thread };
  },
  'thread/read'(p) {
    const thread = threadOf(p.threadId);
    return { thread, ...(p.includeTurns ? { turns: store.turns[thread.id] ?? [] } : {}) };
  },
  'thread/list'(p) {
    let list = Object.values(store.threads);
    if (typeof p.cwd === 'string') list = list.filter((t) => t.cwd === p.cwd);
    if (Array.isArray(p.sourceKinds)) list = list.filter((t) => p.sourceKinds.includes(t.source));
    if (typeof p.searchTerm === 'string' && p.searchTerm) list = list.filter((t) => `${t.id} ${t.preview ?? ''}`.includes(p.searchTerm));
    if (Array.isArray(p.includedThreadIds)) list = list.filter((t) => p.includedThreadIds.includes(t.id));
    if (Array.isArray(p.excludedThreadIds)) list = list.filter((t) => !p.excludedThreadIds.includes(t.id));
    if (p.parentThreadId !== undefined) list = list.filter((t) => t.parentThreadId === (p.parentThreadId ?? null));
    if (typeof p.limit === 'number') list = list.slice(0, p.limit);
    return { data: list, nextCursor: null };
  },
  'thread/unsubscribe'(p) { threadOf(p.threadId); return {}; },
  'thread/compact/start'(p) { const thread = threadOf(p.threadId); setTimeout(() => { void compact(thread.id); }, 0); return {}; },
  'turn/start'(p) {
    threadOf(p.threadId);
    if (active.has(p.threadId)) throw fail(-32000, 'turn already in progress'); // идущему ходу — steer
    const text = inputText(p.input);
    const threadId = p.threadId;
    const turn = newTurn(threadId);
    const thread = store.threads[threadId];
    // настройки хода становятся умолчаниями нити
    if (typeof p.model === 'string') thread.model = p.model;
    if (typeof p.effort === 'string') thread.reasoningEffort = p.effort;
    thread.preview = text.slice(0, 80);
    thread.updatedAt = iso();
    save();
    setTimeout(() => {
      if (!live(turn)) return;
      status(threadId, { type: 'active', activeFlags: [] });
      notify('turn/started', { threadId, turn: publicTurn(turn) });
      void runScenario(text, turn);
    }, 0);
    return { turn: publicTurn(turn) };
  },
  'turn/steer'(p) {
    threadOf(p.threadId);
    const turn = active.get(p.threadId);
    if (!turn) throw fail(-32000, 'no active turn'); // клиенту отсюда — turn/start
    if (p.expectedTurnId !== undefined && p.expectedTurnId !== turn.id) throw fail(-32000, 'expectedTurnId does not match the active turn');
    turn.steers.push(inputText(p.input));
    return { turnId: turn.id };
  },
  'turn/interrupt'(p) {
    threadOf(p.threadId);
    const turn = active.get(p.threadId);
    if (!turn || (p.turnId !== undefined && p.turnId !== turn.id)) throw fail(-32000, 'no active turn');
    turn.cancelled = true;
    finish(turn, 'interrupted');
    return {};
  },
  'model/list'(p) { return MODELS.filter((m) => p.includeHidden || !m.hidden).slice(0, typeof p.limit === 'number' ? p.limit : MODELS.length); },
  'account/read'() { return { account: readJson(AUTH_FILE, null), requiresOpenaiAuth: true, userId: null, workspaceRouting: null }; },
  'account/login/start'(p) { return loginStart(p); },
  'account/login/completed'() { return {}; }, // в настоящем — уведомление сервера; клиенту отвечать нечему
  'account/rateLimits/read'() { return rateLimits(); },
  'config/batchWrite'(p) {
    const cfg = readJson(CONFIG_FILE, {}) ?? {};
    for (const e of Array.isArray(p.edits) ? p.edits : []) if (typeof e?.keyPath === 'string') cfg[e.keyPath] = e.value;
    writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
    return {};
  },
  'mcpServerStatus/list'() { return { servers: [] }; },
  'serverRequest/resolved'() { return {}; }, // тоже уведомление сервера; клиент может прислать — принимаем
};

async function handle(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { process.stderr.write('fake-codex: пропуск строки не-JSON\n'); return; }
  if (!msg || typeof msg !== 'object') return;
  if (typeof msg.method === 'string') {
    if (msg.id === undefined || msg.id === null) { journal('in', 'notification', { method: msg.method, params: msg.params }); return; }
    const { id, method, params } = msg;
    journal('in', 'request', { id, method, params: redact(params) });
    if (HANG.has(method)) return;
    if (!initialized && method !== 'initialize') { respondError(id, method, -32000, 'not initialized'); return; }
    const fn = methods[method];
    if (!fn) { respondError(id, method, -32601, `Method not found: ${method}`); return; }
    try { respond(id, method, await fn(params ?? {})); } catch (e) { respondError(id, method, e.rpcCode ?? -32603, e.message); }
    return;
  }
  if (msg.id !== undefined && msg.id !== null) {
    const a = asks.get(msg.id);
    journal('in', 'response', { id: msg.id, method: a?.method, ...(msg.error !== undefined ? { error: msg.error } : { result: msg.result }) });
    if (!a || a.selfClosing) return;
    asks.delete(msg.id);
    if (msg.error !== undefined) a.reject(fail(msg.error.code, msg.error.message));
    else a.resolve(msg.result);
  }
}

// ─── главный цикл ─────────────────────────────────────────────────────────────

let queue = Promise.resolve(); // сообщения обрабатываются по порядку: turn/start → turn/steer
createInterface({ input: process.stdin, crlfDelay: Infinity })
  .on('line', (line) => { const s = line.trim(); if (s) queue = queue.then(() => handle(s)); })
  .on('close', () => { process.stdout.write('', () => process.exit(0)); }); // хвост stdout сброшен — выходим
process.stderr.write(`fake-codex-app-server ${VERSION}: CODEX_HOME=${CODEX_HOME}\n`);
