// Обе реализации «Контекста» рендерятся целиком: у Claude — разбивка и окно автокомпакта, у Codex — только общее.
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CtxView } from '../../lib/toolFormat';
import type { SessionView, SupervisorClient } from '../../supervisor';
import { ProviderSlot, type SlotProps } from '../../lib/providerSlot';
import { providerOf } from '../../lib/providers';
import { CONTEXT_USAGE, type ContextUsageProps } from './ContextUsage';

const session = (o: object = {}) => ({ id: 's1', name: 'сессия', state: 'idle', profile: 'zai', items: [], permissions: [], printing: null, lastActivity: 0, compactWindow: undefined, ...o }) as unknown as SessionView;
const client = { status: 'live', profiles: [{ name: 'zai' }], compact: () => undefined, setSessionSettings: async () => true } as unknown as SupervisorClient;
const Slot = ProviderSlot as ComponentType<SlotProps<ContextUsageProps>>;
const ctx = { pct: 48, used: 402_100, max: 1_000_000, parts: [{ name: 'история', kind: 'used', tokens: 345_000 }] } as unknown as CtxView;

describe('«Контекст» по провайдеру', () => {
  it('Claude: заполнение, сжать, разбивка и окно автокомпакта', () => {
    const html = renderToStaticMarkup(createElement(Slot, { variants: CONTEXT_USAGE, provider: 'claude', session: session({ autoCompact: { source: 'model', window: 400_000, inherited: { source: 'model', window: 400_000 } } }), client, ctx }));
    expect(html).toContain('Сжать контекст сейчас');
    expect(html).toContain('Автокомпакт');
    expect(html).toContain('история');
    expect(html).toContain('Claude Code');
  });

  it('Codex: заполнение и сжать, без разбивки и без окна автокомпакта', () => {
    const html = renderToStaticMarkup(createElement(Slot, { variants: CONTEXT_USAGE, provider: 'codex', session: session({ provider: 'codex' }), client, ctx }));
    expect(html).toContain('Сжать контекст сейчас');
    expect(html).not.toContain('Автокомпакт');
    expect(html).not.toContain('история');
    expect(html).toContain('Codex');
  });

  it('провайдер — готовым описанием (как передаёт вкладка), не только id', () => {
    const html = renderToStaticMarkup(createElement(Slot, { variants: CONTEXT_USAGE, provider: providerOf('codex'), session: session({ provider: 'codex' }), client, ctx }));
    expect(html).not.toContain('Автокомпакт');
    expect(html).toContain('Codex');
  });

  it('без данных контекста — честная записка, не пустота', () => {
    const html = renderToStaticMarkup(createElement(Slot, { variants: CONTEXT_USAGE, provider: 'codex', session: session(), client, ctx: null }));
    expect(html).toContain('Появится, когда процесс сессии запущен');
  });
});
