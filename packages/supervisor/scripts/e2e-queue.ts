// e2e: очередь реплик через настоящий движок + менеджер и настоящий CLI (подставной шлюз, без токенов) —
// реплика во время хода попадает в очередь сессии, снимается, когда Claude Code записал её в транскрипт; смерть
// процесса возвращает реплику в «ждёт запуска», она уходит раньше нового сообщения.   npx tsx scripts/e2e-queue.ts
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Event } from '@perimeter/protocol';
import { SessionManager } from '../src/session/manager.js';
import { sdkFactory } from '../src/session/sdk.js';
import { recentUserMessages, transcriptPath } from '../src/transcript.js';
import { startFakeGateway } from './fake-gateway.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const home = mkdtempSync(join(tmpdir(), 'e2e-queue-'));
const cwd = join(home, 'proj'); mkdirSync(cwd);
const configDir = join(home, '.claude');
// 1: инструмент (граница шага) → 2: долгий текст → 3: инструмент → 4: текст → дальше текст
const gw = await startFakeGateway({ script: (n) => (n === 1 || n === 3 ? { toolUse: { name: 'Bash', input: { command: 'echo hi' } } } : n === 2 ? { delayMs: 3000, text: 'после инструмента' } : n === 4 ? { delayMs: 4000, text: 'ответ 4' } : { text: `ответ ${n}` }) });
const env: Record<string, string> = {
  ...process.env as Record<string, string>,
  HOME: home, CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
};
delete env['ANTHROPIC_API_KEY'];

const m = new SessionManager();
const events: Event[] = [];
m.subscribe((e) => {
  events.push(e);
  if (e.type === 'event:permission.request') void m.respondPermission(e.sessionId, e.requestId, 'allow');
});
m.queueTakenProbe = (sid) => {
  const info = m.get(sid);
  return info?.claudeSessionId ? recentUserMessages(transcriptPath(configDir, cwd, info.claudeSessionId), 0) : [];
};
const sess = { cwd, env, model: 'claude-sonnet-4-5', permissionMode: 'default' as const };
const id = m.create({ factory: sdkFactory(sess), resumeFactory: (_sid, info) => sdkFactory({ ...sess, resume: info.claudeSessionId }) });
const waitFor = async (pred: () => boolean, ms = 30_000, what = '') => {
  const t = Date.now();
  while (!pred()) {
    if (Date.now() - t > ms) throw new Error(`таймаут ожидания: ${what}`);
    await sleep(50);
  }
};
const results = () => events.filter((e) => e.type === 'event:turn.result').length;
const queueFrames = () => events.filter((e): e is Extract<Event, { type: 'event:session.queue' }> => e.type === 'event:session.queue');
let ok = true;
const check = (name: string, cond: boolean) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) ok = false; };

try {
  await sleep(2500); // init приходит только после первого сообщения — даём процессу подняться
  m.send(id, 'первое');
  await waitFor(() => events.some((e) => e.type === 'event:message.user'), 30_000, 'результат инструмента');
  // ход идёт (запрос 2 висит 3 с): реплика уходит в процесс и в очередь сессии
  m.send(id, 'второе', undefined, { clientTag: 'q-e2e' });
  await sleep(300);
  const q1 = JSON.stringify(m.get(id)?.queue?.map((q) => [q.id, q.text, q.sent]));
  check(`реплика в очереди: ${q1}`, q1 === JSON.stringify([['q-e2e', 'второе', true]]));
  check('кадр event:session.queue ушёл', queueFrames().at(-1)?.queue.some((q) => q.id === 'q-e2e') === true);
  // Claude Code взял «второе» после конца хода (новым ходом) и записал в транскрипт — очередь опустела;
  // второй результат инструмента — это уже ход на «второе»
  await waitFor(() => events.filter((e) => e.type === 'event:message.user').length >= 2, 60_000, 'инструмент второго хода');
  await waitFor(() => m.get(id)?.queue === undefined, 10_000, 'очередь опустела по транскрипту');
  check('очередь опустела, когда реплика записана в транскрипт', m.get(id)?.queue === undefined);
  check('кадр опустевшей очереди ушёл', queueFrames().at(-1)?.queue.length === 0);

  // запрос 4 висит 4 с — ход идёт: ставим «третье» и убиваем процесс, пока агент её не взял
  m.send(id, 'третье', undefined, { clientTag: 'q-3' });
  await sleep(100);
  check('«третье» в очереди (ушло в процесс)', m.get(id)?.queue?.some((q) => q.id === 'q-3' && q.sent) === true);
  await m.stop(id);
  check(`после смерти процесса реплика ждёт запуска: ${JSON.stringify(m.get(id)?.queue?.map((q) => [q.id, q.sent]))}`, JSON.stringify(m.get(id)?.queue?.map((q) => [q.id, q.sent])) === JSON.stringify([['q-3', false]]));
  check(`состояние ${m.get(id)?.state}`, m.get(id)?.state === 'dead');

  // возрождение новым сообщением: ждавшая уходит раньше — Claude Code делает её отдельным ходом, потом ход на «четвёртое»
  m.send(id, 'четвёртое');
  // итогов три: «первое» (ход на «второе» убит остановкой), затем «третье» и «четвёртое»
  await waitFor(() => results() >= 3, 90_000, 'итоги возрождённой сессии (на «третье» и «четвёртое»)');
  await sleep(2600);
  const reqs = gw.requests.map((r) => JSON.stringify(r.body['messages']));
  const firstThird = reqs.findIndex((b) => b.includes('третье'));
  const firstFourth = reqs.findIndex((b) => b.includes('четвёртое'));
  check(`«третье» ушла раньше «четвёртое» (запросы ${firstThird} < ${firstFourth})`, firstThird >= 0 && firstFourth > firstThird);
  check(`очередь в конце пуста: ${JSON.stringify(m.get(id)?.queue)}`, m.get(id)?.queue === undefined);
} catch (err) {
  ok = false;
  console.log('FAIL', String(err));
  for (const e of events) if (e.type === 'event:error' || e.type === 'event:session.queue' || e.type === 'event:turn.result') console.log('  ', e.type, JSON.stringify(e).slice(0, 220));
}
await m.stop(id).catch(() => undefined);
await gw.close();
process.exit(ok ? 0 : 1);
