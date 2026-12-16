// Живой режим (данные хаба, не подставные): что показывать честно, чего в хабе ещё нет.
import type { SectionId } from '../data/mock';
import type { AccessState } from '../data/live';

/** Разделы настроек с настоящими данными (остальные пока подставные — в живом режиме скрыты). */
export const LIVE_SECTIONS: readonly SectionId[] = ['general', 'appearance', 'access'];

/** Состояние входа — по-русски, для карточки сервера и шапки списка сессий. */
export function accessText(a: AccessState): string {
  switch (a) {
    case 'local': return 'на связи';
    case 'connecting': return 'подключаемся…';
    case 'ready': return 'на связи';
    case 'offline': return 'нет связи';
    case 'no-key': return 'не спарен';
    case 'unauthorized': return 'вход запрещён';
    case 'revoked': return 'устройство отозвано';
  }
}

/** Пульт открыт внутри приложения (app://perimeter): страница сама не знает адрес сервера — его передаёт приложение. */
export function isDesktopApp(): boolean {
  return location.protocol === 'app:';
}

/** Адрес сервера для карточек: с публичного адреса — из адреса страницы, в приложении — параметр `server` от него. */
export function serverLabel(): string {
  const fromApp = new URLSearchParams(location.search).get('server');
  return fromApp && fromApp.trim() ? fromApp.trim() : location.host;
}

/** Адреса живого режима, которые переходят в адрес страницы при смене экрана: адрес хаба и сервер от приложения. */
export function liveUrlParams(): Record<string, string> {
  const q = new URLSearchParams(location.search);
  const out: Record<string, string> = {};
  for (const k of ['live', 'server']) { const v = q.get(k); if (v) out[k] = v; }
  return out;
}

/** Честная заглушка вместо подставного раздела: хаб этих данных пока не отдаёт. */
export const LIVE_EMPTY = {
  tasks: 'Задач пока нет — хаб их ещё не отдаёт; план из сессии появится здесь, когда появится.',
  kb: 'Базы знаний пока нет — разделы соберу из сессий, когда хаб их отдаёт.',
  search: 'Поиск появится вместе с задачами и базой знаний; сессии — списком слева.',
  sessions: 'Сессий пока нет — «Новая» заведёт первую на сервере, и она появится здесь.',
  notify: 'Уведомлений пока нет — запросы разрешения приходят в ленту сессии, а отдельной ленты уведомлений хаб ещё не отдаёт.',
};
