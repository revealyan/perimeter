// Делегирование в пульте (ЭП-2) — рендер в строку (без браузера): воркер вложенной строкой под родителем в сайдбаре
// (отступ, бейдж аккаунта, вне счётчика группы), ждущий воркер в «Ждут тебя» с «сабагент · родитель», шапка воркера
// «субагент родителя <имя>», карточка вызова в ленте (Normal — свёрнуто, Verbose — развёрнуто; «Открыть ленту», «Стоп»
// только с правом записи), итог воркера отдельным элементом, то же на телефоне; раздел «Субагенты» — по возможности
// хоста, настройки с готовыми данными. Клики — на стенде scripts/delegate-shot.mts в настоящем Chromium.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FeedItem as HubItem, SessionSummaryV2 } from '@perimeter/protocol';
import { ConsoleProvider } from '../app/Console';
import { LiveSource } from '../data/live';
import type { FeedLevel } from '../data/types';
import { Sidebar, workerAccount } from './Sidebar';
import { Feed } from './Feed';
import { SessionHeader } from './SessionHeader';
import { Phone } from '../views/phone/Phone';
import { Agents, AgentsRows, accountChoices, errText, modeChoices, PARENT, profileLabel } from '../views/settings/Agents';
import { visibleSections } from '../lib/liveUi';
import { ClientError } from '../lib/client';

const txt = (html: string): string => html.replace(/<!-- -->/g, '');
const mem = new Map<string, string>();
const P = '11111111-1111-4111-8111-111111111111';
const W = 'a1b2c3d4-1111-4222-8333-444455556666';
let search = `?view=session&id=${P}`;
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, body: {}, fonts: { ready: Promise.resolve() } });
  vi.stubGlobal('location', { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', protocol: 'http:', pathname: '/', get search() { return search; } });
});

const parent = (extra: Partial<SessionSummaryV2> = {}): SessionSummaryV2 => ({ id: P, name: 'Разбор ленты', state: 'working', needs: null, profile: 'yan', projectId: 'p1', ...extra } as SessionSummaryV2);
const worker = (extra: Partial<SessionSummaryV2> = {}): SessionSummaryV2 => ({ id: W, name: 'ремонт', state: 'working', needs: null, profile: 'zai', projectId: 'p1', parentSessionId: P, agentOf: 'delegate_to_agent', ...extra } as SessionSummaryV2);
const item = (kind: string, id: string, seq: number, data: Record<string, unknown>, v = 2): HubItem => ({ id, v, seq, ts: seq * 1000, kind, data } as unknown as HubItem);
const launched = `Воркер «ремонт» запущен на аккаунте z.ai · GLM — zai — вне git: только чтение, команды с спроса — сессия ${W}. Не жди его в этом ходе.`;
/** Лента родителя: реплика, вызов делегирования (вернулся «запущен»), Bash; withResult — итог воркера внутренней репликой. */
const ITEMS = (withResult = true): HubItem[] => [
  item('user', 'b1', 1, { text: 'делегируй обзор', truncated: false, status: 'sent' }),
  item('tool', 'b3', 3, { callId: 'c1', tool: 'mcp__perimeter__delegate_to_agent', status: 'done', durationMs: 300, input: { name: 'ремонт', account: 'zai', prompt: 'сделай обзор кода\nи расскажи о рисках' }, result: { content: [{ type: 'text', text: launched }] } }),
  item('tool', 'b4', 4, { callId: 'c2', tool: 'Bash', status: 'done', durationMs: 10, input: { command: 'ls' }, result: { stdout: 'a', stderr: '' } }),
  ...(withResult ? [item('user', 'b6', 6, { text: `[воркер «ремонт» · z.ai · GLM — zai · 42 с · ходов 3 · сессия ${W}]\nОбзор готов: три файла, два замечания.\nПравки воркера: 2 файла (3 insertions(+)) в ветке perimeter/w-a1b2c3d4 — забрать в проект: git merge perimeter/w-a1b2c3d4`, truncated: false, status: 'sent', internal: true })] : []),
];

/** Хаб с родителем, воркером и проектом; права — как у устройства (по ключу) или все (локально). */
async function hub(o: { sessions?: SessionSummaryV2[]; rights?: string[]; features?: string[]; keyed?: boolean; workerState?: string; withResult?: boolean } = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const sessions = o.sessions ?? [parent(), worker(o.workerState !== undefined ? { state: o.workerState as SessionSummaryV2['state'] } : {})];
  const client = {
    cmd: async (f: Record<string, unknown>) => {
      sent.push(f);
      if (f['type'] === 'cmd:session.list') return { ok: true, data: { sessions } };
      if (f['type'] === 'cmd:project.list') return { ok: true, data: { projects: [{ id: 'p1', name: 'perimeter', path: '/srv/perimeter' }] } };
      if (f['type'] === 'cmd:snapshot.get') return { ok: true, data: { items: ITEMS(o.withResult ?? true), next: null } };
      if (f['type'] === 'cmd:delegate.settings' || f['type'] === 'cmd:delegate.settings.set') return { ok: true, data: { account: 'zai', mode: 'auto' } };
      if (f['type'] === 'cmd:profile.list') return { ok: true, data: { profiles: [{ name: 'yan' }, { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3' }, { name: 'kodex', delegate: false }] } };
      return { ok: true, data: {} };
    },
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    features: o.features ?? ['subscribe', 'delegate'],
    profiles: [{ name: 'yan' }, { name: 'zai', displayName: 'z.ai · GLM', models: [] }],
    ...(o.keyed ? { state: { ready: true, generation: 1, blocked: null }, rights: new Set(o.rights ?? ['read', 'write', 'perm', 'admin']) } : {}),
  };
  const source = new LiveSource(client as never, { keyed: o.keyed === true });
  await source.start();
  return { source, sent };
}
const render = (source: LiveSource, ui: React.ReactNode): string => renderToString(<ConsoleProvider live={source}>{ui}</ConsoleProvider>);

describe('сайдбар и шапка: воркер под родителем', () => {
  it('воркер — вложенной строкой под родителем (data-live="worker"), с бейджем аккаунта профиля; счётчик группы — без воркера; шапка воркера — «субагент родителя <имя>»', async () => {
    const { source } = await hub();
    const html = render(source, <Sidebar onHide={() => undefined} />);
    expect(html).toMatch(/perimeter<span class="n">1<\/span>/); // счётчик группы — только родитель
    expect(html).toContain('data-live="worker"');
    expect(html).toContain(`data-worker-of="${P}"`);
    expect(html).toContain('class="srow sub"');
    expect(html).toContain('data-live="worker-account"');
    expect(txt(html)).toContain('z.ai · GLM'); // бейдж — displayName профиля
    const rowAt = html.indexOf('class="srow sub"');
    const parentAt = html.indexOf('Разбор ленты');
    expect(rowAt).toBeGreaterThan(parentAt);
    expect(html).toContain('ремонт');
    expect(workerAccount({ profileId: 'zai' }, [{ name: 'zai', displayName: 'z.ai · GLM' }])).toBe('z.ai · GLM');
    expect(workerAccount({ profileId: 'kodex' }, [])).toBe('kodex');
    expect(workerAccount({}, [{ name: 'zai' }])).toBeNull();
    // шапка воркера
    search = `?view=session&id=${W}`;
    const head = render(source, <SessionHeader />);
    expect(head).toContain('data-live="worker-of"');
    expect(txt(head)).toContain('субагент родителя Разбор ленты');
    search = `?view=session&id=${P}`;
    expect(render(source, <SessionHeader />)).not.toContain('data-live="worker-of"');
  });

  it('ждущий воркер — в «Ждут тебя» с пометкой «субагент · родитель», не под родителем; родителя нет в списке — «родитель скрыт»', async () => {
    const { source } = await hub({ workerState: 'waiting_permission' });
    const html = render(source, <Sidebar onHide={() => undefined} />);
    expect(html).toContain('class="srow need worker"');
    expect(html).toContain('data-live="worker-of"');
    expect(txt(html)).toContain('субагент · z.ai · GLM · Разбор ленты'); // 24.12: маркер — с аккаунтом («субагент · <аккаунт> · родитель»)
    expect(html).not.toContain('class="srow sub"'); // ждущий — не под родителем
    expect(html).toMatch(/ремонт<\/span><span class="st w"><i class="dot"><\/i>ждёт/); // как всякая ждущая — «ждёт», пометка следом
    const orphan = await hub({ sessions: [worker({ state: 'waiting_permission' })] });
    const html2 = render(orphan.source, <Sidebar onHide={() => undefined} />);
    expect(txt(html2)).toContain('субагент · z.ai · GLM · родитель скрыт');
  });

  it('раздел «Субагенты» в сайдбаре (в настройках) — только когда хост объявил делегирование; в подставном режиме его нет', async () => {
    search = '?view=settings&section=general';
    const on = await hub();
    const html = render(on.source, <Sidebar onHide={() => undefined} />);
    expect(on.source.canDelegate).toBe(true);
    expect(html).toContain('Субагенты');
    const off = await hub({ features: ['subscribe'] });
    expect(off.source.canDelegate).toBe(false);
    expect(render(off.source, <Sidebar onHide={() => undefined} />)).not.toContain('Субагенты');
    expect(visibleSections(true, { delegate: true }).map((s) => s.id)).toEqual(['general', 'appearance', 'access', 'projects', 'agents']);
    expect(visibleSections(true).map((s) => s.id)).toEqual(['general', 'appearance', 'access', 'projects']);
    expect(visibleSections(false).map((s) => s.id)).not.toContain('agents');
    expect(html).toContain('aria-current="page"'); // открытый раздел подсвечен
    search = `?view=session&id=${P}`;
  });
});

describe('лента родителя: карточка вызова и итог воркера', () => {
  const feed = async (level: FeedLevel, o: Parameters<typeof hub>[0] = {}) => {
    mem.set('perimeter:prefs', JSON.stringify({ feedLevel: level }));
    const h = await hub(o);
    await h.source.open(P);
    for (const it of ITEMS(o.withResult ?? true)) h.source.ingest({ type: 'event:feed.item', sessionId: P, item: it });
    return { html: render(h.source, <Feed />), ...h };
  };

  it('Normal: карточка «Воркер «ремонт» · z.ai · GLM · задача · идёт» свёрнута, «Открыть ленту» и «Стоп» (воркер работает); карточка — не шаг группы; итог воркера пришёл — «ответил», итог строкой свёрнут', async () => {
    const { html, source } = await feed('normal', { withResult: false });
    expect(html).toContain('data-live="delegate"');
    expect(html).toContain('data-phase="running"');
    expect(html).toContain(`data-worker="${W}"`);
    expect(txt(html)).toContain('Воркер «ремонт»');
    expect(html).toContain('data-live="delegate-account"');
    expect(txt(html)).toMatch(/z\.ai · GLM/);
    expect(html).toMatch(/class="task">сделай обзор кода<\/span>/); // промпт свёрнут — только первая строка (полный текст — в подсказке строки)
    expect(html).not.toContain('data-live="delegate-body"');
    expect(txt(html)).toContain('идёт');
    expect(html).toContain('data-live="delegate-open"');
    expect(html).toContain('data-live="delegate-stop"');
    expect(txt(html)).not.toContain('Не жди его в этом ходе'); // результат свёрнут
    // карточка — вне группы шагов: группа «1 шаг» (Bash), а delegate — отдельный блок
    expect(txt(html)).toMatch(/1 шаг/);
    expect(html).not.toContain('perimeter · delegate');
    // итог воркера пришёл (internal-реплика): карточка — «ответил», без «Стоп»; итог — отдельным элементом, свёрнут:
    // шапка с аккаунтом, временем и ходами; текста и правок не видно; внутренняя реплика — не реплика человека
    source.ingest({ type: 'event:feed.item', sessionId: P, item: ITEMS()[3]! });
    const after = render(source, <Feed />);
    expect(after).toContain('data-phase="answered"');
    expect(txt(after)).toContain('ответил');
    expect(after).not.toContain('data-live="delegate-stop"');
    expect(after).toContain('data-live="delegate-open"');
    expect(after).toContain('data-live="worker-result"');
    expect(txt(after)).toContain('Итог воркера «ремонт» · z.ai · GLM — zai · 42 с · ходов 3');
    expect(txt(after)).not.toContain('Обзор готов');
    expect(txt(after)).not.toContain('perimeter/w-a1b2c3d4');
    expect(after).toContain('data-live="worker-result-open"');
    expect(after.match(/class="you"/g)).toHaveLength(1); // внутренняя реплика — не реплика человека (единиственная «you» — реплика b1)
  });

  it('Verbose: задача и результат текстом, итог воркера развёрнут (текст, сводка правок с веткой кодом)', async () => {
    const { html } = await feed('verbose');
    expect(html).toContain('data-live="delegate-body"');
    expect(txt(html)).toContain('и расскажи о рисках');
    expect(txt(html)).toContain('Не жди его в этом ходе');
    expect(html).toContain('data-live="worker-result-body"');
    expect(txt(html)).toContain('Обзор готов: три файла, два замечания.');
    expect(html).toMatch(/<code class="inl">perimeter\/w-a1b2c3d4<\/code>/);
    expect(txt(html)).toContain('забрать в проект: git merge perimeter/w-a1b2c3d4');
  });

  it('статус живой: воркер ждёт разрешения — «ждёт разрешения»; «Стоп» без права записи — с подсказкой; ответил — без «Стоп»; удалён — без кнопок; отказ — «не запущен» и причина', async () => {
    const waiting = await feed('normal', { workerState: 'waiting_permission', withResult: false });
    expect(waiting.html).toContain('data-phase="waiting"');
    expect(txt(waiting.html)).toContain('ждёт разрешения');
    expect(waiting.html).toContain('data-live="delegate-stop"');
    const phone = await feed('normal', { keyed: true, rights: ['read', 'perm'], withResult: false });
    expect(phone.html).toContain('data-live="delegate-stop"');
    expect(phone.html).toMatch(/<button[^>]*data-live="delegate-stop"[^>]*disabled=""[^>]*title="Остановить воркера нельзя: у этого устройства нет права записи"/);
    // воркер спокоен после итога — «ответил», «Стоп» нет, «Открыть ленту» есть; спокоен без итога — «спокоен»
    const done = await feed('normal', { workerState: 'idle' });
    expect(done.html).toContain('data-phase="answered"');
    expect(txt(done.html)).toContain('ответил');
    expect(done.html).not.toContain('data-live="delegate-stop"');
    expect(done.html).toContain('data-live="delegate-open"');
    const idle = await feed('normal', { workerState: 'idle', withResult: false });
    expect(idle.html).toContain('data-phase="idle"');
    expect(txt(idle.html)).toContain('спокоен');
    // удалён — «удалён» (итога нет), кнопок нет
    const gone = await feed('normal', { sessions: [parent()], withResult: false });
    expect(gone.html).toContain('data-phase="idle"');
    expect(txt(gone.html)).toContain('удалён');
    expect(gone.html).not.toContain('data-live="delegate-open"');
    // упал; остановлен
    const down = await feed('normal', { workerState: 'error', withResult: false });
    expect(down.html).toContain('data-phase="down"');
    expect(txt(down.html)).toContain('упал');
    const stopped = await feed('normal', { workerState: 'interrupted', withResult: false });
    expect(stopped.html).toContain('data-phase="stopped"');
    expect(txt(stopped.html)).toContain('остановлен');
    expect(stopped.html).not.toContain('data-live="delegate-stop"');
    // отказ хоста — не запущен, причина текстом, без воркера
    mem.set('perimeter:prefs', JSON.stringify({ feedLevel: 'normal' }));
    const h = await hub();
    await h.source.open(P);
    // тот же вызов новой версией — отказ хоста (isError)
    h.source.ingest({ type: 'event:feed.item', sessionId: P, item: item('tool', 'b3', 5, { callId: 'c1', tool: 'mcp__perimeter__delegate_to_agent', status: 'error', durationMs: 5, input: { prompt: 'обзор', account: 'kodex' }, result: { content: [{ type: 'text', text: 'DELEGATE_DISABLED: у аккаунта «kodex» делегирование выключено (запись delegate: false в data/profiles.json)' }] } }, 3) });
    const refused = render(h.source, <Feed />);
    expect(refused).toContain('data-phase="refused"');
    expect(txt(refused)).toContain('не запущен');
    expect(txt(refused)).toContain('DELEGATE_DISABLED'); // причина отказа раскрыта сразу
    expect(refused).toContain('data-live="delegate-body"');
    expect(refused).not.toContain('data-live="delegate-open"');
    expect(refused).not.toContain('data-live="delegate-stop"');
  });

  it('телефон: на вкладке «Сессии» воркер вложенной строкой с бейджем, ждущий — «субагент · родитель»; на вкладке «Лента» — карточка (кнопки) и итог текстом', async () => {
    const { source } = await hub();
    await source.open(P);
    for (const it of ITEMS()) source.ingest({ type: 'event:feed.item', sessionId: P, item: it });
    const list = render(source, <Phone chrome={false} />);
    expect(list).toContain('data-live="worker"');
    expect(list).toContain('data-live="worker-account"');
    expect(txt(list)).toContain('z.ai · GLM');
    search = `?view=session&id=${P}&ptab=f`;
    const html = render(source, <Phone chrome={false} />);
    expect(html).toContain('data-live="delegate"');
    expect(txt(html)).toContain('Воркер «ремонт»');
    expect(txt(html)).toContain('Открыть ленту');
    expect(html).not.toContain('data-live="delegate-stop"'); // ответил
    expect(html).toContain('data-live="worker-result"');
    expect(txt(html)).toContain('Обзор готов: три файла');
    search = `?view=session&id=${P}`;
    const { source: waiting } = await hub({ workerState: 'waiting_permission', withResult: false });
    const w = render(waiting, <Phone chrome={false} />);
    expect(w).toContain('data-live="worker-of"');
    expect(txt(w)).toContain('субагент · Разбор ленты');
    await waiting.open(P);
    search = `?view=session&id=${P}&ptab=f`;
    const wf = render(waiting, <Phone chrome={false} />);
    expect(wf).toContain('data-phase="waiting"');
    expect(wf).toContain('data-live="delegate-stop"');
    // шапка воркера на телефоне — «воркер · родитель <имя>» перед моделью
    search = `?view=session&id=${W}&ptab=f`;
    const wh = render(source, <Phone chrome={false} />);
    expect(txt(wh)).toMatch(/субагент родителя Разбор ленты · zai/);
    search = `?view=session&id=${P}`;
  });
});

describe('настройки → «Субагенты»', () => {
  const profiles = [{ name: 'yan' }, { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3' }, { name: 'kodex', delegate: false }];

  it('с готовыми данными: селекты аккаунта и режима («как у родителя» / профили / режимы беты), чекбокс «делегирование» у профилей только чтением с подсказкой, без права — «только чтение»', () => {
    const html = renderToString(<ConsoleProvider><AgentsRows s={{ account: 'zai', mode: 'auto' }} profiles={profiles} admin onChange={() => undefined} /></ConsoleProvider>);
    // селекты закрыты — видна выбранная подпись: профиль и режим беты; «как у родителя» — когда null
    expect(txt(html)).toContain('z.ai · GLM — zai');
    expect(txt(html)).toMatch(/>Авто</);
    expect(txt(html)).not.toContain('Как у родителя');
    expect(txt(html)).toContain('воркеры без явного указания идут под «z.ai · GLM — zai»');
    expect(txt(html)).toContain('Авто — классификатор решает сам');
    expect(txt(renderToString(<ConsoleProvider><AgentsRows s={{ account: null, mode: null }} profiles={profiles} admin /></ConsoleProvider>))).toMatch(/Как у родителя/);
    expect(html).toContain('data-live="profile-delegate"');
    expect(html).toMatch(/data-live="profile-delegate" data-on="true"/);
    expect(html).toMatch(/data-live="profile-delegate" data-on="false"/);
    expect(html).not.toContain('role="switch" aria-checked="false" aria-disabled="true" aria-label="Делегирование: yan"');
    expect(html).toContain('aria-label="Делегирование: kodex"');
    expect(txt(html)).toContain('правится `perimeter-v2 account`');
    expect(txt(html)).toContain('делегирование выключено записью delegate: false');
    expect(html).not.toContain('Только чтение: у этого устройства');
    const ro = renderToString(<ConsoleProvider><AgentsRows s={null} profiles={[]} admin={false} err="сервер не ответил" /></ConsoleProvider>);
    expect(txt(ro)).toContain('читаю настройки…');
    expect(txt(ro)).toContain('Профилей нет');
    expect(txt(ro)).toContain('Только чтение: у этого устройства нет права администратора');
    expect(ro).toContain('role="alert"');
    expect(txt(ro)).toContain('сервер не ответил');
    // варианты: выбранный аккаунт, которого больше нет, — с пометкой; режимы — список хоста с подписями беты
    expect(accountChoices({ account: 'gone', mode: null }, profiles)).toEqual([[PARENT, 'Как у родителя'], ['yan', 'yan'], ['zai', 'z.ai · GLM — zai'], ['kodex', 'kodex'], ['gone', 'gone (аккаунта нет)']]);
    expect(accountChoices(null, [])).toEqual([[PARENT, 'Как у родителя']]);
    expect(modeChoices()).toEqual([[PARENT, 'Как у родителя'], ['default', 'Спрашивать'], ['acceptEdits', 'Правки без спроса'], ['plan', 'План'], ['auto', 'Авто'], ['dontAsk', 'Не спрашивать'], ['bypassPermissions', 'Без ограничений']]);
    expect(profileLabel(profiles[1]!)).toBe('z.ai · GLM — zai');
    expect(profileLabel({ name: 'yan' })).toBe('yan');
    expect(errText(new ClientError('UNAUTHORIZED', 'UNAUTHORIZED: нет права', { right: 'admin' }))).toContain('нет права администратора');
    expect(errText(new ClientError('TIMEOUT', 'сервер не ответил'))).toContain('связь медленная');
    expect(errText(new Error('BAD_MODE: режим неизвестен'))).toBe('режим неизвестен');
    expect(errText('x')).toBe('x');
  });

  it('страница: шапка и команды — эффектом (в строку их нет); в подставном режиме — без хаба, пусто и без ошибок', async () => {
    const { source, sent } = await hub();
    const html = render(source, <Agents />);
    expect(html).toContain('data-live="agents"');
    expect(txt(html)).toContain('Субагенты');
    expect(txt(html)).toContain('читаю настройки…');
    expect(sent.filter((f) => f['type'] === 'cmd:delegate.settings' || f['type'] === 'cmd:profile.list')).toEqual([]);
    const mock = renderToString(<ConsoleProvider><Agents /></ConsoleProvider>);
    expect(txt(mock)).toContain('читаю настройки…');
    expect(txt(mock)).toContain('Профилей нет');
  });
});

describe('сайдбар: свёртка воркеров под родителем (24.12)', () => {
  const W1 = 'a1b2c3d4-1111-4222-8333-444455556667';
  const W2 = 'a1b2c3d4-1111-4222-8333-444455556668';
  const W3 = 'a1b2c3d4-1111-4222-8333-444455556669';
  const OTHER = 'a1b2c3d4-1111-4222-8333-444455557777';
  /** Родитель и три воркера (первый работает, если working): zai, zai, без аккаунта; OTHER — посторонняя сессия для вида «ничего из гнезда не открыто». */
  const three = (working = true): SessionSummaryV2[] => [
    parent({ state: 'idle' }),
    worker({ id: W1, name: 'один', state: working ? 'working' : 'idle' }),
    worker({ id: W2, name: 'два', state: 'idle' }),
    worker({ id: W3, name: 'три', state: 'idle', profile: undefined }),
    { ...parent({ id: OTHER, name: 'другая' }), parentSessionId: undefined } as SessionSummaryV2,
  ];
  const many = (): SessionSummaryV2[] => [parent({ state: 'idle' }), ...Array.from({ length: 12 }, (_, i) => worker({ id: `w-${i}`, name: `воркер ${i + 1}`, state: 'idle', profile: i % 2 ? 'zai' : 'yan' })), { ...parent({ id: OTHER, name: 'другая' }), parentSessionId: undefined } as SessionSummaryV2];
  const side = async (sessions: SessionSummaryV2[]): Promise<string> => render((await hub({ sessions })).source, <Sidebar onHide={() => undefined} />);
  const workerRows = (html: string): number => (html.match(/data-live="worker"/g) ?? []).length;

  it('ничего из гнезда не открыто — свёрнуто: строка родителя со счётчиком «+3» и «⟳ 1» (один в ходу), шеврон — role=button; строк воркеров нет', async () => {
    mem.delete('perimeter:parents-open');
    search = `?view=session&id=${OTHER}`;
    const html = await side(three());
    expect(html).toMatch(/class="srow parent"[^>]*aria-expanded="false"[^>]*data-kids="3" data-kids-open="false"/);
    expect(html).toContain('aria-label="Развернуть воркеров (3)"');
    expect(html).toMatch(/<span class="badge kids" data-live="kids" data-count="3" title="Воркеров: 3">\+<!-- -->3<\/span>/);
    expect(html).toMatch(/⟳ <!-- -->1<\/span>/); // «⟳ 1» — один работающий
    expect(workerRows(html)).toBe(0);
    // счётчик группы — только родитель и посторонняя (воркеры не считаются)
    expect(html).toMatch(/perimeter<span class="n">2<\/span>/);
  });

  it('нет работающих детей — пометки нет; активный родитель с ≤ 3 детьми — развёрнуто: три строки воркеров с бейджем «◆ аккаунт» («◆ субагент» без аккаунта); 12 — свёрнуто и у активного', async () => {
    mem.delete('perimeter:parents-open');
    search = `?view=session&id=${OTHER}`;
    const calm = await side(three(false));
    expect(txt(calm)).toContain('+3');
    expect(calm).not.toContain('kids-working');
    search = `?view=session&id=${P}`;
    const open = await side(three(false));
    expect(open).toMatch(/class="srow on parent"[^>]*aria-expanded="true"[^>]*data-kids="3" data-kids-open="true"/);
    expect(workerRows(open)).toBe(3);
    expect(open).not.toContain('class="badge kids"'); // развёрнуто — счётчика нет
    expect(txt(open)).toContain('◆ z.ai · GLM'); // компактный бейдж воркера — аккаунт (displayName профиля)
    expect(open).toContain('class="badge subagent" data-live="worker-account"');
    expect(open).toContain('title="субагент · z.ai · GLM — воркер родителя «Разбор ленты»"'); // полная формулировка — в подсказке
    expect(open).toMatch(/>◆ субагент<\/span>/); // воркер без своего аккаунта
    expect(open).toMatch(/title="[^"]*субагент родителя Разбор ленты/);
    search = `?view=session&id=${P}`;
    const twelve = await side(many());
    expect(twelve).toContain('data-kids="12" data-kids-open="false"');
    expect(txt(twelve)).toContain('+12');
    expect(workerRows(twelve)).toBe(0);
  });

  it('активная дочь разворачивает свёрнутое; выбор человека (localStorage по id родителя) важнее активности дочери и родителя', async () => {
    mem.delete('perimeter:parents-open');
    search = `?view=session&id=${W2}`;
    expect(workerRows(await side(three()))).toBe(3);
    mem.set('perimeter:parents-open', JSON.stringify({ [P]: false }));
    expect(workerRows(await side(three()))).toBe(0); // свернул сам — свёрнуто и у активной дочери
    search = `?view=session&id=${P}`;
    expect(workerRows(await side(three()))).toBe(0); // и у активного родителя
    mem.set('perimeter:parents-open', JSON.stringify({ [P]: true }));
    search = `?view=session&id=${OTHER}`;
    expect(workerRows(await side(many()))).toBe(12); // развернул сам — развёрнуто и с 12, и без активных
    mem.delete('perimeter:parents-open');
    search = `?view=session&id=${P}`;
  });
});
