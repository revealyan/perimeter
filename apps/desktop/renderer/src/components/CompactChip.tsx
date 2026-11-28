// Кнопка «авто 400K» в строке модели аккаунта: окно автокомпакта этой модели. Своё — подсвечено; без своего —
// каким запустится (окно аккаунта или «—»: решает Claude Code). Нажатие — выбор своего или возврат к наследуемому.
import { useState } from 'react';
import { compactOptions, inheritedLabel, type CompactEffective } from '../lib/compactWindow';
import { tokensLabel } from '../lib/outputLimit';

export function CompactChip({ value, above, disabled, modelName, onChange }: {
  /** своё окно модели (токены); нет — наследует */
  value: number | undefined;
  /** что достанется модели без своего окна: аккаунт или Claude Code */
  above: CompactEffective;
  disabled: boolean;
  modelName: string;
  onChange: (window: number | null) => void;
}) {
  const [edit, setEdit] = useState(false);
  if (edit) {
    return (
      <select
        className="acct-compact-select"
        aria-label={`Автокомпакт · ${modelName}`}
        value={value ?? ''}
        disabled={disabled}
        autoFocus
        onChange={(e) => { setEdit(false); onChange(e.target.value === '' ? null : Number(e.target.value)); }}
        onBlur={() => setEdit(false)}
      >
        {compactOptions(value, inheritedLabel(above)).map((o) => <option key={o.label} value={o.value ?? ''}>{o.label}</option>)}
      </select>
    );
  }
  const shown = value ?? above.window;
  const tip = value !== undefined
    ? `Свой автокомпакт модели: Claude Code сжимает переписку, дойдя до ${tokensLabel(value)} токенов. Нажмите, чтобы поменять`
    : above.source === 'account'
      ? `Автокомпакт как у аккаунта — ${tokensLabel(above.window!)}: окно задаётся моделям без своего. Нажмите, чтобы задать этой модели своё`
      : 'Автокомпакт решает Claude Code — сжатие у края окна модели. Нажмите, чтобы задать этой модели своё окно';
  return (
    <button
      type="button"
      className={`acct-compact ${value !== undefined ? 'on' : ''}`}
      disabled={disabled}
      aria-label={`Автокомпакт · ${modelName}: ${shown !== undefined ? tokensLabel(shown) : 'как у Claude Code'}`}
      data-tip={tip}
      onClick={(e) => { e.preventDefault(); setEdit(true); }}
    >
      <span className="dim">авто</span> {shown !== undefined ? tokensLabel(shown) : '—'}
    </button>
  );
}
