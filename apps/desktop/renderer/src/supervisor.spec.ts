// Хранилище клиента против фейкового WebSocket: реконнект, hello, команды с ответом, лента.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWS {
  static OPEN = 1;
  static all: FakeWS[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeWS.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d) as Record<string, unknown>); }
  close() { this.readyState = 3; this.onclose?.(); }
  // ── помощники теста ──
  open() { this.readyState = 1; this.onopen?.(); }
  recv(f: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ v: 1, ts: Date.now(), ...f }) }); }
  last(type: string) { return [...this.sent].reverse().find((f) => f['type'] === type); }
}

const store: Record<string, string> = {};
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store[k] ?? null,
  setItem: (k: string, v: string) => { store[k] = v; },
  removeItem: (k: string) => { delete store[k]; },
});
vi.stubGlobal('WebSocket', FakeWS);
// rAF, который никогда не срабатывает (перекрытое окно) — флаш обязан прийти по таймеру
vi.stubGlobal('requestAnimationFrame', () => 0);

const { SupervisorClient, computeSyncSuggestions } = await import('./supervisor');
const { groupSessions } = await import('./lib/sessionGroups');
const { retryPrompt, turnFailed, isInternalItem, sessionUsage } = await import('./lib/feedModel');

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const GHOST = '99999999-9999-4999-8999-999999999999';

const hello = (sessions: Array<Record<string, unknown>>) => ({ type: 'event:hello', seq: 0, server: { version: 't', uptimeMs: 1 }, sessions });
const ack = (id: unknown, data?: unknown) => ({ id, ok: true, ...(data !== undefined ? { data } : {}) });

/** клиент локальной среды (без пульса: его таймеры конечны, runAllTimersAsync доходит до конца); VPS — явно */
function connected() {
  const c = new SupervisorClient('local');
  c.connect();
  const ws = FakeWS.all.at(-1)!;
  ws.open();
  return { c, ws };
}

beforeEach(() => { FakeWS.all = []; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('SupervisorClient', () => {
  it('перерисовка доходит, даже когда rAF не срабатывает (окно перекрыто)', () => {
    const { c } = connected();
    const fn = vi.fn();
    c.subscribe(fn);
    c.showError('x');
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('event:session.created — воркер появляется в сторе без hello (имя и родитель на месте)', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'главная', state: 'working' }]));
    ws.recv({ type: 'event:session.created', seq: 0, session: { id: S2, name: 'сабагент · главная', state: 'creating', profile: 'zai', parentSessionId: S1, agentOf: 'delegate_to_agent' } });
    const v = c.sessions.get(S2);
    expect(v).toBeDefined();
    expect(v!.name).toBe('сабагент · главная'); // не обрубок id
    expect(v!.parentSessionId).toBe(S1);
    expect(v!.profile).toBe('zai');
    // повторный hello не затирает вложенность
    ws.recv(hello([{ id: S1, name: 'главная', state: 'idle' }, { id: S2, name: 'сабагент · главная', state: 'idle', profile: 'zai', parentSessionId: S1 }]));
    expect(c.sessions.get(S2)!.parentSessionId).toBe(S1);
  });

  it('hello убирает сессии, которых больше нет на сервере (призраки после рестарта)', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: GHOST, name: 'старая', state: 'idle' }]));
    expect(c.sessions.has(GHOST)).toBe(true);
    ws.recv(hello([{ id: S1, name: 'новая', state: 'idle' }]));
    expect([...c.sessions.keys()]).toEqual([S1]);
    expect(c.activeId).toBe(S1);
  });

  it('transcriptImage: cmd:transcript.image → data URL картинки результата; пустой ack — null, без тоста', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    ws.recv(ack(ws.last('cmd:transcript.get')!['id'], { items: [], lastSeq: 0 }));
    const p1 = c.transcriptImage(S1, 'toolu_1');
    expect(ws.last('cmd:transcript.image')).toMatchObject({ sessionId: S1, toolUseId: 'toolu_1' });
    ws.recv(ack(ws.last('cmd:transcript.image')!['id'], { src: 'data:image/png;base64,QUJD' }));
    expect(await p1).toBe('data:image/png;base64,QUJD');
    const p2 = c.transcriptImage(S1, 'toolu_nope');
    ws.recv(ack(ws.last('cmd:transcript.image')!['id'], {}));
    expect(await p2).toBeNull();
    await vi.runAllTimersAsync();
    expect(c.lastError).toBe('');
  });

  it('пульс: cmd:ping каждые 10 с, ответ сбрасывает счётчик; два подряд без ответа — рвёт и просит main пересобрать туннель VPS', async () => {
    const resets: string[] = [];
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, perimeterIPC: { transportReset: async (id: string) => { resets.push(id); return { ok: true }; } } });
    const c = new SupervisorClient('vps', 'ws://127.0.0.1:8790');
    c.connect();
    const ws = FakeWS.all.at(-1)!;
    ws.open();
    ws.recv(hello([]));
    expect(c.status).toBe('live');
    await vi.advanceTimersByTimeAsync(10_000);
    // ack на hello ещё не пришёл — пульса нет: пустой ack не говорит, что сервер знает cmd:ping
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toEqual([]);
    ws.recv(ack(ws.last('cmd:hello')!['id'], { features: ['ping'] }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.last('cmd:ping')).toBeTruthy();
    ws.recv(ack(ws.last('cmd:ping')!['id']));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toHaveLength(2);
    ws.recv(ack(ws.last('cmd:ping')!['id']));
    // сеть пропала: сокет «открыт», но ответов нет. Один промах — терпим (supervisor мог на секунды уйти в чтение транскрипта),
    // но переспрашиваем сразу, а не через интервал
    await vi.advanceTimersByTimeAsync(10_000 + 10_000 + 1);
    expect(c.status).toBe('live');
    expect(resets).toEqual([]);
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toHaveLength(4); // переспрос ушёл сразу
    // второй подряд — соединение мертво: рвём, туннель пересобираем
    await vi.advanceTimersByTimeAsync(10_000 + 1);
    expect(c.status).toBe('reconnecting');
    expect(ws.readyState).toBe(3);
    expect(resets).toEqual(['vps']);
    expect(c.lastError).toBe(''); // без тоста — это тихий переподключение, не ошибка для человека
    // подключился заново — жив
    await vi.advanceTimersByTimeAsync(500);
    const ws2 = FakeWS.all.at(-1)!;
    expect(ws2).not.toBe(ws);
    ws2.open();
    ws2.recv(hello([]));
    expect(c.status).toBe('live');
    vi.stubGlobal('window', undefined);
  });

  it('старый supervisor (≤ 0.3.16): в ack на hello нет features — пульс не шлётся, соединение живёт, туннель не пересобирается (07.12)', async () => {
    const resets: string[] = [];
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, perimeterIPC: { transportReset: async (id: string) => { resets.push(id); return { ok: true }; } } });
    const c = new SupervisorClient('vps', 'ws://127.0.0.1:8790');
    c.connect();
    const ws = FakeWS.all.at(-1)!;
    ws.open();
    ws.recv(hello([]));
    ws.recv(ack(ws.last('cmd:hello')!['id'])); // пустой ack — как у сервера ≤ 0.3.16 (он же выбрасывает cmd:ping молча)
    expect(c.status).toBe('live');
    // сервер молчит минуту: раньше пульс на 30-й секунде рвал соединение — и так бесконечно, пока сервер не обновится
    await vi.advanceTimersByTimeAsync(65_000);
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toEqual([]);
    expect(c.status).toBe('live');
    expect(FakeWS.all.length).toBe(1);
    expect(resets).toEqual([]);
    // команды — как до пульса: таймаут команды не запускает пинг, линии он не трогает
    void c.refreshSessions();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toEqual([]);
    expect(c.status).toBe('live');
    expect(resets).toEqual([]);
    vi.stubGlobal('window', undefined);
  });

  it('пульс стартует по ack на hello с features (и по нему же после повторного hello), не по открытию сокета; локальной среде — никогда', async () => {
    const c = new SupervisorClient('vps', 'ws://127.0.0.1:8790');
    c.connect();
    const ws = FakeWS.all.at(-1)!;
    ws.open();
    // сервер отверг первый hello (SCHEMA) → повтор без lastSeq; возможности читаются из ack повторного
    const first = ws.last('cmd:hello')!;
    ws.recv({ id: first['id'], ok: false, code: 'SCHEMA', message: 'lastSeq: неотрицательное' });
    const second = ws.last('cmd:hello')!;
    expect(second).not.toBe(first);
    ws.recv(hello([]));
    ws.recv(ack(first['id'], { features: ['ping'] })); // ack отвергнутого hello — не наш
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toEqual([]);
    // ack на hello идёт по туннелю за догоном: пока его нет — пульса нет
    ws.recv(ack(second['id'], { features: ['ping'] }));
    await vi.advanceTimersByTimeAsync(9999);
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toHaveLength(1);
    c.close();
    // локальная среда: сервер объявил ping, но pipe/loopback не умирает молча — пульса нет
    const l = new SupervisorClient('local', 'ws://127.0.0.1:8791');
    l.connect();
    const wl = FakeWS.all.at(-1)!;
    wl.open();
    wl.recv(hello([]));
    wl.recv(ack(wl.last('cmd:hello')!['id'], { features: ['ping'] }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(wl.sent.filter((f) => f['type'] === 'cmd:ping')).toEqual([]);
    expect(l.status).toBe('live');
    l.close();
  });

  it('команда не дождалась ответа на «живом» линии — пинг уходит сразу (не ждём интервал); два промаха — рвём', async () => {
    const resets: string[] = [];
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, perimeterIPC: { transportReset: async (id: string) => { resets.push(id); return { ok: true }; } } });
    const c = new SupervisorClient('vps', 'ws://127.0.0.1:8790');
    c.connect();
    const ws = FakeWS.all.at(-1)!;
    ws.open();
    ws.recv(hello([]));
    ws.recv(ack(ws.last('cmd:hello')!['id'], { features: ['ping'] }));
    expect(c.status).toBe('live');
    void c.refreshSessions(); // список сессий: ответа нет (канал-зомби)
    const cmd = ws.last('cmd:session.list')!;
    expect(cmd).toBeTruthy();
    await vi.advanceTimersByTimeAsync(15_000 + 1); // таймаут команды (15 с) — раньше первого пульса
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000 + 1); // промах → переспрос сразу
    expect(ws.sent.filter((f) => f['type'] === 'cmd:ping')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000 + 1); // второй промах → рвём
    expect(c.status).toBe('reconnecting');
    expect(resets).toEqual(['vps']);
    vi.stubGlobal('window', undefined);
  });

  it('hello не пришёл за 10 с: рвём и подключаемся заново (соединение само не оживает), тост — один за обрыв', async () => {
    const { c, ws } = connected();
    expect(ws.last('cmd:hello')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.status).toBe('reconnecting');
    expect(c.lastError).toContain('не отвечает на приветствие');
    expect(ws.readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(500);
    const ws2 = FakeWS.all.at(-1)!;
    expect(ws2).not.toBe(ws);
    ws2.open();
    await vi.advanceTimersByTimeAsync(10_000); // снова тишина: первый тост уже погас (8 с), второго нет
    expect(c.status).toBe('reconnecting');
    expect(c.lastError).toBe('');
    // ответили — снова жив, счётчик обрывов с нуля
    await vi.advanceTimersByTimeAsync(500);
    const ws3 = FakeWS.all.at(-1)!;
    ws3.open();
    ws3.recv(hello([]));
    expect(c.status).toBe('live');
  });

  it('сеть ушла (offline) — рвём сразу; вернулась (online) — подключаемся без ожидания, даже если сокет выглядел живым; локальной среде сеть не нужна', async () => {
    const win = { listeners: new Map<string, Set<() => void>>(), perimeterIPC: { transportReset: async () => ({ ok: true }) } } as unknown as { listeners: Map<string, Set<() => void>>; addEventListener: (t: string, fn: () => void) => void; removeEventListener: (t: string, fn: () => void) => void; perimeterIPC: unknown };
    win.addEventListener = (t, fn) => { win.listeners.set(t, new Set(win.listeners.get(t)).add(fn)); };
    win.removeEventListener = (t, fn) => { win.listeners.get(t)?.delete(fn); };
    vi.stubGlobal('window', win);
    const fire = (t: string) => { for (const fn of [...(win.listeners.get(t) ?? [])]) fn(); };
    const c = new SupervisorClient('vps', 'ws://127.0.0.1:8790');
    c.connect();
    const ws = FakeWS.all.at(-1)!;
    ws.open();
    ws.recv(hello([]));
    expect(c.status).toBe('live');
    fire('offline');
    expect(c.status).toBe('reconnecting');
    expect(ws.readyState).toBe(3);
    expect(FakeWS.all.length).toBe(1); // рвём сразу, новую попытку — по таймеру backoff
    fire('online');
    await vi.advanceTimersByTimeAsync(0);
    const ws2 = FakeWS.all.at(-1)!;
    expect(ws2).not.toBe(ws);
    ws2.open();
    ws2.recv(hello([]));
    expect(c.status).toBe('live');
    fire('online'); // сеть сменилась при «живом» сокете — не жаль, рвём
    expect(c.status).toBe('reconnecting');
    // локальная среда (stdio без сети): offline её не касается
    const l = new SupervisorClient('local', 'ws://127.0.0.1:8791');
    l.connect();
    const wl = FakeWS.all.at(-1)!;
    wl.open();
    wl.recv(hello([]));
    fire('offline');
    expect(l.status).toBe('live');
    l.close();
    c.close();
    expect(win.listeners.get('offline')?.size ?? 0).toBe(0);
    vi.stubGlobal('window', undefined);
  });

  it('hello не запрашивает ресинк повторно, пока идёт первый; ошибка транскрипта не даёт тоста', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    const get = ws.last('cmd:transcript.get')!;
    ws.recv({ id: get['id'], ok: false, code: 'TRANSCRIPT_NOT_FOUND', message: '/x.jsonl' });
    await vi.runAllTimersAsync();
    expect(c.lastError).toBe('');
    expect(c.sessions.get(S1)!.resyncing).toBe(false);
  });

  it('история грузится только у открытой сессии; остальные — при открытии и один раз', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }, { id: S2, name: 'b', state: 'idle' }]));
    const gets = () => ws.sent.filter((f) => f['type'] === 'cmd:transcript.get');
    // через медленный туннель все истории разом забивают канал — тянем только выбранную
    const first = c.activeId!;
    expect(gets().map((f) => f['sessionId'])).toEqual([first]);
    ws.recv(ack(gets()[0]!['id'], { items: [{ kind: 'user', data: { text: 'привет' } }], lastSeq: 3 }));
    await vi.runAllTimersAsync();
    const other = first === S1 ? S2 : S1;
    c.select(other);
    expect(gets().map((f) => f['sessionId'])).toEqual([first, other]);
    ws.recv(ack(gets()[1]!['id'], { items: [], lastSeq: null }));
    await vi.runAllTimersAsync();
    // вернулись к уже загруженным — повторно не тянем
    c.select(S1);
    c.select(S2);
    expect(gets()).toHaveLength(2);
    expect(c.sessions.get(S1)!.historyLoaded && c.sessions.get(S2)!.historyLoaded).toBe(true);
  });

  it('newSession шлёт модель и режим, после ack выбирает новую сессию с введённым именем', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    const p = c.newSession({ name: 'тест диалога', profile: 'zai', model: 'glm-4.6', permissionMode: 'plan' });
    const cmd = ws.last('cmd:session.new')!;
    expect(cmd).toMatchObject({ name: 'тест диалога', profile: 'zai', model: 'glm-4.6', permissionMode: 'plan' });
    // событие состояния новой сессии приходит раньше ack — имя не должно стать «22222222»
    ws.recv({ type: 'event:session.state', sessionId: S2, seq: 0, state: 'initializing' });
    ws.recv(ack(cmd['id'], { sessionId: S2 }));
    expect(await p).toBe(S2);
    expect(c.activeId).toBe(S2);
    expect(c.sessions.get(S2)!.name).toBe('тест диалога');
    // у новой сессии историю не тянем: ответ ресинка затёр бы первое сообщение
    expect(ws.sent.filter((f) => f['type'] === 'cmd:transcript.get' && f['sessionId'] === S2)).toHaveLength(0);
    c.sendText(S2, 'первое сообщение');
    expect(c.sessions.get(S2)!.items.map((i) => i.kind)).toEqual(['user']);
  });

  it('ошибка команды → тост, который гаснет сам', async () => {
    const { c, ws } = connected();
    const p = c.newSession({ name: 'x' });
    ws.recv({ id: ws.last('cmd:session.new')!['id'], ok: false, code: 'UNKNOWN_PROFILE', message: 'нет профиля' });
    expect(await p).toBeNull();
    expect(c.lastError).toContain('нет профиля');
    vi.advanceTimersByTime(9000);
    expect(c.lastError).toBe('');
  });

  it('команда без связи не висит вечно', async () => {
    const c = new SupervisorClient('local');
    await expect(c.request({ type: 'cmd:session.list' })).rejects.toThrow('нет связи');
  });

  it('turn.result и смена состояния гасят «призрак» печати', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'working' }]));
    ws.recv({ type: 'event:stream.delta', sessionId: S1, seq: 1, kind: 'text', delta: 'недопеч' });
    expect(c.sessions.get(S1)!.printing).toBe('недопеч');
    ws.recv({ type: 'event:turn.result', sessionId: S1, seq: 2, subtype: 'error_during_execution' });
    expect(c.sessions.get(S1)!.printing).toBeNull();
  });

  it('итог хода несёт токены (usage) — в lastResult и в элементе ленты: сумма по сессии считается из них', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'working' }]));
    const v = c.sessions.get(S1)!;
    ws.recv({ type: 'event:turn.result', sessionId: S1, seq: 1, subtype: 'success', totalCostUsd: 0.47, usage: { inputTokens: 46526, outputTokens: 5121, cacheReadTokens: 625216, cacheCreationTokens: 0 } });
    expect(v.lastResult?.usage).toEqual({ inputTokens: 46526, outputTokens: 5121, cacheReadTokens: 625216, cacheCreationTokens: 0 });
    expect(v.items.at(-1)).toMatchObject({ kind: 'turn', data: { costUsd: 0.47, usage: { inputTokens: 46526, cacheReadTokens: 625216 } } });
    expect(sessionUsage(v.items)).toEqual({ input: 46526, cacheRead: 625216, cacheCreate: 0, output: 5121, turns: 1 });
    // ход без usage (старый supervisor) — цифры не появляются, прошлого итога не портят
    ws.recv({ type: 'event:turn.result', sessionId: S1, seq: 2, subtype: 'success', totalCostUsd: 0.5 });
    expect(v.lastResult?.usage).toBeUndefined();
    expect(sessionUsage(v.items)?.turns).toBe(1);
  });

  it('сжатие контекста: «сжимаю» на время сжатия, строка с цифрами в ленте, изложение под ней; «ход упал» после /compact не показывается', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    const v = c.sessions.get(S1)!;
    v.items.push({ id: 'u1', kind: 'user', data: { text: '/compact' } });
    // раньше: ход без текста агента считался упавшим
    expect(retryPrompt(v)).toBeNull();
    ws.recv({ type: 'event:session.state', sessionId: S1, seq: 1, state: 'working' });
    ws.recv({ type: 'event:context.compact', sessionId: S1, seq: 2, phase: 'start' });
    expect(v.compacting).toBeDefined();
    ws.recv({ type: 'event:context.compact', sessionId: S1, seq: 3, phase: 'done', trigger: 'manual', preTokens: 965149, postTokens: 17826, durationMs: 115852 });
    expect(v.compacting).toBeUndefined();
    expect(v.items.at(-1)).toMatchObject({ kind: 'compact', data: { trigger: 'manual', preTokens: 965149, postTokens: 17826, durationMs: 115852 } });
    ws.recv({ type: 'event:context.compact', sessionId: S1, seq: 4, phase: 'summary', summary: '1. Сделано: пульт.' });
    expect(v.items.at(-1)!.data['summary']).toBe('1. Сделано: пульт.');
    expect(retryPrompt(v)).toBeNull();
    // не вышло — строка ошибки с текстом
    ws.recv({ type: 'event:context.compact', sessionId: S1, seq: 5, phase: 'start' });
    ws.recv({ type: 'event:context.compact', sessionId: S1, seq: 6, phase: 'failed', error: 'overloaded' });
    expect(v.compacting).toBeUndefined();
    expect(v.items.at(-1)).toMatchObject({ kind: 'compact', data: { failed: true, error: 'overloaded' } });
  });

  it('очередь реплик ведёт сервер: реплика во время хода идёт с меткой, event:session.queue её держит; взята — пометка снята', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'working' }]));
    const v = c.sessions.get(S1)!;
    c.sendText(S1, 'второе');
    const tag = ws.last('cmd:message.send')!['clientTag'] as string;
    expect(v.items.at(-1)).toMatchObject({ id: tag, kind: 'user', data: { text: 'второе', queued: true, queuedSent: true } });
    const q = { id: tag, text: 'второе', ts: 1, sent: true };
    ws.recv({ type: 'event:session.queue', sessionId: S1, seq: 1, queue: [q] });
    expect(v.queue).toEqual([q]);
    // эвристика (ответ агента после результата инструмента) серверную реплику не трогает
    ws.recv({ type: 'event:message.user', sessionId: S1, seq: 2, toolUseId: 't', result: 'ok' });
    ws.recv({ type: 'event:message.assistant', sessionId: S1, seq: 3, block: { type: 'text', text: 'ответ' } });
    expect(v.items.find((i) => i.id === tag)!.data['queued']).toBe(true);
    // сервер подтвердил взятие (реплика записана в транскрипт) — пометка снята сразу, без льготы 5 с: кадр с ней уже был
    vi.advanceTimersByTime(1000);
    ws.recv({ type: 'event:session.queue', sessionId: S1, seq: 4, queue: [] });
    const it = v.items.find((i) => i.id === tag)!;
    expect(it.data['queued']).toBeUndefined();
    expect(v.items.at(-1)).toBe(it);
    expect(v.queue).toEqual([]);
  });

  it('internal-реплика (итог сторожа релиза, 23.12): event:message.user с text и internal — записью в ленту (не «ты», не результат инструмента), с release-пометкой; повтор кадра — без дубля', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'working' }]));
    const v = c.sessions.get(S1)!;
    const text = '[сторож · релиз v0.3.37 · собран]\nv0.3.37 собран: windows ✓ mac ✓\nассеты: latest.yml · 348 Б';
    const release = { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true };
    ws.recv({ type: 'event:message.user', sessionId: S1, seq: 5, text, internal: true, release });
    expect(v.items.at(-1)).toMatchObject({ id: 'i5', kind: 'user', data: { text, internal: true, release } });
    expect(v.items.at(-1)!.data['toolName']).toBeUndefined();
    // тот же seq повторно (перевыпуск) — одной записью
    ws.recv({ type: 'event:message.user', sessionId: S1, seq: 5, text, internal: true, release });
    expect(v.items.filter((i) => i.id === 'i5')).toHaveLength(1);
    // итог воркера — тоже internal, без release
    ws.recv({ type: 'event:message.user', sessionId: S1, seq: 6, text: '[воркер «обзор» · zai · 42 с]\nГотово.', internal: true });
    expect(v.items.at(-1)).toMatchObject({ id: 'i6', kind: 'user', data: { text: '[воркер «обзор» · zai · 42 с]\nГотово.', internal: true } });
    expect('release' in v.items.at(-1)!.data).toBe(false);
    // обычный результат инструмента — как раньше, к карточке
    expect(isInternalItem(v.items.find((i) => i.id === 'i5')!)).toBe(true);
  });

  it('чем запущена сессия: cmd:session.runtime → runtimeBySession; старый supervisor — молча', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    const v = c.sessions.get(S1)!;
    c.requestRuntime(S1);
    const f = ws.last('cmd:session.runtime')!;
    expect(f['sessionId']).toBe(S1);
    ws.recv(ack(f['id'], { runtime: { model: 'glm-5.4[1m]', window: 1_000_000, outputTokens: 128_000, thinking: 'adaptive', effort: 'xhigh', ultracode: false } }));
    await vi.runAllTimersAsync();
    expect(c.runtimeBySession.get(S1)).toMatchObject({ model: 'glm-5.4[1m]', outputTokens: 128_000, effort: 'xhigh' });
    // у сессии без выставленного лимита — null (дефолт Claude Code)
    c.requestRuntime(S1);
    ws.recv(ack(ws.last('cmd:session.runtime')!['id'], { runtime: { outputTokens: null, thinking: 'adaptive', effort: null, ultracode: false } }));
    await vi.runAllTimersAsync();
    expect(c.runtimeBySession.get(S1)).toMatchObject({ outputTokens: null, effort: null });
    // старый supervisor
    c.requestRuntime(S1);
    ws.recv({ id: ws.last('cmd:session.runtime')!['id'], ok: false, code: 'UNKNOWN_CMD', message: '?' });
    await vi.runAllTimersAsync();
    expect(c.runtimeBySession.get(S1)).toMatchObject({ outputTokens: null });
    expect(v.items).toEqual([]);
  });

  it('после импорта переезда проекты цели подтягиваются (они приходят только в hello) и сессии тоже', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    expect(c.projects).toEqual([]);
    ws.recv(ack(ws.last('cmd:transcript.get')!['id'], { items: [], lastSeq: 0 })); // история S1 — иначе очередь кадров ждёт её
    await vi.runAllTimersAsync();
    const p = c.migrateImport('11111111-1111-4111-8111-111111111111', ['prj:0']);
    await vi.advanceTimersByTimeAsync(0);
    const imp = ws.last('cmd:migrate.import')!;
    ws.recv(ack(imp['id'], { lines: [{ id: 'prj:0', ok: true, text: 'проект «app» → /home/x/projects/app' }] }));
    await vi.advanceTimersByTimeAsync(0); // дождаться отправки, не трогая таймауты запросов
    const pl = ws.last('cmd:project.list')!;
    expect(pl).toBeDefined();
    ws.recv(ack(pl['id'], { projects: [{ id: 'p1', name: 'app', path: '/home/x/projects/app' }] }));
    const sl = ws.last('cmd:session.list')!;
    expect(sl).toBeDefined();
    ws.recv(ack(sl['id'], { sessions: [{ id: S1, name: 'a', state: 'idle' }] }));
    await vi.runAllTimersAsync();
    expect((await p)[0]).toMatchObject({ ok: true });
    expect(c.projects.map((x) => x.name)).toEqual(['app']);
  });

  it('Esc → interrupt: Claude Code тут же берёт следующую из очереди — «в очереди» снято сразу, реплика за итогом прерванного хода', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'working' }]));
    const v = c.sessions.get(S1)!;
    c.sendText(S1, 'второе');
    const tag = ws.last('cmd:message.send')!['clientTag'] as string;
    ws.recv({ type: 'event:session.queue', sessionId: S1, seq: 1, queue: [{ id: tag, text: 'второе', ts: 1, sent: true }] });
    // человек нажал Esc: ход прерван; конец хода серверную реплику не трогает — она ещё в очереди сервера
    ws.recv({ type: 'event:turn.result', sessionId: S1, seq: 2, subtype: 'interrupted' });
    ws.recv({ type: 'event:session.state', sessionId: S1, seq: 3, state: 'idle' });
    const it = v.items.find((i) => i.id === tag)!;
    expect(it.data['queued']).toBe(true);
    // через секунду сервер подтвердил взятие — раньше кадр игнорировался до 5 с, и реплика «в очереди» висела весь ответ
    vi.advanceTimersByTime(1000);
    ws.recv({ type: 'event:session.queue', sessionId: S1, seq: 4, queue: [] });
    expect(it.data['queued']).toBeUndefined();
    expect(v.items.indexOf(it)).toBe(v.items.findIndex((i) => i.kind === 'turn') + 1);
    expect(v.items.at(-1)).toBe(it);
  });

  it('Esc посреди печати: недописанный текст остаётся в ленте, итог — тихий (state(idle) приходит раньше turn.result)', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'working' }]));
    const v = c.sessions.get(S1)!;
    ws.recv({ type: 'event:stream.delta', sessionId: S1, seq: 1, kind: 'text', delta: 'Это длинный от' });
    expect(v.printing).toBe('Это длинный от');
    c.interrupt(S1);
    // сервер выводит состояние до выдачи кадра: idle приходит раньше итога — печать не теряем
    ws.recv({ type: 'event:session.state', sessionId: S1, seq: 2, state: 'idle' });
    expect(v.printing).toBe('Это длинный от');
    ws.recv({ type: 'event:turn.result', sessionId: S1, seq: 3, subtype: 'error_during_execution', isError: true, interrupted: true });
    expect(v.printing).toBeNull();
    expect(v.items.map((i) => [i.kind, i.data['text'] ?? i.data['interrupted']])).toEqual([['text', 'Это длинный от'], ['turn', true]]);
    expect(turnFailed(v.items.at(-1)!)).toBe(false);
    // без Esc печать гаснет как раньше
    ws.recv({ type: 'event:stream.delta', sessionId: S1, seq: 4, kind: 'text', delta: 'хвост' });
    ws.recv({ type: 'event:session.state', sessionId: S1, seq: 5, state: 'idle' });
    expect(v.printing).toBeNull();
  });

  it('клиент считал ход идущим, а на сервере он уже кончился: ответ без очереди снимает «в очереди» на месте', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'working' }]));
    const v = c.sessions.get(S1)!;
    c.sendText(S1, 'второе');
    const tag = ws.last('cmd:message.send')!['clientTag'] as string;
    expect(v.items.at(-1)).toMatchObject({ id: tag, data: { queued: true } });
    ws.recv(ack(ws.last('cmd:message.send')!['id'])); // очередь пуста — сервер реплику в очередь не ставил, она ушла агенту
    await vi.runAllTimersAsync();
    expect(v.items.at(-1)).toMatchObject({ id: tag, kind: 'user', data: { text: 'второе' } });
    expect(v.items.at(-1)!.data['queued']).toBeUndefined();
    expect(v.items.at(-1)!.data['taken']).toBeUndefined(); // это начало хода, не подмешанная реплика
    expect(v.state).toBe('working');
  });

  it('отправка в спокойную сессию: ход считается идущим сразу — красный «ход упал» не мелькает под репликой; не ушло — состояние вернулось', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    const v = c.sessions.get(S1)!;
    c.sendText(S1, 'привет');
    expect(v.state).toBe('working');
    expect(retryPrompt(v)).toBe('привет'); // реплика без ответа — но блок показываем только когда ход не идёт
    ws.recv({ id: ws.last('cmd:message.send')!['id'], ok: false, code: 'SESSION_NOT_FOUND', message: 'нет сессии' });
    await vi.runAllTimersAsync();
    expect(v.state).toBe('idle');
  });

  it('окно закрыли и открыли: hello с очередью возвращает реплику «в очереди» в ленту после загрузки истории; ждущую запуска — можно убрать', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'dead', queue: [{ id: 'q-abc', text: 'ждущая', ts: 5, sent: false }] }]));
    const v = c.sessions.get(S1)!;
    expect(v.queue).toMatchObject([{ id: 'q-abc', sent: false }]);
    const get = ws.last('cmd:transcript.get')!;
    ws.recv(ack(get['id'], { items: [{ kind: 'user', data: { text: 'первое' } }], lastSeq: 0 }));
    await vi.runAllTimersAsync();
    expect(v.items.map((i) => i.data['text'])).toEqual(['первое', 'ждущая']);
    expect(v.items.at(-1)).toMatchObject({ id: 'q-abc', data: { queued: true, queuedSent: false } });
    c.unqueue(S1, 'q-abc');
    expect(ws.last('cmd:session.unqueue')).toMatchObject({ sessionId: S1, queueId: 'q-abc' });
  });

  it('чужие сессии «в проект»: пачкой — каждая в проект своей папки, без проекта он создаётся; список чужих обновляется', async () => {
    const { c, ws } = connected();
    ws.recv(hello([]));
    c.projects = [{ id: 'p1', name: 'perimeter', path: '/home/yan/projects/perimeter' }] as typeof c.projects;
    const foreign = [
      { claudeSessionId: 'f1', account: 'default', cwd: '/home/yan/projects/perimeter', title: 'старая в периметре', firstPrompt: null, updatedAt: 2, bytes: 1, messages: 3, gitBranch: null, entrypoint: 'cli' },
      { claudeSessionId: 'f2', account: 'default', cwd: '/home/yan/rag-toy', title: 'раг', firstPrompt: null, updatedAt: 1, bytes: 1, messages: 2, gitBranch: null, entrypoint: 'cli' },
      { claudeSessionId: 'f3', account: 'default', cwd: null, title: 'без папки', firstPrompt: null, updatedAt: 0, bytes: 1, messages: 2, gitBranch: null, entrypoint: 'cli' },
    ];
    const adopted: string[] = [];
    // сервер стенда: отвечает на команды сразу (ответ — синхронно в момент отправки кадра)
    const send0 = ws.send.bind(ws);
    ws.send = (d: string) => {
      send0(d);
      const f = JSON.parse(d) as Record<string, unknown>;
      const reply = (data: unknown) => ws.recv(ack(f['id'], data));
      if (f['type'] === 'cmd:sessions.search') reply({ sessions: f['foreign'] === true ? foreign.filter((x) => !adopted.includes(x.claudeSessionId)) : foreign, total: foreign.length });
      else if (f['type'] === 'cmd:project.new') reply({ project: { id: 'p9', name: f['name'], path: f['path'] } });
      else if (f['type'] === 'cmd:sessions.adopt') { adopted.push(String(f['claudeSessionId'])); reply({ sessionId: `S-${String(f['claudeSessionId'])}` }); }
      else if (f['type'] === 'cmd:session.list') reply({ sessions: [] });
    };
    // кадры клиент шлёт пачкой по таймеру — таймеры прокручиваем
    const scan = c.refreshForeign();
    await vi.runAllTimersAsync();
    await scan;
    expect(c.foreign.map((x) => x.claudeSessionId)).toEqual(['f1', 'f2', 'f3']);
    const adopting = c.adoptToProject(c.foreign);
    await vi.runAllTimersAsync();
    const r = await adopting;
    expect(r).toMatchObject({ adopted: ['S-f1', 'S-f2'], created: ['rag-toy'] });
    expect(r.failed.map((x) => x.title)).toEqual(['без папки']);
    expect(ws.last('cmd:project.new')).toMatchObject({ name: 'rag-toy', path: '/home/yan/rag-toy' });
    expect(ws.sent.filter((f) => f['type'] === 'cmd:sessions.adopt').map((f) => f['claudeSessionId'])).toEqual(['f1', 'f2']);
    // заведённые — больше не «вне Perimeter» (строка в сайдбаре их не считает)
    expect(c.foreign.map((x) => x.claudeSessionId)).toEqual(['f3']);
  });

  it('повторно присланный запрос разрешения (старый seq) принимается один раз', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'waiting_permission' }]));
    ws.recv({ type: 'event:message.assistant', sessionId: S1, seq: 5, messageId: 'm', block: { type: 'text', text: 'hi' } });
    const req = { type: 'event:permission.request', sessionId: S1, seq: 3, requestId: 'r1', toolName: 'Bash', input: { command: 'ls' } };
    ws.recv(req);
    ws.recv(req);
    expect(c.sessions.get(S1)!.permissions.map((p) => p.requestId)).toEqual(['r1']);
    // и это не считается регрессом seq (лента не сбрасывается)
    expect(c.sessions.get(S1)!.items.length).toBe(1);
  });

  it('досланная на hello карточка (перевыпуск: новый seq, тот же requestId) — без дубля в карточках и «Ждут тебя», порядок в сайдбаре назад не двигает (07.12)', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'waiting_permission', needs: 'разрешение: Bash' }]));
    const v = c.sessions.get(S1)!;
    const card = (seq: number) => ({ type: 'event:permission.request', sessionId: S1, seq, requestId: 'r1', toolName: 'Bash', input: { command: 'rm -rf dist' }, ts: 1000 });
    ws.recv(card(3));
    expect(v.permissions.map((p) => p.requestId)).toEqual(['r1']);
    // окно переоткрылось из кэша: lastSeq покрывает карточку, а её нет — сервер переводит её новым seq;
    // следующий hello (обрыв сети) — ещё раз: дубль по requestId снимается, время «ждёт» — исходного запроса
    ws.recv(card(4));
    ws.recv(card(5));
    expect(v.permissions.map((p) => [p.requestId, p.at])).toEqual([['r1', 1000]]);
    expect(v.items).toEqual([]); // карточка — не строка ленты, дублей там нет
    expect(groupSessions(c.sessions.values()).groups.filter((g) => g.id === 'waiting').flatMap((g) => g.sessions.map((s) => s.id))).toEqual([S1]);
    // после карточки сессию трогали позже (параллельную карточку ответили с другого окна) — перевод старой не уводит её вниз
    ws.recv({ type: 'event:permission.result', sessionId: S1, seq: 6, requestId: 'r2', behavior: 'deny', ts: 5000 });
    expect(v.lastActivity).toBe(5000);
    ws.recv(card(7));
    expect(v.lastActivity).toBe(5000);
    expect(v.sortAt).toBe(5000);
    // впервые пришедшая карточка — как любое событие: сессия поднимается
    ws.recv({ type: 'event:permission.request', sessionId: S1, seq: 8, requestId: 'r3', toolName: 'Edit', input: {}, ts: 9000 });
    expect(v.lastActivity).toBe(9000);
    expect(v.permissions.map((p) => p.requestId)).toEqual(['r1', 'r3']);
  });

  it('«Всегда» — правило в формате SDK PermissionUpdate[]', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'waiting_permission' }]));
    c.alwaysAllowTool(S1, 'r1', 'Bash');
    expect(ws.last('cmd:permission.respond')).toMatchObject({
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }],
    });
  });

  it('ответ на несколько вопросов уходит одним кадром со всеми ответами', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'waiting_permission' }]));
    const questions = [
      { question: 'Где диф?', header: 'Диф', options: [{ label: 'Карточка' }] },
      { question: 'Тосты?', header: 'Тосты', options: [{ label: 'Ход' }, { label: 'Ошибка' }], multiSelect: true },
    ];
    c.answerQuestions(S1, { requestId: 'q1', toolName: 'AskUserQuestion', input: { questions }, questions, at: 0 }, { 'Где диф?': 'Карточка', 'Тосты?': 'Ход, Ошибка' });
    expect(ws.last('cmd:permission.respond')).toMatchObject({
      requestId: 'q1', behavior: 'allow',
      updatedInput: { questions, answers: { 'Где диф?': 'Карточка', 'Тосты?': 'Ход, Ошибка' } },
    });
  });

  it('close(): старый сокет не запускает реконнект и не портит статус', () => {
    const { c, ws } = connected();
    c.close();
    ws.onclose?.();
    vi.advanceTimersByTime(20_000);
    expect(FakeWS.all.length).toBe(1);
  });

  it('сервер закрыл соединение кодом 1008 (чужой Origin): тост один на серию отказов, повтор — не чаще раза в 10 с', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    const bye = (w: FakeWS) => { w.readyState = 3; (w.onclose as (ev: { code: number }) => void)({ code: 1008 }); };
    bye(ws);
    expect(c.status).toBe('reconnecting');
    expect(c.lastError).toContain('1008');
    // каждый open сбрасывал паузу на 500 мс — отвергнутое окно переспрашивало дважды в секунду
    await vi.advanceTimersByTimeAsync(9999);
    expect(FakeWS.all.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWS.all.length).toBe(2);
    const ws2 = FakeWS.all.at(-1)!;
    ws2.open();
    await vi.advanceTimersByTimeAsync(1000);
    bye(ws2);
    expect(c.lastError).toBe(''); // первый тост погас (8 с), второй за ту же серию не показываем
    // сервер принял — статус «без отказов» с нуля: новый отказ снова вслух
    await vi.advanceTimersByTimeAsync(10_000);
    const ws3 = FakeWS.all.at(-1)!;
    expect(FakeWS.all.length).toBe(3);
    ws3.open();
    ws3.recv(hello([]));
    expect(c.status).toBe('live');
    bye(ws3);
    expect(c.lastError).toContain('1008');
  });

  it('обрыв → reconnecting → новый сокет с lastSeq', () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    ws.recv({ type: 'event:message.assistant', sessionId: S1, seq: 7, messageId: 'm', block: { type: 'text', text: 'x' } });
    ws.close();
    expect(c.status).toBe('reconnecting');
    vi.advanceTimersByTime(2000);
    const ws2 = FakeWS.all.at(-1)!;
    expect(ws2).not.toBe(ws);
    ws2.open();
    expect(ws2.last('cmd:hello')).toMatchObject({ lastSeq: { [S1]: 7 } });
    expect(c.status).toBe('live');
  });

  it('перенесённая сессия: lastSeq −1 из транскрипта не запоминается — hello следующего соединения чист (01.12, xxl)', async () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
    ws.recv(ack(ws.last('cmd:transcript.get')!['id'], { items: [], lastSeq: -1 })); // событий после переезда ещё не было
    await vi.runAllTimersAsync();
    ws.close();
    vi.advanceTimersByTime(2000);
    const ws2 = FakeWS.all.at(-1)!;
    ws2.open();
    expect(ws2.last('cmd:hello')).toMatchObject({ lastSeq: {} });
  });

  it('сервер отверг hello (SCHEMA) → повтор без lastSeq; hello пришёл — будильника нет', () => {
    const { c, ws } = connected();
    const first = ws.last('cmd:hello')!;
    ws.recv({ id: first['id'], ok: false, code: 'SCHEMA', message: 'lastSeq: неотрицательное' });
    const second = ws.last('cmd:hello')!;
    expect(second).not.toBe(first);
    expect(second).toMatchObject({ lastSeq: {} });
    // второй отказ — без бесконечных повторов
    ws.recv({ id: second['id'], ok: false, code: 'SCHEMA', message: 'again' });
    expect(FakeWS.all.at(-1)!.sent.filter((f) => f['type'] === 'cmd:hello')).toHaveLength(2);
    const ws3 = FakeWS.all.at(-1)!;
    ws3.recv(hello([]));
    vi.advanceTimersByTime(15_000);
    expect(c.lastError).toBe('');
    expect(c.status).toBe('live');
  });

  it('hello не пришёл за 10 с — ошибка вслух (иначе окно тихо живёт по кэшу)', () => {
    const { c } = connected();
    vi.advanceTimersByTime(9999);
    expect(c.lastError).toBe('');
    vi.advanceTimersByTime(1);
    expect(c.lastError).toMatch(/не отвечает на приветствие/);
  });

  it('битый JSON от сервера не роняет клиент', () => {
    const { ws } = connected();
    expect(() => ws.onmessage?.({ data: '{oops' })).not.toThrow();
  });

  describe('панели: терминал, файлы, порты', () => {
    it('поток терминала идёт по termId мимо ленты и seq сессии', () => {
      const { c, ws } = connected();
      ws.recv(hello([{ id: S1, name: 'a', state: 'idle' }]));
      ws.recv({ type: 'event:message.assistant', sessionId: S1, seq: 4, messageId: 'm', block: { type: 'text', text: 'x' } });
      const got: unknown[] = [];
      const other: unknown[] = [];
      const un = c.onTerm('t1', (e) => got.push(e));
      c.onTerm('t2', (e) => other.push(e));
      ws.recv({ type: 'event:term.output', seq: 0, termId: 't1', data: 'привет\r\n' });
      ws.recv({ type: 'event:term.exit', seq: 0, termId: 't1', code: 0 });
      expect(got).toEqual([{ type: 'output', data: 'привет\r\n' }, { type: 'exit', code: 0 }]);
      expect(other).toEqual([]);
      // лента и счётчик seq сессии не тронуты; регресса seq нет
      expect(c.sessions.get(S1)!.items.length).toBe(1);
      expect(c.sessions.size).toBe(1);
      ws.recv({ type: 'event:message.assistant', sessionId: S1, seq: 5, messageId: 'm2', block: { type: 'text', text: 'y' } });
      expect(c.sessions.get(S1)!.items.length).toBe(2);
      un();
      ws.recv({ type: 'event:term.output', seq: 0, termId: 't1', data: 'после отписки' });
      expect(got).toHaveLength(2);
    });

    it('вывод до подписки не теряется (ответ на open ещё не разобран)', async () => {
      const { c, ws } = connected();
      ws.recv({ type: 'event:term.output', seq: 0, termId: 't9', data: 'ранний' });
      const got: unknown[] = [];
      c.onTerm('t9', (e) => got.push(e));
      await Promise.resolve();
      expect(got).toEqual([{ type: 'output', data: 'ранний' }]);
    });

    it('обёртки шлют кадры с sessionId и разбирают ack', async () => {
      const { c, ws } = connected();
      const list = c.fsList(S1, 'apps');
      const f = ws.last('cmd:fs.list')!;
      expect(f).toMatchObject({ sessionId: S1, path: 'apps' });
      ws.recv(ack(f['id'], { root: '/opt/x', path: 'apps', entries: [{ name: 'desktop', kind: 'dir' }] }));
      expect((await list).entries.map((e) => e.name)).toEqual(['desktop']);

      const open = c.termOpen(S1, 2000, 0);
      const o = ws.last('cmd:term.open')!;
      expect(o).toMatchObject({ sessionId: S1, cols: 1000, rows: 1 });
      ws.recv(ack(o['id'], { termId: 't1', mode: 'pipe', shell: 'bash', cwd: '/opt/x' }));
      expect(await open).toMatchObject({ termId: 't1', mode: 'pipe' });

      const input = c.termInput(S1, 't1', 'x'.repeat(20_000));
      const parts = ws.sent.filter((s) => s['type'] === 'cmd:term.input');
      expect(parts.map((p) => String(p['data']).length)).toEqual([16_384]); // второй кусок — после ack первого
      ws.recv(ack(parts[0]!['id']));
      await vi.advanceTimersByTimeAsync(0);
      const parts2 = ws.sent.filter((s) => s['type'] === 'cmd:term.input');
      expect(parts2.map((p) => String(p['data']).length)).toEqual([16_384, 3_616]);
      ws.recv(ack(parts2[1]!['id']));
      await input;
    });

    it('пустой ack старого сервера → понятная ошибка «не поддерживает»', async () => {
      const { c, ws } = connected();
      const p = c.gitStatus(S1);
      ws.recv(ack(ws.last('cmd:git.status')!['id']));
      await expect(p).rejects.toMatchObject({ code: 'UNSUPPORTED' });
      await expect(p).rejects.toThrow('сервер не поддерживает git-статус');
    });

    it('сервер, не знающий команду (молчит), — таймаут 8 с, а не 15', async () => {
      const { c } = connected();
      const p = c.netPorts();
      const done = expect(p).rejects.toMatchObject({ code: 'TIMEOUT' });
      await vi.advanceTimersByTimeAsync(8_100);
      await done;
    });

    it('onConnect срабатывает на каждое (пере)подключение', () => {
      const c = new SupervisorClient('local');
      const fn = vi.fn();
      c.onConnect(fn);
      c.connect();
      const ws = FakeWS.all.at(-1)!;
      ws.open();
      expect(fn).toHaveBeenCalledTimes(1);
      ws.close();
      vi.advanceTimersByTime(2000);
      FakeWS.all.at(-1)!.open();
      expect(fn).toHaveBeenCalledTimes(2);
      c.close();
    });
  });

  describe('среды и синк проектов', () => {
    const P = (name: string, path: string) => ({ id: `${name}-id`, name, path });

    it('две среды сразу: по клиенту на среду, свои адреса, сессии не смешиваются', () => {
      // адрес подключения приходит из списка подключений (App зовёт setUrl); здесь — явно в конструкторе
      const vps = new SupervisorClient('vps');
      const local = new SupervisorClient('local', 'ws://127.0.0.1:8796');
      vps.ensureConnected();
      local.ensureConnected();
      const [wv, wl] = FakeWS.all.slice(-2);
      expect(wv!.url).toBe('ws://127.0.0.1:8790');
      expect(wl!.url).toBe('ws://127.0.0.1:8796');
      wv!.open(); wl!.open();
      wv!.recv(hello([{ id: S1, name: 'vps-сессия', state: 'idle' }]));
      wl!.recv(hello([{ id: S2, name: 'локальная', state: 'idle' }]));
      expect([...vps.sessions.keys()]).toEqual([S1]);
      expect([...local.sessions.keys()]).toEqual([S2]);
      // повторный ensureConnected не плодит второй сокет
      const n = FakeWS.all.length;
      vps.ensureConnected();
      expect(FakeWS.all.length).toBe(n);
      // выключили среду — закрыт и больше не переподключается
      local.close();
      expect(local.running).toBe(false);
      expect(local.status).toBe('closed');
      vi.advanceTimersByTime(20_000);
      expect(FakeWS.all.length).toBe(n);
      vps.close();
    });

    it('проекты другой среды пришли позже — предложения синка пересчитываются', () => {
      const vps = new SupervisorClient('vps');
      const local = new SupervisorClient('local');
      vps.onProjectsChanged = () => local.recomputeSync();
      local.onProjectsChanged = () => vps.recomputeSync();
      local.connect(); const wl = FakeWS.all.at(-1)!; wl.open();
      wl.recv({ ...hello([]), projects: [P('perimeter', 'C:\\devs\\perimeter')] });
      expect(local.syncSuggestions).toEqual([]);
      vps.connect(); const wv = FakeWS.all.at(-1)!; wv.open();
      wv.recv({ ...hello([]), projects: [P('perimeter', '/opt/perimeter'), P('конвейер', '/opt/pipeline')] });
      expect(local.syncSuggestions.map((x) => x.name)).toEqual(['конвейер']);
      vps.close(); local.close();
      delete store['perimeter:projects:vps']; delete store['perimeter:projects:local'];
    });

    it('после hello проекты другой среды НЕ создаются с чужим путём — только предложения по имени', () => {
      store['perimeter:projects:vps'] = JSON.stringify([P('perimeter', '/opt/perimeter'), P('конвейер', '/opt/pipeline')]);
      store['perimeter:env'] = 'local';
      const c = new SupervisorClient('local');
      c.connect();
      const ws = FakeWS.all.at(-1)!;
      ws.open();
      ws.recv({ ...hello([]), projects: [P('perimeter', 'C:\devs\perimeter')] });
      expect(ws.last('cmd:project.new')).toBeUndefined();
      expect(c.syncSuggestions.map((x) => [x.name, x.otherPath, x.otherEnv])).toEqual([['конвейер', '/opt/pipeline', 'vps']]);
      // снимок текущей среды сохранён для обратного направления
      expect(JSON.parse(store['perimeter:projects:local']!)).toHaveLength(1);
      // «не предлагать» — больше не предлагается
      c.dismissSync('конвейер');
      expect(c.syncSuggestions).toEqual([]);
      delete store['perimeter:projects:vps']; delete store['perimeter:projects:local']; delete store['perimeter:sync-dismissed:local'];
      store['perimeter:env'] = 'vps';
    });

    it('привязка: проект создаётся здесь с тем же именем, дефолтами и СВОИМ путём', async () => {
      const { c, ws } = connected();
      ws.recv(hello([]));
      const p = c.linkProject({ name: 'конвейер', otherPath: '/opt/pipeline', otherEnv: 'vps', profile: 'zai' }, 'C:\devs\pipeline');
      const cmd = ws.last('cmd:project.new')!;
      expect(cmd).toMatchObject({ name: 'конвейер', path: 'C:\devs\pipeline', profile: 'zai' });
      ws.recv(ack(cmd['id'], { project: P('конвейер', 'C:\devs\pipeline') }));
      expect(await p).toBe(true);
    });

    it('сопоставление по имени без учёта регистра и пробелов', () => {
      expect(computeSyncSuggestions([P('Perimeter ', 'x')], [P('perimeter', '/opt/perimeter')], 'vps')).toEqual([]);
    });
  });

  describe('вебхук GitHub (23.12): cmd:hooks.*', () => {
    const GH = { url: 'https://perimeter.example/hooks/github', events: ['push', 'issues'], secretConfigured: true, sessionId: S1 };
    it('get → подписка без секрета или null; subscribe — sessionId в шапке, события и url полями, секрет — из github ack (один раз), created; rotateSecret — секрет; unsubscribe → {}', async () => {
      const { c, ws } = connected();
      ws.recv(hello([]));
      ws.recv(ack(ws.last('cmd:hello')!['id'], { features: ['ping', 'hooks'] }));
      await vi.advanceTimersByTimeAsync(0);
      // нет подписки
      const g0 = c.hooksGet();
      await vi.advanceTimersByTimeAsync(0);
      expect(ws.last('cmd:hooks.get')).toBeTruthy();
      ws.recv(ack(ws.last('cmd:hooks.get')!['id'], { github: null }));
      expect(await g0).toBeNull();
      // подписка: кадр с sessionId в шапке, events и url — полями
      const s1 = c.hooksSubscribe({ sessionId: S1, events: ['push', 'issues'], url: GH.url });
      await vi.advanceTimersByTimeAsync(0);
      const f = ws.last('cmd:hooks.subscribe')!;
      expect(f['sessionId']).toBe(S1);
      expect(f['events']).toEqual(['push', 'issues']);
      expect(f['url']).toBe(GH.url);
      ws.recv(ack(f['id'], { github: { ...GH, secret: 'k'.repeat(43) }, created: true }));
      expect(await s1).toEqual({ github: GH, secret: 'k'.repeat(43), created: true });
      // повторно — без секрета
      const s2 = c.hooksSubscribe({ sessionId: S1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(ws.last('cmd:hooks.subscribe')!['events']).toBeUndefined();
      ws.recv(ack(ws.last('cmd:hooks.subscribe')!['id'], { github: GH, created: false }));
      expect(await s2).toEqual({ github: GH, created: false });
      // get — статус с pingedAt
      const g1 = c.hooksGet();
      await vi.advanceTimersByTimeAsync(0);
      ws.recv(ack(ws.last('cmd:hooks.get')!['id'], { github: { ...GH, pingedAt: 5 } }));
      expect(await g1).toEqual({ ...GH, pingedAt: 5 });
      // смена секрета
      const r = c.hooksRotateSecret();
      await vi.advanceTimersByTimeAsync(0);
      ws.recv(ack(ws.last('cmd:hooks.rotateSecret')!['id'], { github: { ...GH, secret: 'n'.repeat(43) } }));
      expect(await r).toEqual({ github: GH, secret: 'n'.repeat(43) });
      // отписка
      const u = c.hooksUnsubscribe();
      await vi.advanceTimersByTimeAsync(0);
      ws.recv(ack(ws.last('cmd:hooks.unsubscribe')!['id'], { github: null }));
      await u;
      // старый сервер (пустой ack) — UNSUPPORTED словами
      const g2 = c.hooksGet();
      await vi.advanceTimersByTimeAsync(0);
      ws.recv(ack(ws.last('cmd:hooks.get')!['id']));
      await expect(g2).rejects.toMatchObject({ code: 'UNSUPPORTED' });
      // ответ без секрета на rotate — BAD_REPLY
      const r2 = c.hooksRotateSecret();
      await vi.advanceTimersByTimeAsync(0);
      ws.recv(ack(ws.last('cmd:hooks.rotateSecret')!['id'], { github: GH }));
      await expect(r2).rejects.toMatchObject({ code: 'BAD_REPLY' });
    });
  });
});

describe('Esc — тихий стоп, а не «ход упал»', () => {
  const ready = () => {
    const { c, ws } = connected();
    ws.recv(hello([{ id: S1, name: 'a', state: 'working' }]));
    ws.recv(ack(ws.last('cmd:transcript.get')!['id'], { items: [{ kind: 'user', data: { text: 'задача' } }], lastSeq: 0 }));
    return { c, ws };
  };
  it('старый supervisor: свой interrupt → ошибочный итог SDK помечен interrupted, «повторить» не предлагается', async () => {
    const { c, ws } = ready();
    await vi.advanceTimersByTimeAsync(0);
    c.interrupt(S1);
    expect(ws.last('cmd:interrupt')).toMatchObject({ sessionId: S1 });
    ws.recv({ type: 'event:turn.result', sessionId: S1, seq: 1, subtype: 'error_during_execution', isError: true });
    await vi.advanceTimersByTimeAsync(0);
    const v = c.sessions.get(S1)!;
    const turn = v.items.at(-1)!;
    expect(turn.kind).toBe('turn');
    expect(turn.data['interrupted']).toBe(true);
    expect(turnFailed(turn)).toBe(false);
    expect(retryPrompt(v)).toBeNull();
    // настоящий сбой после новой реплики — как раньше «ход упал»
    c.sendText(S1, 'ещё');
    await vi.advanceTimersByTimeAsync(0);
    ws.recv(ack(ws.last('cmd:message.send')!['id'], {}));
    await vi.advanceTimersByTimeAsync(0);
    ws.recv({ type: 'event:turn.result', sessionId: S1, seq: 3, subtype: 'error', isError: true, apiErrorStatus: 500 });
    expect(retryPrompt(c.sessions.get(S1)!)).toBe('ещё');
  });
  it('новый supervisor помечает сам: interrupted в кадре — без нашего interrupt', async () => {
    const { c, ws } = ready();
    await vi.advanceTimersByTimeAsync(0);
    ws.recv({ type: 'event:turn.result', sessionId: S1, seq: 1, subtype: 'error_during_execution', isError: true, interrupted: true });
    await vi.advanceTimersByTimeAsync(0);
    const v = c.sessions.get(S1)!;
    expect(turnFailed(v.items.at(-1)!)).toBe(false);
    expect(retryPrompt(v)).toBeNull();
  });
});

// ─── stdio-транспорт (ipc://): сокет через мост в main, ни одного локального порта ───
type Bridge = {
  transportOpen: (id: string) => Promise<{ ok: boolean; status: string }>;
  transportSend: (id: string, data: string) => void;
  onTransportFrame: (cb: (id: string, data: string) => void) => () => void;
  onTransportClose: (cb: (id: string) => void) => () => void;
};
/** окно без Electron-моста: пусть будет объект, иначе клиент падает на window */
function noBridge(): void { vi.stubGlobal('window', {}); }
function bridge(ok = true): { b: Bridge; sent: Array<[string, string]>; opens: () => number; frame: (id: string, data: string) => void; close: (id: string) => void } {
  const w = { perimeterIPC: undefined as unknown as Bridge };
  vi.stubGlobal('window', w);
  const sent: Array<[string, string]> = [];
  let opens = 0;
  let frameCb: ((id: string, d: string) => void) | null = null;
  let closeCb: ((id: string) => void) | null = null;
  w.perimeterIPC = {
    transportOpen: async (id) => { opens++; return ok ? { ok: true, status: 'подключён' } : { ok: false, status: 'подключаюсь…' }; },
    transportSend: (id, data) => { sent.push([id, data]); },
    onTransportFrame: (cb) => { frameCb = cb; return () => { frameCb = null; }; },
    onTransportClose: (cb) => { closeCb = cb; return () => { closeCb = null; }; },
  };
  return { b: w.perimeterIPC, sent, opens: () => opens, frame: (id, d) => frameCb?.(id, d), close: (id) => closeCb?.(id) };
}

describe('SupervisorClient · транспорт ipc:// (кадры по строкам, без порта)', () => {
  it('открытие через мост, hello уходит в transportSend, кадры моста — клиенту, чужой id игнорируется, обрыв → переподключение', async () => {
    const br = bridge();
    const c = new SupervisorClient('c-1', 'ipc://c-1');
    c.connect();
    expect(c.status).toBe('connecting');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.status).toBe('live');
    expect(br.opens()).toBe(1);
    expect(br.sent.map(([id, d]) => [id, (JSON.parse(d) as { type: string }).type])).toEqual([['c-1', 'cmd:hello']]);
    br.frame('c-1', JSON.stringify({ v: 1, ts: Date.now(), seq: 0, type: 'event:hello', server: { version: 't', uptimeMs: 1 }, sessions: [], projects: [{ id: 'p1', name: 'app', path: '/x/app' }] }));
    expect(c.serverVersion).toBe('t');
    expect(c.projects.map((p) => p.name)).toEqual(['app']);
    // кадр другого подключения — не наш
    br.frame('c-2', JSON.stringify({ v: 1, ts: Date.now(), seq: 5, type: 'event:error', sessionId: S1, message: 'чужое' }));
    expect([...c.sessions.keys()]).toEqual([]);
    // обрыв → reconnecting → новый сокет, снова открыт
    br.close('c-1');
    expect(c.status).toBe('reconnecting');
    vi.advanceTimersByTime(2000);
    await vi.advanceTimersByTimeAsync(0);
    expect(br.opens()).toBe(2);
    expect(c.status).toBe('live');
    expect(br.sent.filter(([, d]) => (JSON.parse(d) as { type: string }).type === 'cmd:hello')).toHaveLength(2);
    c.close();
    vi.stubGlobal('window', undefined);
  });

  it('мост отказал (туннель ещё не готов) → сразу close и повтор по расписанию; без моста — то же', async () => {
    const br = bridge(false);
    const c = new SupervisorClient('c-1', 'ipc://c-1');
    c.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.status).toBe('reconnecting');
    expect(br.sent).toEqual([]);
    vi.advanceTimersByTime(2000);
    await vi.advanceTimersByTimeAsync(0);
    expect(br.opens()).toBe(2);
    noBridge();
    const c2 = new SupervisorClient('c-1', 'ipc://c-1');
    c2.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(c2.status).toBe('reconnecting');
    c2.close();
    vi.stubGlobal('window', undefined);
  });
});
