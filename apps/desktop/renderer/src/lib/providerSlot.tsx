// Слот компонента по провайдеру: специфичная реализация → общая → ничего (компонент скрыт). Так «Контекст» у Claude
// показывает разбивку по категориям, у Codex — только заполнение, у провайдера без общей реализации не показывается вовсе.
// Владелец 30.11: «по умолчанию специфический, а вообще общий, но общего может не быть».
// Провайдера спрашиваем у сервера (harnessOf): hello.harnesses важнее таблицы; harnesses можно передать в слот.
import type { ComponentType } from 'react';
import type { HarnessInfo } from '@perimeter/protocol';
import { harnessOf, type HarnessSubject, type ProviderInfo } from './providers';

export interface SlotVariants<P> {
  /** общая реализация — для любого провайдера */
  generic?: ComponentType<P>;
  /** реализации под харнес (claude, codex, gemini, acp:<id>); важнее общей */
  byProvider?: Partial<Record<string, ComponentType<P>>>;
}

/** Что рисовать для этого провайдера: null — у слота нет ни своей, ни общей реализации. */
export function resolveSlot<P>(v: SlotVariants<P>, provider: HarnessSubject | ProviderInfo | string | null | undefined, harnesses?: readonly HarnessInfo[] | null): ComponentType<P> | null {
  const id = harnessOf(provider, harnesses).id;
  return v.byProvider?.[id] ?? v.generic ?? null;
}

/** Пропсы слота: реализация + провайдер + способности сервера + пропсы самого компонента. */
export type SlotProps<P> = { variants: SlotVariants<P>; provider: HarnessSubject | ProviderInfo | string | null | undefined; harnesses?: readonly HarnessInfo[] | null } & Omit<P, 'variants' | 'provider' | 'harnesses'>;

export function ProviderSlot<P extends object>({ variants, provider, harnesses, ...rest }: SlotProps<P>) {
  const info = harnessOf(provider, harnesses);
  const C = resolveSlot(variants, info, harnesses);
  if (!C) return null;
  // реализация всегда получает самого провайдера (ProviderInfo): ей нужны его возможности и имя
  return <C {...({ ...(rest as object), provider: info } as P)} />;
}
