// Очередь реплик — собственность supervisor: отправленное во время хода видно в очереди сессии (и после закрытия
// окна — очередь едет в hello), взятие подтверждается транскриптом, смерть процесса возвращает реплики в «ждёт
// запуска», они уходят агенту раньше нового сообщения, неушедшую можно убрать (владелец 30.11).
import { appendFileSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Event } from '@perimeter/protocol';
import { SessionManager } from './manager.js';
import type { EngineHooks } from './engine.js';
import type { QueryLike, SdkMsg, SdkUserInput } from './types.js';
import { recentUserMessages, scanTakenMessages } from '../transcript.js';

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

// 30.11: реплика, отправленная во время хода, висела в ленте «queued · 33 мин», хотя агент её давно взял: Claude Code
// приклеивает её к результату инструмента и пишет в транскрипт ТОЛЬКО операцию своей очереди (записи user нет), а сверка
// искала user — да ещё в хвосте 512 КБ файла, который за ход вырос до 105 МБ.
describe('взятие реплики из очереди: операция очереди Claude Code и дозагрузка транскрипта', () => {
  /** Проба как в wss: файл читается с места прошлого прохода; full — весь файл (перед повтором ждущих реплик). */
  function probe(file: string) {
    let offset = 0;
    return (_sid: string, from: number, full = false) => {
      if (full) return scanTakenMessages(file, from, 0, 1024 * 1024 * 1024).items;
      const r = scanTakenMessages(file, from, offset);
      offset = r.offset;
      return r.items;
    };
  }
  const op = (operation: string, content: string) => `${JSON.stringify({ type: 'queue-operation', operation, timestamp: new Date().toISOString(), sessionId: 'claude-1', content, reason: 'absorbed_mid_turn' })}\n`;

  it('реплика с картинкой приклеена к ходу (только queue-operation remove): следующее сообщение агента снимает её с очереди', async () => {
    const p = proc();
    const tr = transcript();
    const m = new SessionManager();
    m.queueTakenProbe = probe(tr.file);
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit(init('claude-1'));
    m.send(id, 'первое');
    m.send(id, 'тут какашка', ['/tmp/shot.png'], { clientTag: 'q-1' });
    expect(m.get(id)?.queue).toEqual([expect.objectContaining({ text: 'тут какашка', images: ['/tmp/shot.png'], sent: true })]);
    // enqueue — ещё стоит в очереди CLI; шаг хода прошёл — висит
    appendFileSync(tr.file, op('enqueue', 'тут какашка'));
    p.emit(text('работаю'));
    await sleep(450);
    expect(m.get(id)?.queue).toHaveLength(1);
    // Claude Code взял реплику — в транскрипте появилась только эта строка; следующее сообщение агента — сверка снимает
    appendFileSync(tr.file, op('remove', 'тут какашка'));
    p.emit(text('увидел'));
    await sleep(450);
    expect(m.get(id)?.queue).toBeUndefined();
  });

  it('процесс умер, но агент успел взять реплику (dequeue в транскрипте): после рестарта она не повторяется', async () => {
    const p = proc();
    const tr = transcript();
    const m = new SessionManager();
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit(init('claude-1'));
    m.send(id, 'первое');
    m.send(id, 'взята');
    m.send(id, 'не взята');
    await m.stop(id); // умер раньше сверки — обе «ждут запуска»
    appendFileSync(tr.file, op('dequeue', 'взята'));
    const p2 = proc({ ready: true });
    const m2 = new SessionManager();
    m2.queueTakenProbe = probe(tr.file);
    m2.restore(m.snapshot(), () => p2.factory);
    // старт supervisor: взятые до рестарта убираются из очередей сразу (hello уходит с чистой очередью)
    expect(m2.pruneTakenQueues()).toBe(1);
    expect(m2.get(id)?.queue).toEqual([expect.objectContaining({ text: 'не взята', sent: false })]);
    m2.wake(id);
    await sleep(40);
    expect(p2.inputs).toEqual(['не взята']);
    expect(m2.get(id)).toMatchObject({ queue: [{ text: 'не взята', sent: true }] });
  });

  it('scanTakenMessages: читает новое с прошлого прохода, недописанная строка ждёт перевода; файл стал короче — с начала; за проход не больше max', () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-scan-'));
    const file = join(dir, 's.jsonl');
    writeFileSync(file, op('remove', 'а') + op('enqueue', 'б') + `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'в' } })}\n`);
    const first = scanTakenMessages(file, 0);
    expect(first.items.map((i) => [i.text, i.images])).toEqual([['а', null], ['в', 0]]);
    expect(first.offset).toBe(statSync(file).size);
    appendFileSync(file, op('dequeue', 'г').trimEnd()); // строка пока без перевода — не целая
    expect(scanTakenMessages(file, 0, first.offset)).toEqual({ items: [], offset: first.offset });
    appendFileSync(file, '\n');
    const second = scanTakenMessages(file, 0, first.offset);
    expect(second.items.map((i) => i.text)).toEqual(['г']);
    expect(second.offset).toBe(statSync(file).size);
    expect(scanTakenMessages(file, 0, second.offset)).toEqual({ items: [], offset: second.offset });
    writeFileSync(file, op('remove', 'новая')); // перенос профиля: файл переписан и стал короче
    expect(scanTakenMessages(file, 0, second.offset).items.map((i) => i.text)).toEqual(['новая']);
    writeFileSync(file, `${op('remove', 'ранняя')}${'x'.repeat(5000)}\n${op('remove', 'поздняя')}`);
    expect(scanTakenMessages(file, 0, 0, 300).items.map((i) => i.text)).toEqual(['поздняя']);
    // запись за пределами окна обычного прохода — полный находит (поток порциями, большой файл не в памяти целиком)
    writeFileSync(file, `${op('remove', 'давняя')}${'x'.repeat(1_500_000)}\n${op('remove', 'свежая')}`);
    expect(scanTakenMessages(file, 0, 0, 1024 * 1024).items.map((i) => i.text)).toEqual(['свежая']);
    expect(scanTakenMessages(file, 0, 0, 4 * 1024 * 1024).items.map((i) => i.text)).toEqual(['давняя', 'свежая']);
    expect(scanTakenMessages(join(dir, 'нет.jsonl'), 0, 5)).toEqual({ items: [], offset: 0 });
  });
});
