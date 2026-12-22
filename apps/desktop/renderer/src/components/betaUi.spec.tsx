// Сервер беты с «новым интерфейсом» (Н2, 22.12) в окне: пульт v2 в рабочей области на хабе-адаптере (адрес — из вида
// BetaHub, статус хаба в шапке, «Запустить» — хаб-адаптера; сервер — мост как есть, «этот компьютер» — bridge=local);
// настройка интерфейса: «старый | новый» на странице сервера (транспорту «без портов» новый недоступен), «Этот компьютер:
// бета | бета · новый UI | Perimeter v2», транспорт локальной беты под новым интерфейсом — только «порт»; сайдбар — строка
// «бета · новый UI» с «открыть пульт →». Рендер в строку (эффекты не выполняются — webview без is-ready, как в первый кадр).
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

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
    expect(starting).not.toContain('Запустить');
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
    const down = withIpc(bridge, () => html(<V2Console conn={{ ...conn, hub: { ...hubUp, status: 'не запущен: локальной бете с новым интерфейсом нужен транспорт «порт»', wsUrl: null } } as never} envs={[conn as never]} {...noop} />));
    expect(down).not.toContain('<webview');
    expect(down).toContain('Новый интерфейс · <!-- -->не запущен: локальной бете с новым интерфейсом нужен транспорт «порт»');
    expect(down).toMatch(/<button class="btn primary">Запустить<\/button>/);
  });
});

describe('настройка «Интерфейс: старый | новый» на странице сервера беты', () => {
  it('только с мостом к хабу и только у сервера беты: старый по умолчанию; выбор — подключения (setBetaUi); stdio — «новый» выключен с подсказкой', async () => {
    const { BetaUiPicker } = await import('./settings/ConnForm');
    const fs = await import('node:fs');
    const { connections, canBetaUi } = await import('../connections');
    expect(html(<BetaUiPicker conn={xxl as never} />)).toBe(''); // без моста
    expect(withIpc(bridge, () => html(<BetaUiPicker conn={{ ...xxl, product: 'v2' } as never} />))).toBe(''); // v2
    expect(withIpc(bridge, () => html(<BetaUiPicker conn={local as never} />))).toBe(''); // «этот компьютер» — свой выбор
    mem.delete('perimeter:beta-ui');
    const old = withIpc(bridge, () => html(<BetaUiPicker conn={xxl as never} />));
    expect(old).toContain('data-beta-ui="old"');
    expect(old).toMatch(/role="radiogroup"[^>]*aria-label="Интерфейс"/);
    expect(old).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>старый<\/button>/);
    expect(old).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*>новый<\/button>/);
    expect(old).toContain('клиент приложения: сайдбар, лента и панели — как раньше');
    mem.set('perimeter:beta-ui', JSON.stringify({ 'c-xxl': 'new' }));
    connections.setBetaHubView('c-xxl', hubUp); // вид из main (подписка) — адрес хаба в подсказке
    const neu = withIpc(bridge, () => html(<BetaUiPicker conn={{ ...xxl, ui: 'new', hub: hubUp } as never} />));
    expect(neu).toContain('data-beta-ui="new"');
    expect(neu).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>новый<\/button>/);
    expect(neu).toContain('хаб ws://127.0.0.1:8793');
    expect(neu).toContain('клиент беты не подключается');
    // транспорт «без портов»: новый недоступен — подсказка словами
    mem.set('perimeter:beta-ui', '{}');
    const stdio = withIpc(bridge, () => html(<BetaUiPicker conn={{ ...xxl, transport: 'stdio' } as never} />));
    expect(stdio).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*disabled=""[^>]*>новый<\/button>/);
    expect(stdio).toContain('Новому интерфейсу нужен транспорт «порт»');
    // клик — в стор (setBetaUi: запуск/остановка хаба — в connections.spec)
    expect(fs.readFileSync(new URL('./settings/ConnForm.tsx', import.meta.url), 'utf8')).toContain('try { connections.setBetaUi(conn.id, ui); } catch (e) { setErr(ipcError(e)); }');
    expect(canBetaUi()).toBe(false); // мост снят (withIpc вернул как было)
    mem.delete('perimeter:beta-ui');
  });
});

describe('«Этот компьютер: бета | бета · новый UI | Perimeter v2»', () => {
  it('без моста к хабу — два варианта как раньше; с мостом — три: выбранный по localStorage (бета · старый UI по умолчанию)', async () => {
    const { LocalProductPicker } = await import('./settings/ConnForm');
    mem.set('perimeter:local-product', 'beta');
    mem.delete('perimeter:beta-ui');
    const two = withIpc({ startV2Local: async () => hubUp }, () => html(<LocalProductPicker />));
    expect(two).toContain('data-local-product="beta"');
    expect(two).toContain('data-beta-ui="old"');
    expect(two).not.toContain('новый UI');
    expect(two).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>бета<\/button>/);
    const three = withIpc(bridge, () => html(<LocalProductPicker />));
    expect(three).toContain('data-local-product="beta"');
    expect(three).toContain('data-beta-ui="old"');
    expect(three).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>бета<\/button>/);
    expect(three).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*>бета · новый UI<\/button>/);
    expect(three).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*>Perimeter v2<\/button>/);
    expect(three).toContain('supervisor беты: панели, проекты, переезд — как раньше');
    mem.set('perimeter:beta-ui', JSON.stringify({ local: 'new' }));
    const neu = withIpc(bridge, () => html(<LocalProductPicker />));
    expect(neu).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*>бета<\/button>/);
    expect(neu).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>бета · новый UI<\/button>/);
    expect(neu).toContain('тот же supervisor беты, но новый пульт в рабочей области');
    expect(neu).toContain('транспорт — «порт»');
    mem.set('perimeter:local-product', 'v2');
    const v2 = withIpc(bridge, () => html(<LocalProductPicker />));
    expect(v2).toContain('data-local-product="v2');
    expect(v2).toContain('data-beta-ui="old"'); // на v2 интерфейс беты не при делах
    mem.set('perimeter:local-product', 'beta');
    mem.delete('perimeter:beta-ui');
  });

  it('переключение: «бета · новый UI» — сначала интерфейс (транспорт → «порт», хаб), потом продукт; «бета» — продукт и старый интерфейс; «v2» — продукт (хаб и транспорт вернёт стор)', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('./settings/ConnForm.tsx', import.meta.url), 'utf8');
    expect(src).toContain("if (next === 'beta' && nextUi === 'new') { connections.setBetaUi(LOCAL, 'new'); connections.setLocalProduct('beta'); }");
    expect(src).toContain("else if (next === 'beta') { connections.setLocalProduct('beta'); connections.setBetaUi(LOCAL, 'old'); }");
    expect(src).toContain("else connections.setLocalProduct('v2');");
  });

  it('транспорт локальной беты под новым интерфейсом — «порт»: «без портов» выключен с подсказкой; на старом — оба', async () => {
    const { TransportPicker } = await import('./settings/ConnForm');
    const neu = withIpc(bridge, () => html(<TransportPicker conn={{ ...local, ui: 'new' } as never} />));
    expect(neu).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>порт<\/button>/);
    expect(neu).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*disabled=""[^>]*data-tip="новому интерфейсу нужен транспорт «порт»"[^>]*>без портов<\/button>/);
    expect(neu).toContain('новому интерфейсу нужен порт: адаптер подключается к supervisor’у по ws://127.0.0.1:8791');
    const old = withIpc(bridge, () => html(<TransportPicker conn={{ ...local, ui: 'old', transport: 'stdio' } as never} />));
    expect(old).not.toContain('disabled=""');
    expect(old).toContain('кадры по строкам процесса — без порта на этом компьютере');
    // сервер беты с новым интерфейсом — то же: «без портов» выключен (адаптеру нужен локальный порт туннеля)
    const vps = withIpc(bridge, () => html(<TransportPicker conn={{ ...xxl, ui: 'new' } as never} />));
    expect(vps).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*disabled=""[^>]*>без портов<\/button>/);
    expect(vps).toContain('адаптер подключается к supervisor’у по локальному порту туннеля');
  });
});

describe('сайдбар и страница серверов', () => {
  it('сайдбар: строка «бета · новый UI» + «открыть пульт →»; страница сервера: выбор интерфейса, карточки клиента — только на старом; карточка списка — хаб', async () => {
    const fs = await import('node:fs');
    const sidebar = fs.readFileSync(new URL('./Sidebar.tsx', import.meta.url), 'utf8');
    expect(sidebar).toContain("if (connections.get(env)?.ui === 'new') return");
    expect(sidebar).toContain('{who}бета · новый UI</span><button className="link-btn" onClick={() => onOpenV2?.(env)}>открыть пульт →</button>');
    const app = fs.readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    expect(app).toContain("const v2Conn = showNotes === false && showSettings === false ? connections.list.find((c) => c.id === activeEnv && (c.product === 'v2' || betaNewUi(c))) : undefined;");
    expect(app).toContain("const betaNewIds = connections.list.filter((c) => c.enabled && betaNewUi(c)).map((c) => c.id).join(',');");
    expect(app).toContain("for (const id of betaNewIds ? betaNewIds.split(',') : []) void window.perimeterIPC?.startBetaHub?.(id).catch(() => undefined);");
    const page = fs.readFileSync(new URL('./settings/ServersSettings.tsx', import.meta.url), 'utf8');
    expect(page).toContain('<BetaUiPicker conn={conn} />');
    expect(page).toContain("{conn.ui === 'new'\n        ? <div className=\"dim acct-note\">С «новым интерфейсом» клиент беты не подключается");
    expect(page).toContain("${c.ui === 'new' ? ' · новый UI' : ''}");
    expect(page).toContain("`локально · новый UI · хаб ${c.hub?.status ?? 'не запущен'}`");
    expect(page).toContain("!live && c.product !== 'v2' && c.ui !== 'new' &&");
  });
});
