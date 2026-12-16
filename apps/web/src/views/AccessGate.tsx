// Экран входа: пульт открыт с публичного адреса, но войти нечем — браузер ещё не спарен, ключ не принят или устройство
// отозвано. Вместо пустого окна — слова и действия: повторить, забыть ключ на этом устройстве, спариться по ссылке
// (для «приложения с экрана Домой» на iPhone: камера открывает ссылку в Safari, а у приложения своё хранилище —
// ссылку для спаривания в него вставляют сюда).
import { useState, type FormEvent } from 'react';
import type { AccessState } from '../data/live';
import { Btn } from '../components/primitives';

const TEXT: Record<Exclude<AccessState, 'local' | 'connecting' | 'ready' | 'offline'>, { title: string; text: string }> = {
  'no-key': { title: 'Этот браузер ещё не спарен', text: 'Откройте Perimeter на компьютере: приложение — «Спарить телефон по QR» в настройках сервера, пульт в браузере — «Настройки → Доступ → Спарить по QR». Наведите камеру на код — вход появится сам. Если вы в приложении с экрана «Домой» — вставьте ссылку для спаривания сюда (в приложении на компьютере — «Скопировать ссылку»).' },
  unauthorized: { title: 'Ключ не принят', text: 'Сервер не знает ключ этого браузера: спаривание не закончено или отменено. Спарьте заново по ссылке из пульта.' },
  revoked: { title: 'Устройство отозвано', text: 'Доступ с этого устройства отключён в пульте. Чтобы вернуть его, спарьте заново — старый ключ больше не действует.' },
};

/** Ссылка спаривания этого сервера: тот же адрес, путь /pair, билет и секрет в фрагменте. */
export function isPairLink(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return u.origin === location.origin && u.pathname === '/pair' && /[#&]p=/.test(u.hash) && /[#&]s=/.test(u.hash);
  } catch {
    return false;
  }
}

export function AccessGate({ access, onRetry, onForget }: { access: keyof typeof TEXT; onRetry: () => void; onForget: () => void }) {
  const t = TEXT[access];
  const [link, setLink] = useState('');
  const [bad, setBad] = useState(false);
  const pairByLink = (e: FormEvent) => {
    e.preventDefault();
    if (!isPairLink(link)) { setBad(true); return; }
    location.href = link.trim();
  };
  return (
    <div className="win">
      <div className="crash gate" role="alert" data-access={access}>
        <h2>{t.title}</h2>
        <p>{t.text}</p>
        <div className="pairbtns">
          <Btn primary onClick={onRetry}>Повторить</Btn>
          {access !== 'no-key' && <Btn ghost onClick={onForget}>Забыть ключ на этом устройстве</Btn>}
        </div>
        <form className="pairlink" onSubmit={pairByLink}>
          <input value={link} onChange={(e) => { setLink(e.target.value); setBad(false); }} placeholder="https://…/pair#p=…&s=…" aria-label="Ссылка для спаривания" autoComplete="off" spellCheck={false} />
          <Btn type="submit">Спарить по ссылке</Btn>
        </form>
        {bad && <p className="err" role="status">Это не ссылка спаривания этого сервера — скопируйте её целиком в приложении на компьютере.</p>}
      </div>
    </div>
  );
}
