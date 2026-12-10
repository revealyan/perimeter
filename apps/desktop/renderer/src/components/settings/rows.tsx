// Строки настроек (10.12, владелец: «предусмотри, чтоб настройки хорошо вставали в будущем для некст фичей —
// допустим, голос: виспер настроить и т.п.»): карточка настройки — это список строк, каждая описана данными.
// Новая настройка будущих разделов («Голос»: модель распознавания, язык; «Уведомления» и т.п.) — ещё одна строка
// по этому образцу, без новой вёрстки. Значение применяется сразу при выборе.
import type { ReactNode } from 'react';
import { Select } from '../ds/kit';

export interface SelectRowSpec<V extends string> {
  label: string;
  hint: ReactNode;
  options: Array<{ value: V; label: string }>;
  disabled?: boolean;
}

/** Строка «подпись — выбор — подсказка». disabled — пока значения нет или менять нельзя. */
export function SelectRow<V extends string>({ spec, value, onChange, ariaLabel, disabled = spec.disabled }: {
  spec: SelectRowSpec<V>;
  value: V;
  onChange: (v: V) => void;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <label className="field">
      <span>{spec.label}</span>
      <Select ariaLabel={ariaLabel ?? spec.label} value={value} disabled={disabled} onChange={(v) => onChange(v as V)}>
        {spec.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
      <span className="dim field-hint">{spec.hint}</span>
    </label>
  );
}
