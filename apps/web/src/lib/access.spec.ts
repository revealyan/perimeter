import { describe, expect, it } from 'vitest';
import { accessLabel, ago, mmss, pairFailureText, publicHubUrl, rightsLabel } from './access';

describe('подписи доступа', () => {
  it('права словами', () => {
    expect(rightsLabel(['read', 'write', 'perm'])).toBe('Разрешение, запись и чтение');
    expect(rightsLabel(['read'])).toBe('Только чтение');
    expect(rightsLabel(['read', 'perm'])).toBe('Разрешение и чтение');
    expect(rightsLabel(['read', 'write'])).toBe('Запись и чтение');
    expect(rightsLabel(['read', 'write', 'perm', 'admin'])).toBe('Все права');
    expect(rightsLabel([])).toBe('Без прав');
  });
  it('сколько прошло', () => {
    expect(ago(undefined)).toBe('—');
    expect(ago(1_000_000, 1_000_000 + 59_000)).toBe('сейчас');
    expect(ago(1_000_000, 1_000_000 + 5 * 60_000)).toBe('5 мин');
    expect(ago(1_000_000, 1_000_000 + 2 * 3_600_000)).toBe('2 ч');
    expect(ago(1_000_000, 1_000_000 + 3 * 86_400_000)).toBe('3 дн');
    expect(ago(2_000_000, 1_000_000)).toBe('сейчас'); // часы ушли назад — не «−1 мин»
  });
  it('состояние входа и адрес хаба', () => {
    expect(accessLabel('ready')).toEqual({ text: 'вошёл по ключу', ok: true });
    expect(accessLabel('revoked').ok).toBe(false);
    expect(publicHubUrl({ protocol: 'https:', host: 'perimeter.example' })).toBe('wss://perimeter.example/ws');
    expect(publicHubUrl({ protocol: 'http:', host: 'localhost:8443' })).toBe('ws://localhost:8443/ws');
    expect(mmss(272_000)).toBe('4:32');
    expect(mmss(-5)).toBe('0:00');
  });
  it('почему спаривание не вышло — словами, по коду сервера', () => {
    expect(pairFailureText('PAIR_NOT_FOUND').title).toBe('Ссылка устарела или отменена');
    expect(pairFailureText('PAIR_TAKEN').text).toContain('отмените спаривание');
    expect(pairFailureText('UNAUTHORIZED').text).toContain('заново');
    expect(pairFailureText('pair-failed').title).toBe('Подтверждения не было');
    expect(pairFailureText('SCHEMA', 'сервер ответил не о том').text).toContain('сервер ответил не о том');
    expect(pairFailureText('UNKNOWN').title).toBe('Спаривание не удалось');
  });
});
