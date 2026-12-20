// Ядро JSON-RPC по stdio против крошечного собеседника (файл во временной папке): ответ, уведомление, запрос сервера,
// таймаут, смерть процесса, битая строка, необязательный заголовок jsonrpc, stderr, close, неверная команда.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JsonRpcStdio, RpcError, type RpcExit, type RpcMessage, type RpcOptions } from './rpc.js';

/** Собеседник: отвечает на echo, шлёт уведомление и запрос сервера, умеет висеть, писать мусор и умирать. */
const PEER = `
import { createInterface } from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const seen = []; const raw = []; let n = 100;
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  raw.push(line);
  let m; try { m = JSON.parse(line); } catch { return; }
  seen.push(m);
  if (typeof m.method !== 'string') return; // ответ на наш запрос
  if (m.id === undefined) { if (m.method === 'hello') send({ method: 'noted', params: m.params }); return; }
  switch (m.method) {
    case 'echo': send({ id: m.id, result: m.params }); break;
    case 'raw': send({ id: m.id, result: raw }); break;
    case 'dump': send({ id: m.id, result: seen }); break;
    case 'ask': send({ id: m.id, result: null }); send({ id: ++n, method: 'ping', params: { v: m.params?.v ?? 0 } }); break;
    case 'hang': break;
    case 'garbage': process.stdout.write('это не json\\n\\n   \\n{"nope": 1}\\n'); send({ id: m.id, result: 'ok' }); break;
    case 'die': process.exit(7); break;
    case 'stderr': process.stderr.write('строка ' + m.params?.n + '\\n'); send({ id: m.id, result: null }); break;
    case 'version': send({ jsonrpc: '2.0', id: m.id, result: { version: 'строгий' } }); break;
    default: send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
  }
});
`;

const dirs: string[] = [];
const rpcs: JsonRpcStdio[] = [];
afterEach(async () => {
  for (const r of rpcs.splice(0)) await r.close().catch(() => undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** Убитый снаружи SIGKILL процесс: на POSIX — сигнал, на Windows — код 1 (TerminateProcess; сигналов там нет). */
const KILLED = process.platform === 'win32' ? { code: 1, signal: null } : { code: null, signal: 'SIGKILL' };

function peer(extra: Partial<RpcOptions> = {}) {
  if (!dirs.length) { dirs.push(mkdtempSync(join(tmpdir(), 'cc-rpc-'))); writeFileSync(join(dirs[0]!, 'peer.mjs'), PEER); }
  const notes: Array<{ method: string; params: unknown }> = [];
  const errs: string[] = [];
  const exits: RpcExit[] = [];
  const rpc = new JsonRpcStdio({
    command: [process.execPath, join(dirs[0]!, 'peer.mjs')],
    onNotification: (method, params) => notes.push({ method, params }),
    onStderr: (line) => errs.push(line),
    onExit: (e) => exits.push(e),
    ...extra,
  });
  rpcs.push(rpc);
  return { rpc, notes, errs, exits };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('не дождались');
    await sleep(10);
  }
}
const code = (e: unknown) => (e instanceof RpcError ? e.code : String(e));

describe('ответ и корреляция', () => {
  it('результат приходит по id; параллельные запросы не путаются', async () => {
    const { rpc } = peer();
    const rs = await Promise.all([1, 2, 3].map((i) => rpc.request('echo', { i })));
    expect(rs).toEqual([{ i: 1 }, { i: 2 }, { i: 3 }]);
    expect(await rpc.request('echo', 'плоско')).toBe('плоско');
    expect(await rpc.request('echo')).toBeUndefined(); // без params поля в строке нет
  });

  it('ошибка сервера — RpcError rpc с кодом и данными', async () => {
    const { rpc } = peer();
    const e = await rpc.request('нет-такого').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RpcError);
    expect((e as RpcError).code).toBe('rpc');
    expect((e as RpcError).rpcCode).toBe(-32601);
    expect((e as RpcError).message).toMatch(/нет-такого: Method not found \(-32601\)/);
  });

  it('заголовок jsonrpc: по умолчанию не пишем (Codex), с jsonrpcHeader — пишем (ACP); входящий с заголовком читается', async () => {
    const a = peer();
    await a.rpc.request('echo', 1);
    const rawA = (await a.rpc.request<string[]>('raw'))!;
    expect(rawA[0]).not.toContain('"jsonrpc"');
    expect(JSON.parse(rawA[0]!) as RpcMessage).toMatchObject({ id: 1, method: 'echo', params: 1 });
    const b = peer({ jsonrpcHeader: true });
    await b.rpc.request('echo', 1);
    expect((await b.rpc.request<string[]>('raw'))![0]).toContain('"jsonrpc":"2.0"');
    // сервер отвечает с заголовком — клиенту всё равно
    expect(await a.rpc.request('version')).toEqual({ version: 'строгий' });
  });
});

describe('уведомления и запросы сервера', () => {
  it('уведомление сервера → onNotification; наше уведомление доходит (сервер отвечает уведомлением)', async () => {
    const { rpc, notes } = peer();
    rpc.notify('hello', { a: 1 });
    await waitFor(() => notes.length > 0);
    expect(notes).toEqual([{ method: 'noted', params: { a: 1 } }]);
  });

  it('запрос сервера → обработчик по методу, результат уходит обратно; обработчик может быть асинхронным', async () => {
    const { rpc } = peer();
    const got: unknown[] = [];
    rpc.onRequest('ping', async (params) => { got.push(params); await sleep(5); return { double: (params as { v: number }).v * 2 }; });
    await rpc.request('ask', { v: 21 });
    await sleep(20); // ответ на ping пишется из обработчика — даём ему дойти
    const seen = (await rpc.request<RpcMessage[]>('dump'))!;
    expect(got).toEqual([{ v: 21 }]);
    expect(seen.find((m) => m.id === 101 && m.method === undefined)).toEqual({ id: 101, result: { double: 42 } });
  });

  it('нет обработчика — серверу -32601; обработчик бросил — -32603 с текстом; отписка снимает обработчик', async () => {
    const { rpc } = peer();
    await rpc.request('ask', {});
    await sleep(20);
    let seen = (await rpc.request<RpcMessage[]>('dump'))!;
    expect(seen.find((m) => m.id === 101 && m.method === undefined)).toMatchObject({ id: 101, error: { code: -32601 } });
    const off = rpc.onRequest('ping', () => { throw new Error('сломался'); });
    await rpc.request('ask', {});
    await sleep(20);
    seen = (await rpc.request<RpcMessage[]>('dump'))!;
    expect(seen.filter((m) => m.method === undefined && 'error' in m).at(-1)).toMatchObject({ error: { code: -32603, message: 'сломался' } });
    off();
    await rpc.request('ask', {});
    await sleep(20);
    seen = (await rpc.request<RpcMessage[]>('dump'))!;
    expect(seen.filter((m) => m.method === undefined && 'error' in m).at(-1)).toMatchObject({ error: { code: -32601 } });
  });
});

describe('таймаут, смерть, мусор', () => {
  it('таймаут — RpcError timeout; поздний ответ не роняет и соединение живо', async () => {
    const { rpc } = peer();
    const e = await rpc.request('hang', {}, 80).catch((x: unknown) => x);
    expect(code(e)).toBe('timeout');
    await sleep(50);
    expect(await rpc.request('echo', 'жив')).toBe('жив');
    expect(rpc.alive).toBe(true);
  });

  it('смерть процесса: ожидающие отвергаются dead, дальше запросы — dead, exited и onExit с кодом', async () => {
    const { rpc, exits } = peer();
    const p1 = rpc.request('hang').catch((x: unknown) => x);
    const p2 = rpc.request('die').catch((x: unknown) => x);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect([code(r1), code(r2)]).toEqual(['dead', 'dead']);
    expect((r1 as RpcError).message).toMatch(/hang: процесс мёртв \(код 7\)/);
    expect(await rpc.exited).toEqual({ code: 7, signal: null, reason: 'exit', detail: undefined });
    expect(exits).toHaveLength(1);
    expect(rpc.alive).toBe(false);
    expect(code(await rpc.request('echo').catch((x: unknown) => x))).toBe('dead');
    rpc.notify('hello'); // мёртвому — молча
    expect(rpc.exit).toMatchObject({ code: 7 });
  });

  it('сигнал снаружи (SIGKILL) — то же, с сигналом', async () => {
    const { rpc } = peer();
    const p = rpc.request('hang').catch((x: unknown) => x);
    await waitFor(() => rpc.pid !== undefined);
    process.kill(rpc.pid!, 'SIGKILL');
    expect(code(await p)).toBe('dead');
    expect(await rpc.exited).toMatchObject({ ...KILLED, reason: 'exit' });
  });

  it('битая строка, пустая строка и JSON без метода и id пропускаются — ответ после них читается', async () => {
    const { rpc, notes } = peer();
    expect(await rpc.request('garbage')).toBe('ok');
    expect(notes).toEqual([]);
    expect(await rpc.request('echo', 'после мусора')).toBe('после мусора');
  });

  it('stderr — строками в onStderr и в хвосте', async () => {
    const { rpc, errs } = peer();
    await rpc.request('stderr', { n: 5 });
    expect(errs).toEqual(['строка 5']);
    expect(rpc.stderrTail()).toEqual(['строка 5']);
  });
});

describe('закрытие и запуск', () => {
  it('close(): процесс гаснет, exited — closed, обработчики ответов после смерти никуда не пишут', async () => {
    const { rpc, exits } = peer();
    rpc.onRequest('ping', () => 1);
    await rpc.request('echo');
    await rpc.close();
    expect(rpc.alive).toBe(false);
    expect(await rpc.exited).toMatchObject({ reason: 'closed' });
    expect(exits).toHaveLength(1);
    await rpc.close(); // повторно — тихо
  });

  it('неверная команда: dead с текстом запуска, exited — spawn', async () => {
    const exits: RpcExit[] = [];
    const rpc = new JsonRpcStdio({ command: ['/нет/такого/бинаря'], onExit: (e) => exits.push(e) });
    rpcs.push(rpc);
    const e = await rpc.request('echo').catch((x: unknown) => x);
    expect(code(e)).toBe('dead');
    expect((e as RpcError).message).toMatch(/не запустился: .*ENOENT/);
    expect(await rpc.exited).toMatchObject({ reason: 'spawn' });
    expect(exits).toHaveLength(1);
    expect(() => new JsonRpcStdio({ command: [] })).toThrow(/команда не задана/);
  });
});
