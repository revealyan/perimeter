// Экран входа: пульт открыт с публичного адреса, но войти нечем — браузер ещё не спарен, ключ не принят или устройство
// отозвано. Вместо пустого окна — слова и два действия: повторить и забыть ключ на этом устройстве.
import type { AccessState } from '../data/live';
import { Btn } from '../components/primitives';

const TEXT: Record<Exclude<AccessState, 'local' | 'connecting' | 'ready' | 'offline'>, { title: string; text: string }> = {
  'no-key': { title: 'Этот браузер ещё не спарен', text: 'Откройте Perimeter на компьютере и выберите «Настройки → Доступ → Спарить по QR». Наведите камеру этого устройства на код — вход появится сам.' },
  unauthorized: { title: 'Ключ не принят', text: 'Сервер не знает ключ этого браузера: спаривание не закончено или отменено. Спарьте заново по ссылке из пульта.' },
  revoked: { title: 'Устройство отозвано', text: 'Доступ с этого устройства отключён в пульте. Чтобы вернуть его, спарьте заново — старый ключ больше не действует.' },
};

export function AccessGate({ access, onRetry, onForget }: { access: keyof typeof TEXT; onRetry: () => void; onForget: () => void }) {
  const t = TEXT[access];
  return (
    <div className="win">
      <div className="crash gate" role="alert" data-access={access}>
        <h2>{t.title}</h2>
        <p>{t.text}</p>
        <div className="pairbtns">
          <Btn primary onClick={onRetry}>Повторить</Btn>
          {access !== 'no-key' && <Btn ghost onClick={onForget}>Забыть ключ на этом устройстве</Btn>}
        </div>
      </div>
    </div>
  );
}
