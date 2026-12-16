// Спаривание телефона по QR из приложения (Perimeter v2): по ssh на сервере запускается `perimeter-v2 pair` — в окне
// ссылка QR-кодом и код сверки; телефон сканирует, заходит, показывает свой код; владелец сверяет и жмёт «Подтвердить»
// (в ssh-сессию уходит «y»). SSH и есть доверие: снаружи по ключу не войти, пока некому его внести.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Conn } from '../../connections';
import { qrGrid } from '@perimeter/protocol';
import { Button } from '../ds/kit';
import { Icon } from '../Icon';

/** QR-код как SVG из модулей (тот же, что в пульте v2): белая карточка, тёмные клетки, тихая зона внутри. */
export function QrSvg({ text, size = 196, label = 'QR-код' }: { text: string; size?: number; label?: string }) {
  const grid = useMemo(() => qrGrid(text), [text]);
  const QUIET = 2;
  const cells = grid.size + QUIET * 2;
  const rects: React.ReactNode[] = [];
  for (let r = 0; r < grid.size; r++) for (let c = 0; c < grid.size; c++) {
    if (grid.dark(r, c)) rects.push(<rect key={`${r}:${c}`} x={c + QUIET} y={r + QUIET} width={1} height={1} />);
  }
  return (
    <svg className="qr" role="img" aria-label={label} data-qr-size={grid.size} viewBox={`0 0 ${cells} ${cells}`} width={size} height={size} shapeRendering="crispEdges">
      <rect width={cells} height={cells} fill="#fff" />
      <g fill="#0b0d14">{rects}</g>
    </svg>
  );
}

type Phase = 'starting' | 'waiting' | 'joined' | 'done';

export function PairDialogV2({ conn, onClose, onPaired }: { conn: Conn; onClose: () => void; onPaired: () => void }) {
  const ipcM = typeof window === 'undefined' ? undefined : window.perimeterIPC;
  const [phase, setPhase] = useState<Phase>('starting');
  const [ticket, setTicket] = useState<{ url: string; code: string }>({ url: '', code: '' });
  const [joined, setJoined] = useState<{ name: string; platform: string }>({ name: '', platform: '' });
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [name] = useState('Телефон');
  /** спаривание закончилось (подтверждено, отменено, истекло) — при закрытии окна уже нечего отменять */
  const finished = useRef(false);

  useEffect(() => {
    if (!ipcM?.v2PairStart || !ipcM.onV2Pair) return;
    let live = true;
    const off = ipcM.onV2Pair((ev) => {
      if (!live || ev.connId !== conn.id) return;
      if (ev.type === 'ticket') { setTicket((t) => ({ url: ev.url || t.url, code: ev.code || t.code })); setPhase((p) => (p === 'starting' ? 'waiting' : p)); }
      else if (ev.type === 'joined') { setJoined({ name: ev.name, platform: ev.platform }); setPhase('joined'); }
      else if (ev.type === 'done') { finished.current = true; setResult({ ok: ev.ok, text: ev.message }); setPhase('done'); if (ev.ok) onPaired(); }
      else if (ev.type === 'failed') { finished.current = true; setResult({ ok: false, text: ev.message }); setPhase('done'); }
    });
    void ipcM.v2PairStart(conn.id, name).then((r) => {
      if (!live) return;
      if (!r.ok) { finished.current = true; setResult({ ok: false, text: r.message ?? 'не получилось запустить спаривание' }); setPhase('done'); }
    }).catch((e: unknown) => { if (live) { finished.current = true; setResult({ ok: false, text: e instanceof Error ? e.message : String(e) }); setPhase('done'); } });
    return () => {
      live = false;
      off();
      // закрыли окно до конца — в ssh-сессию уходит «n», устройство в реестр не попадёт
      if (!finished.current) void ipcM.v2PairCancel?.(conn.id).catch(() => undefined);
    };
  }, [conn.id, ipcM]); // eslint-disable-line react-hooks/exhaustive-deps

  const confirm = async () => {
    await ipcM?.v2PairConfirm?.(conn.id).catch(() => undefined);
  };
  const reject = async () => {
    await ipcM?.v2PairCancel?.(conn.id).catch(() => undefined);
  };

  return (
    <div className="modal-backdrop" onClick={phase === 'done' ? onClose : undefined}>
      <div className="modal pairv2" role="dialog" aria-label="Спаривание по QR" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title"><Icon name="smartphone" size={16} /> Спарить телефон по QR</div>
        {phase === 'starting' && <div className="dim" role="status">Запускаю спаривание на сервере…</div>}
        {(phase === 'waiting' || phase === 'joined') && ticket.url && (
          <div className="pairv2-body">
            <div className="pairv2-qr">
              <QrSvg text={ticket.url} size={196} />
              <Button className="pairv2-copy" disabled={!ticket.url} onClick={() => void navigator.clipboard?.writeText(ticket.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined)} data-tip="Для приложения с экрана «Домой» на iPhone: у него своё хранилище — ссылку вставляют на его экране входа"><Icon name="clip" size={14} /> {copied ? 'Скопировано' : 'Скопировать ссылку'}</Button>
            </div>
            <div className="pairv2-side">
              <p>Отсканируйте камерой телефона — откроется ссылка пульта.</p>
              <p className="dim">Телефон покажет шестизначный код. Сверьте его с этим:</p>
              <div className="pairv2-code mono" aria-label="Код сверки">{ticket.code || '…'}</div>
              {phase === 'joined' ? (
                <div className="pairv2-joined ok-text" role="status">
                  <Icon name="check" size={14} /> Присоединилось: <b>{joined.name || 'телефон'}</b>{joined.platform ? ` · ${joined.platform}` : ''}
                </div>
              ) : (
                <div className="dim" role="status">Жду телефон…</div>
              )}
              <p className="dim acct-note">Ссылка живёт 5 минут и одноразовая. Если код на телефоне другой — «Отклонить».</p>
            </div>
          </div>
        )}
        {phase === 'done' && (
          <div className={result?.ok ? 'ok-text' : 'err-text'} role="status">
            <Icon name={result?.ok ? 'check' : 'alert'} size={14} /> {result?.text ?? '—'}
          </div>
        )}
        <div className="modal-actions">
          {phase === 'joined' && <Button onClick={() => void reject()}>Отклонить</Button>}
          {(phase === 'waiting' || phase === 'joined') && <Button onClick={onClose}>Закрыть</Button>}
          {phase === 'joined' && <Button variant="primary" onClick={() => void confirm()}><Icon name="check" size={14} /> Подтвердить</Button>}
          {phase === 'done' && <Button variant="primary" onClick={onClose}>Готово</Button>}
        </div>
      </div>
    </div>
  );
}
