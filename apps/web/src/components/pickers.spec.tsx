// Пикеры композера живой сессии и селектор сред в сайдбаре (25.12) — рендер в строку: подписи «аккаунт · модель», усилие
// (если модель его знает), режим; в «новой сессии» — усилие и режим рядом с моделью; среда приложения — строкой вверху
// сайдбара (список из адреса страницы), заблокированный сервер — с пометкой. Клики и мост — bridge.spec / pultBridge.spec,
// настоящее окно — стенд beta-ui-shot.mts.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider } from '../app/Console';
import { LiveSource } from '../data/live';
import { Composer } from './Composer';
import { Sidebar, envIcon, envNote } from './Sidebar';
import type { ProfileInfo } from '../lib/client';

const txt = (html: string): string => html.replace(/<!-- -->/g, '');
const mem = new Map<string, string>();
const sid = '11111111-1111-4111-8111-111111111111';
let search = `?view=session&id=${sid}`;
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, body: {}, fonts: { ready: Promise.resolve() } });
  vi.stubGlobal('location', { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', protocol: 'http:', pathname: '/', get search() { return search; } });
});
const yan: ProfileInfo = { name: 'yan', displayName: 'Claude · подписка', model: 'sonnet', models: [{ id: 'claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] }, { id: 'claude-opus-5-5', label: 'Opus', efforts: ['low', 'high'] }] };
const zai: ProfileInfo = { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', effortFallback: true };

function live(o: { profiles?: ProfileInfo[]; session?: Record<string, unknown>; features?: string[] } = {}) {
  const session = { id: sid, name: 'Разбор', state: 'idle', profile: 'yan', model: 'sonnet', ...o.session };
  const client = {
    cmd: async (f: Record<string, unknown>) => ({ ok: true, data: f['type'] === 'cmd:session.list' ? { sessions: [session] } : {} }),
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    profiles: o.profiles ?? [yan, zai], models: [], features: o.features ?? [],
  };
  return new LiveSource(client, { env: 'vps' });
}

describe('композер существующей сессии (живой режим): «аккаунт · модель», усилие, режим', () => {
  it('слева — пикеры: «Claude · подписка · sonnet» (модель сессии узнана в списке аккаунта по псевдониму), «по умолчанию» (усилие модели), «Спрашивать» (режим из сводки); data-атрибуты — текущие значения', async () => {
    const source = live({ session: { permissionMode: 'default' } });
    await source.start();
    const html = txt(renderToString(<ConsoleProvider live={source}><Composer mode="session" /></ConsoleProvider>));
    expect(html).toContain('data-live="session-pickers" data-account="yan" data-model="sonnet" data-effort="" data-mode="default"');
    expect(html).toContain('aria-label="Аккаунт и модель: Claude · подписка · sonnet"');
    expect(html).toMatch(/data-live="pick-effort"[^>]*aria-label="Усилие: по умолчанию"/);
    expect(html).toMatch(/data-live="pick-mode"[^>]*aria-label="Режим: Спрашивать"/);
    expect(html).toContain('Claude · подписка · sonnet');
    // прежней подписи-текста «yan · sonnet» нет — её заменил пикер
    expect(html).not.toContain('style="font-size:13px;padding:0 4px"');
  });
  it('усилия нет (модель без сведений и без effortFallback) — пикера усилия нет; модель с усилием и сводка с режимом «Правки без спроса» — подписи следуют', async () => {
    const noEffort: ProfileInfo = { name: 'x', model: 'foo' };
    const source = live({ profiles: [noEffort], session: { profile: 'x', model: 'foo', permissionMode: 'acceptEdits', effort: 'high' } });
    await source.start();
    const html = txt(renderToString(<ConsoleProvider live={source}><Composer mode="session" /></ConsoleProvider>));
    expect(html).not.toContain('data-live="pick-effort"');
    expect(html).toContain('aria-label="Режим: Правки без спроса"');
    // усилие сессии «high» у модели без уровней — в data-атрибуте, но пикера нет
    expect(html).toContain('data-effort="high"');
  });
});

describe('композер «новой сессии» (живой режим): модель · аккаунт, усилие и режим', () => {
  it('рядом с выбором модели — пикер режима («Правки без спроса» — умолчание аккаунта); усилие появляется, только когда модель выбрана (уровни её модели — на стенде)', async () => {
    search = '?view=new';
    const source = live();
    await source.start();
    const html = txt(renderToString(<ConsoleProvider live={source}><Composer mode="draft" /></ConsoleProvider>));
    expect(html).toContain('data-pick="model"');
    expect(html).toContain('По умолчанию');
    expect(html).not.toContain('data-live="pick-effort"'); // модель не выбрана — усилие нечего предлагать
    expect(html).toMatch(/data-live="pick-mode"[^>]*aria-label="Режим: Правки без спроса"/);
  });
});

describe('среда приложения — вверху сайдбара', () => {
  const envs = encodeURIComponent(JSON.stringify([{ id: 'local', name: 'Этот компьютер', ui: 'new', local: true }, { id: 'c-vps', name: 'Полигон', ui: 'old', blocked: true, product: 'beta' }]));
  it('список из адреса (envs=…) — строка «Этот компьютер ▾» с иконкой ноутбука, data-env — id из conn; без envs (телефон, стенд) — строки нет', async () => {
    search = `?view=session&id=${sid}&bridge=local&conn=local&envs=${envs}`;
    const source = live();
    await source.start();
    const html = txt(renderToString(<ConsoleProvider live={source}><Sidebar onHide={() => undefined} /></ConsoleProvider>));
    expect(html).toContain('class="side has-env"');
    expect(html).toMatch(/<div class="senv" data-live="env-pick" data-env="local"><button[^>]*aria-label="Среда: Этот компьютер"[^>]*><i class="ic ic-laptop" aria-hidden="true"><\/i><span class="pick-nm">Этот компьютер<\/span>/);
    search = `?view=session&id=${sid}`;
    const bare = txt(renderToString(<ConsoleProvider live={source}><Sidebar onHide={() => undefined} /></ConsoleProvider>));
    expect(bare).not.toContain('data-live="env-pick"');
    expect(bare).toContain('class="side"');
  });
  it('пометка и иконка среды: «без портов — старый интерфейс» у заблокированной, «v2» у сервера v2; ноутбук — у локальной', () => {
    expect(envNote({ id: 'a', name: 'a', ui: 'old', blocked: true })).toBe('без портов — старый интерфейс');
    expect(envNote({ id: 'b', name: 'b', ui: 'new', product: 'v2' })).toBe('v2');
    expect(envNote({ id: 'c', name: 'c', ui: 'new', product: 'v2', local: true })).toBeNull();
    expect(envNote({ id: 'd', name: 'd', ui: 'new' })).toBeNull();
    expect(envIcon({ id: 'a', name: 'a', ui: 'new', local: true })).toBe('laptop');
    expect(envIcon({ id: 'b', name: 'b', ui: 'new' })).toBe('server');
  });
});
