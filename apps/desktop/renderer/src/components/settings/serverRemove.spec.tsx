// Удаление сервера из настроек (13.12: «удалил периметр с velohost, а из настроек аккаунт не удалился»): после
// «Убрать Perimeter с сервера» — кнопка «Удалить подключение» здесь же; в «Параметрах подключения» — ссылка
// «удалить подключение» (её не было с 30.11: форму перенесли в страницу настроек без onRemoved). Рендер в строку.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

/** Хранилище подключений читает localStorage при импорте: в узле его нет — подставляем (только чтение). */
beforeAll(() => {
  const mem = new Map<string, string>([['perimeter:dev-connections', '[]']]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
});

const load = async (): Promise<typeof import('./ServersSettings') & typeof import('./ConnForm') & typeof import('../ServerUninstall')> => ({
  ...await import('./ServersSettings'), ...await import('./ConnForm'), ...await import('../ServerUninstall'),
});

const conn = (id: string, kind: 'local' | 'vps') => ({ id, name: id, kind, enabled: true, wsUrl: 'ws://127.0.0.1:8899', ...(kind === 'vps' ? { host: '185.119.17.62', user: 'yan' } : {}) });

describe('после удаления подключения выбирается следующий сервер', () => {
  it('первый из оставшихся; удалили единственный VPS — остаётся «Этот компьютер»; пусто — новый сервер', async () => {
    const { nextServerAfterRemove } = await load();
    expect(nextServerAfterRemove([conn('vps2', 'vps'), conn('local', 'local')])).toBe('vps2');
    expect(nextServerAfterRemove([conn('local', 'local')])).toBe('local');
    expect(nextServerAfterRemove([])).toBe('new');
  });
});

describe('удалить подключение — снова можно', () => {
  it('форма параметров показывает ссылку, только если странице есть что сделать после удаления', async () => {
    const { ConnForm } = await load();
    const vps = conn('vps1', 'vps') as Parameters<typeof ConnForm>[0]['conn'];
    const linked = renderToString(<ConnForm conn={vps} onSaved={() => undefined} onRemoved={() => undefined} />);
    const unlinked = renderToString(<ConnForm conn={vps} onSaved={() => undefined} />);
    expect(linked).toContain('удалить подключение');
    expect(unlinked).not.toContain('удалить подключение');
    expect(renderToString(<ConnForm onSaved={() => undefined} onRemoved={() => undefined} />)).not.toContain('удалить подключение'); // новый сервер удалять нечего
  });

  it('страница сервера передаёт форме и чистке колбэк удаления (без него ссылка не показывается)', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('./ServersSettings.tsx', import.meta.url), 'utf8');
    const form = src.split('\n').find((l) => l.includes('<ConnForm key={conn.id} conn={conn}')) ?? '';
    expect(form, form).toContain('onRemoved={onRemoved}');
    expect(src).toMatch(/<ServerUninstall conn=\{conn\} onRemoved=\{onRemoved\} \/>/);
    expect(src).toMatch(/onRemoved=\{\(\) => onSelect\(nextServerAfterRemove\(/);
  });
});

describe('после «Убрать Perimeter с сервера»', () => {
  it('слово «убран», подсказка про запись и кнопка «Удалить подключение» с именем сервера', async () => {
    const { UninstallDone } = await load();
    const html = renderToString(<UninstallDone conn={{ id: 'vps1', name: 'velohost', host: '185.119.17.62' }} busy={false} onRemove={() => undefined} />);
    expect(html).toContain('Perimeter убран с сервера');
    expect(html).toContain('185.119.17.62'); // SSR разделяет текст и подстановку комментарием — проверяем по частям
    expect(html).toContain('Запись о сервере осталась в настройках');
    expect(html).toMatch(/<button[^>]*aria-label="Удалить подключение «velohost»"[^>]*>Удалить подключение «velohost»<\/button>/);
    expect(html).toContain('role="status"');
    expect(renderToString(<UninstallDone conn={{ id: 'vps1', name: 'velohost' }} busy onRemove={() => undefined} />)).toMatch(/<button[^>]*disabled=""[^>]*>Удаляю…<\/button>/);
  });
});
