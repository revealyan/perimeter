// Серверный CLI pair (загрузка доступа с самого сервера): разбор аргументов и QR в терминале — чистые функции;
// вся церемония с настоящим хабом и внешним «телефоном» — packages/hub/scripts/e2e-pair.ts.
import { describe, expect, it } from 'vitest';
import { pairLinkUrl } from '@perimeter/protocol';
import { parseArgs, parseRights, qrAscii } from '../scripts/pair.js';

describe('pair: аргументы командной строки', () => {
  it('команда, флаги без значения и флаг со значением; имя — позиционное', () => {
    expect(parseArgs(['--json', 'devices'])).toEqual({ flags: new Set(['json']), values: new Map(), positional: ['devices'] });
    expect(parseArgs(['--json', 'revoke', 'ab12'])).toEqual({ flags: new Set(['json']), values: new Map(), positional: ['revoke', 'ab12'] });
    expect(parseArgs(['--json', '--yes', '--rights', 'read,perm', 'Телефон жены'])).toEqual({ flags: new Set(['json', 'yes']), values: new Map([['rights', 'read,perm']]), positional: ['Телефон жены'] });
    // команда распознаётся только первым словом: имя устройства «devices» вторым — остаётся именем
    expect(parseArgs(['--yes', 'link', 'devices']).positional).toEqual(['link', 'devices']);
  });
  it('флаг со значением без значения — ошибка', () => {
    expect(() => parseArgs(['--rights'])).toThrow('должно быть значение');
  });
});

describe('pair: права и QR', () => {
  it('права по умолчанию — чтение, запись, разрешение; admin не выдаётся; незнакомые — отказ', () => {
    expect(parseRights(undefined)).toEqual(['read', 'write', 'perm']);
    expect(parseRights('read')).toEqual(['read']);
    expect(parseRights('perm,read,perm')).toEqual(['perm', 'read']);
    expect(parseRights('admin')).toMatch(/admin/);
    expect(parseRights('root')).toMatch(/не знаю право/);
    expect(parseRights('')).toMatch(/пуст/);
  });
  it('QR в терминале: знак на модуль, полстроки на два модуля, тихая зона; тексты дают разные коды', () => {
    const a = qrAscii(pairLinkUrl('https://perimeter.example', 'p1', 's'.repeat(43)));
    const lines = a.split('\n');
    expect(lines.length).toBeLessThan(30);
    expect(lines.every((l) => l.length <= 56)).toBe(true); // помещается в окно ssh от 80 колонок
    expect(lines[0]).toBe('');
    expect(lines.at(-1)).toBe('');
    expect(a).toMatch(/^[█▀▄ \n]+$/);
    expect(qrAscii('другой текст')).not.toBe(a);
  });
});
