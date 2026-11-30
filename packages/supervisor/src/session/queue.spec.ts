// Очередь реплик — собственность supervisor: отправленное во время хода видно в очереди сессии (и после закрытия
// окна — очередь едет в hello), взятие подтверждается транскриптом, смерть процесса возвращает реплики в «ждёт
// запуска», они уходят агенту раньше нового сообщения, неушедшую можно убрать (владелец 30.11).
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Event } from '@perimeter/protocol';
import { SessionManager } from './manager.js';
import type { EngineHooks } from './engine.js';
import type { QueryLike, SdkMsg, SdkUserInput } from './types.js';
import { recentUserMessages } from '../transcript.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const textOf = (u: SdkUserInput): string => {
  const c = u.message.content;
  return typeof c === 'string' ? c : c.filter((b) => b.type === 'text').map((b) => b.text).join('');
};

/** Процесс-подставыш: inputs — что ему отправили; emit — что он выдаёт наружу; ready — есть ли initializationResult. */
function proc(opts: { ready?: boolean } = {}) {
  const inputs: string[] = [];
  const pending: SdkMsg[] = [];
  let wake: (() => void) | null = null;
  const factory = (input: AsyncIterable<SdkUserInput>, _hooks: EngineHooks) => {
    void (async () => { for await (const u of input) inputs.push(textOf(u)); })().catch(() => undefined);
    const q: QueryLike = {
      [Symbol.asyncIterator]: () => (async function* () {
        for (;;) {
          while (pending.length) yield pending.shift()!;
          await new Promise<void>((r) => { wake = r; });
          wake = null;
        }
      })(),
      interrupt: async () => undefined,
      ...(opts.ready ? { initializationResult: () => Promise.resolve({} as never) } : {}),
    };
    return q;
  };
  const emit = (m: SdkMsg) => { pending.push(m); wake?.(); };
  return { inputs, emit, factory };
}

const init = (sid: string): SdkMsg => ({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'default', session_id: sid }) as SdkMsg;
const text = (t: string): SdkMsg => ({ type: 'assistant', message: { id: `m-${t}`, content: [{ type: 'text', text: t }] } }) as SdkMsg;
const toolResult = (): SdkMsg => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } }) as SdkMsg;
const result = (): SdkMsg => ({ type: 'result', subtype: 'success' }) as SdkMsg;

/** Транскрипт-подставыш: пишем реплики, как их пишет Claude Code, когда берёт. */
function transcript() {
  const dir = mkdtempSync(join(tmpdir(), 'queue-spec-'));
  mkdirSync(join(dir, 'proj'));
  const file = join(dir, 'proj', 's1.jsonl');
  const write = (t: string) => appendFileSync(file, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: t } })}\n`);
  return { file, write };
}

describe('очередь реплик у supervisor', () => {
  it('реплика во время хода — в очереди сессии и в кадре; агент взял (запись в транскрипте) — ушла из очереди', async () => {
    const p = proc();
    const tr = transcript();
    const events: Event[] = [];
    const m = new SessionManager();
    m.subscribe((e) => events.push(e));
    m.queueTakenProbe = (_sid, from) => recentUserMessages(tr.file, from);
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit(init('claude-1'));
    m.send(id, 'первое');
    await sleep(20);
    expect(m.get(id)?.state).toBe('working');
    m.send(id, 'второе', undefined, { clientTag: 'q-1' });
    await sleep(10);
    // процесс получил реплику сразу (как и раньше — подмешает на следующем шаге), очередь о ней знает
    expect(p.inputs).toEqual(['первое', 'второе']);
    expect(m.get(id)?.queue).toEqual([{ id: 'q-1', text: 'второе', ts: expect.any(Number), sent: true }]);
    const qFrames = () => events.filter((e) => e.type === 'event:session.queue');
    expect(qFrames().at(-1)).toMatchObject({ type: 'event:session.queue', queue: [{ id: 'q-1', text: 'второе', sent: true }] });

    // шаг хода прошёл, реплика ещё не взята — висит
    p.emit(toolResult());
    await sleep(450);
    expect(m.get(id)?.queue).toHaveLength(1);

    // Claude Code записал реплику в транскрипт (взял) + следующий шаг хода — сверка снимает её с очереди
    tr.write('второе');
    p.emit(toolResult());
    await sleep(450);
    expect(m.get(id)?.queue).toBeUndefined();
    expect(qFrames().at(-1)).toMatchObject({ queue: [] });
  });

  it('та же реплика другим текстом в транскрипте — не считается взятой', async () => {
    const p = proc();
    const tr = transcript();
    const m = new SessionManager();
    m.queueTakenProbe = (_sid, from) => recentUserMessages(tr.file, from);
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit(init('claude-1'));
    m.send(id, 'первое');
    m.send(id, 'второе');
    tr.write('совсем другое');
    p.emit(result());
    await sleep(450);
    expect(m.get(id)?.queue).toEqual([expect.objectContaining({ text: 'второе', sent: true })]);
  });

  it('транскрипт молчит до конца хода (нет файла, нет прав): реплики считаются взятыми — иначе повторились бы после смерти процесса', async () => {
    const p = proc();
    const m = new SessionManager();
    m.queueTakenProbe = () => []; // файл прочесть не удалось
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit(init('claude-1'));
    m.send(id, 'первое');
    m.send(id, 'второе');
    p.emit(result());
    await sleep(2800);
    expect(m.get(id)?.queue).toBeUndefined();
  });

  it('процесс умер, пока не взял: реплика снова ждёт запуска — переживает рестарт, убирается, уходит раньше нового сообщения', async () => {
    const p = proc();
    const m = new SessionManager();
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit(init('claude-1'));
    m.send(id, 'первое');
    m.send(id, 'ждущая');
    expect(m.get(id)?.queue).toEqual([expect.objectContaining({ text: 'ждущая', sent: true })]);
    expect(m.unqueue(id, m.get(id)!.queue![0]!.id)).toBe('sent'); // уже в процессе — убрать нельзя

    await m.stop(id);
    expect(m.get(id)).toMatchObject({ state: 'dead', queue: [{ text: 'ждущая', sent: false }] });
    const saved = m.snapshot();
    expect(saved[0]!.queue).toMatchObject([{ text: 'ждущая', sent: false }]);

    // рестарт supervisor'а
    const p2 = proc();
    const m2 = new SessionManager();
    m2.restore(saved, () => p2.factory);
    expect(m2.get(id)?.queue).toEqual([expect.objectContaining({ text: 'ждущая', sent: false })]);
    expect(m2.unqueue('nope', 'x')).toBe('not-found');

    m2.send(id, 'новое');
    await sleep(30);
    // ждавшая ушла первой, новая — за ней; обе уже в процессе
    expect(p2.inputs).toEqual(['ждущая', 'новое']);
    expect(m2.get(id)).toMatchObject({ state: 'working', queue: [{ text: 'ждущая', sent: true }] });
  });

  it('неушедшую реплику (после смерти процесса) можно убрать из очереди', async () => {
    const p = proc();
    const m = new SessionManager();
    const events: Event[] = [];
    m.subscribe((e) => events.push(e));
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit(init('claude-1'));
    m.send(id, 'первое');
    m.send(id, 'лишняя', undefined, { clientTag: 'q-x' });
    await m.stop(id);
    expect(m.unqueue(id, 'q-x')).toBe('ok');
    expect(m.get(id)?.queue).toBeUndefined();
    expect(events.filter((e) => e.type === 'event:session.queue').at(-1)).toMatchObject({ queue: [] });
    expect(m.unqueue(id, 'q-x')).toBe('not-found');
  });

  it('сессию будят без сообщения (открыли окно) — ждавшие реплики уходят агенту, ход начинается', async () => {
    const p = proc();
    const m = new SessionManager();
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit(init('claude-1'));
    m.send(id, 'первое');
    m.send(id, 'ждущая');
    await m.stop(id);
    const p2 = proc({ ready: true });
    const m2 = new SessionManager();
    m2.restore(m.snapshot(), () => p2.factory);
    expect(m2.wake(id)).toBe('woken');
    await sleep(40);
    expect(p2.inputs).toEqual(['ждущая']);
    expect(m2.get(id)).toMatchObject({ state: 'working', queue: [{ text: 'ждущая', sent: true }] });
  });

  it('без транскрипта (папки нет) конец хода снимает реплики: Claude Code забирает свою очередь концом хода', async () => {
    const p = proc();
    const m = new SessionManager();
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    m.send(id, 'первое');
    m.send(id, 'второе');
    expect(m.get(id)?.queue).toHaveLength(1);
    p.emit(result());
    await sleep(450);
    expect(m.get(id)?.queue).toBeUndefined();
  });

  it('реплика делегирования (internal) в очередь ленты не попадает', async () => {
    const p = proc();
    const m = new SessionManager();
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    m.send(id, 'первое');
    m.send(id, '[воркер] итог', undefined, { internal: true });
    expect(m.get(id)?.queue).toBeUndefined();
    await sleep(10);
    expect(p.inputs).toEqual(['первое', '[воркер] итог']);
  });
});

describe('recentUserMessages — реплики пользователя из хвоста транскрипта', () => {
  it('берёт user-записи с момента fromTs: строка и массив (текст + картинки), пропускает meta, инструмент и мусор', () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-tr-'));
    const file = join(dir, 's.jsonl');
    const ts = (s: number) => new Date(Date.now() - s * 1000).toISOString();
    writeFileSync(file, [
      JSON.stringify({ type: 'user', timestamp: ts(50), message: { role: 'user', content: 'старая' } }),
      JSON.stringify({ type: 'queue-operation', timestamp: ts(3), operation: 'enqueue' }),
      JSON.stringify({ type: 'user', timestamp: ts(3), isMeta: true, message: { role: 'user', content: 'мета' } }),
      JSON.stringify({ type: 'user', timestamp: ts(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } }),
      JSON.stringify({ type: 'user', timestamp: ts(2), message: { role: 'user', content: 'второе' } }),
      JSON.stringify({ type: 'user', timestamp: ts(1), message: { role: 'user', content: [{ type: 'text', text: 'с картинкой' }, { type: 'image', source: {} }, { type: 'image', source: {} }] } }),
      'не json',
    ].join('\n'));
    const got = recentUserMessages(file, Date.now() - 10_000);
    expect(got).toEqual([
      { text: '', images: 0, ts: expect.any(Number) }, // tool_result — текста нет, репликой не считается
      { text: 'второе', images: 0, ts: expect.any(Number) },
      { text: 'с картинкой', images: 2, ts: expect.any(Number) },
    ]);
    expect(recentUserMessages(join(dir, 'нет.jsonl'), 0)).toEqual([]);
    // хвост короче файла: первая (обрезанная) строка отбрасывается целиком — «второе» и «с картинкой» остаются
    expect(recentUserMessages(file, 0, 400).map((r) => r.text)).toEqual(['второе', 'с картинкой']);
  });
});
