// Абзац с инлайн-кодом: фразы в ⟨…⟩ (см. data/mock.ts · rich) выводятся пилюлями `code.inl`.
import type { InlinePart } from '../data/types';

export function Rich({ parts }: { parts: InlinePart[] }) {
  return <>{parts.map((p, i) => (typeof p === 'string' ? p : <code key={i} className="inl">{p.code}</code>))}</>;
}
