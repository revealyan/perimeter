// QR ссылки спаривания: что нарисовано, то и читается — декодером, независимым от кодировщика.
import { describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import { newPairSecret, pairLinkUrl } from '@perimeter/protocol';
import { qrGrid, qrRaster } from './qr';

const decode = (text: string, o?: { quiet?: number; scale?: number }): string | null => {
  const img = qrRaster(qrGrid(text), o);
  return jsQR(img.data, img.width, img.height)?.data ?? null;
};

describe('QR ссылки спаривания', () => {
  it('ссылка спаривания читается обратно: домен, pairId и секрет — те же', () => {
    const url = pairLinkUrl('https://perimeter.pp.yan.dev', '6f1c2d3e-aaaa-4bbb-8ccc-1234567890ab', newPairSecret());
    expect(decode(url)).toBe(url);
    expect(decode(url, { quiet: 2, scale: 2 })).toBe(url);
    expect(qrGrid(url).size).toBeGreaterThanOrEqual(29); // версия 3 и выше: ссылка длинная
  });

  it('кириллический домен, длинные значения и пустой текст — кодируются и читаются', () => {
    const long = pairLinkUrl('https://периметр.рф', 'x'.repeat(80), 'y'.repeat(43));
    expect(decode(long)).toBe(long);
    expect(decode('')).toBe('');
    expect(decode('привет')).toBe('привет');
    // разный текст — разная сетка
    expect(qrGrid('a').size).toBe(qrGrid('b').size);
    const a = qrGrid('a'); const b = qrGrid('b');
    let same = 0;
    for (let r = 0; r < a.size; r++) for (let c = 0; c < a.size; c++) if (a.dark(r, c) === b.dark(r, c)) same++;
    expect(same).toBeLessThan(a.size * a.size);
  });

  it('растровая картинка: белое поле вокруг, тёмные модули квадратом', () => {
    const g = { size: 2, dark: (r: number, c: number) => r === c };
    const img = qrRaster(g, { quiet: 1, scale: 2 });
    expect([img.width, img.height]).toEqual([8, 8]);
    const px = (x: number, y: number): number => img.data[(y * 8 + x) * 4]!;
    expect(px(0, 0)).toBe(255); // тихая зона
    expect(px(2, 2)).toBe(0); // модуль (0,0)
    expect(px(3, 3)).toBe(0);
    expect(px(4, 2)).toBe(255); // модуль (0,1) — светлый
    expect(px(7, 7)).toBe(255);
  });
});
