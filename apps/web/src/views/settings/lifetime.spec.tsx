// «Настройки → Общие → Сколько живут сессии» (22.12) — рендер в строку (без браузера): четыре строки словами (простой,
// N, порог, МБ, M), значения и подписи («никогда», своё значение — своей строкой), только чтение (телефон, устройство без
// admin), ошибка словами, блок — только когда хост объявил возможность server.settings; хост старый — блока нет.
// Клики по селектам и правки — на стенде scripts/lifetime-shot.mts (эффекты в строке не выполняются).
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider } from '../../app/Console';
import { LiveSource } from '../../data/live';
import { ClientError } from '../../lib/client';
import { General } from './General';
import { LifetimeRows, WARM_CHOICES, idleChoices, idleMsOf, lifetimeError, mbOf, NEVER, warmChoices } from './Lifetime';
import { SettingsPage } from '../SettingsPage';

const txt = (html: string): string => html.replace(/<!-- -->/g, '');
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, body: {}, fonts: { ready: Promise.resolve() } });
  vi.stubGlobal('location', { host: 'perimeter.example', origin: 'https://perimeter.example', href: 'https://perimeter.example/', protocol: 'https:', pathname: '/', search: '' });
});

const full = { idleTimeoutMs: 15 * 60_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 };

describe('сколько живут сессии: варианты и подписи', () => {
  it('простой: 5 мин … 4 ч, никогда последней; своё (20 мин) — своей строкой; N: сразу, 1 мин … 2 ч; своё — строкой', () => {
    expect(idleChoices(full).map(([, l]) => l)).toEqual(['5 мин', '15 мин', '30 мин', '1 ч', '2 ч', '4 ч', 'никогда']);
    expect(idleChoices({ ...full, idleTimeoutMs: 20 * 60_000 }).map(([, l]) => l)).toEqual(['5 мин', '15 мин', '30 мин', '1 ч', '2 ч', '4 ч', '20 мин (своё)', 'никогда']);
    expect(idleChoices({ ...full, idleTimeoutMs: 0 }).some(([, l]) => l.includes('своё'))).toBe(false);
    expect(idleChoices(null).map(([v]) => v)).toEqual([...[5, 15, 30, 60, 120, 240].map((m) => String(m * 60_000)), NEVER]);
    expect(idleMsOf(NEVER)).toBe(0);
    expect(idleMsOf('900000')).toBe(900_000);
    expect(WARM_CHOICES.map(([ms]) => ms)[0]).toBe(0);
    expect(warmChoices(full).map(([, l]) => l)).toEqual(['сразу', '1 мин', '5 мин', '10 мин', '30 мин', '1 ч', '2 ч']);
    expect(warmChoices({ ...full, warmIdleMs: 3 * 60_000 }).map(([, l]) => l)).toContain('3 мин (своё)');
    expect(mbOf('300')).toBe(300);
    expect(mbOf(' 512 ')).toBe(512);
    expect(mbOf('')).toBe(0);
    expect(mbOf('много')).toBe(0);
    expect(mbOf('-5')).toBe(0);
  });

  it('отказ словами: TIMEOUT — связь, UNAUTHORIZED — нет права, SCHEMA — диапазон, прочее — как есть', () => {
    expect(lifetimeError(new ClientError('TIMEOUT', 'x'))).toContain('не ответил вовремя');
    expect(lifetimeError(new ClientError('UNAUTHORIZED', 'устройству не положено право «admin»'))).toContain('нет права администратора');
    expect(lifetimeError(new ClientError('SCHEMA', 'Number must be…'))).toContain('вне диапазона');
    expect(lifetimeError(new Error('INTERNAL: упало'))).toBe('упало');
    expect(lifetimeError('строка')).toBe('строка');
  });
});

describe('сколько живут сессии: строки', () => {
  it('значения хоста: заголовок с подсказкой принципа 6, четыре строки, подпись «через 15 мин …», data-атрибуты; поля и селекты — только чтение без onChange', () => {
    const html = txt(renderToString(<LifetimeRows s={full} readOnly={false} onChange={() => undefined} />));
    for (const row of ['Сколько живут сессии', 'занятые не гаснут никогда; погашенная разбудится сообщением', 'Останавливать после простоя', 'через 15 мин без сообщений процесс останавливается — история остаётся, сообщение разбудит', 'При нехватке памяти гасить спокойные после', 'простоявших не меньше 10 мин', 'Свободной памяти меньше, МБ', 'гасить спокойных, пока свободной памяти меньше этого порога', 'Не трогать тяжелее, МБ', '0 — смотреть всех']) expect(html).toContain(row);
    expect(html).toContain('data-live="lifetime"');
    expect(html).toContain('data-idle="900000"');
    expect(html).toContain('data-warm-idle="600000"');
    expect(html).toContain('data-min-free="300"');
    expect(html).toContain('data-heavy="0"');
    expect(html).not.toContain('aria-disabled="true"');
    expect(html).not.toContain('data-live="lifetime-ro"');
    expect(html).not.toContain('disabled=""');
    // «никогда» и «сразу» словами
    const never = txt(renderToString(<LifetimeRows s={{ ...full, idleTimeoutMs: 0, warmIdleMs: 0 }} readOnly={false} onChange={() => undefined} />));
    expect(never).toContain('никогда: процесс сессии живёт, пока сессию не остановят');
    expect(never).toContain('сразу любого спокойного');
    // числовые поля — значения хоста с первой отрисовки
    expect(html).toContain('data-live="lifetime-min-free" style="width:140px" value="300"');
    expect(html).toContain('data-live="lifetime-heavy" style="width:140px" value="0"');
    // пока не прочитано — селект простоя выключен, «читаю настройки…»; тепло по памяти — только когда настройки его несут
    const loading = txt(renderToString(<LifetimeRows s={null} readOnly={false} onChange={() => undefined} />));
    expect(loading).toContain('читаю настройки…');
    expect((loading.match(/aria-disabled="true"/g) ?? []).length).toBe(1);
    expect(loading).not.toContain('data-idle=');
  });

  it('только чтение (телефон, устройство без admin): селекты и поля выключены (aria-disabled — 2 селекта, disabled — всё), подсказка; ошибка — словами; хост без warm-полей — строк тепла нет', () => {
    const html = txt(renderToString(<LifetimeRows s={full} readOnly onChange={() => undefined} err="у этого устройства нет права администратора" />));
    expect(html).toContain('data-readonly="true"');
    expect(html).toContain('data-live="lifetime-ro"');
    expect(html).toContain('Только чтение: менять «сколько живут сессии» можно с компьютера — администратором.');
    expect(html).toContain('data-live="lifetime-err"');
    expect((html.match(/aria-disabled="true"/g) ?? []).length).toBe(2);
    expect((html.match(/ disabled=""/g) ?? []).length).toBe(4);
    // хост без warm-полей (бета за адаптером) — строк тепла нет вовсе (24.12: пустые поля беты сбивали)
    const noWarm = txt(renderToString(<LifetimeRows s={{ idleTimeoutMs: 0 }} readOnly={false} onChange={() => undefined} />));
    expect(noWarm).not.toContain('При нехватке памяти');
    expect(noWarm).not.toContain('Свободной памяти меньше');
    expect(noWarm).not.toContain('Не трогать тяжелее');
    expect(noWarm).toContain('data-idle="0"');
  });
});

/** Хаб, который никуда не ходит: возможности и настройки — как сказал хост. */
function hub(o: { features?: string[]; settings?: unknown; keyed?: boolean; rights?: string[] } = {}): LiveSource {
  const rights = o.rights ?? ['read', 'write', 'perm'];
  return new LiveSource({
    cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
    state: { ready: true, generation: 1, blocked: null },
    ...(o.keyed === false ? {} : { device: { id: 'a'.repeat(64), name: 'Телефон · PWA', rights } }),
    rights: new Set(rights),
    features: o.features ?? ['device.auth'],
    server: { version: '2.0.0-pre.7', uptimeMs: 3_600_000, at: Date.now() },
    ...(o.settings !== undefined ? { settings: o.settings } : {}),
  } as never, { keyed: o.keyed !== false });
}

describe('«Общие» в живом режиме: блок по возможности хоста', () => {
  it('хост объявил server.settings — блок «Сколько живут сессии» после строки пула; телефон (readOnly) — только чтение', async () => {
    const html = renderToString(<ConsoleProvider live={hub({ features: ['device.auth', 'server.settings'], settings: full })}><General /></ConsoleProvider>);
    expect(html).toContain('data-live="lifetime"');
    expect(html).toContain('Сколько живут сессии');
    expect(html.indexOf('data-live="lifetime"')).toBeGreaterThan(html.indexOf('Perimeter v2'));
    // устройство с read/write/perm (спаривание не выдаёт admin) — только чтение
    expect(html).toContain('data-readonly="true"');
    const phone = renderToString(<ConsoleProvider live={hub({ keyed: false, features: ['server.settings'], settings: full })}><SettingsPage section="general" readOnly /></ConsoleProvider>);
    expect(phone).toContain('data-readonly="true"');
    expect(phone).toContain('data-live="lifetime-ro"');
    const local = renderToString(<ConsoleProvider live={hub({ keyed: false, features: ['server.settings'], settings: full })}><SettingsPage section="general" /></ConsoleProvider>);
    expect(local).toContain('data-live="lifetime"');
    expect(local).not.toContain('data-readonly='); // локальное соединение — все права: правит
  });

  it('старый хост (возможности нет) — блока нет, остальная страница как раньше', async () => {
    const html = renderToString(<ConsoleProvider live={hub({ features: ['device.auth'] })}><General /></ConsoleProvider>);
    expect(html).toContain('data-live="general"');
    expect(html).not.toContain('Сколько живут сессии');
    expect(html).not.toContain('data-live="lifetime"');
  });

  it('источник: serverSettings — из ack hello; loadServerSettings / setServerSettings — cmd и разбор { settings }, отказ — словами', async () => {
    const calls: unknown[] = [];
    const src = new LiveSource({
      cmd: async (f: Record<string, unknown>) => { calls.push(f); return f['type'] === 'cmd:server.settings.set' ? { data: { settings: { ...full, idleTimeoutMs: 0 } } } : { data: { settings: full } }; },
      subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
      state: { ready: true, generation: 1, blocked: null },
      rights: new Set(['read', 'write', 'perm', 'admin']), features: ['server.settings'],
      server: { version: 'v', uptimeMs: 1, at: 1 }, settings: full,
    } as never, { keyed: false });
    expect(src.canServerSettings).toBe(true);
    expect(src.serverSettings).toEqual(full);
    expect(await src.loadServerSettings()).toEqual(full);
    expect(calls[0]).toEqual({ type: 'cmd:server.settings' });
    expect(await src.setServerSettings({ idleTimeoutMs: 0 })).toEqual({ ...full, idleTimeoutMs: 0 });
    expect(calls[1]).toEqual({ type: 'cmd:server.settings.set', idleTimeoutMs: 0 });
    expect(src.serverSettings).toEqual({ ...full, idleTimeoutMs: 0 });
    const bad = new LiveSource({ cmd: async () => ({ data: {} }), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1, state: { ready: true, generation: 1, blocked: null }, rights: new Set(['read']), features: [] } as never, { keyed: false });
    expect(bad.canServerSettings).toBe(false);
    await expect(bad.loadServerSettings()).rejects.toBeInstanceOf(ClientError);
  });
});
