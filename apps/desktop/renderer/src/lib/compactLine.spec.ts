import { describe, expect, it } from 'vitest';
import { compactLine, compactingText, shortTokens } from './compactLine';

describe('строка «Контекст сжат»', () => {
  it('числа коротко: тысячи с одним знаком до 100K, дальше без дроби, миллионы с запятой', () => {
    expect([2569, 17_826, 100_000, 965_149, 1_200_000, 1_000_000, 900].map(shortTokens)).toEqual(['2,6K', '17,8K', '100K', '965K', '1,2M', '1M', '900']);
  });

  it('руками: было → стало, сколько освободилось, за сколько', () => {
    expect(compactLine({ trigger: 'manual', preTokens: 965_149, postTokens: 17_826, durationMs: 115_852 })).toEqual({
      tone: 'ok', title: 'Контекст сжат', meta: '965K → 17,8K · минус 98% · 1:55', summary: null, error: null,
    });
    // само (у окна автокомпакта): без длительности, после может не быть
    expect(compactLine({ trigger: 'auto', preTokens: 190_000 })).toMatchObject({ title: 'Контекст сжат сам — подошёл к окну автокомпакта', meta: 'было 190K' });
    expect(compactLine({ preTokens: 100_000, postTokens: 150_000 }).meta).toBe('100K → 150K'); // стало больше — «минус» не врём
  });

  it('изложение — текстом, пустое — null; не вышло — тон ошибки и текст ошибки', () => {
    expect(compactLine({ preTokens: 10, summary: '1. План' }).summary).toBe('1. План');
    expect(compactLine({ preTokens: 10, summary: '  ' }).summary).toBeNull();
    expect(compactLine({ failed: true, error: 'overloaded' })).toEqual({ tone: 'bad', title: 'Сжатие контекста не вышло', meta: '', summary: null, error: 'overloaded' });
    expect(compactLine({ failed: true }).error).toBeNull();
  });

  it('строка активности пока сжимается: первые секунды без таймера, дальше — сколько уже', () => {
    expect(compactingText(1000, 2500)).toBe('сжимаю контекст…');
    expect(compactingText(1000, 1000 + 72_000)).toBe('сжимаю контекст… 1:12');
  });
});
