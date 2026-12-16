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

/** Честная заглушка вместо подставного раздела: хаб этих данных пока не отдаёт. */
export const LIVE_EMPTY = {
  tasks: 'Задач пока нет — хаб их ещё не отдаёт; план из сессии появится здесь, когда появится.',
  kb: 'Базы знаний пока нет — разделы соберу из сессий, когда хаб их отдаёт.',
  search: 'Поиск появится вместе с задачами и базой знаний; сессии — списком слева.',
};
