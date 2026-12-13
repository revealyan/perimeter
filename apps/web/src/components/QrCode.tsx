// QR-код как SVG из модулей: белая карточка, тёмные клетки, тихая зона внутри карточки.
import { useMemo } from 'react';
import { qrGrid } from '../lib/qr';

const QUIET = 2;

export function QrCode({ text, size = 196, label = 'QR-код' }: { text: string; size?: number; label?: string }) {
  const grid = useMemo(() => qrGrid(text), [text]);
  const cells = grid.size + QUIET * 2;
  const rects: React.ReactNode[] = [];
  for (let r = 0; r < grid.size; r++) for (let c = 0; c < grid.size; c++) {
    if (grid.dark(r, c)) rects.push(<rect key={`${r}:${c}`} x={c + QUIET} y={r + QUIET} width={1} height={1} />);
  }
  return (
    <svg className="qr" role="img" aria-label={label} data-qr-size={grid.size} data-qr-quiet={QUIET} viewBox={`0 0 ${cells} ${cells}`} width={size} height={size} shapeRendering="crispEdges">
      <rect width={cells} height={cells} fill="#fff" />
      <g fill="#0b0d14">{rects}</g>
    </svg>
  );
}
