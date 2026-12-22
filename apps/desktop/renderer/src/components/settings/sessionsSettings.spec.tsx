// Карточка «Сессии» на странице сервера и «этого компьютера» (22.12): значения селекта (5 мин … 4 ч, «никогда» последней,
// своё значение — своей строкой), подсказка «Сессия и история остаются — сообщение разбудит», старый сервер без
// возможности — «на сервере нет настройки» (команду ему не шлём). Рендер в строку.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { IDLE_CHOICES, idleTimeoutLabel } from '@perimeter/protocol';

beforeAll(() => {
  vi.stubGlobal('window', { perimeterIPC: undefined });
  const mem = new Map<string, string>([['perimeter:dev-connections', '[]']]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
});

const load = async () => await import('./SessionsSettings');

describe('карточка «Сессии»: варианты и подписи', () => {
  it('5 мин … 4 ч и «никогда» последней; своё значение (20 мин из env) — своей строкой «(своя)», 0 — без своего варианта', async () => {
    const { idleChoices, idleChoiceOf, idleMsOf, NEVER } = await load();
    const labels = idleChoices({ idleTimeoutMs: 15 * 60_000 }).map((o) => o.label);
    expect(labels).toEqual(['5 мин', '15 мин', '30 мин', '1 ч', '2 ч', '4 ч', 'никогда']);
    expect(idleChoices({ idleTimeoutMs: 20 * 60_000 }).map((o) => o.label)).toEqual(['5 мин', '15 мин', '30 мин', '1 ч', '2 ч', '4 ч', '20 мин (своя)', 'никогда']);
    expect(idleChoices({ idleTimeoutMs: 0 }).some((o) => o.label.includes('своя'))).toBe(false);
    expect(idleChoices(null).map((o) => o.value)).toEqual([...IDLE_CHOICES.map(([ms]) => String(ms)), NEVER]);
    expect(idleChoiceOf(null)).toBe('');
    expect(idleChoiceOf({ idleTimeoutMs: 0 })).toBe(NEVER);
    expect(idleChoiceOf({ idleTimeoutMs: 900_000 })).toBe('900000');
    expect(idleMsOf(NEVER)).toBe(0);
    expect(idleMsOf('900000')).toBe(900_000);
    expect(idleTimeoutLabel(20 * 60_000)).toBe('20 мин');
  });

  it('значение с сервера: подпись строки, подсказка «Сессия и история остаются — сообщение разбудит», выбранное — 15 мин, data-idle', async () => {
    const { SessionsCard } = await load();
    const html = renderToString(<SessionsCard s={{ idleTimeoutMs: 15 * 60_000 }} supported onChange={() => undefined} />);
    expect(html).toContain('Останавливать процесс после простоя');
    expect(html).toContain('Сессия и история остаются — сообщение разбудит');
    expect(html).toContain('на сервере останавливается');
    expect(html).toContain('data-live="sessions-card" data-supported="true" data-idle="900000"');
    expect(html).toMatch(/<option value="900000" selected="">15 мин<\/option>/);
    expect(html).toContain('<option value="never">никогда</option>');
    expect(html).not.toContain('своя');
    expect(html).not.toContain('disabled=""');
  });

  it('«никогда» (0) выбрано; «этот компьютер» — слова про этот компьютер; значение ещё не прочитано — селект выключен; без onChange — только чтение', async () => {
    const { SessionsCard } = await load();
    const never = renderToString(<SessionsCard s={{ idleTimeoutMs: 0 }} supported onChange={() => undefined} />);
    expect(never).toMatch(/<option value="never" selected="">никогда<\/option>/);
    expect(never).toContain('data-idle="0"');
    const local = renderToString(<SessionsCard s={{ idleTimeoutMs: 900_000 }} supported local onChange={() => undefined} />);
    expect(local).toContain('на этом компьютере останавливается');
    expect(local).not.toContain('на сервере останавливается');
    const loading = renderToString(<SessionsCard s={null} supported onChange={() => undefined} />);
    expect(loading).toMatch(/<select[^>]*disabled=""/);
    expect(loading).not.toContain('data-idle=');
    const ro = renderToString(<SessionsCard s={{ idleTimeoutMs: 900_000 }} supported />);
    expect(ro).toMatch(/<select[^>]*disabled=""/);
  });

  it('старый сервер: возможности нет — «на сервере нет настройки», селекта нет; без связи — «нет связи» (возможность узнать неоткуда); ошибка — текстом под селектом', async () => {
    const { SessionsCard } = await load();
    const old = renderToString(<SessionsCard s={null} supported={false} onChange={() => undefined} />);
    expect(old).toContain('На сервере нет настройки');
    expect(old).toContain('data-supported="false"');
    expect(old).not.toContain('<select');
    const off = renderToString(<SessionsCard s={null} supported={false} offline onChange={() => undefined} />);
    expect(off).toContain('Нет связи с сервером');
    expect(off).toContain('data-supported="unknown"');
    expect(off).not.toContain('На сервере нет настройки');
    const err = renderToString(<SessionsCard s={{ idleTimeoutMs: 0 }} supported err="supervisor не ответил вовремя — связь медленная" onChange={() => undefined} />);
    expect(err).toContain('ui-note warn');
    expect(err).toContain('supervisor не ответил вовремя');
  });

  it('карточка по клиенту: старый сервер на связи без возможности в ack hello — «на сервере нет настройки» (команду не шлём); без связи — «нет связи»; с возможностью — карточка', async () => {
    const { SessionsSettings } = await load();
    const mk = (features: string[], status?: string) => ({ serverFeatures: features, ...(status ? { status } : {}), serverSettings: async () => ({ idleTimeoutMs: 0 }), setServerSettings: async () => ({ idleTimeoutMs: 0 }) }) as never;
    const old = renderToString(<SessionsSettings client={mk(['ping', 'delegate-settings'], 'live')} />);
    expect(old).toContain('На сервере нет настройки');
    expect(old).not.toContain('<select');
    const offline = renderToString(<SessionsSettings client={mk([], 'connecting')} />);
    expect(offline).toContain('Нет связи с сервером');
    const fresh = renderToString(<SessionsSettings client={mk(['ping', 'server.settings'], 'live')} />);
    expect(fresh).toContain('data-supported="true"');
    expect(fresh).toContain('<select');
  });

  it('страница сервера: карточка «Сессии» — и для VPS беты, и для «этого компьютера» (та же команда через соединение среды)', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('./ServersSettings.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/<SessionsSettings client=\{client} local=\{conn\.kind === 'local'} \/>/);
    // ServerDetail — общий для vps и local беты: карточка перед ключами, вне блока ipcM.serverStatus (видна и на стенде)
    const at = src.indexOf('<SessionsSettings');
    expect(at).toBeGreaterThan(src.indexOf('function ServerDetail('));
    expect(at).toBeLessThan(src.indexOf('<ServerKeys client={client}'));
  });
});
