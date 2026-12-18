// Живой режим без подставного (рендер в строку — без браузера): композер без пикеров модели, усилия, доступа,
// среды, вложений и кольца контекста; шапка сессии без режима доступа (колонка карточек в живом режиме открыта по
// умолчанию — Э3-1); «Новая сессия» без режима; на телефоне «Ещё» — права по-русски и «Уведомления» отдельным
// экраном. В подставном режиме всё на месте.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider } from '../app/Console';
import { LiveSource } from '../data/live';
import { Composer } from '../components/Composer';
import { SessionView } from './SessionView';
import { NewSession } from './NewSession';
import { Phone } from './phone/Phone';

const loc = { host: 'abc123.185.119.17.62.sslip.io', origin: 'https://abc123.185.119.17.62.sslip.io', href: 'https://abc123.185.119.17.62.sslip.io/', pathname: '/', search: '' };
beforeAll(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
  vi.stubGlobal('location', loc);
});

/** Хаб, который никуда не ходит: соединение «вошло по ключу», прав — чтение, запись, разрешение. */
const fakeHub = (): LiveSource => new LiveSource({
  cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
  state: { ready: true, generation: 1, blocked: null },
  device: { id: 'a'.repeat(64), name: 'Телефон · PWA', rights: ['read', 'write', 'perm'] },
  rights: new Set(['read', 'write', 'perm']), features: ['device.auth'],
  server: { version: '2.0.0-pre.7', uptimeMs: 3_600_000, at: Date.now() },
} as never, { keyed: true });

const render = (live: boolean, ui: React.ReactNode): string => renderToString(<ConsoleProvider live={live ? fakeHub() : undefined}>{ui}</ConsoleProvider>);

describe('композер в живом режиме', () => {
  it('только поле и отправка: пикеров, вложений, среды и кольца контекста нет', () => {
    for (const mode of ['draft', 'session'] as const) {
      const html = render(true, <Composer mode={mode} />);
      expect(html).toContain('data-live="composer"');
      expect(html).toContain('aria-label="Отправить"');
      for (const fake of ['data-pick="model"', 'data-pick="effort"', 'data-pick="access"', 'ringbtn', 'aria-label="Прикрепить"', 'Соннет']) expect(html).not.toContain(fake);
    }
  });
  it('модели аккаунта сервера есть — в «новой сессии» настоящий выбор модели (по умолчанию · подпись), без моделей — выбора нет', async () => {
    const { ConsoleProvider } = await import('../app/Console');
    const withModels = new LiveSource({
      cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
      state: { ready: true, generation: 1, blocked: null }, features: ['models'],
      models: [{ id: 'glm-5.4', label: 'GLM-5.4' }, { id: 'glm-4.6' }], defaultModel: 'glm-5.4',
    } as never, { keyed: false });
    const html = renderToString(<ConsoleProvider live={withModels}><Composer mode="draft" /></ConsoleProvider>);
    expect(html).toContain('data-pick="model"');
    // короткая подпись у закрытого пикера; какая модель по умолчанию — видно в списке
    expect(html).toContain('По умолчанию');
    expect(html).not.toContain('По умолчанию · GLM');
    // список открывается только по клику — подписи вариантов проверяет modelChoices ниже
    // в сессии — не выбор, а модель сессии; без моделей сервера — и в новой сессии выбора нет
    expect(renderToString(<ConsoleProvider live={withModels}><Composer mode="session" /></ConsoleProvider>)).not.toContain('data-pick="model"');
    const noModels = new LiveSource({ cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1, state: { ready: true, generation: 1, blocked: null }, models: [] } as never, { keyed: false });
    expect(renderToString(<ConsoleProvider live={noModels}><Composer mode="draft" /></ConsoleProvider>)).not.toContain('data-pick="model"');
    const src = (await import('node:fs')).readFileSync(new URL('../app/Console.tsx', import.meta.url), 'utf8');
    expect(src).toContain('...where, ...pick');
    // профили сервера: варианты «модель · профиль», ключ «профиль::модель», аккаунт по умолчанию — без суффикса
    const { modelChoices, parsePick, pickKey } = await import('../lib/liveUi');
    const choices = modelChoices({ models: [{ id: 'glm-5.4', label: 'GLM-5.4' }], defaultModel: 'glm-5.4', profiles: [{ name: 'zai2', displayName: 'z.ai 2', model: 'glm-4.6', models: [{ id: 'glm-4.6' }] }, { name: 'bare', model: 'm1' }] });
    expect(choices.map((x) => x.label)).toEqual(['GLM-5.4 · по умолчанию', 'glm-4.6 · z.ai 2 · по умолчанию', 'm1 · bare · по умолчанию']);
    expect(parsePick(pickKey('zai2', 'glm-4.6'))).toEqual({ profile: 'zai2', model: 'glm-4.6' });
    expect(parsePick(pickKey('', 'glm-5.4'))).toEqual({ model: 'glm-5.4' });
    expect(modelChoices({ models: [], profiles: [] })).toEqual([]);
  });
  it('в подставном режиме пикеры на месте', () => {
    const html = render(false, <Composer mode="draft" />);
    expect(html).toContain('data-pick="model"');
    expect(html).toContain('ringbtn');
  });
});

describe('окно сессии и «Новая сессия» в живом режиме', () => {
  it('шапка без режима доступа; колонка карточек в живом режиме открыта по умолчанию (Э3-1) с кнопкой в шапке; «Новая сессия» без режима', () => {
    const session = render(true, <SessionView />);
    expect(session).not.toContain('class="main nocol"');
    expect(session).toContain('aria-label="Карточки"');
    expect(session).toContain('aria-label="Колонка карточек" aria-pressed="true"');
    expect(session).not.toContain('aria-label="Режим доступа"');
    const fresh = render(true, <NewSession />);
    expect(fresh).toContain('data-live="server"');
    expect(fresh).not.toContain('gbtn lite');
    expect(fresh).toContain('placeholder="пусто — решит сервер"');
    expect(render(false, <NewSession />)).toContain('gbtn lite');
    expect(render(false, <SessionView />)).toContain('aria-label="Карточки"');
  });
  it('«Настройки → Общие»: сервер (версия, время в работе), адрес и это устройство — вместо строк макета ни к чему не подключённых', async () => {
    const { General, uptimeText } = await import('./settings/General');
    expect(uptimeText(3_600_000)).toBe('1 час 0 мин');
    expect(uptimeText(15 * 60_000)).toBe('15 минут');
    expect(uptimeText(2 * 3600_000 + 5 * 60_000)).toBe('2 часа 5 мин');
    expect(uptimeText(40_000)).toBe('40 с');
    const html = render(true, <General />);
    expect(html).toContain('data-live="general"');
    expect(html).toContain('2.0.0-pre.7');
    expect(html).toContain('в работе 1 час');
    expect(html).toContain('abc123.185.119.17.62.sslip.io');
    expect(html).toContain('Телефон · PWA');
    expect(html).toContain('Разрешение, запись и чтение');
    for (const fake of ['Запускать при входе', 'Обновления', 'Звук уведомлений', 'Язык']) expect(html).not.toContain(fake);
    expect(render(false, <General />)).toContain('Запускать при входе');
  });
});

describe('телефон в живом режиме', () => {
  it('«Ещё»: права устройства по-русски, «Уведомления» — экран, а не тост «новых нет»', async () => {
    loc.search = '?ptab=m';
    try {
      const html = render(true, <Phone chrome={false} />);
      // React вставляет <!-- --> между соседними текстами — по кускам
      expect(html).toContain('Вошли как «');
      expect(html).toContain('Телефон · PWA');
      expect(html).toContain('Разрешение, запись и чтение');
      expect(html).not.toContain('read, write, perm');
      const src = (await import('node:fs')).readFileSync(new URL('./phone/Phone.tsx', import.meta.url), 'utf8');
      expect(src).toContain("c.live ? setScreen('notif') : c.showToast('Новых уведомлений нет')");
      expect(src).toContain("<LiveEmpty title=\"Уведомления\" text={LIVE_EMPTY.notify} />");
      expect(src).toContain('<LiveEmpty title="Сессии" text={LIVE_EMPTY.sessions} />');
    } finally { loc.search = ''; }
  });
});
