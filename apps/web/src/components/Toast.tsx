// Тост: короткое сообщение внизу ленты, с действием («Отменить») или без; уведомление о чужой сессии (Э3-7c) —
// с «Открыть» (переход к сессии) и иконкой по смыслу (колокольчик — ждёт разрешения, «!» — ошибка).
import { useConsole } from '../app/Console';
import { Icon } from './Icon';

export function Toast() {
  const c = useConsole();
  if (!c.toast) return null;
  const open = c.toast.open;
  return (
    <div className="toast" role="status" data-toast={c.toast.icon ?? 'check'}>
      <Icon n={c.toast.icon ?? 'check'} />{c.toast.text}
      {c.toast.undoLabel && <button type="button" className="undo" onClick={c.undoMove}>{c.toast.undoLabel}</button>}
      {open && <button type="button" className="undo" onClick={() => { c.go({ kind: 'session', id: open }); c.closeToast(); }}>Открыть</button>}
      <button type="button" className="ic ic-x" aria-label="Закрыть" onClick={c.closeToast} />
    </div>
  );
}
