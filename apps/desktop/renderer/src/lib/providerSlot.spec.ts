// Слот компонента по провайдеру: специфичная реализация → общая → ничего.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProviderSlot, resolveSlot, type SlotVariants } from './providerSlot';

interface P { x: number }
const Generic = ({ x }: P) => createElement('p', { 'data-c': 'generic' }, String(x));
const ForClaude = ({ x }: P) => createElement('p', { 'data-c': 'claude' }, String(x));
const OnlyCodex = ({ x }: P) => createElement('p', { 'data-c': 'codex' }, String(x));

describe('слот по провайдеру', () => {
  it('специфичная важнее общей; без своей — общая', () => {
    const v: SlotVariants<P> = { generic: Generic, byProvider: { claude: ForClaude } };
    expect(resolveSlot(v, 'claude')).toBe(ForClaude);
    expect(resolveSlot(v, 'codex')).toBe(Generic);
    expect(resolveSlot(v, undefined)).toBe(ForClaude); // нет провайдера — это Claude
  });

  it('общей может не быть: чужой провайдер ничего не увидит', () => {
    const v: SlotVariants<P> = { byProvider: { codex: OnlyCodex } };
    expect(resolveSlot(v, 'codex')).toBe(OnlyCodex);
    expect(resolveSlot(v, 'claude')).toBeNull();
    expect(resolveSlot({}, 'codex')).toBeNull();
  });

  it('рендер: рисуется нужная реализация либо ничего', () => {
    const variants: SlotVariants<P> = { generic: Generic, byProvider: { claude: ForClaude } };
    expect(renderToStaticMarkup(createElement(ProviderSlot<P>, { variants, provider: 'claude', x: 1 }))).toContain('data-c="claude"');
    expect(renderToStaticMarkup(createElement(ProviderSlot<P>, { variants, provider: 'codex', x: 2 }))).toContain('data-c="generic"');
    expect(renderToStaticMarkup(createElement(ProviderSlot<P>, { variants: { byProvider: { codex: OnlyCodex } }, provider: 'claude', x: 3 }))).toBe('');
  });
});
