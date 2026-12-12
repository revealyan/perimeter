// Живая проверка клиента протокола v2 (src/lib/client.ts) против настоящего хаба и хоста движков (движок —
// подставной): рукопожатие уровня 2, команда, подписка, реплика → события ленты, обрыв → переподключение и
// подписка с курсором. Запуск: npx tsx apps/web/scripts/live-client.mts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ws = any; // @types/ws нет в пакете пульта: сокет — только мост
import { startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { echo, fakeQuery, newIo, sleep } from '../../../packages/engine-host/src/testkit.js';
import { HubClient, type ClientFrame } from '../src/lib/client.js';
import { LiveSource } from '../src/data/live.js';

const dir = mkdtempSync(join(tmpdir(), 'pm-live-client-'));
const token = randomBytes(8).toString('hex');
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io, { steps: 20, stepMs: 15 })) } });
let hub: HubWithHost = await startHub({ port: 0, feedsDir: dir, version: 't', engine: { url, token } });
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info: string) => { results.push([name, ok, info]); };
const until = async (what: string, test: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (!test()) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(10); } };

const events: ClientFrame[] = [];
let live: LiveSource | undefined; // источник данных поверх клиента — включается в конце прогона
const resub: ClientFrame[] = [];
let closes = 0;
const client = new HubClient({
  url: hub.server.url, retryMs: [100, 400],
  socket: (u) => { const ws: Ws = new WebSocket(u); return { send: (d) => ws.send(d), close: () => ws.close(), onOpen: (fn) => { ws.onopen = fn; }, onMessage: (fn) => { ws.onmessage = (e: { data: unknown }) => fn(String(e.data)); }, onClose: (fn) => { ws.onclose = fn; } }; },
  onEvent: (f) => { events.push(f); live?.ingest(f); if (f['type'] === 'client:resubscribed') resub.push(f); },
  onClose: () => { closes++; },
});
try {
  client.open();
  await until('готов', () => client.ready);
  check('рукопожатие уровня 2 прошло', client.state.generation === 1, JSON.stringify(client.state));
  const made = (await client.cmd({ type: 'cmd:session.new', cwd: dir, model: 'm', name: 'Клиент' }))['data'];
  const sid = String((made as { sessionId?: unknown }).sessionId);
  const ack = await client.subscribe(sid);
  await until('готова', () => events.some((f) => f['type'] === 'event:session.state' && f['sessionId'] === sid && f['state'] === 'idle'));
  const sent = await client.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' });
  await until('итог хода', () => events.some((f) => f['type'] === 'event:turn.result' && f['sessionId'] === sid));
  const items = events.filter((f) => f['type'] === 'event:feed.item').map((f) => f['item'] as { kind: string; data: { text?: string } });
  check('создание, подписка, реплика: пользователь и 20 блоков текста в ленте, итог хода, состояния', sent['ok'] === true && (ack['data'] as { mode: string }).mode === 'live'
    && items.filter((i) => i.kind === 'text').length === 20 && items.some((i) => i.kind === 'user' && i.data.text === 'привет') && items.some((i) => i.kind === 'turn'),
    `элементов ${items.length}: ${JSON.stringify(Object.fromEntries([...new Set(items.map((i) => i.kind))].map((k) => [k, items.filter((i) => i.kind === k).length])))}`);
  check('сигналы сессии и сведения приходят всем: created, updated, состояния', events.some((f) => f['type'] === 'event:session.created') && events.some((f) => f['type'] === 'event:session.updated') && ['working', 'idle'].every((s) => events.some((f) => f['type'] === 'event:session.state' && f['state'] === s)),
    JSON.stringify([...new Set(events.map((f) => String(f['type'])).filter((t) => t.startsWith('event:session.')))]));
  const cursor = client.lastSeq(sid);
  const before = events.length;
  await hub.server.close(); // хаб ушёл — клиент переподключается сам
  await until('клиент увидел обрыв', () => closes >= 1);
  const port = Number(new URL(hub.server.url).port); // тот же порт: клиент переподключается на него же
  hub = await startHub({ port, feedsDir: dir, version: 't', engine: { url, token } });
  await until('переподключился и готов', () => client.ready && client.state.generation >= 2);
  await until('подписка повторилась с курсором', () => resub.length >= 1);
  const r = resub[0]!;
  check('после обрыва: hello заново, подписка с since = последний виденный seq, сервер ответил догоном или снапшотом', (r['resume'] as { kind: string } | undefined)?.kind !== undefined && client.lastSeq(sid) === cursor,
    `since ${String(client.lastSeq(sid))} (курсор до обрыва ${String(cursor)}); resume ${JSON.stringify(r['resume'])}`);
  await client.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'вторая' });
  await until('второй итог', () => events.slice(before).some((f) => f['type'] === 'event:turn.result' && f['sessionId'] === sid));
  const turnResults = events.filter((f) => f['type'] === 'event:turn.result' && f['sessionId'] === sid);
  check('реплика после переподключения доходит и отвечается; seq монотонный', turnResults.length === 2 && client.lastSeq(sid) > cursor, `итогов ${turnResults.length}; seq ${String(client.lastSeq(sid))}`);
  const fail = await client.cmd({ type: 'cmd:message.send', sessionId: '11111111-1111-4111-8111-111111111111', text: 'x' }).then(() => 'ok', (e) => e.code);
  check('отказ сервера — ошибка с кодом', fail === 'SESSION_NOT_FOUND', String(fail));

  // источник данных поверх клиента: список сессий, лента из настоящего журнала и живых кадров, команда
  const source = new LiveSource(client, { env: 'here' });
  live = source;
  await source.start();
  const row = source.sessions.find((x) => x.id === sid);
  check('источник: список сессий из хаба — строка сессии с состоянием и моделью', row !== undefined && row.state === 'idle' && row.model.includes('m') && row.env === 'here', JSON.stringify(row));
  await source.open(sid); // подписка с курсором — сервер дошлёт снапшот, лента соберётся из элементов журнала
  await until('лента собрана из журнала', () => source.feed(sid).filter((x) => x.kind === 'you').length >= 2, 15_000);
  const feed = source.feed(sid);
  check('источник: лента — реплики человека и ответы агента из журнала хаба', feed[0]?.kind === 'you' && feed.filter((x) => x.kind === 'you').length === 2 && feed.filter((x) => x.kind === 'agent').length >= 20 && feed.at(-1)?.kind !== 'permission',
    `записей ${feed.length}: ${JSON.stringify(Object.fromEntries([...new Set(feed.map((x) => x.kind))].map((k) => [k, feed.filter((x) => x.kind === k).length])))}`);
  await source.send(sid, 'третья');
  await until('третья реплика и ответ дошли', () => source.feed(sid).filter((x) => x.kind === 'you').length >= 3 && source.feed(sid).filter((x) => x.kind === 'agent').length >= 40, 30_000);
  await until('сессия снова спокойна', () => source.sessions.find((x) => x.id === sid)?.state === 'idle', 15_000);
  const typing = source.feed(sid).filter((x) => x.kind === 'agent' && x.typing === true).length;
  check('источник: команда через хаб, живые кадры — в ленту; «печатает» снято на конце хода', typing === 0, `печатающих ${String(typing)}; записей ${String(source.feed(sid).length)}`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  client.close();
  await hub.server.close().catch(() => undefined);
  await host.close();
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name} — ${info}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
