// Экран входа и страница спаривания: слова и действия на месте в каждом состоянии (рендер в строку — без браузера).
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AccessGate } from './AccessGate';
import { PairPage } from './PairPage';

describe('экран входа', () => {
  it('не спарен: что делать и «Повторить»; без «Забыть ключ» — ключа нет', () => {
    const html = renderToString(<AccessGate access="no-key" onRetry={() => undefined} onForget={() => undefined} />);
    expect(html).toContain('Этот браузер ещё не спарен');
    expect(html).toContain('Спарить по QR');
    expect(html).toMatch(/<button[^>]*>Повторить<\/button>/);
    expect(html).not.toContain('Забыть ключ');
    expect(html).toContain('role="alert"');
    // приложение с экрана «Домой» на iPhone хранит данные отдельно от Safari: ему — вставить ссылку спаривания
    expect(html).toContain('Спарить по ссылке');
    expect(html).toContain('aria-label="Ссылка для спаривания"');
  });
  it('ссылка спаривания — только этого сервера, путь /pair, билет и секрет во фрагменте', async () => {
    vi.stubGlobal('location', { origin: 'https://perimeter.test', href: 'https://perimeter.test/' });
    const { isPairLink } = await import('./AccessGate');
    expect(isPairLink(`${location.origin}/pair#p=abc&s=def`)).toBe(true);
    expect(isPairLink(`${location.origin}/pair#s=def&p=abc`)).toBe(true);
    expect(isPairLink('https://other.example/pair#p=abc&s=def')).toBe(false);
    expect(isPairLink(`${location.origin}/#p=abc&s=def`)).toBe(false);
    expect(isPairLink(`${location.origin}/pair#p=abc`)).toBe(false);
    expect(isPairLink('не ссылка')).toBe(false);
  });
  it('ключ не принят и устройство отозвано: повторить или забыть ключ', () => {
    for (const [access, title] of [['unauthorized', 'Ключ не принят'], ['revoked', 'Устройство отозвано']] as const) {
      const html = renderToString(<AccessGate access={access} onRetry={() => undefined} onForget={() => undefined} />);
      expect(html).toContain(title);
      expect(html).toMatch(/<button[^>]*>Повторить<\/button>/);
      expect(html).toMatch(/<button[^>]*>Забыть ключ на этом устройстве<\/button>/);
      expect(html).toContain(`data-access="${access}"`);
    }
  });
});

describe('страница спаривания', () => {
  const link = '#p=6f1c2d3e-aaaa-4bbb-8ccc-1234567890ab&s=abcdefghijklmnopqrstuvwxyzABCDEFG1234567890abc';

  it('без ссылки — «Ссылка неполная» без «Повторить»: перезагрузка не поможет', () => {
    const html = renderToString(<PairPage hash="" host="perimeter.example" ua="Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Mobile/15E148 Safari/604.1" />);
    expect(html).toContain('Ссылка неполная');
    expect(html).toContain('Спарить по QR');
    expect(html).not.toContain('Повторить');
    expect(html).toContain('Открыть пульт');
  });
  it('по ссылке — имя устройства по умолчанию и «Получить код»; секрет в текст страницы не попадает', () => {
    const html = renderToString(<PairPage hash={link} host="perimeter.example" ua="Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Mobile/15E148 Safari/604.1" />);
    expect(html).toContain('Спаривание с Perimeter');
    expect(html).toContain('perimeter.example');
    expect(html).toContain('value="Телефон · PWA"');
    expect(html).toMatch(/<button[^>]*>Получить код<\/button>/);
    expect(html).not.toContain('abcdefghijklmnopqrstuvwxyzABCDEFG');
    expect(html).toContain('data-phase="name"');
    const desktop = renderToString(<PairPage hash={link} host="h" ua="curl/8" />);
    expect(desktop).toContain('value="Этот браузер"');
  });
  it('фрагмент без пары pairId+секрет — тоже неполная ссылка', () => {
    expect(renderToString(<PairPage hash="#p=only" host="h" ua="curl/8" />)).toContain('Ссылка неполная');
  });
});
