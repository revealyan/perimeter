import { describe, expect, it } from 'vitest';
import { PROVIDERS, capabilityDiff, has, providerOf } from './providers';

describe('провайдеры агента', () => {
  it('нет поля или незнакомое значение — Claude Code (сессии со старого supervisor)', () => {
    expect(providerOf(undefined).id).toBe('claude');
    expect(providerOf(null).id).toBe('claude');
    expect(providerOf('нет-такого' as never).id).toBe('claude');
    expect(providerOf('codex')).toBe(PROVIDERS.codex);
  });

  it('готовое описание принимается как есть: слоту можно передать и id, и ProviderInfo (30.11: объект через id терялся → Claude)', () => {
    expect(providerOf(PROVIDERS.codex)).toBe(PROVIDERS.codex);
    expect(providerOf({ id: 'нет-такого' } as never).id).toBe('claude');
    expect(has(PROVIDERS.codex, 'contextBreakdown')).toBe(false);
  });

  it('детализация контекста есть только у Claude; заполнение и ручное сжатие — у обоих', () => {
    expect(has('claude', 'contextBreakdown')).toBe(true);
    expect(has('codex', 'contextBreakdown')).toBe(false);
    expect(has('codex', 'contextUsage')).toBe(true);
    expect(has('codex', 'compactNow')).toBe(true);
    expect(has('codex', 'compactWindow')).toBe(false);
    expect(has('codex', 'cost')).toBe(false);
    expect(has(undefined, 'contextUsage')).toBe(true);
  });

  it('таблица расхождений: ровно те возможности, где провайдеры разные', () => {
    const diff = capabilityDiff().filter((d) => d.claude !== d.codex).map((d) => d.cap);
    expect(diff).toEqual(['contextBreakdown', 'compactWindow', 'reasoning', 'effortFromProvider', 'permissions', 'turnDiff', 'cost']);
  });
});
