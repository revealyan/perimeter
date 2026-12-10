// Тост: короткое сообщение внизу ленты, с действием («Отменить») или без.
import { useConsole } from '../app/Console';
import { Icon } from './Icon';

export function Toast() {
  const c = useConsole();
  if (!c.toast) return null;
  return (
    <div className="toast" role="status">
      <Icon n="check" />{c.toast.text}
      {c.toast.undoLabel && <button type="button" className="undo" onClick={c.undoMove}>{c.toast.undoLabel}</button>}
      <button type="button" className="ic ic-x" aria-label="Закрыть" onClick={c.closeToast} />
    </div>
  );
}
