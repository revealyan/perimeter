// QR-код ссылки спаривания (§3.2): сетка модулей — общий код для пульта (рисует SVG) и серверного CLI pair (печатает в
// терминал). Кодировщик — qrcode-generator (MIT, чистый JS, работает и в браузере, и в Node); проверка — декодером jsQR
// в тестах пульта и на стенде: что нарисовано, то и читается.
import qrcode from 'qrcode-generator';

// Встроенный stringToBytes — латиница: кириллица превращалась в мусор (поймано тестом с декодером). Байтовый
// режим QR несёт UTF-8 — так читает любой телефон.
qrcode.stringToBytes = (s: string): number[] => Array.from(new TextEncoder().encode(s));

export interface QrGrid {
  /** сторона в модулях */
  size: number;
  dark(row: number, col: number): boolean;
}

/** Сетка QR (уровень коррекции M: ссылка читается и с экрана, снятого другой камерой). */
export function qrGrid(text: string): QrGrid {
  const q = qrcode(0, 'M');
  q.addData(text, 'Byte');
  q.make();
  const size = q.getModuleCount();
  return { size, dark: (row, col) => q.isDark(row, col) };
}

/** Сетка → RGBA с тихой зоной и масштабом: так QR видит камера (тест декодирует, стенд — сверяет с ссылкой). */
export function qrRaster(g: QrGrid, o: { quiet?: number; scale?: number } = {}): { width: number; height: number; data: Uint8ClampedArray } {
  const quiet = o.quiet ?? 4;
  const scale = o.scale ?? 4;
  const side = (g.size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let r = 0; r < g.size; r++) for (let c = 0; c < g.size; c++) {
    if (!g.dark(r, c)) continue;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const i = (((r + quiet) * scale + dy) * side + (c + quiet) * scale + dx) * 4;
      data[i] = 0; data[i + 1] = 0; data[i + 2] = 0;
    }
  }
  return { width: side, height: side, data };
}
