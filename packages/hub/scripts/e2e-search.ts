// Живой прогон поиска по сессиям в v2 (этап 3, Э3-7a): хаб и хост движков — два процесса из исходников (hub-main.ts,
// host-main.ts) во временных HOME и данных; клиент — ws уровня 2 (+ одно рукопожатие уровня 1). Журналы ленты написаны
// заранее тем же appendJournal (как их пишет хаб) в <данные>/feeds, реестр хоста — с теми же сессиями остывшими
// (настоящим движком здесь не гоняется: остывшие не поднимаются). Шаги: возможность search в ack → cmd:search.query по
// журналу, перестроенному из файлов после старта → kinds, limit/truncated, сниппет с маской секрета, пустой запрос →
// уровень 1 — UNSUPPORTED → SIGTERM обоим по PID → порты свободны.
// Запуск (из корня репозитория): npx tsx packages/hub/scripts/e2e-search.ts     Код выхода 0 — всё сошлось.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { searchDataSchema } from '@perimeter/protocol';
import { appendJournal } from '../src/journal.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-search-'));
const data = join(home, 'data');
const feeds = join(data, 'feeds');
const cwd = join(home, 'proj');
mkdirSync(feeds, { recursive: true });
mkdirSync(cwd, { recursive: true });

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.setTimeout(1000, () => { s.destroy(); resolve(false); });
});
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/* ─── данные до старта: две сессии, журналы ленты — записями хаба (реплика, размышление, ответ, шаг с результатом) ─── */
const sidA = randomUUID();
const sidB = randomUUID();
const SECRET = 'sk-ant-api03-AbCdEf0123456789AbCdEf';
const event = (sessionId: string, seq: number, f: { type: string } & Record<string, unknown>, iv?: { id: string; v: number }): void => { appendJournal(feeds, sessionId, { t: 'e', seq, ts: 1_700_000_000_000 + seq * 1000, f: { v: 1, ts: 1_700_000_000_000 + seq * 1000, sessionId, seq, ...f }, ...(iv ? { iv } : {}) }); };
// A: «Редизайн клиента»
appendJournal(feeds, sidA, { t: 'u', seq: 0, ts: 1_700_000_000_000, text: 'как берётся контекст в статусе?', iv: { id: 'b0', v: 1 } });
event(sidA, 1, { type: 'event:message.assistant', messageId: 'm1', block: { type: 'thinking', thinking: 'Контекст в статусе — из usage' } }, { id: 'b1', v: 1 });
event(sidA, 2, { type: 'event:message.assistant', messageId: 'm2', block: { type: 'text', text: 'Контекст в статусе берётся из message.usage. Поправил status.ts.' } }, { id: 'b2', v: 1 });
event(sidA, 3, { type: 'event:message.assistant', messageId: 'm3', block: { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'grep -rn usage packages/web/src' } } }, { id: 'b3', v: 1 });
event(sidA, 4, { type: 'event:message.user', toolUseId: 't1', toolName: 'Bash', result: { stdout: 'status.ts: usedPercentage' } }, { id: 'b3', v: 2 });
// B: «Ёжики и секреты»
appendJournal(feeds, sidB, { t: 'u', seq: 0, ts: 1_700_000_100_000, text: 'посади ёжики', iv: { id: 'b0', v: 1 }, status: 'sent' });
event(sidB, 1, { type: 'event:message.assistant', messageId: 'm1', block: { type: 'text', text: `Ежики посажены. Ключ от API: OPENAI_KEY=${SECRET} — не коммитить.` } }, { id: 'b1', v: 1 });
writeFileSync(join(data, 'sessions.json'), `${JSON.stringify({ version: 1, sessions: [{ id: sidA, name: 'Редизайн клиента', cwd, claudeSessionId: 'fake-a' }, { id: sidB, name: 'Ёжики и секреты', cwd, claudeSessionId: 'fake-b' }] })}\n`, { mode: 0o600 });

const hostPort = await freePort();
const hubPort = await freePort();
// минимум окружения: никакого аккаунта, HOME и данные — временные; движок здесь не запускается (сессии остывшие)
const baseEnv = { PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'), PERIMETER_DATA: data, PERIMETER_PROJECTS_ROOT: join(home, 'store'), PERIMETER_IDLE_MS: '0' };
const children: ChildProcess[] = [];
/** Поднять процесс и дождаться его строки готовности; возвращает накопленный вывод. */
const up = (script: string, env: Record<string, string>, ready: RegExp): Promise<{ proc: ChildProcess; out: () => string }> => {
  let text = '';
  const proc = spawn(process.execPath, [...process.execArgv, '--import', 'tsx', join(repo, script)], { cwd: repo, env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(proc);
  for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { text += d.toString(); });
  const t0 = Date.now();
  return (async () => {
    while (!ready.test(text)) {
      if (Date.now() - t0 > 90_000) throw new Error(`${script}: не поднялся за 90 с; вывод:\n${text}`);
      if (proc.exitCode !== null) throw new Error(`${script}: вышел с кодом ${proc.exitCode}; вывод:\n${text}`);
      await sleep(100);
    }
    return { proc, out: () => text };
  })();
};
const down = (proc: ChildProcess): Promise<void> => new Promise((resolve) => {
  if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
  proc.once('exit', () => resolve());
  proc.kill('SIGTERM');
});

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
let failed = false;

type Frame = Record<string, unknown> & { id?: string; type?: string; ok?: boolean; code?: string; message?: string; data?: Record<string, unknown> };
class Client {
  readonly frames: Frame[] = [];
  private n = 0;
  private pending = new Map<string, { res: (f: Frame) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Frame;
      this.frames.push(f);
      const p = f.id ? this.pending.get(f.id) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f.id!);
      p.res(f);
    });
  }
  static open(url: string): Promise<Client> {
    return new Promise((res, rej) => { const ws = new WebSocket(url); ws.once('open', () => res(new Client(ws))); ws.once('error', rej); });
  }
  cmd(frame: object): Promise<Frame> {
    const id = `e${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  hello(proto?: number): Promise<Frame> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, ...(proto !== undefined ? { proto } : {}) }); }
  of(type: string): Frame[] { return this.frames.filter((f) => f.type === type); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Frame): Record<string, unknown> => f.data ?? {};

let host: ChildProcess | null = null;
let hub: ChildProcess | null = null;
let c: Client | null = null;
let old: Client | null = null;
try {
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/)).proc;
  check('два процесса поднялись (хост с двумя остывшими сессиями, хаб — с журналами в <данные>/feeds)', existsSync(join(data, 'host-token')) && existsSync(join(feeds, `${sidA}.jsonl`)));

  c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const hello = await c.hello(2);
  const features = (dataOf(hello)['features'] as string[] | undefined) ?? [];
  check('клиент уровня 2: ack proto 2, возможность search — в ack (объявляет сам хаб)', hello.ok === true && dataOf(hello)['proto'] === 2 && features.includes('search'), `возможностей ${features.length}: ${features.join(',')}`);
  const list = await c.cmd({ type: 'cmd:session.list' });
  check('сессии хоста в реестре хаба (иначе искать не по чему)', (dataOf(list)['sessions'] as unknown[] | undefined)?.length === 2);

  const t0 = Date.now();
  const q = await c.cmd({ type: 'cmd:search.query', query: 'контекст' });
  const first = Date.now() - t0;
  const parsed = searchDataSchema.safeParse(dataOf(q));
  const hits = parsed.success ? parsed.data.results : [];
  check('cmd:search.query «контекст» → ack по схеме searchDataSchema; индекс перестроен из журналов после старта хаба', q.ok === true && parsed.success, q.ok ? `${hits.length} находок, tookMs ${parsed.success ? parsed.data.tookMs : '?'} мс, первый запрос ${first} мс` : `${q.code}: ${q.message}`);
  check('ранжирование: реплика, размышление и ответ сессии «Редизайн клиента», сниппет с частями hit, itemId и seq — на месте', JSON.stringify(hits.map((h) => h.kind)) === JSON.stringify(['user', 'text', 'text']) && hits.every((h) => h.sessionId === sidA && h.name === 'Редизайн клиента' && h.snippet.some((p) => p.hit) && typeof h.itemId === 'string' && typeof h.seq === 'number'), JSON.stringify(hits.map((h) => [h.kind, h.snippet.map((p) => p.text).join('')])));
  check('подсветка — на сервере: в сниппете реплики ровно одно совпадение «контекст»', hits[0]?.snippet.filter((p) => p.hit).map((p) => p.text).join() === 'контекст', JSON.stringify(hits[0]?.snippet));

  const step = await c.cmd({ type: 'cmd:search.query', query: 'grep usage', kinds: ['step'] });
  const sh = dataOf(step)['results'] as Array<{ kind: string; snippet: Array<{ text: string; hit: boolean }>; itemId: string }>;
  check('kinds [step] + два слова (AND): шаг Bash с командой — один документ обеих версий (itemId b3), не имя и не ответ', step.ok === true && sh.length === 1 && sh[0]!.kind === 'step' && sh[0]!.itemId === 'b3' && sh[0]!.snippet.filter((p) => p.hit).length === 2, JSON.stringify(sh.map((h) => h.snippet.map((p) => p.text).join(''))));

  const masked = await c.cmd({ type: 'cmd:search.query', query: 'ключ' });
  const raw = JSON.stringify(dataOf(masked));
  check('маска секретов: ключа sk-… нет ни в одном поле ответа, в сниппете на его месте sk-***', masked.ok === true && !raw.includes(SECRET) && raw.includes('sk-***') && raw.includes('OPENAI_KEY'), raw.includes(SECRET) ? 'СЕКРЕТ УТЕК' : 'секрета в ответе нет');
  const yo = await c.cmd({ type: 'cmd:search.query', query: 'ежики' });
  const yh = dataOf(yo)['results'] as Array<{ kind: string; name: string }>;
  check('«ежики» → имя «Ёжики и секреты», реплика «посади ёжики» и ответ «Ежики посажены» (ё → е, всё — словами)', yo.ok === true && yh.length === 3 && yh[0]!.kind === 'name' && yh[0]!.name === 'Ёжики и секреты' && yh[1]!.kind === 'user' && yh[2]!.kind === 'text', JSON.stringify(yh.map((h) => h.kind)));

  const one = await c.cmd({ type: 'cmd:search.query', query: 'контекст', limit: 1 });
  const many = await c.cmd({ type: 'cmd:search.query', query: 'контекст', limit: 100 });
  check('limit 1 → одна находка и truncated: true; limit 100 → все три, truncated: false; пустой запрос → пусто', one.ok === true && (dataOf(one)['truncated'] === true) && (dataOf(one)['results'] as unknown[]).length === 1 && many.ok === true && dataOf(many)['truncated'] === false && (dataOf(many)['results'] as unknown[]).length === 3 && JSON.stringify(dataOf(await c.cmd({ type: 'cmd:search.query', query: '   ' }))) === '{"results":[],"truncated":false,"tookMs":0}');
  const none = await c.cmd({ type: 'cmd:search.query', query: 'такого слова нет' });
  check('слов нет — пустой результат, truncated: false, без ошибки', none.ok === true && (dataOf(none)['results'] as unknown[]).length === 0 && dataOf(none)['truncated'] === false);
  const bad = await c.cmd({ type: 'cmd:search.query', query: 'x', kinds: ['kb'] });
  check('неизвестный вид — отказ схемы (SCHEMA), соединение живёт', bad.ok === false && bad.code === 'SCHEMA' && (await c.cmd({ type: 'cmd:ping' })).ok === true, `${bad.code}`);
  c.close();

  // старое окно (уровень 1): возможности search в ack нет, команда — UNSUPPORTED
  old = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const h1 = await old.hello();
  const f1 = (dataOf(h1)['features'] as string[] | undefined) ?? [];
  const no = await old.cmd({ type: 'cmd:search.query', query: 'контекст' });
  check('уровень 1: в ack возможностей search нет (ему — cmd:sessions.search как раньше), команда — err UNSUPPORTED', h1.ok === true && !f1.includes('search') && no.ok === false && no.code === 'UNSUPPORTED', `${no.code}: ${no.message}`);
  old.close();
  // журнал не тронут запросами: тот же размер, что написали
  check('журналы на диске запросами не меняются', readFileSync(join(feeds, `${sidA}.jsonl`), 'utf8').trim().split('\n').length === 5);
} catch (e) {
  failed = true;
  check('прогон дошёл до конца', false, e instanceof Error ? e.message : String(e));
} finally {
  c?.close();
  old?.close();
  for (const proc of [hub, host]) if (proc) await down(proc);
  await sleep(300);
  const free = !(await portOpen(hostPort)) && !(await portOpen(hubPort));
  check('SIGTERM обоим по PID: процессы вышли, порты свободны', children.every((p) => p.exitCode !== null || p.signalCode !== null) && free, `коды ${children.map((p) => `${p.exitCode ?? p.signalCode}`).join(', ')}`);
  rmSync(home, { recursive: true, force: true });
  for (const [name, ok, info] of results) { if (!ok) failed = true; console.log(`${ok ? '  ok  ' : 'FAIL  '} ${name}${info ? ` — ${info}` : ''}`); }
  console.log(failed ? '\nИТОГ: не сошлось' : `\nИТОГ: всё сошлось (${results.length} проверок)`);
  process.exit(failed ? 1 : 0);
}
