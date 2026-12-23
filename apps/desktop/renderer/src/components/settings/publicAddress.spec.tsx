// Блок «Публичный адрес» на странице сервера (23.12): карточки «Публичный адрес» (Caddy: включить/статус/выключить) и
// «Вебхук GitHub» (URL и секрет один раз, события, сессия, отписать, сменить секрет, инструкция) — рендер в строку.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../../supervisor';

beforeAll(() => {
  vi.stubGlobal('window', { perimeterIPC: undefined });
  const mem = new Map<string, string>([['perimeter:dev-connections', '[]']]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
});

const load = async () => await import('./PublicAddress');
const sid = '11111111-1111-4111-8111-111111111111';
const sessions = [{ id: sid, name: 'разработка', state: 'idle', needs: null }, { id: '22222222-2222-4333-8444-555555555555', name: 'релизы', state: 'idle', needs: null }] as unknown as SessionView[];

describe('карточка «Публичный адрес»', () => {
  it('выключен: форма — свой домен, кнопки «Включить» и «Автоматический адрес» с адресом; без supervisor — подсказка', async () => {
    const { PublicAddressCard, probeLabel } = await load();
    const html = renderToString(<PublicAddressCard st={{ ok: true, publicDomain: '', caddy: false, caddyActive: 'inactive', managed: true, plan: 'ok' }} sslip="a1b2c3.185.119.17.62.sslip.io" probe={null} busy="" onEnable={() => undefined} onDisable={() => undefined} />);
    expect(html).toContain('data-live="public-address-card" data-on="false"');
    expect(html).toContain('aria-label="Свой домен"');
    expect(html).toContain('aria-label="Включить с доменом"');
    expect(html).toContain('Автоматический адрес');
    expect(html).toContain('a1b2c3.185.119.17.62.sslip.io');
    expect(html).not.toContain('Выключить');
    const unmanaged = renderToString(<PublicAddressCard st={{ ok: true, publicDomain: '', managed: false, plan: 'install' }} sslip="" probe={null} busy="" onEnable={() => undefined} />);
    expect(unmanaged).toContain('сначала установите supervisor');
    // без Electron (стенд) карточки нет — статус установщика доступен только из приложения
    expect(renderToString(<PublicAddressCard st={null} sslip="" probe={null} busy="" ipc={false} />)).toBe('');
    // слова по коду ответа
    expect(probeLabel(null).text).toBe('не проверял');
    expect(probeLabel({ ok: true, status: 405 })).toMatchObject({ tone: 'ok', text: 'отвечает (слушатель на месте)' });
    expect(probeLabel({ ok: true, status: 404 }).text).toContain('без подписки');
    expect(probeLabel({ ok: false, status: 502 })).toMatchObject({ tone: 'err', text: expect.stringContaining('Caddy не достучался') });
    expect(probeLabel({ ok: false, error: 'таймаут' })).toMatchObject({ tone: 'err', text: 'не отвечает: таймаут' });
  });

  it('включён: адрес, «отвечает», служба Caddy не активна — предупреждение; «Другой домен», «Выключить»; без ipc — ничего', async () => {
    const { PublicAddressCard } = await load();
    const html = renderToString(<PublicAddressCard st={{ ok: true, publicDomain: 'perimeter.example', publicPort: 8797, caddy: true, caddyActive: 'active', managed: true, plan: 'ok' }} sslip="x" probe={{ ok: true, status: 405 }} busy="" onEnable={() => undefined} onDisable={() => undefined} onRefresh={() => undefined} result={{ ok: true, text: 'Готово: https://perimeter.example' }} />);
    expect(html).toContain('data-on="true"');
    expect(html).toContain('<b class="mono">https://perimeter.example</b>');
    expect(html).toContain('слушатель вебхуков 127.0.0.1:');
    expect(html).toContain('Caddy работает');
    expect(html).toContain('отвечает (слушатель на месте)');
    expect(html).toContain('aria-label="Другой домен"');
    expect(html).toContain('>Выключить<');
    expect(html).not.toContain('aria-label="Свой домен"');
    expect(html).toContain('Готово: https://perimeter.example');
    expect(html).not.toContain('служба Caddy');
    const dead = renderToString(<PublicAddressCard st={{ ok: true, publicDomain: 'perimeter.example', caddy: true, caddyActive: 'failed', managed: true, plan: 'ok' }} sslip="" probe={{ ok: false, status: 502 }} busy="disable" onDisable={() => undefined} />);
    expect(dead).toContain('служба Caddy failed');
    expect(dead).toContain('не отвечает: HTTP 502');
    expect(dead).toContain('Выключаю…');
    // статус не получен — словами
    const bad = renderToString(<PublicAddressCard st={{ ok: false, message: 'нет связи' }} sslip="" probe={null} busy="" />);
    expect(bad).toContain('нет связи');
  });
});

describe('карточка «Вебхук GitHub»', () => {
  it('сервер без возможности — «На сервере нет вебхука»; без связи — «нет связи»', async () => {
    const { GithubHookCard } = await load();
    expect(renderToString(<GithubHookCard hook={undefined} events={[]} secret={null} sessions={[]} session="" busy="" publicUrl="" noPublic={false} supported={false} />)).toContain('На сервере нет вебхука');
    expect(renderToString(<GithubHookCard hook={undefined} events={[]} secret={null} sessions={[]} session="" busy="" publicUrl="" noPublic={false} supported={false} offline />)).toContain('Нет связи с сервером');
  });

  it('без подписки: сессия, пять чекбоксов, «Подписать», предупреждение без публичного адреса; URL — от публичного адреса', async () => {
    const { GithubHookCard, GITHUB_EVENTS_LINE } = await load();
    const html = renderToString(<GithubHookCard hook={null} events={['push', 'release']} secret={null} sessions={sessions} session={sid} busy="" publicUrl="https://perimeter.example/hooks/github" noPublic onSubscribe={() => undefined} onSelectSession={() => undefined} onChangeEvents={() => undefined} />);
    expect(html).toContain('data-supported="true" data-subscribed="false" data-url="https://perimeter.example/hooks/github"');
    expect(html).toContain('aria-label="Сессия для событий GitHub"');
    expect(html).toContain('<option value="11111111-1111-4111-8111-111111111111" selected="">разработка</option>');
    expect(html.match(/type="checkbox"/g)).toHaveLength(5);
    expect(html.match(/checked=""/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Подписать"');
    expect(html).toContain('Публичный адрес не включён — GitHub некуда слать');
    expect(html).toContain('Payload URL');
    expect(html).toContain('application/json');
    expect(html).toContain('https://perimeter.example/hooks/github');
    expect(html).toContain(GITHUB_EVENTS_LINE);
    expect(html).not.toContain('Отписать');
    // сессий нет — подписать нельзя
    const empty = renderToString(<GithubHookCard hook={null} events={[]} secret={null} sessions={[]} session="" busy="" publicUrl="" noPublic={false} onSubscribe={() => undefined} />);
    expect(empty).toContain('нет сессий</option>');
    expect(empty).toContain('<button type="button" class="btn primary sm" disabled="" aria-label="Подписать">Подписать</button>');
  });

  it('подписка: URL и кнопки «Скопировать URL»/«Скопировать секрет» (секрет показан один раз), ping «GitHub на связи», сессия, «Сохранить события», «Сменить секрет», «Отписать»; без секрета — «задан (не показывается)»', async () => {
    const { GithubHookCard } = await load();
    const hook = { url: 'https://perimeter.example/hooks/github', events: ['push' as const], secretConfigured: true, sessionId: sid, pingedAt: new Date('2026-12-23T12:03:00').getTime() };
    const html = renderToString(<GithubHookCard hook={hook} events={['push']} secret={'S'.repeat(43)} sessions={sessions} session={sid} pingHint="Вебхук создан" busy="" publicUrl="" noPublic={false} onSubscribe={() => undefined} onUnsubscribe={() => undefined} onRotate={() => undefined} onRefresh={() => undefined} onChangeEvents={() => undefined} />);
    expect(html).toContain('data-subscribed="true" data-url="https://perimeter.example/hooks/github" data-pinged="true"');
    expect(html).toContain('aria-label="Скопировать URL"');
    expect(html).toContain('aria-label="Скопировать секрет"');
    expect(html).toContain(`<b class="mono" data-secret="shown">${'S'.repeat(43)}</b>`);
    expect(html).toContain('Секрет показан только сейчас');
    expect(html).toContain('GitHub на связи');
    expect(html).toContain('12:03');
    expect(html).toContain('<span>разработка</span>');
    expect(html).toContain('Сохранить события');
    expect(html).toContain('Сменить секрет');
    expect(html).toContain('Отписать');
    expect(html).toContain('Вебхук создан');
    const noSecret = renderToString(<GithubHookCard hook={{ ...hook, pingedAt: undefined, sessionId: 'gone' }} events={['push']} secret={null} sessions={sessions} session={sid} busy="rotate" publicUrl="" noPublic={false} onRotate={() => undefined} />);
    expect(noSecret).toContain('задан — не показывается');
    expect(noSecret).toContain('ждём ping');
    expect(noSecret).toContain('сессия удалена — отпишитесь и подпишите другую');
    expect(noSecret).toContain('Меняю…');
    expect(noSecret).not.toContain('data-secret="shown"');
  });
});
