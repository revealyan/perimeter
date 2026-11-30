// Слот компонента по провайдеру: специфичная реализация → общая → ничего (компонент скрыт). Так «Контекст» у Claude
// показывает разбивку по категориям, у Codex — только заполнение, а у провайдера без общей реализации не показывается вовсе.
// Владелец 30.11: «по умолчанию специфический, а вообще общий, но общего может не быть».
import type { ComponentType } from 'react';
import { providerOf, type ProviderId, type ProviderInfo } from './providers';

export interface SlotVariants<P> {
  /** общая реализация — для любого провайдера */
  generic?: ComponentType<P>;
  /** реализации под провайдера; важнее общей */
  byProvider?: Partial<Record<ProviderId, ComponentType<P>>>;
}

/** Что рисовать для этого провайдера: null — у слота нет ни своей, ни общей реализации. */
export function resolveSlot<P>(v: SlotVariants<P>, provider: ProviderInfo | ProviderId | null | undefined): ComponentType<P> | null {
  const id = providerOf(provider).id;
  return v.byProvider?.[id] ?? v.generic ?? null;
}

/** Пропсы слота: реализация + провайдер + пропсы самого компонента. */
export type SlotProps<P> = { variants: SlotVariants<P>; provider: ProviderInfo | ProviderId | null | undefined } & Omit<P, 'variants' | 'provider'>;

export function ProviderSlot<P extends object>({ variants, provider, ...rest }: SlotProps<P>) {
  const info = providerOf(provider);
  const C = resolveSlot(variants, info);
  if (!C) return null;
  // реализация всегда получает самого провайдера (ProviderInfo): ей нужны его возможности и имя
  return <C {...({ ...(rest as object), provider: info } as P)} />;
}
