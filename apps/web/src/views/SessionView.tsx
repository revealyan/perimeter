// Главное окно: шапка сессии, лента, композер, колонка карточек, тост.
import { useConsole } from '../app/Console';
import { CardsColumn } from '../components/Cards';
import { Composer } from '../components/Composer';
import { Feed } from '../components/Feed';
import { SessionHeader } from '../components/SessionHeader';
import { Toast } from '../components/Toast';
import { cx } from '../lib/cx';

export function SessionView() {
  const c = useConsole();
  // колонка карточек: в подставном режиме — по cardsOn строки (как в макете); в живом — открыта по умолчанию (Э3-1:
  // «Изменения» и «Приложение» на данных хоста, «Файлы» — из палитры), кнопкой в шапке закрывается
  const cardsOn = c.view.kind === 'session' ? (c.cardsOn[c.view.id] ?? c.live) : true;
  return (
    <div className={cx('main', !cardsOn && 'nocol')}>
      <section className="chat">
        <SessionHeader />
        <Feed />
        <Composer mode="session" />
        <Toast />
      </section>
      {cardsOn && <CardsColumn />}
    </div>
  );
}
