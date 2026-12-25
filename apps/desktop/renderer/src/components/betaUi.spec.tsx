// Общий переключатель «Интерфейс: старый | новый» (владелец 24.12: «а почему интерфейс выбирается исходя из сервера,
// че-т не понимаю») — один на всё приложение в «Настройки → Общие»; сервер беты и «этот компьютер» с «новым» (Н2, 22.12):
// пульт v2 в рабочей области на хабе-адаптере (адрес — из вида BetaHub; шапка тихая — пока всё хорошо, ни адреса, ни статуса;
// «запускается / упал / не запущен» — уведомление под шапкой с «Запустить»; «этому компьютеру» без supervisor'а — он и хаб).
// Настройки: «Этот компьютер: бета | Perimeter v2» (пикера интерфейса на странице сервера больше нет), транспорт локальной
// беты под новым интерфейсом — только «порт», сервер «без портов» под общим «новым» — остаётся в старом (пометка на странице,
// строка в сайдбаре с кнопкой в настройки). Переключение на «новый» сразу открывает пульт, подсказка первого включения —
// тостом внутри пульта (очередь в connections, забирает мост). Рендер в строку (эффекты не выполняются — webview без is-ready,
// меню «…» закрыто — как в первый кадр).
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
  it('хаб запущен: webview на хабе-адаптере (live — хаб, не туннель; server — хост; мост — bridge=1&conn=<id>), шапки окна нет (25.12), список сред — адресом envs=<json>; ни адреса, ни состояния, ни уведомления, ни меню «…»', async () => {
    const { V2Console, betaNewUi, consoleWsUrl, pultEnvs, envsParam } = await import('./V2Console');
    const { envsForPult } = await import('../lib/pultBridge');
    const conn = { ...xxl, ui: 'new' as const, hub: hubUp };
    const blocked = { ...xxl, id: 'c-vps', name: 'Полигон (стенд)', ui: 'old' as const, uiBlocked: true, transport: 'stdio' as const };
    expect(betaNewUi(conn)).toBe(true);
    expect(consoleWsUrl(conn)).toBe('ws://127.0.0.1:8793');
    const list = [blocked as never, xxl as never, conn as never];
    const out = withIpc(bridge, () => html(<V2Console conn={conn as never} envs={list} {...noop} />));
    // envs: включённые, что открываются новым интерфейсом, и «без портов» (ui old + blocked — серым в пульте); бета под общим «старым» без пометки — вне списка
    expect(pultEnvs(list as never)).toEqual([{ id: 'c-vps', name: 'Полигон (стенд)', ui: 'old', blocked: true, product: 'beta' }, { id: 'c-xxl', name: 'xxl', ui: 'new', product: 'beta' }]);
    expect(envsForPult([{ ...local, ui: 'old' }, { ...local, id: 'local-v2', product: 'v2' as const, name: 'Этот компьютер' }] as never)).toEqual([{ id: 'local-v2', name: 'Этот компьютер', ui: 'new', local: true, product: 'v2' }]);
    const envs = encodeURIComponent(envsParam(list as never));
    const src = `app://perimeter/index.html?live=${encodeURIComponent('ws://127.0.0.1:8793')}&server=${encodeURIComponent('185.119.17.115')}&bridge=1&conn=c-xxl&env=${encodeURIComponent('xxl')}&envs=${envs}`;
    expect(out).toContain(`src="${src.replace(/&/g, '&amp;')}"`);
    expect(out).toContain('partition="persist:v2-c-xxl"');
    expect(out).toContain('allowpopups=""');
    expect(out).toContain('data-env="c-xxl"');
    // шапки нет (владелец 25.12: «выбор сервера почему-то всё ещё сверху, будто часть старого запускается»): селектор сред — в сайдбаре пульта
    expect(out).not.toContain('<header');
    expect(out).not.toContain('v2bar');
    expect(out).not.toContain('v2menu');
    expect(out).not.toContain('Меню пульта');
    expect(out).not.toContain('<select');
    expect(out).not.toContain('role="menuitem"');
    // пока всё хорошо — ни адреса хаба, ни статуса, ни уведомления
    expect(out).not.toContain('v2notice');
    expect(out).not.toContain('ws://127.0.0.1:8793');
    expect(out).not.toContain('Новый интерфейс ·');
    expect(out).not.toContain('ssh');
    expect(out).toContain('Открываю пульт');
    expect(out).not.toContain('Запустить');
    // пункты бывшего меню «…» разошлись: интерфейс, настройки приложения и перезагрузка — «Настройки → Приложение» пульта (мост ui.set / app.settings / pult.reload),
    // страница сервера — оттуда же (app.settings tab=servers → onSettings); выбор среды — env.switch → onSelectEnv (App.setActiveEnv)
    const srcText = readText(new URL('./V2Console.tsx', import.meta.url));
    for (const item of ['Настройки приложения…', 'Старый интерфейс', 'Открыть в браузере', 'Перезагрузить пульт', 'Настройки сервера…', 'Настройки этого компьютера…']) expect(srcText).not.toContain(item);
    expect(srcText).toContain("openSettings: (tab) => (tab === 'servers' ? onSettings() : onGeneral()),");
    expect(srcText).toContain("if (!envsRef.current.some((c) => c.id === id && c.enabled !== false)) throw new Error(`среды «${id}» нет в списке окна`);");
    expect(srcText).toContain('onSelectEnv(id);');
    expect(srcText).toContain('reload,');
    expect(srcText).toContain("envs: () => envsGetterRef.current()");
    expect(srcText).toContain("useEffect(() => { detachRef.current?.envs(); }, [envsJson]);");
    expect(readText(new URL('../lib/pultBridge.ts', import.meta.url))).toContain("'perimeter:env.switch'");
    // старый интерфейс — та же запись без ui: адрес туннеля, клиент беты (V2Console её не показывает)
    expect(betaNewUi(xxl)).toBe(false);
    expect(consoleWsUrl(xxl)).toBe('ws://127.0.0.1:8801');
  });

  it('хаб не запущен / запускается / упал / отказ словами: без webview — компактное уведомление под шапкой с кнопкой («Запустить» — ему), сырой статус — подсказкой, без «хаб-адаптера» и адреса', async () => {
    const { V2Console } = await import('./V2Console');
    const base = { ...xxl, ui: 'new' as const };
    const down = withIpc(bridge, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'не запущен', wsUrl: null } } as never} envs={[xxl as never]} {...noop} />));
    expect(down).not.toContain('<webview');
    expect(down).toContain('<div class="v2notice warn" role="status" data-tip="не запущен">');
    expect(down).toContain('Пульт не запущен.');
    expect(down).toContain('<h2>Пульт не запущен</h2>');
    expect(down).toMatch(/<button type="button" class="btn sm primary">Запустить<\/button>/); // уведомление
    expect(down).toMatch(/<button class="btn primary">Запустить<\/button>/); // заглушка
    expect(down).not.toContain('Хаб-адаптер');
    expect(down).not.toContain('<p class="dim mono">');
    const refused = withIpc(bridge, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'не запущен: нет свободного порта для хаба беты в 8793–8799', wsUrl: null } } as never} envs={[xxl as never]} {...noop} />));
    expect(refused).toContain('data-tip="не запущен: нет свободного порта для хаба беты в 8793–8799"');
    expect(refused).toContain('Пульт не запущен.');
    expect(refused).toMatch(/<button class="btn primary">Запустить<\/button>/);
    const starting = withIpc(bridge, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'запускается…' } } as never} envs={[xxl as never]} {...noop} />));
    expect(starting).not.toContain('<webview'); // пульт открывается только при «запущен» — иначе его первая попытка соединения пропадёт
    expect(starting).toContain('<div class="v2notice info" role="status" data-tip="запускается…">');
    expect(starting).toContain('Пульт запускается — откроется здесь сам.');
    expect(starting).toContain('<h2>Пульт запускается…</h2>');
    expect(starting).not.toContain('ws://127.0.0.1:8793');
    expect(starting).not.toContain('Запустить'); // серверу supervisor не нужен — ждём хаб
    const crashed = withIpc(bridge, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'упал (код 1): Error: boom' } } as never} envs={[xxl as never]} {...noop} />));
    expect(crashed).toContain('data-tip="упал (код 1): Error: boom"');
    expect(crashed).toContain('Пульт упал — перезапускаю сам');
    expect(crashed).toContain('<h2>Пульт перезапускается…</h2>');
    expect(crashed).toMatch(/<button class="btn primary">Запустить<\/button>/);
    // без моста (стенд): заглушка
    const noIpc = html(<V2Console conn={{ ...base, hub: hubUp } as never} envs={[xxl as never]} {...noop} />);
    expect(noIpc).toContain('<h2>Новый интерфейс</h2>');
    expect(noIpc).not.toContain('<webview');
    expect(noIpc).not.toContain('v2notice');
    // без моста к хабу «Запустить» нет (старый preload): уведомление есть, кнопки нет
    const oldBridge = withIpc({ startV2Local: async () => hubUp }, () => html(<V2Console conn={{ ...base, hub: { ...hubUp, status: 'не запущен', wsUrl: null } } as never} envs={[xxl as never]} {...noop} />));
    expect(oldBridge).toContain('data-tip="не запущен"');
    expect(oldBridge).not.toContain('Запустить');
  });

  it('«этот компьютер» с новым интерфейсом: live — хаб-адаптер, bridge=local&conn=local, server — имя записи, envs с local:true; шапки нет; не запущен — «Запустить»', async () => {
    const { V2Console } = await import('./V2Console');
    const conn = { ...local, ui: 'new' as const, hub: hubUp };
    const out = withIpc(bridge, () => html(<V2Console conn={conn as never} envs={[xxl as never, conn as never]} {...noop} />));
    // envs: «этот компьютер» — с local:true (иконка ноутбука в пульте), сервер беты с «новым» — без пометок
    // xxl без ui — бета под общим «старым»: пульту её не показываем (окно открыло бы старым интерфейсом)
    const envs = encodeURIComponent(JSON.stringify([{ id: 'local', name: 'Этот компьютер', ui: 'new', local: true }]));
    const src = `app://perimeter/index.html?live=${encodeURIComponent('ws://127.0.0.1:8793')}&server=${encodeURIComponent('Этот компьютер')}&bridge=local&conn=local&env=${encodeURIComponent('Этот компьютер')}&envs=${envs}`;
    expect(out).toContain(`src="${src.replace(/&/g, '&amp;')}"`);
    expect(out).toContain('partition="persist:v2-local"');
    expect(out).not.toContain('v2notice');
    expect(out).not.toContain('ws://127.0.0.1:8793');
    expect(out).not.toContain('<header');
    expect(out).toContain('data-env="local"');
    // страницы сервера и настройки приложения открываются из пульта (мост app.settings: tab=servers → onSettings, иначе onGeneral)
    expect(readText(new URL('./V2Console.tsx', import.meta.url))).toContain("openSettings: (tab) => (tab === 'servers' ? onSettings() : onGeneral()),");
    expect(out).not.toContain('Запустить'); // supervisor запущен — кнопке нечего делать
    const down = withIpc(bridge, () => html(<V2Console conn={{ ...conn, hub: { ...hubUp, status: 'не запущен: локальной бете с новым интерфейсом нужен транспорт «порт»', wsUrl: null } } as never} envs={[conn as never]} {...noop} />));
    expect(down).not.toContain('<webview');
    expect(down).toContain('data-tip="не запущен: локальной бете с новым интерфейсом нужен транспорт «порт»"');
    expect(down).toContain('Пульт не запущен.');
    expect(down).toMatch(/<button class="btn primary">Запустить<\/button>/);
  });

  it('«этот компьютер» с новым интерфейсом без запущенного supervisor (первое впечатление, 24.12): уведомление под шапкой и «Запустить» — поднимет supervisor («порт») и хаб; кнопка и в уведомлении, и в заглушке; хаб уже запущен, а supervisor нет — пульт открыт и кнопка в уведомлении', async () => {
    const { V2Console } = await import('./V2Console');
    const base = { ...local, ui: 'new' as const };
    // supervisor не запущен, хаб «запускается…»: без webview, слова про supervisor (он важнее статуса хаба), кнопка дважды (уведомление + заглушка)
    const noSup = withIpc(bridge, () => html(<V2Console conn={{ ...base, status: 'не запущен', hub: { ...hubUp, status: 'запускается…' } } as never} envs={[base as never]} {...noop} />));
    expect(noSup).not.toContain('<webview');
    expect(noSup).toContain('<div class="v2notice warn" role="status" data-tip="не запущен">');
    expect(noSup).toContain('Supervisor на этом компьютере не запущен — «Запустить» поднимет его и пульт.');
    expect(noSup.match(/<button[^>]*>Запустить<\/button>/g)?.length).toBe(2); // уведомление + заглушка
    expect(noSup).toContain('<button type="button" class="btn sm primary">Запустить</button>');
    expect(noSup).toContain('<h2>Пульт не запущен</h2>');
    expect(noSup).toContain('Новому интерфейсу нужен supervisor этого компьютера');
    // упал — статус supervisor'а подсказкой на уведомлении
    const crashed = withIpc(bridge, () => html(<V2Console conn={{ ...base, status: 'упал (код 1): boom', hub: { ...hubUp, status: 'не запущен', wsUrl: null } } as never} envs={[base as never]} {...noop} />));
    expect(crashed).toContain('data-tip="упал (код 1): boom"');
    expect(crashed).toContain('Supervisor на этом компьютере не запущен — «Запустить» поднимет его и пульт.');
    // хаб запущен, supervisor нет: пульт открывается (ждёт бету), кнопка — в уведомлении под шапкой
    const hubOnly = withIpc(bridge, () => html(<V2Console conn={{ ...base, status: 'не запущен', hub: hubUp } as never} envs={[base as never]} {...noop} />));
    expect(hubOnly).toContain('<webview');
    expect(hubOnly).toContain('<div class="v2notice warn" role="status" data-tip="не запущен">');
    expect(hubOnly).toContain('<button type="button" class="btn sm primary">Запустить</button>');
    expect(hubOnly.match(/<button[^>]*>Запустить<\/button>/g)?.length).toBe(1);
    // supervisor ставится/стартует — не «не запущен»: уведомления и кнопки нет, ждём
    const busy = withIpc(bridge, () => html(<V2Console conn={{ ...base, status: 'запускается…', hub: { ...hubUp, status: 'запускается…' } } as never} envs={[base as never]} {...noop} />));
    expect(busy).not.toContain('Запустить');
    expect(busy).not.toContain('v2notice warn');
    // сервер v2 без связи (туннель не подключён) — уведомление с «Повторить» (transportOpen); без transportOpen в мосте — без кнопки
    const { V2Console: VC } = await import('./V2Console');
    const off = withIpc({ openExternal: async () => true, transportOpen: async () => ({ ok: true }) }, () => html(<VC conn={{ ...xxl, product: 'v2', ui: undefined, status: 'нет связи: ssh: timeout' } as never} envs={[xxl as never]} {...noop} />));
    expect(off).toContain('<div class="v2notice warn" role="status">');
    expect(off).toContain('Нет связи с сервером — нет связи: ssh: timeout.');
    expect(off).toContain('<button type="button" class="btn sm primary">Повторить</button>');
    const offNoIpc = withIpc({ openExternal: async () => true }, () => html(<VC conn={{ ...xxl, product: 'v2', status: 'подключаюсь…' } as never} envs={[xxl as never]} {...noop} />));
    expect(offNoIpc).toContain('Нет связи с сервером — подключаюсь…');
    expect(offNoIpc).not.toContain('Повторить');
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
    expect(src).toContain('<BetaUiSwitch {...(onUiPicked ? { onUiPicked } : {})} />');
  });

  it('подсказка при первом включении нового — тостом внутри пульта (владелец 24.12: «подсказка — тостом внутри нового интерфейса, не уведомлением старого»): очередь в connections (queuePultToast → takePultToast один раз), уведомлений старого окна — нет; переключение сразу открывает пульт (onUiPicked → App.showConsole)', async () => {
    const { BETA_UI_FIRST } = await import('./settings/GeneralSettings');
    const { takeBetaUiHint, queuePultToast, takePultToast } = await import('../connections');
    const { notifications } = await import('../notifications');
    mem.delete('perimeter:beta-ui-hint');
    mem.delete('perimeter:notifications');
    notifications.list = [];
    // обработчик клика (SSR клики не выполняет — тот же путь вручную): первый «новый» — строка в очередь пульту, не в журнал
    expect(BETA_UI_FIRST).toBe('Новый интерфейс включён — это пульт. Вернуть прежний: Настройки → Общие → Интерфейс');
    expect(takeBetaUiHint()).toBe(true);
    queuePultToast(BETA_UI_FIRST);
    expect(JSON.parse(mem.get('perimeter:notifications') ?? '[]')).toEqual([]);
    expect(notifications.list).toEqual([]);
    // пульт забирает строку один раз
    expect(takePultToast()).toBe(BETA_UI_FIRST);
    expect(takePultToast()).toBeNull();
    // второй раз — не показывать
    expect(takeBetaUiHint()).toBe(false);
    expect(mem.get('perimeter:beta-ui-hint')).toBe('on');
    const src = readText(new URL('./settings/GeneralSettings.tsx', import.meta.url));
    expect(src).toContain("if (ui === 'new' && takeBetaUiHint()) queuePultToast(BETA_UI_FIRST);");
    expect(src).toContain('onUiPicked?.(ui);');
    expect(src).not.toContain("key: 'beta-ui-hint'");
    expect(src).not.toContain('notifications.push');
    // окно: «новый» закрывает настройки и открывает среду с новым интерфейсом; «старый» — только настройку
    const app = readText(new URL('../App.tsx', import.meta.url));
    expect(app).toContain("onUiPicked={(ui) => { if (ui === 'new') showConsole(); }}");
    expect(app).toContain('const showConsole = (): void => {\n    closePages();');
    expect(app).toContain("const first = connections.list.find((c) => c.id === LOCAL && c.enabled && betaNewUi(c)) ?? connections.list.find((c) => c.enabled && betaNewUi(c));");
    const page = readText(new URL('./settings/SettingsPage.tsx', import.meta.url));
    expect(page).toContain('onUiPicked?: (ui: BetaUi) => void;');
    expect(page).toContain('<GeneralSettings composerStyle={composerStyle} onComposerStyle={onComposerStyle} {...(onUiPicked ? { onUiPicked } : {})} />');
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
