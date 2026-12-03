// Картинка на весь экран (владелец 02.12: «картинки не смотрятся»): клик по вложению в ленте или результату Read —
// посмотреть; колесо — масштаб, двойной клик — вписать/2×, Esc или клик мимо — закрыть. Портал в body: лента не режет.
import { useEffect, useState, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

export function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    // Esc гасим на capture: у окна есть свои Esc (страницы настроек, уведомления) — они не должны сработать следом
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const zoom = (next: number) => setScale(Math.min(8, Math.max(0.2, Math.round(next * 100) / 100)));
  // мелкая картинка (иконка, схема) в натуральную величину — точка: открываем увеличенной до 2×, не более окна
  const onLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const el = e.currentTarget;
    if (!el.naturalWidth || !el.naturalHeight) return;
    const fit = Math.min((window.innerWidth * 0.96) / el.naturalWidth, (window.innerHeight * 0.92) / el.naturalHeight);
    if (fit > 1) zoom(Math.min(fit, 2));
  };
  return createPortal(
    <div className="lightbox" role="dialog" aria-label="Картинка" onClick={onClose} onWheel={(e) => { e.preventDefault(); zoom(scale * (e.deltaY < 0 ? 1.15 : 0.87)); }}>
      <img src={src} alt={alt} style={{ transform: `scale(${scale})` }} onLoad={onLoad} onClick={(e) => e.stopPropagation()} onDoubleClick={() => zoom(scale === 1 ? 2 : 1)} draggable={false} />
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="btn sm" onClick={() => zoom(1)} disabled={scale === 1}>вписать</button>
        <span className="dim mono">{Math.round(scale * 100)}%</span>
        <span className="dim">колесо — масштаб · Esc — закрыть</span>
        <button type="button" className="btn sm icon-only" onClick={onClose} aria-label="Закрыть"><Icon name="x" size={12} /></button>
      </div>
    </div>,
    document.body,
  );
}
