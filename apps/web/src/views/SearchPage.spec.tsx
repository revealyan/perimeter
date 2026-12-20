// Экран «Поиск» (рендер в строку — без браузера): в живом режиме (Э3-7a) — cmd:search.query хаба с честными
// состояниями (сервер без возможности, нет связи, пустой ввод), строка находки с подсветкой сервера и подписью; на
// телефоне — тот же поиск по адресу ?pscreen=search; в подставном режиме — как раньше (поиск по моку). Клики,
// дебаунс, «ещё» и переход к элементу — на стенде search-shot.mts.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { SearchHit as HubHit } from '@perimeter/protocol';
import { ConsoleProvider } from '../app/Console';
import { LiveSource } from '../data/live';
import { LIVE_EMPTY } from '../lib/liveUi';
import { LiveHitRow, SearchPage, Snippet } from './SearchPage';
import { Phone } from './phone/Phone';

const loc = { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', pathname: '/', search: '' };
beforeAll(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
  vi.stubGlobal('location', loc);
});

const sid = '11111111-1111-4111-8111-111111111111';
const hit = (kind: HubHit['kind'], extra: Partial<HubHit> = {}): HubHit => ({ sessionId: sid, name: 'Редизайн клиента', projectId: 'p1', kind, snippet: [{ text: '… контекст ', hit: false }, { text: 'берётся', hit: true }, { text: ' из usage', hit: false }], matches: 1, updatedAt: Date.now() - 5 * 60_000, seq: 41, itemId: 'b41', ...extra });

/** Хаб с возможностью поиска (или без) и связью (или без). */
const hub = (o: { search?: boolean; ready?: boolean } = {}): LiveSource => new LiveSource({
  cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
  state: { ready: o.ready ?? true, generation: 1, blocked: null },
  features: o.search === false ? ['subscribe'] : ['subscribe', 'search'],
} as never, { env: 'vps' });
const render = (source: LiveSource, ui: React.ReactNode): string => renderToString(<ConsoleProvider live={source}>{ui}</ConsoleProvider>);

describe('поиск в живом режиме', () => {
  it('сервер умеет поиск: поле с подсказкой про свои сессии, фильтр «Где искать» из четырёх видов, состояние idle — без подставных документов', () => {
    const html = render(hub(), <SearchPage />);
    expect(html).toContain('data-live="search"');
    expect(html).toContain('data-live="live-search" data-access="local" data-state="idle"');
    expect(html).toContain('placeholder="Поиск по сессиям: имена, реплики, ответы, шаги"');
    expect(html).toContain('Напиши запрос — ищем по своим сессиям сервера');
    for (const k of ['name', 'user', 'text', 'step']) expect(html).toContain(`aria-pressed="true" data-kind="${k}"`);
    for (const label of ['Сессии', 'Реплики', 'Ответы', 'Шаги']) expect(html).toContain(label);
    expect(html).toContain('Секреты в сниппетах замаскированы');
    for (const fake of ['SEARCH', 'Задачи', 'База знаний', 'Период', 'Везде']) expect(html, fake).not.toContain(fake);
  });
  it('сервер без возможности search — честно (заглушка живого режима); нет связи — «Нет связи с сервером»', () => {
    const old = render(hub({ search: false }), <SearchPage />);
    expect(old).toContain('data-state="unsupported"');
    expect(old).toContain(LIVE_EMPTY.search);
    expect(old).not.toContain('Напиши запрос');
    const off = render(hub({ ready: false }), <SearchPage />);
    expect(off).toContain('data-access="offline" data-state="offline"');
    expect(off).toContain('Нет связи с сервером');
    expect(off).not.toContain('Напиши запрос');
  });
  it('строка находки: имя сессии, сниппет с mark на совпадении, подпись «имя · проект · время»; по имени сессии — само имя с подсветкой', () => {
    const row = render(hub(), <LiveHitRow hit={hit('text')} projectName={() => 'demo'} onOpen={() => undefined} />);
    expect(row).toContain('data-live="hit" data-kind="text"');
    expect(row).toContain(`<div class="t">Редизайн клиента</div>`);
    expect(row).toContain(`<div class="sn"><span>… контекст </span><mark>берётся</mark><span> из usage</span></div>`);
    expect(row).toContain('<div class="meta">Редизайн клиента · demo · 5 мин</div>');
    expect(row).toContain('title="… контекст берётся из usage"');
    const byName = render(hub(), <LiveHitRow hit={hit('name', { itemId: undefined, seq: undefined, snippet: [{ text: 'Редизайн ', hit: false }, { text: 'клиента', hit: true }] })} projectName={() => undefined} onOpen={() => undefined} />);
    expect(byName).toContain(`<div class="t"><span>Редизайн </span><mark>клиента</mark></div>`);
    expect(byName).toContain('<div class="meta">Редизайн клиента</div>');
    expect(byName).not.toContain('class="sn"');
    expect(renderToString(<Snippet parts={[{ text: 'a', hit: false }, { text: 'b', hit: true }]} />)).toBe('<span>a</span><mark>b</mark>');
  });
  it('телефон: «Ещё → Поиск» по адресу ?pscreen=search — поле, виды чипами, состояние; без адреса — список «Ещё»', () => {
    loc.search = '?ptab=m&pscreen=search';
    try {
      const html = render(hub(), <Phone chrome={false} />);
      expect(html).toContain('data-live="live-search" data-state="idle"');
      expect(html).toContain('placeholder="Сессии: имена, реплики, ответы, шаги"');
      expect(html).toContain('aria-pressed="true"');
      for (const label of ['Сессии', 'Реплики', 'Ответы', 'Шаги']) expect(html).toContain(`>${label}</button>`);
      expect(html).not.toContain('Задачи3');
    } finally { loc.search = ''; }
    loc.search = '?ptab=m';
    try {
      const list = render(hub(), <Phone chrome={false} />);
      expect(list).not.toContain('data-live="live-search"');
      expect(list).toContain('Поиск');
    } finally { loc.search = ''; }
  });
});

describe('поиск в подставном режиме — как раньше', () => {
  it('по моку: группы сессий/задачи/база знаний, фильтры среды и периода, подсказка без запроса', () => {
    const html = renderToString(<ConsoleProvider live={undefined}><SearchPage /></ConsoleProvider>);
    expect(html).not.toContain('data-live="search"');
    expect(html).toContain('value="контекст в статусе"');
    expect(html).toContain('placeholder="Поиск по сессиям, задачам и базе знаний"');
    for (const label of ['Сессии', 'Задачи', 'База знаний', 'Везде', 'Период', 'За неделю']) expect(html).toContain(label);
    expect(html).toContain('<mark>');
    loc.search = '?ptab=m&pscreen=search';
    try {
      const phone = renderToString(<ConsoleProvider live={undefined}><Phone chrome={false} /></ConsoleProvider>);
      expect(phone).toContain('placeholder="Сессии, задачи, база знаний"');
    } finally { loc.search = ''; }
  });
});
