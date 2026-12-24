// Общий переключатель «Интерфейс: старый | новый» (владелец 24.12: «а почему интерфейс выбирается исходя из сервера,
// че-т не понимаю») — один на всё приложение в «Настройки → Общие»; сервер беты и «этот компьютер» с «новым» (Н2, 22.12):
// пульт v2 в рабочей области на хабе-адаптере (адрес — из вида BetaHub, статус хаба в шапке, «Запустить» — хаб-адаптеру, а
// «этому компьютеру» без supervisor'а — он и хаб). Настройки: «Этот компьютер: бета | Perimeter v2» (пикера интерфейса на
// странице сервера больше нет), транспорт локальной беты под новым интерфейсом — только «порт», сервер «без портов» под
// общим «новым» — остаётся в старом (пометка на странице, строка в сайдбаре с кнопкой в настройки). Подсказка при первом
// включении — уведомлением один раз. Рендер в строку (эффекты не выполняются — webview без is-ready, как в первый кадр).
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
// исходники читаем с CRLF → LF: checkout на windows-раннере (autocrlf) даёт \r\n, а ищем многострочные фрагменты
import { readText } from '../../../../../test/fs.js';

const mem = new Map<string, string>([['perimeter:dev-connections', '[]']]);
const w = { perimeterIPC: undefined as unknown };
beforeAll(() => {
  vi.stubGlobal('window', w);
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
});
const withIpc = <T,>(ipc: unknown, fn: () => T): T => { w.perimeterIPC = ipc; try { return fn(); } finally { w.perimeterIPC = undefined; } };
const html = (node: ReactNode): string => renderToString(node);

const hubUp = { status: 'запущен · ws://127.0.0.1:8793', wsUrl: 'ws://127.0.0.1:8793', hubPort: 8793, upstream: 'ws://127.0.0.1:8801', version: '0.3.35' };
const xxl = { id: 'c-xxl', name: 'xxl', host: '185.119.17.115', user: 'perimeter', kind: 'vps' as const, product: 'beta' as const, enabled: true, transport: 'tcp' as const, wsUrl: 'ws://127.0.0.1:8801', status: 'подключён' };
const local = { id: 'local', name: 'Этот компьютер', kind: 'local' as const, enabled: true, transport: 'tcp' as const, wsUrl: 'ws://127.0.0.1:8791', status: 'запущен' };
const bridge = { startBetaHub: async () => hubUp, stopBetaHub: async () => ({ ...hubUp, status: 'остановлен', wsUrl: null }), startV2Local: async () => hubUp, stopV2Local: async () => hubUp, transportOpen: async () => ({ ok: true, status: 'запущен' }), startLocalSupervisor: async () => 'запущен', stopLocalSupervisor: async () => 'остановлен' };
const noop = { onSelectEnv: () => undefined, onSettings: () => undefined, onGeneral: () => undefined };
/** после тестов с общим «новым»: убрать ключ и транспорт, что переключал стор */
const resetUi = (): void => { mem.delete('perimeter:beta-ui'); mem.delete('perimeter:beta-ui-hint'); mem.delete('perimeter:local-transport'); mem.delete('perimeter:local-transport-saved'); };

describe('пульт v2 для сервера беты с «новым интерфейсом»', () => {
  it('хаб запущен: webview на хабе-адаптере (live — хаб, не туннель; server — хост; мост — bridge=1&conn=<id>), шапка «Новый интерфейс · запущен», вариант селектора «· новый UI»', async () => {
    const { V2Console, betaNewUi, consoleWsUrl } = await import('./V2Console');
    const conn = { ...xxl, ui: 'new' as const, hub: hubUp };
    expect(betaNewUi(conn)).toBe(true);
    expect(consoleWsUrl(conn)).toBe('ws://127.0.0.1:8793');
    const out = withIpc(bridge, () => html(<V2Console conn={conn as never} envs={[xxl as never, conn as never]} {...noop} />));
    const src = `app://perimeter/index.html?live=${encodeURIComponent('ws://127.0.0.1:8793')}&server=${encodeURIComponent('185.119.17.115')}&bridge=1&conn=c-xxl&env=${encodeURIComponent('xxl')}`;
    expect(out).toContain(`src="${src.replace(/&/g, '&amp;')}"`);
    expect(out).toContain('partition="persist:v2-c-xxl"');
    expect(out).toContain('allowpopups=""');
    expect(out).toContain('Новый интерфейс · <!-- -->запущен · ws://127.0.0.1:8793');
    expect(out).not.toContain('ssh');
    expect(out).toContain('<option value="c-xxl" selected="">xxl · новый UI</option>');
    expect(out).toContain('Открываю пульт');
    expect(out).not.toContain('Запустить');
    // старый интерфейс — та же запись без ui: адрес туннеля, клиент беты (V2Console её не показывает)
    expect(betaNewUi(xxl)).toBe(false);
    expect(consoleWsUrl(xxl)).toBe('ws://127.0.0.1:8801');
  });

  it('хаб не запущен / запускается / упал / отказ словами: без webview — статус хаба-адаптера, «Запустить» — ему; адрес показываем, когда известен', async () => {
    const { V2Console } = await import('./V2Console');
    const base = { ...xxl, ui: 'new' as const };
    const down = withIpc(bridge, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'не запущен', wsUrl: null } } as never} envs={[xxl as never]} {...noop} />));
    expect(down).not.toContain('<webview');
    expect(down).toContain('Новый интерфейс · <!-- -->не запущен');
    expect(down).toContain('Хаб-адаптер для «xxl» не запущен — пульт откроется здесь, когда запустится.');
    expect(down).toMatch(/<button class="btn primary">Запустить<\/button>/);
    const refused = withIpc(bridge, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'не запущен: нет свободного порта для хаба беты в 8793–8799', wsUrl: null } } as never} envs={[xxl as never]} {...noop} />));
    expect(refused).toContain('Новый интерфейс · <!-- -->не запущен: нет свободного порта для хаба беты в 8793–8799');
    expect(refused).toMatch(/<button class="btn primary">Запустить<\/button>/);
    const starting = withIpc(bridge, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'запускается…' } } as never} envs={[xxl as never]} {...noop} />));
    expect(starting).not.toContain('<webview');
    expect(starting).toContain('Хаб-адаптер для «xxl» запускается — пульт откроется здесь сам.');
    expect(starting).toContain('<p class="dim mono">ws://127.0.0.1:8793</p>');
    expect(starting).not.toContain('Запустить'); // серверу supervisor не нужен — ждём хаб
    const crashed = withIpc(bridge, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'упал (код 1): Error: boom' } } as never} envs={[xxl as never]} {...noop} />));
    expect(crashed).toContain('Новый интерфейс · <!-- -->упал (код 1): Error: boom');
    expect(crashed).toContain('Хаб-адаптер упал — перезапускаю сам');
    expect(crashed).toMatch(/<button class="btn primary">Запустить<\/button>/);
    // без моста (стенд): заглушка
    const noIpc = html(<V2Console conn={{ ...base, hub: hubUp } as never} envs={[xxl as never]} {...noop} />);
    expect(noIpc).toContain('<h2>Новый интерфейс</h2>');
    expect(noIpc).not.toContain('<webview');
    // без моста к хабу «Запустить» нет (старый preload): статус есть, кнопки нет
    const oldBridge = withIpc({ startV2Local: async () => hubUp }, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'не запущен', wsUrl: null } } as never} envs={[xxl as never]} {...noop} />));
    expect(oldBridge).toContain('Новый интерфейс · <!-- -->не запущен');
    expect(oldBridge).not.toContain('Запустить');
  });

  it('«этот компьютер» с новым интерфейсом: live — хаб-адаптер, bridge=local&conn=local, server — имя записи; не запущен — «Запустить»', async () => {
    const { V2Console } = await import('./V2Console');
    const conn = { ...local, ui: 'new' as const, hub: hubUp };
    const out = withIpc(bridge, () => html(<V2Console conn={conn as never} envs={[xxl as never, conn as never]} {...noop} />));
    const src = `app://perimeter/index.html?live=${encodeURIComponent('ws://127.0.0.1:8793')}&server=${encodeURIComponent('Этот компьютер')}&bridge=local&conn=local&env=${encodeURIComponent('Этот компьютер')}`;
    expect(out).toContain(`src="${src.replace(/&/g, '&amp;')}"`);
    expect(out).toContain('partition="persist:v2-local"');
    expect(out).toContain('Новый интерфейс · <!-- -->запущен · ws://127.0.0.1:8793');
    expect(out).toContain('<option value="local" selected="">Этот компьютер · новый UI</option>');
    expect(out).toContain('Настройки этого компьютера: бета / v2');
    expect(out).not.toContain('Запустить'); // supervisor запущен — кнопке нечего делать
    const down = withIpc(bridge, () => html(<V2Console conn={{ ...conn, hub: { ...hubUp, status: 'не запущен: локальной бете с новым интерфейсом нужен транспорт «порт»', wsUrl: null } } as never} envs={[conn as never]} {...noop} />));
    expect(down).not.toContain('<webview');
    expect(down).toContain('Новый интерфейс · <!-- -->не запущен: локальной бете с новым интерфейсом нужен транспорт «порт»');
    expect(down).toMatch(/<button class="btn primary">Запустить<\/button>/);
  });

  it('«этот компьютер» с новым интерфейсом без запущенного supervisor (первое впечатление, 24.12): шапка «запускается…» и «Запустить» — поднимет supervisor («порт») и хаб; кнопка и в шапке, и в заглушке; хаб уже запущен, а supervisor нет — пульт открыт и кнопка в шапке', async () => {
    const { V2Console } = await import('./V2Console');
    const base = { ...local, ui: 'new' as const };
    // supervisor не запущен, хаб «запускается…»: без webview, слова про supervisor, кнопка дважды (шапка + заглушка)
    const noSup = withIpc(bridge, () => html(<V2Console conn={{ ...base, status: 'не запущен', hub: { ...hubUp, status: 'запускается…' } } as never} envs={[base as never]} {...noop} />));
    expect(noSup).not.toContain('<webview');
    expect(noSup).toContain('Новый интерфейс · <!-- -->запускается…');
    expect(noSup).toContain('Supervisor беты на этом компьютере не запущен — новому интерфейсу нужен он и транспорт «порт». «Запустить» поднимет его и хаб-адаптер.');
    expect(noSup.match(/<button[^>]*>Запустить<\/button>/g)?.length).toBe(2); // шапка + заглушка
    expect(noSup).toContain('<button class="btn sm primary">Запустить</button>');
    // упал — статус supervisor'а в скобках
    const crashed = withIpc(bridge, () => html(<V2Console conn={{ ...base, status: 'упал (код 1): boom', hub: { ...hubUp, status: 'не запущен', wsUrl: null } } as never} envs={[base as never]} {...noop} />));
    expect(crashed).toContain('Supervisor беты на этом компьютере не запущен (упал (код 1): boom)');
    // хаб запущен, supervisor нет: пульт открывается (ждёт бету), кнопка — в шапке
    const hubOnly = withIpc(bridge, () => html(<V2Console conn={{ ...base, status: 'не запущен', hub: hubUp } as never} envs={[base as never]} {...noop} />));
    expect(hubOnly).toContain('<webview');
    expect(hubOnly).toContain('<button class="btn sm primary">Запустить</button>');
    expect(hubOnly.match(/<button[^>]*>Запустить<\/button>/g)?.length).toBe(1);
    // supervisor ставится/стартует — не «не запущен»: кнопки нет, ждём
    const busy = withIpc(bridge, () => html(<V2Console conn={{ ...base, status: 'запускается…', hub: { ...hubUp, status: 'запускается…' } } as never} envs={[base as never]} {...noop} />));
    expect(busy).not.toContain('Запустить');
    // клик «Запустить»: supervisor с «порт», затем хаб — как в источнике
    const src = readText(new URL('./V2Console.tsx', import.meta.url));
    expect(src).toContain("if (supDown) await ipcM?.startLocalSupervisor?.('tcp').catch(() => undefined);");
    expect(src).toContain("const supDown = betaNew && local && v2LocalDown({ status: conn.status } as Conn);");
  });
});

describe('общий переключатель «Интерфейс: старый | новый» в «Настройки → Общие»', () => {
  it('«Общие»: переключатель под строкой версии — radiogroup «Интерфейс» (старый | новый), подпись про «Стекло» и «без портов»; по умолчанию старый; выбранный — по общему ключу', async () => {
    const { GeneralSettings, BetaUiSwitch, BETA_UI_HINT } = await import('./settings/GeneralSettings');
    mem.delete('perimeter:beta-ui');
    const page = withIpc(bridge, () => html(<GeneralSettings composerStyle="card" onComposerStyle={() => undefined} />));
    expect(page).toContain('role="radiogroup" aria-label="Интерфейс"');
    expect(page).toMatch(/data-beta-ui="old"[\s\S]*?role="radio" aria-checked="true" class="on">старый<\/button>/);
    expect(page).toMatch(/role="radio" aria-checked="false" class=""[^>]*>новый<\/button>/);
    expect(page).toContain(BETA_UI_HINT);
    expect(page).toContain('пульт «Стекло» поверх каждого сервера и «этого компьютера»; серверы с транспортом «без портов» остаются в старом');
    // первое поле страницы (после версии) — раньше «Поля ввода»; темы и прочее на месте
    expect(page.indexOf('aria-label="Интерфейс"')).toBeLessThan(page.indexOf('Поле ввода'));
    expect(page).toContain('aria-label="Поле ввода"');
    expect(page).toContain('Тема');
    mem.set('perimeter:beta-ui', 'new');
    const neu = withIpc(bridge, () => html(<BetaUiSwitch />));
    expect(neu).toMatch(/data-beta-ui="new"/);
    expect(neu).toMatch(/role="radio" aria-checked="false" class=""[^>]*>старый<\/button>/);
    expect(neu).toMatch(/role="radio" aria-checked="true" class="on">новый<\/button>/);
    // миграция: старый вид ключа (карта по средам) — общий «новый»
    mem.set('perimeter:beta-ui', JSON.stringify({ 'c-xxl': 'new' }));
    expect(withIpc(bridge, () => html(<BetaUiSwitch />))).toMatch(/data-beta-ui="new"/);
    expect(mem.get('perimeter:beta-ui')).toBe('new');
    mem.delete('perimeter:beta-ui');
  });

  it('без моста к хаб-адаптеру (стенд, старое приложение): «новый» выключен с подсказкой, общий «новый» не действует; клик — connections.setBetaUi (сразу для всех сред)', async () => {
    const { BetaUiSwitch } = await import('./settings/GeneralSettings');
    mem.set('perimeter:beta-ui', 'new');
    const noIpc = html(<BetaUiSwitch />);
    expect(noIpc).toMatch(/data-beta-ui="old"/);
    expect(noIpc).toMatch(/role="radio" aria-checked="false" class="" disabled="" data-tip="новому интерфейсу нужен хаб-адаптер — только в приложении">новый<\/button>/);
    expect(noIpc).not.toContain('err-text');
    mem.delete('perimeter:beta-ui');
    const src = readText(new URL('./settings/GeneralSettings.tsx', import.meta.url));
    expect(src).toContain('connections.setBetaUi(ui);');
    expect(src).toContain('<BetaUiSwitch />');
  });

  it('подсказка при первом включении нового — уведомление один раз (perimeter:beta-ui-hint): takeBetaUiHint на клике, заголовок — «пульт открывается в рабочей области»; повторно — ничего', async () => {
    const { BETA_UI_FIRST } = await import('./settings/GeneralSettings');
    const { takeBetaUiHint } = await import('../connections');
    const { notifications } = await import('../notifications');
    mem.delete('perimeter:beta-ui-hint');
    mem.delete('perimeter:notifications');
    // обработчик клика (SSR клики не выполняет — тот же путь вручную): первый «новый» — подсказка в журнал
    expect(takeBetaUiHint()).toBe(true);
    notifications.push({ level: 'info', kind: 'other', key: 'beta-ui-hint', title: BETA_UI_FIRST, text: 'подсказка' });
    const saved = JSON.parse(mem.get('perimeter:notifications') ?? '[]') as Array<{ key?: string; title?: string }>;
    expect(saved.find((x) => x.key === 'beta-ui-hint')?.title).toBe('Пульт — в рабочей области; «открыть пульт →» в сайдбаре');
    // второй раз — не показывать
    expect(takeBetaUiHint()).toBe(false);
    expect(mem.get('perimeter:beta-ui-hint')).toBe('on');
    const src = readText(new URL('./settings/GeneralSettings.tsx', import.meta.url));
    expect(src).toContain("if (ui === 'new' && takeBetaUiHint()) {");
    expect(src).toContain("notifications.push({ level: 'info', kind: 'other', key: 'beta-ui-hint', title: BETA_UI_FIRST");
    notifications.list = [];
    mem.delete('perimeter:notifications');
    mem.delete('perimeter:beta-ui-hint');
  });
});

describe('«Этот компьютер: бета | Perimeter v2» — интерфейс общим переключателем, не здесь', () => {
  it('два варианта всегда (с мостом к хабу и без): выбранный по localStorage; data-beta-ui — эффективный интерфейс локальной беты; подсказка про общий переключатель', async () => {
    const { LocalProductPicker } = await import('./settings/ConnForm');
    const { connections } = await import('../connections');
    mem.set('perimeter:local-product', 'beta');
    mem.delete('perimeter:beta-ui');
    const two = withIpc({ startV2Local: async () => hubUp }, () => html(<LocalProductPicker />));
    expect(two).toContain('data-local-product="beta"');
    expect(two).toContain('data-beta-ui="old"');
    expect(two).not.toContain('новый UI');
    expect(two).toMatch(/role="radio" aria-checked="true" class="on">бета<\/button>/);
    expect(two).toMatch(/role="radio" aria-checked="false" class="">Perimeter v2<\/button>/);
    expect(two).toContain('интерфейс (старый | новый) — общий переключатель в «Настройки → Общие»');
    // с мостом — тоже два; общий «новый» (сторож пересчитал запись) → data-beta-ui new и подсказка про пульт
    const three = withIpc(bridge, () => html(<LocalProductPicker />));
    expect(three).not.toContain('новый UI');
    expect((three.match(/role="radio"/g) ?? []).length).toBe(2);
    expect(three).toMatch(/role="radio" aria-checked="true" class="on">бета<\/button>/);
    withIpc(bridge, () => connections.setBetaUi('new'));
    const neu = withIpc(bridge, () => html(<LocalProductPicker />));
    expect(neu).toContain('data-beta-ui="new"');
    expect(neu).toContain('новый пульт в рабочей области');
    expect(neu).toContain('интерфейс — общий переключатель в «Настройки → Общие»');
    mem.set('perimeter:local-product', 'v2');
    const v2 = withIpc(bridge, () => html(<LocalProductPicker />));
    expect(v2).toContain('data-local-product="v2"');
    expect(v2).toContain('data-beta-ui="old"'); // на v2 интерфейс беты не при делах
    expect(v2).toContain('панелей и проектов беты там пока нет');
    expect(v2).not.toContain('новый пульт');
    mem.set('perimeter:local-product', 'beta');
    withIpc(bridge, () => connections.setBetaUi('old'));
    resetUi();
  });

  it('переключение — только продукт (setLocalProduct): старт supervisor с «порт» и хаб при общем «новом» — стор; интерфейс пикер не трогает', async () => {
    const src = readText(new URL('./settings/ConnForm.tsx', import.meta.url));
    expect(src).toContain("try { connections.setLocalProduct(next); } catch (e) { setErr(ipcError(e)); }");
    expect(src).not.toContain('BetaUiPicker');
    expect(src).not.toContain('setBetaUi(');
  });

  it('транспорт локальной беты под новым интерфейсом — «порт»: «без портов» выключен с подсказкой; на старом — оба; сервер «без портов» под общим «новым» (uiBlocked) — оба: «порт» включит ему новый', async () => {
    const { TransportPicker } = await import('./settings/ConnForm');
    const neu = withIpc(bridge, () => html(<TransportPicker conn={{ ...local, ui: 'new' } as never} />));
    expect(neu).toMatch(/role="radio" aria-checked="true"[^>]*>порт<\/button>/);
    expect(neu).toMatch(/role="radio" aria-checked="false"[^>]*disabled=""[^>]*data-tip="новому интерфейсу нужен транспорт «порт»"[^>]*>без портов<\/button>/);
    expect(neu).toContain('новому интерфейсу нужен порт: адаптер подключается к supervisor’у по ws://127.0.0.1:8791');
    expect(neu).toContain('на старом интерфейсе (переключатель в «Общих») транспорт вернётся прежним');
    const old = withIpc(bridge, () => html(<TransportPicker conn={{ ...local, ui: 'old', transport: 'stdio' } as never} />));
    expect(old).not.toContain('disabled=""');
    expect(old).toContain('кадры по строкам процесса — без порта на этом компьютере');
    // сервер беты с новым интерфейсом — то же: «без портов» выключен (адаптеру нужен локальный порт туннеля)
    const vps = withIpc(bridge, () => html(<TransportPicker conn={{ ...xxl, ui: 'new' } as never} />));
    expect(vps).toMatch(/role="radio" aria-checked="false"[^>]*disabled=""[^>]*>без портов<\/button>/);
    expect(vps).toContain('адаптер подключается к supervisor’у по локальному порту туннеля');
    expect(vps).toContain('переключив интерфейс на «старый» в «Общих»');
    // сервер «без портов» под общим «новым» — остаётся в старом (uiBlocked): оба варианта доступны, «порт» даст ему новый
    const blocked = withIpc(bridge, () => html(<TransportPicker conn={{ ...xxl, transport: 'stdio', wsUrl: 'ipc://c-xxl', ui: 'old', uiBlocked: true } as never} />));
    expect(blocked).not.toContain('disabled=""');
    expect(blocked).toMatch(/role="radio" aria-checked="true"[^>]*>без портов<\/button>/);
    expect(blocked).toMatch(/role="radio" aria-checked="false"[^>]*>порт<\/button>/);
    expect(blocked).toContain('кадры по строкам через канал ssh');
  });
});

describe('сайдбар, страница серверов и окно', () => {
  it('сайдбар: строка «бета · новый UI» + «открыть пульт →»; сервер «без портов» под общим «новым» — строка «без портов — старый интерфейс» + «настройки сервера →» (и живая среда); окно: старт/стоп хабов по diff, кнопка сайдбара — в настройки сервера', async () => {
    const sidebar = readText(new URL('./Sidebar.tsx', import.meta.url));
    expect(sidebar).toContain("if (connections.get(env)?.ui === 'new') return");
    expect(sidebar).toContain('{who}бета · новый UI</span><button className="link-btn" onClick={() => onOpenV2?.(env)}>открыть пульт →</button>');
    expect(sidebar).toContain("{shown.filter((env) => connections.get(env)?.uiBlocked).map((env) => <EnvStdioOld key={env} env={env} named={shown.length > 1} onServerSettings={onServerSettings} />)}");
    expect(sidebar).toContain("{shown.filter((env) => !live(env) && !connections.get(env)?.uiBlocked).map((env) => <EnvOffline");
    expect(sidebar).toContain('data-beta-ui-blocked="stdio"');
    expect(sidebar).toContain('{who}без портов — старый интерфейс</span>');
    expect(sidebar).toContain('переключите транспорт на «порт» в настройках сервера');
    expect(sidebar).toContain('<button className="link-btn" onClick={() => onServerSettings?.(env)}>настройки сервера →</button>');
    const app = readText(new URL('../App.tsx', import.meta.url));
    expect(app).toContain("const v2Conn = showNotes === false && showSettings === false ? connections.list.find((c) => c.id === activeEnv && (c.product === 'v2' || betaNewUi(c))) : undefined;");
    expect(app).toContain("const betaNewIds = connections.list.filter((c) => c.enabled && betaNewUi(c)).map((c) => c.id).join(',');");
    expect(app).toContain("for (const id of now) void window.perimeterIPC?.startBetaHub?.(id).catch(() => undefined);");
    expect(app).toContain("for (const id of betaNewPrev.current) if (!now.includes(id)) void window.perimeterIPC?.stopBetaHub?.(id).catch(() => undefined);");
    expect(app).toContain("onServerSettings={(env) => setShowSettings(env)}");
    // страница сервера: пикера интерфейса нет; пометка «без портов» словами; карточки клиента — только на старом; карточка списка — хаб
    const page = readText(new URL('./settings/ServersSettings.tsx', import.meta.url));
    expect(page).not.toContain('BetaUiPicker');
    expect(page).not.toContain('setBetaUi(');
    expect(page).toContain('{conn.uiBlocked && (');
    expect(page).toContain('data-beta-ui-blocked="stdio"');
    expect(page).toContain('транспорту «без портов» хаб-адаптер недоступен. Переключите транспорт на «порт»');
    expect(page).toContain("{conn.ui === 'new'\n        ? <div className=\"dim acct-note\" data-beta-ui=\"new\">С «новым интерфейсом» (общий переключатель в «Настройки → Общие»)");
    expect(page).toContain("${c.ui === 'new' ? ' · новый UI' : c.uiBlocked ? ' · без портов — старый UI' : ''}");
    expect(page).toContain("`локально · новый UI · хаб ${c.hub?.status ?? 'не запущен'}`");
    expect(page).toContain("!live && c.product !== 'v2' && c.ui !== 'new' &&");
    // настройки уже открыты, а их позвали с другим initial (кнопка сайдбара, палитра) — страница следует за ним
    const settingsPage = readText(new URL('./settings/SettingsPage.tsx', import.meta.url));
    expect(settingsPage).toContain("else if (typeof initial === 'string' && !isTab(initial)) setEnv(initial);\n  }, [initial]);");
  });
});
