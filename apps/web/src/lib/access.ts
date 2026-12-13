// Как пульт вошёл и что ему можно: подписи прав и времени для «Доступа», адрес сокета хаба с этой страницы.
import type { DeviceRight } from '@perimeter/protocol';
import type { AccessState } from '../data/live';

const RIGHT: Record<DeviceRight, string> = { read: 'Чтение', write: 'Запись', perm: 'Разрешение', admin: 'Администратор' };
const ORDER: DeviceRight[] = ['perm', 'write', 'read', 'admin'];

/** Права словами: «Разрешение, запись и чтение», «Только чтение», «Все права». */
export function rightsLabel(rights: readonly DeviceRight[]): string {
  if (ORDER.every((r) => rights.includes(r))) return 'Все права';
  const names = ORDER.filter((r) => rights.includes(r)).map((r) => RIGHT[r]);
  const parts = names.map((n, i) => (i === 0 ? n : n.toLowerCase()));
  return parts.length === 0 ? 'Без прав' : parts.length === 1 ? (parts[0] === 'Чтение' ? 'Только чтение' : parts[0]!) : `${parts.slice(0, -1).join(', ')} и ${parts.at(-1)}`;
}

/** Сколько прошло: «сейчас», «5 мин», «2 ч», «3 дн»; времени нет — прочерк. */
export function ago(ts: number | undefined, now = Date.now()): string {
  if (ts === undefined) return '—';
  const d = Math.max(0, now - ts);
  if (d < 60_000) return 'сейчас';
  if (d < 3_600_000) return `${Math.round(d / 60_000)} мин`;
  if (d < 86_400_000) return `${Math.round(d / 3_600_000)} ч`;
  return `${Math.round(d / 86_400_000)} дн`;
}

/** Состояние входа словами — для строки «как вошёл». */
export function accessLabel(a: AccessState): { text: string; ok: boolean } {
  switch (a) {
    case 'local': return { text: 'локальное соединение', ok: true };
    case 'ready': return { text: 'вошёл по ключу', ok: true };
    case 'connecting': return { text: 'соединяюсь…', ok: false };
    case 'offline': return { text: 'нет связи', ok: false };
    case 'no-key': return { text: 'не спарен', ok: false };
    case 'unauthorized': return { text: 'ключ не принят', ok: false };
    case 'revoked': return { text: 'устройство отозвано', ok: false };
  }
}

/** Адрес сокета хаба для страницы с публичного адреса: тот же хост, путь /ws, wss под https. */
export function publicHubUrl(loc: { protocol: string; host: string } = location): string {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`;
}

/** Минусы и секунды: «4:32». */
export function mmss(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Почему спаривание не вышло — словами для страницы /pair. */
export function pairFailureText(code: string, message?: string): { title: string; text: string } {
  switch (code) {
    case 'PAIR_NOT_FOUND': return { title: 'Ссылка устарела или отменена', text: 'Попросите в пульте новую: Настройки → Доступ → «Спарить по QR».' };
    case 'PAIR_TAKEN': return { title: 'Ссылкой уже воспользовались', text: 'По этой ссылке присоединилось другое устройство. Если это не ваше — отмените спаривание в пульте и заведите новое.' };
    case 'UNAUTHORIZED': return { title: 'Ссылка не подходит', text: 'Секрет в ссылке не совпадает. Отсканируйте код заново — целиком, одним кадром.' };
    case 'pair-failed': return { title: 'Подтверждения не было', text: 'В пульте не подтвердили спаривание за отведённое время. Начните заново — код в пульте действителен 5 минут.' };
    case 'no-key': return { title: 'Ключ устройства не создан', text: 'Браузер не дал создать ключ. Проверьте, что не запрещено хранилище (приватный режим), и откройте ссылку ещё раз.' };
    default: return { title: 'Спаривание не удалось', text: message ? `${message.slice(0, 200)}. Начните заново в пульте.` : 'Начните заново: Настройки → Доступ → «Спарить по QR».' };
  }
}
