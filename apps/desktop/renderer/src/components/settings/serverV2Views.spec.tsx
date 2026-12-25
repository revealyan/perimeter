// Perimeter v2 в приложении: пульт v2 в рабочей области (адрес app://perimeter + туннель), новый сервер — v2 по
// умолчанию и установка сама, страница сервера v2 и диалог спаривания по QR (на стенде без Electron — заглушки).
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';

beforeAll(() => {
  // окно без моста (стенд): компоненты читают window.perimeterIPC при отрисовке
  vi.stubGlobal('window', { perimeterIPC: undefined });
  const mem = new Map<string, string>([['perimeter:dev-connections', '[]']]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
});

const v2 = { id: 'c-v2', name: 'Полигон', kind: 'vps' as const, enabled: true, host: '185.119.17.62', user: 'root', wsUrl: 'ws://127.0.0.1:8801', product: 'v2' as const, publicDomain: 'ab12cd.185.119.17.62.sslip.io', status: 'подключён' };

describe('пульт v2 в рабочей области', () => {
  it('адрес: схема app://perimeter, хаб — туннель подключения', async () => {
    const { v2ConsoleUrl } = await import('../V2Console');
    // мост проброса портов (Э3-4): сервер — bridge=1 и id подключения
    expect(v2ConsoleUrl(v2 as never)).toBe('app://perimeter/index.html?live=ws%3A%2F%2F127.0.0.1%3A8801&server=ab12cd.185.119.17.62.sslip.io&bridge=1&conn=c-v2');
    // без домена — хост подключения
    expect(v2ConsoleUrl({ ...v2, publicDomain: undefined } as never)).toBe('app://perimeter/index.html?live=ws%3A%2F%2F127.0.0.1%3A8801&server=185.119.17.62&bridge=1&conn=c-v2');
    expect(v2ConsoleUrl({ ...v2, wsUrl: 'ipc://c-v2' } as never)).toBeNull();
  });
  it('сайдбар беты: сервер v2 — кнопка «открыть пульт», а не глухая подсказка', async () => {
    const fs = await import('node:fs');
    const sidebar = fs.readFileSync(new URL('../Sidebar.tsx', import.meta.url), 'utf8');
    expect(sidebar).toContain('открыть пульт →');
    expect(sidebar).toContain('onClick={() => onOpenV2?.(env)}');
    const app = fs.readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    expect(app).toContain('onOpenV2={setActiveEnv}');
  });
  it('без Electron — заглушка; с мостом — webview с адресом и своим разделом хранения, шапки окна нет (без статуса ssh и уведомления), список сред — адресом', async () => {
    const { V2Console } = await import('../V2Console');
    const props = { envs: [v2 as never], onSelectEnv: () => undefined, onGeneral: () => undefined };
    const html = renderToString(<V2Console conn={v2 as never} onSettings={() => undefined} {...props} />);
    expect(html).not.toContain('<select');
    expect(html).not.toContain('<header');
    expect(html).toContain('data-env="c-v2"');
    expect(html).toContain('Пульт v2 открывается в приложении');
    expect(html).not.toContain('v2notice');
    expect(html).not.toContain('ssh');
    const w = (globalThis as { window?: { perimeterIPC?: unknown } }).window!;
    w.perimeterIPC = { openExternal: async () => true };
    try {
      const withIpc = renderToString(<V2Console conn={v2 as never} onSettings={() => undefined} {...props} />);
      // envs = [conn] — других сред v2 нет: цели не передаются, env (метка этой среды) — есть
      const envs = encodeURIComponent(JSON.stringify([{ id: 'c-v2', name: 'Полигон', ui: 'new', product: 'v2' }]));
      expect(withIpc).toContain(`src="app://perimeter/index.html?live=ws%3A%2F%2F127.0.0.1%3A8801&amp;server=ab12cd.185.119.17.62.sslip.io&amp;bridge=1&amp;conn=c-v2&amp;env=${encodeURIComponent('Полигон')}&amp;envs=${envs}"`);
      expect(withIpc).not.toContain('targets=');
      expect(withIpc).toContain('partition="persist:v2-c-v2"');
      // всё хорошо (туннель подключён): ни «ssh ✓», ни адреса, ни уведомления; меню «…» нет (25.12) — «в браузер» из пульта не открывают
      expect(withIpc).not.toContain('v2notice');
      expect(withIpc).not.toContain('ssh');
      expect(withIpc).not.toContain('В браузере');
      expect(readFileSync(new URL('../V2Console.tsx', import.meta.url), 'utf8')).not.toContain('Открыть в браузере');
      expect(withIpc).toContain('Открываю пульт');
    } finally { w.perimeterIPC = undefined; }
  });
});

describe('новый сервер — Perimeter v2 по умолчанию, установка сама', () => {
  it('переключатель «что ставить»: v2 выбран, поле пользователя службы и шаги v2; бета — по переключению', async () => {
    const { NewServer } = await import('./ServersSettings');
    const html = renderToString(<NewServer onDone={() => undefined} onCancel={() => undefined} onAccounts={() => undefined} />);
    expect(html).toContain('Что поставить на сервере');
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>Perimeter v2|Perimeter v2<\/button>/);
    expect(html).toContain('Установка Perimeter v2');
    expect(html).toContain('Публичный доступ и сертификат');
    expect(html).toContain('Телефон по QR');
    expect(html).not.toContain('docker');
    const src = (await import('node:fs')).readFileSync(new URL('./ServersSettings.tsx', import.meta.url), 'utf8');
    expect(src).toContain("useState<'v2' | 'beta'>('v2')");
    expect(src).toContain("if (product === 'v2') { setV2steps((s) => ({ ...s, key: 'done' })); await installV2(c.id, domain.trim() || undefined); return; }");
  });
});

describe('страница сервера v2', () => {
  it('без Electron — подсказка и «Параметры подключения»; страница серверов выбирает её для v2', async () => {
    const { ServerDetailV2 } = await import('./ServerDetailV2');
    const html = renderToString(<ServerDetailV2 conn={v2 as never} onRefresh={() => undefined} onRemoved={() => undefined} />);
    expect(html).toContain('На стенде без Electron');
    expect(html).toContain('Параметры подключения');
    expect(html).not.toContain('Спарить телефон по QR');
    const src = (await import('node:fs')).readFileSync(new URL('./ServerDetailV2.tsx', import.meta.url), 'utf8');
    expect(src).toContain('Спарить телефон по QR');
    expect(src).toContain('Автоматически (sslip.io)');
    expect(src).toContain('Свой домен');
    expect(src).toContain('Убрать Perimeter v2 с сервера');
    expect(src).toContain('v2Uninstall!(conn.id, { keepData:');
    const page = (await import('node:fs')).readFileSync(new URL('./ServersSettings.tsx', import.meta.url), 'utf8');
    expect(page).toContain("sel.product === 'v2'");
    expect(page).toContain('<ServerDetailV2');
  });
  it('«Аккаунт для сессий»: статус из `account=`, профиль этого приложения — в сервер, «Убрать» — account -', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('./ServerDetailV2.tsx', import.meta.url), 'utf8');
    expect(src).toContain('Аккаунт для сессий');
    expect(src).toContain("ipcM.v2Profiles()");
    expect(src).toContain("ipcM!.v2Account!(conn.id, profile)");
    expect(src).toContain("ipcM!.v2Account!(conn.id, null)");
    expect(src).toContain("st.account ? 'Заменить на сервере' : 'Передать на сервер'");
    const preload = fs.readFileSync(new URL('../../../../main/preload.mjs', import.meta.url), 'utf8');
    expect(preload).toContain("invoke('perimeter:v2-account', { id: connId, ...(typeof arg === 'string' || arg === null ? { profile: arg } : arg) })");
    expect(preload).toContain("invoke('perimeter:v2-account-list', connId)");
    expect(src).toContain("ipcM!.v2Account!(conn.id, { action: 'add', profile: addProfile })");
    expect(src).toContain("ipcM!.v2Account!(conn.id, { action: 'remove', name })");
    expect(src).toContain('Профили на сервере');
    const main = fs.readFileSync(new URL('../../../../main/index.mjs', import.meta.url), 'utf8');
    expect(main).toContain("ipcMain.handle('perimeter:v2-profiles'");
    expect(main).toContain('envKeys: Object.keys(p.env).sort()');
  });
});

describe('спаривание по QR из приложения', () => {
  it('QR — SVG из модулей ссылки; диалог до событий — «Запускаю спаривание»; после билета — код и кнопки', async () => {
    const { PairDialogV2, QrSvg } = await import('./PairDialogV2');
    const qr = renderToString(<QrSvg text="https://perimeter.185.119.17.62.sslip.io/pair#p=p1&s=s1" size={120} />);
    expect(qr).toContain('<svg');
    expect(qr.match(/<rect /g)?.length ?? 0).toBeGreaterThan(100);
    expect(qr).toContain('width="120"');
    const html = renderToString(<PairDialogV2 conn={v2 as never} onClose={() => undefined} onPaired={() => undefined} />);
    expect(html).toContain('Спарить телефон по QR');
    expect(html).toContain('Запускаю спаривание на сервере');
    const src = (await import('node:fs')).readFileSync(new URL('./PairDialogV2.tsx', import.meta.url), 'utf8');
    expect(src).toContain("if (ev.type === 'ticket')");
    expect(src).toContain('v2PairConfirm?.(conn.id)');
    expect(src).toContain('if (!finished.current) void ipcM.v2PairCancel?.(conn.id)');
    expect(src).toContain('Отклонить');
    expect(src).toContain('Подтвердить');
  });
});
