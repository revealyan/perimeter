// Текст с инлайн-кодом: фразы в ⟨…⟩ становятся пилюлями `code.inl`; `plain` — обратно в строку.
import type { InlinePart } from '../data/types';

export const rich = (...paragraphs: string[]): InlinePart[][] =>
  paragraphs.map((p) => p.split(/(⟨[^⟩]+⟩)/g).filter((s) => s !== '').map((s) => (s.startsWith('⟨') ? { code: s.slice(1, -1) } : s)));

export const plain = (parts: InlinePart[]): string => parts.map((p) => (typeof p === 'string' ? p : p.code)).join('');
