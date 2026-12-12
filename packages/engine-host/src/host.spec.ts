// Хост движков и его канал к хабу — на настоящих сокетах, хаб настоящий (@perimeter/hub), движок — подставной
// (скриптованный): приёмка среза 1 «рестарт хаба посреди хода ничего не обрывает» и правила буфера.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import { EngineHost, SessionOutbox, type CommandResult, type EngineDriver, type OutboxOptions } from './index.js';

type Frame = Record<string, unknown>;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const sid = '9d3c3b0e-6a1f-4cbb-9d3e-6a5b1f0c2f10';

async function until(what: string, test: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error(`не дождался: ${what}`);
    await sleep(10);
  }
}

/** Подставной движок: ход по таймеру — блоки текста с печатью или длинная печать; журнал ходов — что движок дошёл. */
class Scripted implements EngineDriver {
  host!: EngineHost;
  steps = 40;
  stepMs = 15;
  /** 'blocks' — печать и блок на каждом шаге; 'print' — только печать, блок в конце */
  mode: 'blocks' | 'print' = 'blocks';
  readonly log: string[] = [];
  running = false;

  async command(sessionId: string, frame: Frame): Promise<CommandResult> {
    switch (frame['type']) {
      case 'cmd:message.send': {
        const n = this.host.user(sessionId, String(frame['text']))!;
        this.host.meta(sessionId, { state: 'working' });
        this.host.userStatus(sessionId, n, 'sent');
        void this.turn(sessionId);
        return { ok: true, data: { queue: [] } };
      }
      default:
        return { ok: false, code: 'UNSUPPORTED', message: `стенд не умеет ${String(frame['type'])}` };
    }
  }

  private async turn(s: string): Promise<void> {
    this.running = true;
    if (this.mode === 'blocks') {
      for (let i = 0; i < this.steps; i++) {
        this.host.delta(s, 'text', `печать ${i} `);
        this.host.event(s, { type: 'event:message.assistant', messageId: `m${i}`, block: { type: 'text', text: `ответ ${i}` } });
        this.log.push(`ответ ${i}`);
        await sleep(this.stepMs);
      }
    } else {
      for (let i = 0; i < this.steps; i++) {
        this.host.delta(s, 'text', `дельта ${i} `);
        this.log.push(`дельта ${i}`);
        await sleep(this.stepMs);
      }
      this.host.event(s, { type: 'event:message.assistant', messageId: 'whole', block: { type: 'text', text: this.log.join('') } });
    }
    this.host.event(s, { type: 'event:turn.result', subtype: 'success', numTurns: this.steps, durationMs: 10 });
    this.host.meta(s, { state: 'idle' });
    this.running = false;
  }
}

interface Rig { host: EngineHost; driver: Scripted; url: string; token: string }

const cleanups: Array<() => Promise<void>> = [];
const feedDir = (): string => mkdtempSync(join(tmpdir(), 'engine-host-'));
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

async function engine(o: { outbox?: OutboxOptions; token?: string } = {}): Promise<Rig> {
  const driver = new Scripted();
  const token = o.token ?? randomBytes(8).toString('hex');
  const host = new EngineHost({ port: 0, token, driver, outbox: o.outbox });
  driver.host = host;
  const { url } = await host.listen();
  cleanups.push(() => host.close());
  return { host, driver, url, token };
}

async function hub(dir: string, rig: Rig, o: { ack?: boolean; retryMs?: [number, number] } = {}): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: dir, version: '0.0.0-test', engine: { url: rig.url, token: rig.token }, link: o });
  const close = started.server.close.bind(started.server);
  cleanups.push(async () => { try { await close(); } catch { /* уже остановлен */ } });
  return started;
}

/** Клиент уровня 2 на настоящем сокете. */
class Client {
  readonly frames: Frame[] = [];
  private n = 0;
  private constructor(readonly ws: WebSocket) { ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Frame)); }
  static async open(url: string): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.once('open', () => resolve(new Client(ws)));
      ws.once('error', reject);
    });
  }
  async cmd(frame: Frame): Promise<Frame> {
    const id = `c${++this.n}`;
    const from = this.frames.length;
    this.ws.send(JSON.stringify({ v: 1, ts: 1, id, ...frame }));
    await until(`ответ на ${String(frame['type'])}`, () => this.frames.slice(from).some((f) => f['id'] === id));
    return this.frames.slice(from).find((f) => f['id'] === id)!;
  }
  hello(): Promise<Frame> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 }); }
  subscribe(o: { since?: number } = {}): Promise<Frame> { return this.cmd({ type: 'cmd:session.subscribe', sessionId: sid, ...(o.since !== undefined ? { since: o.since } : {}) }); }
  of(type: string): Frame[] { return this.frames.filter((f) => f['type'] === type); }
  /** стор: последняя версия каждого элемента по id */
  store(): Map<string, Record<string, unknown>> {
    const m = new Map<string, Record<string, unknown>>();
    for (const f of this.of('event:feed.item')) { const it = f['item'] as Record<string, unknown>; m.set(String(it['id']), it); }
    return m;
  }
  /** снапшот тоже кладётся в стор: клиент уровня 2 строит ленту из его хвоста */
  async shot(sessionId: string): Promise<void> {
    const reply = await this.cmd({ type: 'cmd:snapshot.get', sessionId });
    for (const it of (reply['data'] as { items: Record<string, unknown>[] }).items) this.frames.push({ type: 'event:feed.item', item: it });
  }
  texts(): string[] { return [...this.store().values()].filter((i) => i['kind'] === 'text').map((i) => (i['data'] as { text: string }).text); }
  lastSeq(): number { return Math.max(-1, ...this.frames.flatMap((f) => (f['sessionId'] === sid && typeof f['seq'] === 'number' ? [f['seq'] as number] : []))); }
  close(): void { this.ws.close(); }
}

const answers = (n: number): string[] => Array.from({ length: n }, (_, i) => `ответ ${i}`);
const journal = (dir: string): Array<Record<string, unknown>> => readFileSync(join(dir, `${sid}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
const summary = { id: sid, name: 'Сессия', state: 'idle' as const };

describe('буфер потока сессии', () => {
  it('переполнение, пока подтверждения не дошли: gap получает номер первого потерянного ПОСЛЕ курсора хаба; ничего не потеряно — gap не шлём', () => {
    const b = new SessionOutbox({ maxRecords: 3 });
    for (let i = 0; i < 5; i++) b.push({ k: 'e', draft: { type: 'a', i } }); // переполнилось: выпали 1 и 2, в буфере gap(1), 3, 4, 5
    expect(b.after(-1).map((r) => `${r.k}${r.n}`)).toEqual(['gap1', 'e3', 'e4', 'e5']);
    // хаб применял записи, пока закрывался: его курсор — 2 (1 и 2 у него есть), потеряны только те, что после
    expect(b.after(2).map((r) => `${r.k}${r.n}`)).toEqual(['e3', 'e4', 'e5']);
    // курсор 1: потеряна 2 — дыра от неё
    expect(b.after(1).map((r) => `${r.k}${r.n}`)).toEqual(['gap2', 'e3', 'e4', 'e5']);
    // курсор 3: между ним и следующей сохранённой (4) ничего не потеряно
    expect(b.after(3).map((r) => `${r.k}${r.n}`)).toEqual(['e4', 'e5']);
    expect(b.after(5)).toEqual([]);
  });

  it('записи по номерам, подтверждение срезает голову; хвост печати схлопывается в одну запись с целым текстом', () => {
    const b = new SessionOutbox();
    expect(b.push({ k: 'e', draft: { type: 'a' } })).toBe(1);
    expect(b.push({ k: 'd', kind: 'text', text: 'раз ' })).toBe(2);
    expect(b.push({ k: 'd', kind: 'text', text: 'два ' })).toBe(3);
    expect(b.push({ k: 'd', kind: 'thinking', text: 'думаю' })).toBe(4);
    expect(b.push({ k: 'd', kind: 'text', text: 'три' })).toBe(5);
    // номер схлопнутой записи — последний в хвосте: курсор хаба не может оказаться внутри (дельты не журналируются)
    expect(b.after(-1)).toMatchObject([{ n: 1, k: 'e' }, { n: 3, k: 'd', text: 'раз два ' }, { n: 4, k: 'd', kind: 'thinking', text: 'думаю' }, { n: 5, k: 'd', text: 'три' }]);
    b.ack(4);
    expect(b.after(-1)).toMatchObject([{ n: 5, k: 'd', text: 'три' }]);
    expect(b.oldestN).toBe(5);
    // печатающий хост не снимается подтверждением — блок ещё не дописан
    b.ack(5);
    expect(b.size).toBe(1);
    b.push({ k: 'e', draft: { type: 'event:message.assistant' } });
    b.ack(6);
    expect(b.size).toBe(0);
  });

  it('переполнение: старое приносится в жертву, на месте первого потерянного — gap; второй раз gap не множится', () => {
    const b = new SessionOutbox({ maxRecords: 5 });
    for (let i = 0; i < 9; i++) b.push({ k: 'e', draft: { type: 'e', i } });
    const left = b.after(-1);
    // gap — на месте первого потерянного (1–4), в буфере — последние пять
    expect(left).toHaveLength(6);
    expect(left[0]).toMatchObject({ n: 1, k: 'gap' });
    expect(left.slice(1).map((r) => r['n'])).toEqual([5, 6, 7, 8, 9]);
    // переменная длина: лимит по байтам работает так же
    const c = new SessionOutbox({ maxBytes: 300 });
    for (let i = 0; i < 12; i++) c.push({ k: 'e', draft: { type: 'e', pad: 'x'.repeat(40) } });
    const kept = c.after(-1);
    expect(kept[0]).toMatchObject({ k: 'gap' });
    expect(kept.filter((r) => r['k'] === 'gap')).toHaveLength(1);
    expect(kept.length).toBeGreaterThan(1);
  });
});

describe('хост движков и хаб', () => {
  it('рестарт хаба посреди хода ничего не обрывает: движок дошёл до конца, события за простой дошли, в журнале всё по одному разу', async () => {
    const dir = feedDir();
    const rig = await engine();
    rig.host.open(summary);
    const first = await hub(dir, rig);
    await until('хост подключён', () => first.link.connected);
    const c1 = await Client.open(first.server.url);
    await c1.hello();
    await c1.subscribe();
    expect((await c1.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'поехали' })).ok).toBe(true);
    await until('первые блоки дошли клиенту', () => c1.texts().length >= 5);
    // хаб умер посреди хода — движок этого не заметил
    await first.server.close();
    const at = rig.driver.log.length;
    expect(at).toBeLessThan(rig.driver.steps);
    await sleep(300);
    expect(rig.driver.log.length).toBeGreaterThan(at);
    expect(rig.host.connected).toBe(false);
    expect(rig.host.buffered).toBeGreaterThan(0);
    // хаб вернулся — другой процесс, от него остался только журнал
    const second = await hub(dir, rig);
    await until('хост переподключился', () => second.link.connected);
    expect(second.registry.summary(sid)).toMatchObject({ id: sid, state: 'working' });
    const c2 = await Client.open(second.server.url);
    await c2.hello();
    const ack = await c2.subscribe({ since: c1.lastSeq() });
    expect((ack['data'] as { resume: { kind: string } }).resume.kind).toBe('catchup');
    await until('итог хода дошёл клиенту', () => c2.of('event:turn.result').length === 1, 6000);
    // движок ни разу не перезапускался: шаги 0…N−1 подряд
    expect(rig.driver.log).toEqual(answers(rig.driver.steps));
    // клиент: всё по одному разу и по порядку
    expect([...new Map([...c1.store(), ...c2.store()]).values()].filter((i) => i['kind'] === 'text').map((i) => (i['data'] as { text: string }).text)).toEqual(answers(rig.driver.steps));
    expect(second.registry.summary(sid)).toMatchObject({ state: 'idle' });
    // журнал: seq без повторов, каждый блок — одна запись, у каждой записи — источник
    const lines = journal(dir);
    const seqs = lines.map((l) => l['seq'] as number);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(lines.filter((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:message.assistant')).toHaveLength(rig.driver.steps);
    expect(lines.every((l) => typeof l['x'] === 'string')).toBe(true);
    expect(lines.filter((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:feed.hole')).toHaveLength(0);
    c1.close(); c2.close();
  });

  it('подтверждения потерялись: хаб умер, не подтвертив записи, — хост не шлёт их снова, журнал не удваивается', async () => {
    const dir = feedDir();
    const rig = await engine();
    rig.driver.steps = 8;
    rig.host.open(summary);
    const first = await hub(dir, rig, { ack: false });
    await until('хост подключён', () => first.link.connected);
    const c1 = await Client.open(first.server.url);
    await c1.hello();
    await c1.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'поехали' });
    await until('ход закончен', () => rig.driver.log.length === 8);
    await sleep(80);
    expect(rig.host.buffered).toBeGreaterThan(0); // ничего не подтверждено
    await first.server.close();
    const second = await hub(dir, rig, { ack: true });
    await until('хост переподключился', () => second.link.connected);
    await until('буфер подтверждён', () => rig.host.buffered === 0);
    expect(journal(dir).filter((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:message.assistant')).toHaveLength(8);
    const c2 = await Client.open(second.server.url);
    await c2.hello();
    await c2.subscribe();
    await c2.shot(sid);
    expect(c2.texts()).toHaveLength(8);
    c1.close(); c2.close();
  });

  it('буфер хоста переполнился: у сессии hole — курсор ниже даёт снапшот с причиной, на дыре и выше — догон; дальше лента целая', async () => {
    const dir = feedDir();
    const rig = await engine({ outbox: { maxRecords: 12 } });
    // ход длинный (4,5 с): на медленном CI кадры доходят до клиента с отставанием, а закрытие хаба занимает до секунды
    // (сокеты клиентов закрываются по таймеру); хаб должен уйти, пока движок не закончил — иначе буфер не
    // переполнится и дыры не будет. Поэтому ждём прогресса движка, а не текстов у клиента
    rig.driver.steps = 300;
    rig.host.open(summary);
    const first = await hub(dir, rig);
    await until('хост подключён', () => first.link.connected);
    const c1 = await Client.open(first.server.url);
    await c1.hello();
    await c1.subscribe();
    await c1.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'поехали' });
    // движок уже прошёл несколько шагов, а клиент видел хоть один кадр — его курсор ниже будущей дыры
    await until('начало хода', () => rig.driver.log.length >= 5 && c1.lastSeq() >= 0);
    // хаб умер — ход пошёл дальше и не влез в буфер
    const closedAt = rig.driver.log.length;
    await first.server.close();
    expect(rig.driver.running).toBe(true);
    const blocks = (): number => journal(dir).filter((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:message.assistant').length;
    const before = blocks();
    // конец хода — после финальных записей (итог хода и «свободна»): они приходят на шаг позже последнего блока
    // и вытесняют из буфера самую старую запись; `kept`, посчитанный раньше, расходился с повтором на одну запись
    // (Windows: 11 ≠ 12, Linux — примерно 1 прогон из 5)
    await until('ход закончен без хаба', () => rig.driver.log.length === rig.driver.steps && !rig.driver.running, 30_000);
    expect(blocks()).toBe(before); // без хаба журнал не растёт
    const outbox = rig.host.session(sid)!.outbox;
    const kept = outbox.after(-1).filter((r) => r['k'] === 'e' && (r['draft'] as { type: string }).type === 'event:message.assistant').length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(rig.driver.steps);
    const second = await hub(dir, rig);
    await until('хост переподключился и буфер ушёл', () => second.link.connected && rig.host.buffered === 0);
    const lines = journal(dir);
    const hole = lines.find((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:feed.hole');
    // для разбора на другом CI: что в журнале и что было в буфере (запись gap — первая потерянная)
    expect(hole, `журнал ${JSON.stringify(lines.map((l) => [l['t'], l['seq'], (l['f'] as { type?: string } | undefined)?.type ?? '', l['x']]))}; буфер ${JSON.stringify(outbox.after(-1).map((r) => `${r.k}${r.n}`))}; шагов на момент закрытия ${String(closedAt)}`).toBeDefined();
    const holeSeq = hole!['seq'] as number;
    expect(holeSeq).toBeGreaterThan(c1.lastSeq());
    expect(blocks()).toBe(before + kept);
    // клиент, который видел начало хода: его курсор ниже дыры — снапшот с причиной
    const c2 = await Client.open(second.server.url);
    await c2.hello();
    expect((await c2.subscribe({ since: c1.lastSeq() })).data).toMatchObject({ resume: { kind: 'snapshot', reason: 'hole' } });
    expect((await c2.subscribe({ since: holeSeq - 1 })).data).toMatchObject({ resume: { kind: 'snapshot', reason: 'hole' } });
    await c2.shot(sid);
    expect(c2.texts()).toHaveLength(before + kept);
    // на дыре и выше — обычный догон: лента та же
    const c3 = await Client.open(second.server.url);
    await c3.hello();
    expect((await c3.subscribe({ since: holeSeq })).ok).toBe(true);
    await c3.shot(sid);
    // (в сторе теста порядок — по времени прихода: догон раньше снапшота, поэтому сравниваем как множества)
    expect([...c3.texts()].sort()).toEqual([...c2.texts()].sort());
    // дальше всё как обычно (c2 тоже смотрит живьём — его стор замораживаем до второго хода)
    const frozen = [...c2.texts()].sort();
    rig.driver.steps = 2;
    await c3.subscribe();
    await c3.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ещё' });
    await until('второй ход дошёл', () => c3.of('event:turn.result').length === 1);
    expect([...c3.texts()].sort()).toEqual([...frozen, ...answers(2)].sort());
    c1.close(); c2.close(); c3.close();
  }, 45_000);

  it('переполнение, пока подтверждения не доходили: дыра — от курсора хаба, а не от первой выпавшей из буфера (условие windows-latest)', async () => {
    const dir = feedDir();
    const rig = await engine({ outbox: { maxRecords: 12 } });
    rig.driver.steps = 120;
    rig.host.open(summary);
    // хаб применяет записи, но не подтверждает: хост не знает, что у хаба уже есть
    const first = await hub(dir, rig, { ack: false });
    await until('хост подключён', () => first.link.connected);
    const c1 = await Client.open(first.server.url);
    await c1.hello();
    await c1.subscribe();
    await c1.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'поехали' });
    await until('хаб применил начало хода', () => rig.driver.log.length >= 5 && c1.texts().length >= 1);
    await first.server.close();
    const before = journal(dir).filter((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:message.assistant').length;
    await until('ход закончен без хаба', () => rig.driver.log.length === rig.driver.steps && !rig.driver.running, 30_000);
    expect(before).toBeGreaterThan(0);
    const second = await hub(dir, rig);
    await until('хост переподключился и буфер ушёл', () => second.link.connected && rig.host.buffered === 0);
    const lines = journal(dir);
    const hole = lines.find((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:feed.hole');
    expect(hole, JSON.stringify(lines.map((l) => [l['seq'], (l['f'] as { type?: string } | undefined)?.type ?? '', l['x']]))).toBeDefined();
    // дыра — сразу после того, что хаб уже применил: номер источника записи hole = курсор + 1
    const applied = lines.filter((l) => l['t'] === 'e' && typeof l['x'] === 'string' && (l['seq'] as number) < (hole!['seq'] as number));
    const cursor = Number(String(applied.at(-1)!['x']).split(':')[1]);
    expect(hole!['x']).toBe(`${rig.host.hostId}:${cursor + 1}`);
    const blocks = lines.filter((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:message.assistant').length;
    expect(blocks).toBe(before + 5); // 12 записей буфера: gap + 5 блоков с печатью + итог + сводка
    c1.close();
  }, 45_000);

  it('печать в момент обрыва: хаб вернулся — текущая печать видна с начала, дописанный блок — тем же id', async () => {
    const dir = feedDir();
    const rig = await engine();
    rig.driver.mode = 'print';
    rig.driver.steps = 60;
    rig.driver.stepMs = 15;
    rig.host.open(summary);
    const first = await hub(dir, rig, { retryMs: [60, 60] });
    await until('хост подключён', () => first.link.connected);
    const c1 = await Client.open(first.server.url);
    await c1.hello();
    await c1.subscribe();
    await c1.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'пиши' });
    await until('первые батчи дошли', () => c1.of('event:feed.delta').length >= 2);
    const seen = (c1.of('event:feed.delta').at(-1)!['parts'] as Array<{ delta?: string }>).length;
    void seen;
    await first.server.close();
    const second = await hub(dir, rig, { retryMs: [60, 60] });
    await until('хост переподключился', () => second.link.connected);
    const c2 = await Client.open(second.server.url);
    await c2.hello();
    const ack = await c2.subscribe();
    const partial = (ack['data'] as { partial: { itemId: string; text: string } | null }).partial;
    expect(partial).not.toBeNull();
    // начало печати хаб №2 вживую не видел — оно приехало из буфера одной записью
    expect(partial!.text.startsWith('дельта 0 дельта 1 дельта 2 дельта 3 дельта 4 ')).toBe(true);
    await until('блок дописан', () => c2.texts().length === 1, 6000);
    const item = [...c2.store().values()].find((i) => i['kind'] === 'text')!;
    expect(item['id']).toBe(partial!.itemId);
    expect((item['data'] as { text: string }).text).toBe(rig.driver.log.join(''));
    c1.close(); c2.close();
  });

  it('канал под паролем: хаб с чужим паролем закрыт 4401 и ничего не узнал; с верным — принят', async () => {
    const dir = feedDir();
    const rig = await engine({ token: 'верный-пароль' });
    rig.host.open(summary);
    const bad = new WebSocket(rig.url);
    const frames: Frame[] = [];
    bad.on('message', (d) => frames.push(JSON.parse(String(d)) as Frame));
    const closed = new Promise<number>((resolve) => bad.once('close', (c) => resolve(c)));
    await new Promise<void>((resolve) => bad.once('open', () => resolve()));
    bad.send(JSON.stringify({ v: 1, ts: 1, type: 'hub.hello', token: 'не-тот-пароль', version: 'x' }));
    expect(await closed).toBe(4401);
    expect(frames).toHaveLength(0);
    const good = await hub(dir, rig);
    await until('хост подключён', () => good.link.connected);
    expect(good.registry.summary(sid)).toMatchObject({ id: sid, state: 'idle' });
  });

  it('команды идут через хоста; пока хоста нет — честная ошибка, появился — исполняется', async () => {
    const dir = feedDir();
    const rig = await engine();
    rig.driver.steps = 3;
    rig.host.open(summary);
    // хаб без хоста: канал переспрашивает
    const down = { url: rig.url.replace(/:\d+$/, ':1'), token: rig.token };
    const h = await startHub({ port: 0, feedsDir: dir, version: '0.0.0-test', engine: { url: down.url, token: down.token } });
    const close = h.server.close.bind(h.server);
    cleanups.push(async () => { try { await close(); } catch { /* остановлен */ } });
    const c = await Client.open(h.server.url);
    await c.hello();
    expect(await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'рано' })).toMatchObject({ ok: false, code: 'HOST_UNAVAILABLE' });
    expect(await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    // хост включили на другом порту — хаб узнаёт адрес только при старте: пересоздаём хаб, журнал тот же
    await close();
    const up = await hub(dir, rig, { retryMs: [50, 50] });
    await until('хост подключён', () => up.link.connected);
    const c2 = await Client.open(up.server.url);
    await c2.hello();
    await c2.subscribe();
    expect((await c2.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'поехали' })).ok).toBe(true);
    await until('ход дошёл', () => c2.of('event:turn.result').length === 1);
    expect(c2.texts()).toEqual(['ответ 0', 'ответ 1', 'ответ 2']);
    expect(await c2.cmd({ type: 'cmd:session.rename', sessionId: sid, name: 'новое' })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    c.close(); c2.close();
  });
});
