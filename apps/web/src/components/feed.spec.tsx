// Лента живого режима (Э3-5) — рендер в строку (без браузера): что видно по умолчанию в Normal / Thinking / Verbose
// (размышление строкой или текстом, шаги группой по три с «ещё N», правки свёрнуты или раскрыты, служебное только в
// Verbose), очередь реплик с «убрать», компакция с разворотом, «остановлено», ошибка словами, «Раньше» для истории,
// реплика с картинками-счётчиком; подставная лента — как на кадре макета (правка раскрыта, размышление строкой).
// Клики, развороты, автопрокрутка и лайтбокс — на стенде apps/web/scripts/feed-shot.mts в настоящем Chromium.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider } from '../app/Console';
import { LiveSource, type Change } from '../data/live';
import { Feed, isNearBottom, NEAR_BOTTOM_PX, SCROLL_INTENT_MS } from './Feed';
import { SessionHeader } from './SessionHeader';
import { Composer } from './Composer';
import type { FeedLevel } from '../data/types';
import { FEED_AFTER_MOVE } from '../data/sessions';

const txt = (html: string): string => html.replace(/<!-- -->/g, '');
const mem = new Map<string, string>();
const sid = '11111111-1111-4111-8111-111111111111';
let search = `?view=session&id=${sid}`;
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, body: {}, fonts: { ready: Promise.resolve() } });
  vi.stubGlobal('location', { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', protocol: 'http:', pathname: '/', get search() { return search; } });
});
const session = { id: sid, name: 'Разбор', state: 'working' as const, needs: null };
const item = (kind: string, id: string, seq: number, data: Record<string, unknown>, v = 1) => ({ id, v, seq, ts: seq * 1000, kind, data });

function live(level: FeedLevel = 'normal') {
  mem.set('perimeter:prefs', JSON.stringify({ feedLevel: level }));
  const sent: Array<Record<string, unknown>> = [];
  const client = {
    cmd: async (f: Record<string, unknown>) => { sent.push(f); return { ok: true, data: f['type'] === 'cmd:session.list' ? { sessions: [session] } : f['type'] === 'cmd:snapshot.get' ? { items: [], next: '3:b3' } : {} }; },
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
  };
  const source = new LiveSource(client, { env: 'vps' });
  source.ingest({ type: 'event:session.created', session });
  return { source, sent };
}

const ITEMS = [
  item('user', 'b1', 1, { text: 'привет', truncated: false, status: 'sent', images: 2 }),
  item('thinking', 'b2', 2, { text: 'Думаю **о потоке**', truncated: false }),
  item('tool', 'b3', 3, { callId: 'c1', tool: 'Read', status: 'done', title: '/proj/a.ts', durationMs: 1200, input: { file_path: '/proj/a.ts' }, result: { type: 'text', file: { filePath: '/proj/a.ts', content: 'a', numLines: 1, startLine: 1 } } }),
  item('tool', 'b4', 4, { callId: 'c2', tool: 'Edit', status: 'done', title: '/proj/a.ts', durationMs: 300, input: { file_path: '/proj/a.ts' }, edit: { path: '/proj/a.ts', added: 2, removed: 1, truncated: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [{ t: 'del', text: 'old' }, { t: 'add', text: 'new' }, { t: 'add', text: 'new2' }] }] } }),
  item('tool', 'b5', 5, { callId: 'c3', tool: 'Bash', status: 'done', title: 'npm test', durationMs: 6000, input: { command: 'npm test' }, result: { stdout: 'ok', stderr: '' } }),
  item('tool', 'b6', 6, { callId: 'c4', tool: 'Bash', status: 'running', title: 'npm run build', input: { command: 'npm run build' } }),
  item('text', 'b7', 7, { text: 'Ответ с `кодом` и ![схема](https://x/y.png)', truncated: false }),
  item('compact', 'b8', 8, { phase: 'done', trigger: 'auto', preTokens: 186_420, postTokens: 14_210, durationMs: 74_000, summary: '## Изложение\n\n- пункт', truncated: false }),
  item('permission', 'b9', 9, { behavior: 'allow', toolName: 'Bash' }),
  item('turn', 'b10', 10, { interrupted: true, isError: true }),
  item('user', 'b11', 11, { text: 'вторая', truncated: false, status: 'queued' }),
];

describe('лента живого режима: режимы Normal / Thinking / Verbose', () => {
  const render = (source: LiveSource): string => renderToString(<ConsoleProvider live={source}><Feed /></ConsoleProvider>);

  it('Normal: размышление строкой «Размышление · 1 с», шаги группой (3 из 4 + «ещё 1»), правка свёрнута, служебное скрыто, компакция записью, «остановлено», очередь с «убрать»', async () => {
    const { source } = live('normal');
    await source.open(sid); // снапшот оставил курсор старших страниц
    for (const it of ITEMS) source.ingest({ type: 'event:feed.item', sessionId: sid, item: it });
    source.ingest({ type: 'event:session.queue', sessionId: sid, queue: [{ id: 'tag-1', text: 'вторая', ts: 1, sent: false }] }); // ждёт запуска — «убрать» есть
    const html = render(source);
    expect(html).toContain('data-feed-level="normal"');
    expect(txt(html)).toContain('Размышление · 1 с');
    expect(html).not.toContain('<b>о потоке</b>');
    expect(html).toMatch(/4 шага/);
    expect(txt(html)).toContain('ещё 1 · развернуть');
    expect(txt(html)).toContain('строка 1</b> · 1 с'); // итог Read словами и время
    expect(txt(html)).toContain('ok</b> · 6 с');
    expect(html).not.toContain('class="diff"'); // правка свёрнута
    expect(txt(html)).toContain('· выполняется'); // идущий шаг — в шапке группы (сам шаг за «ещё 1»)
    expect(html).not.toContain('data-step="running"');
    expect(html).toContain('Контекст сжат сам — подошёл к окну автокомпакта');
    expect(html).toContain('что осталось в памяти');
    expect(html).not.toContain('Изложение'); // изложение — по клику
    expect(html).not.toContain('разрешено · Bash'); // служебное скрыто
    expect(html).toContain('остановлено');
    expect(txt(html)).toContain('в очереди');
    expect(html).toContain('aria-label="Убрать из очереди"');
    expect(txt(html)).toContain('2 картинки');
    expect(html).toContain('<img src="https://x/y.png"'); // картинка ответа — в ленте
    expect(html).toContain('aria-label="Загрузить раньше"'); // снапшот оставил курсор старших страниц
    expect(html).toContain('data-feed-id="b11"');
  });

  it('Thinking: размышление текстом (markdown); Verbose: все шаги, правка раскрыта, служебное видно, реплика «взята агентом»', () => {
    const thinking = live('thinking');
    for (const it of ITEMS) thinking.source.ingest({ type: 'event:feed.item', sessionId: sid, item: it });
    const h1 = render(thinking.source);
    expect(h1).toContain('data-feed-level="thinking"');
    expect(txt(h1)).toContain('<b>о потоке</b>');
    expect(txt(h1)).toContain('ещё 1 · развернуть');
    expect(h1).not.toContain('class="diff"');
    const verbose = live('verbose');
    for (const it of ITEMS) verbose.source.ingest({ type: 'event:feed.item', sessionId: sid, item: it });
    const h2 = render(verbose.source);
    expect(h2).toContain('data-feed-level="verbose"');
    expect(h2).not.toContain('ещё 1 · развернуть');
    expect(h2).toContain('class="diff"');
    expect(h2).toContain('data-step="running"');
    expect(txt(h2)).toContain('разрешено · Bash');
    expect(txt(h2)).toContain('взята агентом');
    expect(txt(h2)).toContain('<b class="add">+2</b> <b class="del">−1</b>');
  });

  it('ошибка хода и движка — словами; идёт ход — каретка в печатающемся ответе', () => {
    const { source } = live('normal');
    source.ingest({ type: 'event:feed.item', sessionId: sid, item: item('text', 'b1', 1, { text: 'печата', truncated: false }, 0) });
    expect(render(source)).toContain('class="caret"'); // идёт ход и печать — последняя запись с кареткой
    source.ingest({ type: 'event:feed.item', sessionId: sid, item: item('error', 'b2', 2, { code: 'ENGINE_EXIT', text: 'процесс движка умер' }) });
    source.ingest({ type: 'event:feed.item', sessionId: sid, item: item('turn', 'b3', 3, { interrupted: false, isError: true, error: 'credit balance too low' }) });
    const html = render(source);
    expect(html).not.toContain('class="caret"');
    expect(html).toContain('процесс движка умер');
    expect(html).toContain('ENGINE_EXIT');
    expect(html).toContain('credit balance too low');
  });

  it('пустая живая лента — подсказка; подставная — как на кадре: размышление строкой, правка раскрыта, три шага', () => {
    expect(render(live().source)).toContain('Напиши агенту — лента пустая');
    search = '?view=session&id=redesign';
    const html = renderToString(<ConsoleProvider><Feed /></ConsoleProvider>);
    expect(txt(html)).toContain('Размышление · 8 с');
    expect(html).toContain('class="diff"');
    expect(html).toContain('12 шагов');
    expect(html).toContain('61 файл');
    expect(html).toContain('14 passed · 6 с');
    expect(html).not.toContain('data-live="feed-empty"');
    search = '?moved=1';
    const moved = renderToString(<ConsoleProvider><Feed /></ConsoleProvider>);
    expect(moved).toContain('12 шагов');
    expect(txt(moved)).toContain('Переехала из VPS');
    expect(FEED_AFTER_MOVE.length).toBeGreaterThan(2);
    search = `?view=session&id=${sid}`;
  });
});

describe('шапка и композер в живом режиме: режим ленты и остановка хода', () => {
  it('переключатель Normal ▾ в шапке; режим запоминается в prefs', () => {
    const { source } = live('thinking');
    const html = renderToString(<ConsoleProvider live={source}><SessionHeader /></ConsoleProvider>);
    expect(html).toContain('data-live="feed-level"');
    expect(txt(html)).toMatch(/Thinking <i/);
    expect(html).not.toContain('Режим доступа');
    search = '?view=session&id=redesign';
    const mock = renderToString(<ConsoleProvider><SessionHeader /></ConsoleProvider>);
    expect(mock).not.toContain('data-live="feed-level"');
    expect(txt(mock)).toMatch(/Normal <i/);
    expect(mock).not.toContain('data-live="feed-level"');
    search = `?view=session&id=${sid}`;
  });
  it('идёт ход — кнопка «Остановить» на месте отправки; спокойна — «Отправить»', () => {
    const run = live('normal');
    run.source.ingest({ type: 'event:session.state', sessionId: sid, state: 'working' });
    const html = renderToString(<ConsoleProvider live={run.source}><Composer mode="session" /></ConsoleProvider>);
    expect(html).toContain('aria-label="Остановить"');
    expect(html).toContain('data-working="1"');
    expect(html).not.toContain('aria-label="Отправить"');
    const idle = live('normal');
    idle.source.ingest({ type: 'event:session.state', sessionId: sid, state: 'idle' });
    const calm = renderToString(<ConsoleProvider live={idle.source}><Composer mode="session" /></ConsoleProvider>);
    expect(calm).toContain('aria-label="Отправить"');
    expect(calm).not.toContain('aria-label="Остановить"');
  });
  it('подписка источника называет, что изменилось: строки или ленты каких сессий', () => {
    const { source } = live('normal');
    return Promise.resolve().then(async () => { // уведомление создания сессии — до подписки
      const changes: Change[] = [];
      const off = source.subscribe((c) => changes.push({ rows: c.rows, feeds: [...c.feeds] }));
      source.ingest({ type: 'event:feed.delta', sessionId: 'other', seq: 1, parts: [{ itemId: 'x', kind: 'text', delta: 'a' }] });
      await Promise.resolve();
      expect(changes).toEqual([{ rows: false, feeds: ['other'] }]);
      off();
    });
  });
});

describe('прилипание к низу (25.12: открытие сессии — вниз)', () => {
  it('isNearBottom: ближе NEAR_BOTTOM_PX к концу — внизу; константы — как в хуке (порог 56 px, воля человека — 800 мс после колеса/пальца)', () => {
    expect(NEAR_BOTTOM_PX).toBe(56);
    expect(SCROLL_INTENT_MS).toBe(800);
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 400, clientHeight: 600 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 345, clientHeight: 600 })).toBe(true); // 55 px от низа
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 344, clientHeight: 600 })).toBe(false); // ровно 56 — уже не «внизу»
    expect(isNearBottom({ scrollHeight: 600, scrollTop: 0, clientHeight: 600 })).toBe(true);
  });
  it('лента обёрнута в .feedwrap (кнопка «вниз» — поверх прокрутки); прилипли (по умолчанию) — кнопки нет; data-stuck', async () => {
    const { source } = live('normal');
    await source.open(sid);
    const html = txt(renderToString(<ConsoleProvider live={source}><Feed /></ConsoleProvider>));
    expect(html).toContain('<div class="feedwrap" data-stuck="1"><div class="feed"');
    expect(html).not.toContain('data-live="feed-down"');
  });
});
