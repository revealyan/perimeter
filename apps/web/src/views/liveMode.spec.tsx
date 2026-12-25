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
    for (const fake of ['Запускать при входе', 'Обновления', 'Звук уведомлений', 'Язын']) expect(html).not.toContain(fake);
    expect(html).not.toContain('data-live="pool"'); // пула нет (PERIMETER_POOL_SIZE=0) — строки нет
    expect(render(false, <General />)).toContain('Запускать при входе');
  });
  it('«Настройки → Общие»: пул тёплых процессов (ЭП-6) — маленькой строкой под сервером, warm из target из ack hello; без пула — строки нет', async () => {
    const { General } = await import('./settings/General');
    const withPool = new LiveSource({
      cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
      state: { ready: true, generation: 1, blocked: null },
      server: { version: '2.0.0-pre.7', uptimeMs: 3_600_000, at: Date.now() }, pool: { warm: 1, target: 2 },
    } as never, { keyed: false });
    const html = renderToString(<ConsoleProvider live={withPool}><General /></ConsoleProvider>);
    expect(html).toContain('data-live="pool"');
    expect(html).toContain('data-warm="1"');
    expect(html).toContain('data-target="2"');
    expect(html).toContain('1 из 2');
    expect(html).toContain('Пул тёплых процессов');
  });
  it('«Настройки → Общие → Приложение» (24.12, владелец: «в настройках нового интерфейса отсутствует в принципе переключалка»): в окне приложения для беты с «новым» — «Интерфейс: старый | новый» (через мост), «Тема и палитра» → «Внешний вид», «Настройки приложения…» → «Открыть», «Перезагрузить пульт»; телефон и стенд — блока нет; v2 — блок без «Интерфейса»', async () => {
    const { General, AppRows, APP_UI_HINT } = await import('./settings/General');
    const { applyAppUi, resetAppUi } = await import('../lib/bridge');
    // телефон (без bridge=): блока нет, что бы ни отвечало окно
    loc.search = '';
    try {
      applyAppUi({ ui: 'new' });
      expect(render(true, <General />)).not.toContain('data-live="app-ui"');
      expect(renderToString(<ConsoleProvider live={fakeHub()}><AppRows /></ConsoleProvider>)).toBe('');
      resetAppUi();
      // окно приложения ещё не ответило (bridge=1, пульт только открылся) — блока пока нет
      loc.search = '?live=ws%3A%2F%2F127.0.0.1%3A8793&bridge=local&conn=local';
      expect(render(true, <AppRows />)).toBe('');
      // окно ответило «новый»: блок первым на странице, сегмент с выбранным «новый», тема и настройки окна — кнопками
      applyAppUi({ ui: 'new' });
      const html = render(true, <General />);
      expect(html.indexOf('Приложение')).toBeLessThan(html.indexOf('<h2 class="sec" style="margin-top:4px">Сервер</h2>'));
      expect(html).toContain('data-live="app-ui" data-ui="new"');
      expect(html).toMatch(/role="radiogroup" aria-label="Интерфейс"[\s\S]*?role="radio" aria-checked="false" class=""[^>]*>старый<\/button>[\s\S]*?role="radio" aria-checked="true" class="on"[^>]*>новый<\/button>/);
      expect(html).toContain(APP_UI_HINT);
      expect(html).toContain('Тема и палитра');
      expect(html).toContain('>Внешний вид</button>');
      expect(html).toContain('Настройки приложения…');
      expect(html).toContain('серверы и подключения, аккаунты беты, переезд, обновления — страница окна приложения');
      expect(html).toContain('>Открыть</button>');
      expect(html).not.toContain('role="alert"');
      // «старый» выбран (окно ответило old — например, переключают из «Общих» старого окна): сегмент следует
      applyAppUi({ ui: 'old' });
      expect(render(true, <AppRows />)).toContain('data-ui="old"');
      resetAppUi();
      // v2 (switchable false, без ui) — блок есть (перезагрузка пульта, настройки окна, среда — тем и v2 нужны), без строки «Интерфейс» (25.12)
      resetAppUi();
      applyAppUi({ toast: undefined });
      const v2 = render(true, <AppRows />);
      expect(v2).not.toContain('data-live="app-ui"');
      expect(v2).toContain('Настройки приложения…');
      expect(v2).toContain('Перезагрузить пульт');
      expect(v2).toContain('data-live="pult-reload"');
      expect(v2).toMatch(/<b>Среда<\/b>/); // строка «Среда» — какая открыта (селектор — в сайдбаре)
    } finally { resetAppUi(); loc.search = ''; }
  });

  it('«Настройки → Общие → Уведомления» (Э3-7c): три правила в обоих режимах; вне приложения — разрешение браузера (кнопка «Разрешить», пока не решено), в приложении — «окно приложения»', async () => {
    const { General } = await import('./settings/General');
    const live = render(true, <General />);
    for (const row of ['Уведомления', 'Уведомлять о конце хода', 'О карточках разрешения', 'Только когда пульт не перед глазами']) expect(live).toContain(row);
    expect(live).toContain('Уведомления браузера');
    expect(live).toContain('data-notify-permission="unsupported"'); // Notification API в тесте нет — словами «не умеет»
    expect(live).not.toContain('Уведомления системы');
    expect(render(false, <General />)).toContain('Уведомлять о конце хода');
    loc.search = '?live=ws%3A%2F%2F127.0.0.1%3A8792&bridge=1&conn=c-v2';
    try {
      const inApp = render(true, <General />);
      expect(inApp).toContain('Уведомления системы');
      expect(inApp).not.toContain('Уведомления браузера');
      expect(inApp).toContain('aria-label="Только когда пульт не перед глазами"');
    } finally { loc.search = ''; }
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

describe('телефон: «Ещё → Задачи» в живом режиме (Э3-7b)', () => {
  const sid = '11111111-1111-4111-8111-111111111111';
  let n = 0;
  const tool = (name: string, input: unknown, result?: unknown) => ({ id: `t${++n}`, v: 1, seq: n, ts: n * 1000, kind: 'tool', data: { callId: `c${n}`, tool: name, status: result === undefined ? 'running' : 'done', input, ...(result !== undefined ? { result } : {}) } });
  const PLAN = [
    tool('TaskCreate', { subject: 'Найти причину' }, { task: { id: '1', subject: 'Найти причину' } }),
    tool('TaskCreate', { subject: 'Правка и тесты', activeForm: 'Правлю и гоню тесты' }, { task: { id: '2', subject: 'Правка и тесты' } }),
    tool('TaskCreate', { subject: 'Пересборка клиента', activeForm: 'Пересобираю клиент' }, { task: { id: '3', subject: 'Пересборка клиента' } }),
    tool('TaskCreate', { subject: 'Снимок стенда' }, { task: { id: '4', subject: 'Снимок стенда' } }),
    tool('TaskUpdate', { taskId: '1', status: 'completed' }, { success: true, taskId: '1' }),
    tool('TaskUpdate', { taskId: '2', status: 'completed' }, { success: true, taskId: '2' }),
    tool('TaskUpdate', { taskId: '3', status: 'in_progress' }, { success: true, taskId: '3' }),
  ];
  /** Хаб с одной сессией и её лентой (план в снапшоте). */
  const hubWithPlan = async (open = true): Promise<LiveSource> => {
    const src = new LiveSource({
      cmd: async (f: { type?: string }) => ({ ok: true, data: f['type'] === 'cmd:session.list' ? { sessions: [{ id: sid, name: 'Редизайн клиента', state: 'idle', needs: null }] } : f['type'] === 'cmd:snapshot.get' ? { items: PLAN, next: null } : {} }),
      subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
      state: { ready: true, generation: 1, blocked: null }, features: [],
    } as never, { keyed: false });
    await src.start();
    if (open) await src.open(sid);
    return src;
  };

  it('?pscreen=tasks открывает план открытой сессии сразу: заголовок с именем и прогрессом «2 из 4», группы «Сделано · 2 / В работе · 1 / Дальше · 1»; в «Ещё» у пункта «Задачи» — тот же прогресс; без сессии — подсказка словами', async () => {
    const src = await hubWithPlan();
    try {
      loc.search = `?ptab=m&pscreen=tasks&view=session&id=${sid}`;
      const html = renderToString(<ConsoleProvider live={src}><Phone chrome={false} /></ConsoleProvider>);
      expect(html).toContain('data-live="phone-tasks-screen" data-has-session="1"');
      expect(html).toContain('data-live="phone-tasks"');
      expect(html).toContain('data-live="phone-tasks-sub">План сессии «Редизайн клиента» · 2 из 4');
      // заголовок с «назад» один: кнопка, «Задачи», подзаголовок
      expect(html.split('class="phead"').length - 1).toBe(1);
      expect(html).toContain('aria-label="Назад"');
      expect(html).toMatch(/<div class="tt"><b>Задачи<\/b><div class="sub"><span data-live="phone-tasks-sub">План сессии «Редизайн клиента» · 2 из 4<\/span><\/div><\/div>/);
      expect(html).toContain('data-live="tasks" data-state="plan" data-total="4" data-done="2"');
      expect(html.split('class="psteps"').length - 1).toBe(3);
      expect(html).toContain('data-group="done"');
      expect(html).toContain('data-group="doing"');
      expect(html).toContain('data-group="next"');
      expect(html).toContain('<span class="o">Пересобираю клиент</span>');
      expect(html).toContain('aria-label="Назад"');
      // «Ещё»: пункт «Задачи» живой — с прогрессом, без пилюли подставной доски
      loc.search = `?ptab=m&view=session&id=${sid}`;
      const more = renderToString(<ConsoleProvider live={src}><Phone chrome={false} /></ConsoleProvider>);
      expect(more).toContain('data-live="more-tasks"');
      expect(more).toContain('data-live="more-tasks-progress">2 из 4');
      expect(more).not.toContain('<span class="pill n">3</span>');
      expect(more).not.toContain('data-live="phone-tasks-screen"');
      // сессии нет — что открыть, словами
      loc.search = '?ptab=m&pscreen=tasks';
      const none = renderToString(<ConsoleProvider live={src}><Phone chrome={false} /></ConsoleProvider>);
      expect(none).toContain('data-has-session="0"');
      expect(none).toContain('Откройте сессию — её план покажется здесь');
      // сессия не открывалась (пришли по адресу без сессии, потом открыли) — лента ещё не применена: «загружается»
      const fresh = await hubWithPlan(false);
      loc.search = `?ptab=m&pscreen=tasks&view=session&id=${sid}`;
      const loading = renderToString(<ConsoleProvider live={fresh}><Phone chrome={false} /></ConsoleProvider>);
      expect(loading).toContain('data-has-session="1"');
      expect(loading).toContain('Лента сессии ещё загружается…');
    } finally { loc.search = ''; }
    // путь пункта «Задачи» в живом режиме — экран плана (setScreen('tasks')), не вкладка доски
    const srcPhone = (await import('node:fs')).readFileSync(new URL('./phone/Phone.tsx', import.meta.url), 'utf8');
    expect(srcPhone).toContain("c.live ? setScreen('tasks') : go('t')");
  });

  it('подставный режим: «Задачи» в «Ещё» — вкладка доски с пилюлей, экрана плана нет', () => {
    loc.search = '?ptab=m';
    try {
      const html = render(false, <Phone chrome={false} />);
      expect(html).toContain('data-live="more-tasks"');
      expect(html).toContain('<span class="pill n">3</span>');
      expect(html).not.toContain('data-live="more-tasks-progress"');
      expect(html).not.toContain('data-live="phone-tasks"');
    } finally { loc.search = ''; }
  });
});
