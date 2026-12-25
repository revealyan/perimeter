// «Этот компьютер» на v2 в окне (Э2-3): пульт v2 в рабочей области для локального хаба (адрес из вида V2Local, свой
// раздел хранения; шапка тихая — пока всё хорошо, ни статуса, ни адреса), пока хост и хаб не запущены — уведомление под
// шапкой и «Запустить»; сайдбар — строка v2 с «открыть пульт →»; настройки — выбор «бета / v2» (только с мостом) и страница
// локальной v2; окно само запускает v2. Рендер в строку (эффекты не выполняются — webview без is-ready, как в первый кадр).
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
// исходники читаем с CRLF → LF: checkout на windows-раннере (autocrlf) даёт \r\n, а ищем многострочные фрагменты
import { readText } from '../../../../../test/fs.js';

type View = { status: string; wsUrl: string | null; hostPort: number | null; hubPort: number | null; version: string | null };
const running: View = { status: 'запущен · ws://127.0.0.1:8792', wsUrl: 'ws://127.0.0.1:8792', hostPort: 8791, hubPort: 8792, version: '0.3.34' };

const mem = new Map<string, string>([['perimeter:dev-connections', '[]']]);
const w = { perimeterIPC: undefined as unknown };
beforeAll(() => {
  vi.stubGlobal('window', w);
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
});

const localV2 = { id: 'local-v2', name: 'Этот компьютер · v2', kind: 'local' as const, product: 'v2' as const, enabled: true, wsUrl: 'ws://127.0.0.1:8792', status: 'запущен · ws://127.0.0.1:8792', version: '0.3.34' };
const vps = { id: 'c-v2', name: 'Полигон', kind: 'vps' as const, enabled: true, host: '185.119.17.62', user: 'root', wsUrl: 'ws://127.0.0.1:8801', product: 'v2' as const, status: 'подключён' };
const withIpc = <T,>(ipc: unknown, fn: () => T): T => { w.perimeterIPC = ipc; try { return fn(); } finally { w.perimeterIPC = undefined; } };
const html = (node: ReactNode): string => renderToString(node);

describe('пульт v2 для «этого компьютера»', () => {
  it('запущен: webview на локальном хабе (server — имя записи), раздел persist:v2-local-v2, шапки нет — ни статуса V2Local, ни адреса, пока всё хорошо; envs в адресе', async () => {
    const { V2Console } = await import('./V2Console');
    const out = withIpc({ startV2Local: async () => running }, () => html(<V2Console conn={localV2 as never} envs={[vps as never, localV2 as never]} onSelectEnv={() => undefined} onSettings={() => undefined} onGeneral={() => undefined} />));
    // envs: сервер v2 «Полигон» — цель переноса (Э2-7): env — метка этой среды, targets — остальные среды v2 с адресом;
    // список сред пульту (25.12, селектор в его сайдбаре): обе v2 с product v2, «этот компьютер» первым и с local:true
    const envs = encodeURIComponent(JSON.stringify([{ id: 'local-v2', name: 'Этот компьютер · v2', ui: 'new', local: true, product: 'v2' }, { id: 'c-v2', name: 'Полигон', ui: 'new', product: 'v2' }]));
    const src = `app://perimeter/index.html?live=ws%3A%2F%2F127.0.0.1%3A8792&server=${encodeURIComponent('Этот компьютер · v2')}&bridge=local&conn=local-v2&env=${encodeURIComponent('Этот компьютер · v2')}&targets=${encodeURIComponent(JSON.stringify([{ id: 'c-v2', name: 'Полигон', wsUrl: 'ws://127.0.0.1:8801' }]))}&envs=${envs}`;
    expect(out).toContain(`src="${src.replace(/&/g, '&amp;')}"`);
    expect(out).toContain('partition="persist:v2-local-v2"');
    // allowpopups: window.open / target=_blank из пульта (адрес порта, Э3-4) — во внешний браузер через main
    expect(out).toContain('allowpopups=""');
    // шапка продуктовой (24.12): статуса и адреса в ней нет, уведомления под ней нет
    expect(out).not.toContain('v2notice');
    expect(out).not.toContain('ws://127.0.0.1:8792');
    expect(out).not.toContain('ssh');
    // шапки нет (25.12): селектора сред в окне нет — список в адресе пульта, выбор — мостом env.switch; данных об интерфейсе у v2 нет (пульт и есть интерфейс)
    expect(out).not.toContain('<header');
    expect(out).not.toContain('<select');
    expect(out).toContain('data-env="local-v2"');
    expect(out).not.toContain('Запустить');
    expect(out).toContain('Открываю пульт');
    // страница локальной среды — из «Настройки → Приложение» пульта (мост app.settings)
    const srcText = readText(new URL('./V2Console.tsx', import.meta.url));
    expect(srcText).toContain("openSettings: (tab) => (tab === 'servers' ? onSettings() : onGeneral()),");
    // меню «…» нет вовсе (25.12): ни «Старого интерфейса» (у v2 и не было), ни «Открыть в браузере»
    expect(out).not.toContain('В браузере');
    expect(srcText).not.toContain('role="menuitem"');
  });

  it('не запущен: без webview — уведомление под шапкой со статусом (подсказкой) и «Запустить»; запускается — «откроется сам» без адреса, webview и кнопки; упал — то же с кнопкой', async () => {
    const { V2Console } = await import('./V2Console');
    const ipc = { startV2Local: async () => running };
    const props = { envs: [localV2 as never], onSelectEnv: () => undefined, onGeneral: () => undefined };
    const down = withIpc(ipc, () => html(<V2Console conn={{ ...localV2, wsUrl: null, status: 'не запущен: хост не поднялся за 30 с' } as never} onSettings={() => undefined} {...props} />));
    expect(down).not.toContain('<webview');
    expect(down).toContain('<div class="v2notice warn" role="status" data-tip="не запущен: хост не поднялся за 30 с">');
    expect(down).toContain('Perimeter v2 на этом компьютере не запущен.');
    expect(down).toContain('<h2>Perimeter v2 на этом компьютере не запущен</h2>');
    expect(down).not.toContain('Хост и хаб');
    expect(down).toMatch(/<button class="btn primary">Запустить<\/button>/);
    const starting = withIpc(ipc, () => html(<V2Console conn={{ ...localV2, status: 'запускается…' } as never} onSettings={() => undefined} {...props} />));
    expect(starting).not.toContain('<webview'); // пульт открывается только при «запущен» — иначе его первая попытка соединения пропадёт
    expect(starting).toContain('<div class="v2notice info" role="status" data-tip="запускается…">');
    expect(starting).toContain('Perimeter v2 на этом компьютере запускается — откроется здесь сам.');
    expect(starting).toContain('<h2>Perimeter v2 на этом компьютере запускается…</h2>');
    expect(starting).not.toContain('ws://127.0.0.1:8792');
    expect(starting).not.toContain('Запустить');
    const crashed = withIpc(ipc, () => html(<V2Console conn={{ ...localV2, status: 'упал (код 1): Error: boom' } as never} onSettings={() => undefined} {...props} />));
    expect(crashed).not.toContain('<webview');
    expect(crashed).toContain('data-tip="упал (код 1): Error: boom"');
    expect(crashed).toContain('Perimeter v2 на этом компьютере упал — перезапускаю сам');
    expect(crashed).toContain('<h2>Perimeter v2 на этом компьютере перезапускается…</h2>');
    expect(crashed).toMatch(/<button class="btn primary">Запустить<\/button>/);
    // остановлен — как «не запущен»: адреса нет
    const stopped = withIpc(ipc, () => html(<V2Console conn={{ ...localV2, wsUrl: null, status: 'остановлен' } as never} onSettings={() => undefined} {...props} />));
    expect(stopped).not.toContain('<webview');
    expect(stopped).toContain('<h2>Perimeter v2 на этом компьютере не запущен</h2>');
    expect(stopped).toMatch(/>Запустить<\/button>/);
    // без моста (стенд): заглушка, кнопки нет
    const noIpc = html(<V2Console conn={localV2 as never} onSettings={() => undefined} {...props} />);
    expect(noIpc).toContain('на стенде его нет');
    expect(noIpc).not.toContain('<webview');
    expect(noIpc).not.toContain('Запустить');
    expect(noIpc).not.toContain('v2notice');
  });

  it('сайдбар: строка v2 («Perimeter v2» + «открыть пульт →») — и для локального; «выключен» — по записи локальной среды; окно само запускает v2', async () => {
    const sidebar = readText(new URL('./Sidebar.tsx', import.meta.url));
    expect(sidebar).toContain("if (connections.get(env)?.product === 'v2') return");
    expect(sidebar).toContain('открыть пульт →');
    expect(sidebar).toContain('localEntry()?.enabled === false');
    const app = readText(new URL('../App.tsx', import.meta.url));
    expect(app).toContain("const localV2On = connections.get(LOCAL_V2)?.enabled === true;");
    expect(app).toContain('if (localV2On) void window.perimeterIPC?.startV2Local?.().catch(() => undefined);');
    expect(app).toContain("if (c.enabled && c.product !== 'v2' && c.ui !== 'new') cl.ensureConnected(); else cl.close();");
    expect(app).toContain("cl.setUrl(c.wsUrl ?? '')");
    const conns = readText(new URL('../connections.ts', import.meta.url));
    expect(conns).toContain("export function isRemote(id: string): boolean {\n  return id !== LOCAL && id !== LOCAL_V2;");
  });
});

describe('настройки: «Этот компьютер: бета / v2»', () => {
  it('переключатель — только с мостом: выбранное по localStorage, бета по умолчанию; без моста — ничего; ровно два варианта (интерфейс — общий переключатель в «Общих», 24.12)', async () => {
    const { LocalProductPicker } = await import('./settings/ConnForm');
    expect(html(<LocalProductPicker />)).toBe('');
    const beta = withIpc({ startV2Local: async () => running }, () => html(<LocalProductPicker />));
    expect(beta).toContain('data-local-product="beta"');
    expect(beta).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>бета<\/button>/);
    expect(beta).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*>Perimeter v2<\/button>/);
    expect((beta.match(/role="radio"/g) ?? []).length).toBe(2);
    expect(beta).not.toContain('новый UI');
    expect(beta).toContain('supervisor беты: панели, проекты, переезд');
    mem.set('perimeter:local-product', 'v2');
    const v2 = withIpc({ startV2Local: async () => running }, () => html(<LocalProductPicker />));
    expect(v2).toContain('data-local-product="v2"');
    expect(v2).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*>бета<\/button>/);
    expect(v2).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>Perimeter v2<\/button>/);
    expect(v2).toContain('панелей и проектов беты там пока нет');
    mem.set('perimeter:local-product', 'beta');
  });

  it('страница локальной v2: включение, статус из main, запуск / перезапуск / остановить, «Открыть пульт»; карточка списка — статус v2', async () => {
    const { LocalV2Link } = await import('./settings/ConnForm');
    const on = withIpc({ startV2Local: async () => running, stopV2Local: async () => running }, () => html(<LocalV2Link conn={localV2 as never} onOpenConsole={() => undefined} />));
    expect(on).toContain('Запускать Perimeter v2 на этом компьютере вместе с приложением');
    expect(on).toContain('ok-text');
    expect(on).toContain('запущен · ws://127.0.0.1:8792');
    expect(on).toContain('версия <!-- -->0.3.34');
    expect(on).toContain('<span class="mono">ws://127.0.0.1:8792</span>');
    expect(on).not.toContain('>Запустить</button>');
    expect(on).toMatch(/<button class="btn sm"[^>]*>Перезапустить<\/button>/);
    expect(on).toMatch(/<button class="btn sm"[^>]*>Остановить<\/button>/);
    expect(on).toContain('Открыть пульт');
    const down = withIpc({ startV2Local: async () => running }, () => html(<LocalV2Link conn={{ ...localV2, wsUrl: null, status: 'не запущен' } as never} />));
    expect(down).toContain('warn-text');
    expect(down).toMatch(/<button class="btn sm primary"[^>]*>Запустить<\/button>/);
    expect(down).toMatch(/<button class="btn sm" disabled=""[^>]*>Перезапустить<\/button>/);
    expect(down).toMatch(/<button class="btn sm" disabled=""[^>]*>Остановить<\/button>/);
    expect(down).not.toContain('Открыть пульт');
    // страница серверов: локальная v2 — своя страница (не серверная с ssh); бета — как раньше с переключателем
    const page = readText(new URL('./settings/ServersSettings.tsx', import.meta.url));
    expect(page).toContain("sel.kind === 'local' && sel.product === 'v2'");
    expect(page).toContain('<LocalV2Detail');
    expect(page).toContain("`Perimeter v2 · ${c.status ?? 'не запущен'}`");
    expect(page).toContain(": 'локально · без портов'");
  });
});
