// Браузер на сервере (Э3-3): чистые функции карточки — адресная строка, вписывание кадра, масштаб «кадр → контейнер»
// (клик по картинке → координаты страницы), модификаторы и клавиши CDP, колесо, размер окна из контейнера.
import { describe, expect, it } from 'vitest';
import { rbInputSchema } from '@perimeter/protocol';
import { cdpButton, cdpModifiers, fitFrame, keyInput, rbAddress, rbDisplayUrl, rbViewport, toFramePoint, wheelDelta } from './rbrowser';

describe('адресная строка', () => {
  it('адрес как есть (схему допишет сервер), localhost/IP/хост — без поиска, прочее — поиск; пусто — about:blank', () => {
    expect(rbAddress('example.com')).toBe('example.com');
    expect(rbAddress('localhost:5173/x')).toBe('localhost:5173/x');
    expect(rbAddress('127.0.0.1:8080')).toBe('127.0.0.1:8080');
    expect(rbAddress('https://a.b/c')).toBe('https://a.b/c');
    expect(rbAddress('about:blank')).toBe('about:blank');
    expect(rbAddress('')).toBe('about:blank');
    expect(rbAddress('  ')).toBe('about:blank');
    expect(rbAddress('как дела')).toBe(`https://duckduckgo.com/?q=${encodeURIComponent('как дела')}`);
    expect(rbAddress('что такое x y')).toContain('duckduckgo.com');
    expect(rbDisplayUrl('about:blank')).toBe('');
    expect(rbDisplayUrl('https://a.b')).toBe('https://a.b');
  });
});

describe('масштаб кадра', () => {
  it('кадр вписывается в контейнер без растяжения (уменьшается, не увеличивается); нулевой — 0×0', () => {
    expect(fitFrame({ w: 400, h: 300 }, { w: 1280, h: 800 })).toEqual({ w: 400, h: 250 });
    expect(fitFrame({ w: 2000, h: 2000 }, { w: 1280, h: 800 })).toEqual({ w: 1280, h: 800 });
    expect(fitFrame({ w: 0, h: 0 }, { w: 1280, h: 800 })).toEqual({ w: 0, h: 0 });
    expect(fitFrame({ w: 100, h: 100 }, { w: 0, h: 10 })).toEqual({ w: 0, h: 0 });
  });
  it('точка на картинке → координаты страницы: масштаб по осям отдельно, за краем — обрезается, округление', () => {
    const rect = { left: 100, top: 50, width: 400, height: 250 }; // кадр 1280×800 показан 400×250
    expect(toFramePoint({ x: 300, y: 175 }, rect, { w: 1280, h: 800 })).toEqual({ x: 640, y: 400 }); // центр → центр
    expect(toFramePoint({ x: 100, y: 50 }, rect, { w: 1280, h: 800 })).toEqual({ x: 0, y: 0 });
    expect(toFramePoint({ x: 110, y: 55 }, rect, { w: 1280, h: 800 })).toEqual({ x: 32, y: 16 });
    expect(toFramePoint({ x: 0, y: 0 }, rect, { w: 1280, h: 800 })).toEqual({ x: 0, y: 0 }); // за краем — 0
    expect(toFramePoint({ x: 9999, y: 9999 }, rect, { w: 1280, h: 800 })).toEqual({ x: 1280, y: 800 });
    expect(toFramePoint({ x: 150, y: 75 }, { left: 100, top: 50, width: 0, height: 0 }, { w: 1280, h: 800 })).toEqual({ x: 50, y: 25 }); // без размера — 1:1
  });
});

describe('ввод CDP', () => {
  const base = { key: 'a', code: 'KeyA', keyCode: 65, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  it('модификаторы: Alt=1, Ctrl=2, Meta=4, Shift=8; кнопки мыши по номеру', () => {
    expect(cdpModifiers({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: true })).toBe(9);
    expect(cdpModifiers({ altKey: false, ctrlKey: true, metaKey: true, shiftKey: false })).toBe(6);
    expect(cdpButton(0)).toBe('left');
    expect(cdpButton(1)).toBe('middle');
    expect(cdpButton(2)).toBe('right');
    expect(cdpButton(3)).toBe('none');
  });
  it('клавиша: печатаемый символ (без Ctrl/Meta) — с text, Enter — с «\\r», сочетания — без text; Ctrl/Cmd+V — null (вставка — событием paste); всё — в форме rbInputSchema', () => {
    expect(keyInput(base, 'down')).toEqual({ kind: 'key', type: 'down', key: 'a', code: 'KeyA', text: 'a', keyCode: 65 });
    expect(keyInput({ ...base, key: 'Enter', code: 'Enter', keyCode: 13 }, 'down')).toEqual({ kind: 'key', type: 'down', key: 'Enter', code: 'Enter', text: '\r', keyCode: 13 });
    expect(keyInput({ ...base, key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 }, 'down')).toEqual({ kind: 'key', type: 'down', key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 });
    expect(keyInput({ ...base, key: 'A', ctrlKey: true }, 'up')).toEqual({ kind: 'key', type: 'up', key: 'A', code: 'KeyA', keyCode: 65, modifiers: 2 });
    expect((keyInput(base, 'up') as { text?: string }).text).toBeUndefined();
    expect(keyInput({ ...base, key: 'v', code: 'KeyV', ctrlKey: true }, 'down')).toBeNull();
    expect(keyInput({ ...base, key: 'v', code: 'KeyV', metaKey: true }, 'down')).toBeNull();
    expect(keyInput({ ...base, key: 'v', code: 'KeyV', ctrlKey: true, altKey: true }, 'down')).not.toBeNull();
    expect(keyInput({ ...base, key: 'x'.repeat(40), code: '', keyCode: 0 }, 'down')).toEqual({ kind: 'key', type: 'down', key: 'x'.repeat(32) });
    for (const k of [keyInput(base, 'down'), keyInput({ ...base, key: 'Enter', code: 'Enter', keyCode: 13 }, 'down'), keyInput({ ...base, ctrlKey: true }, 'down')]) rbInputSchema.parse(k);
  });
  it('колесо: пиксели как есть, строки (deltaMode 1) — ×16, страницы (2) — ×высота кадра', () => {
    expect(wheelDelta({ deltaX: 0, deltaY: -120, deltaMode: 0 }, 800)).toEqual({ deltaX: 0, deltaY: -120 });
    expect(wheelDelta({ deltaX: 1.5, deltaY: 3, deltaMode: 1 }, 800)).toEqual({ deltaX: 24, deltaY: 48 });
    expect(wheelDelta({ deltaX: 0, deltaY: -2, deltaMode: 2 }, 600)).toEqual({ deltaX: 0, deltaY: -1200 });
  });
  it('размер окна из контейнера — в пределах протокола (320–2560 × 240–1600), дробное — вниз', () => {
    expect(rbViewport(1440.7, 900.2)).toEqual({ width: 1440, height: 900 });
    expect(rbViewport(10, 10)).toEqual({ width: 320, height: 240 });
    expect(rbViewport(9999, 9999)).toEqual({ width: 2560, height: 1600 });
  });
});
