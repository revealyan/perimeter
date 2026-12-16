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
  // живой режим: колонки карточек нет — данные для неё (файлы, терминал, контекст) хаб пока не отдаёт
  const cardsOn = !c.live && (c.view.kind === 'session' ? c.cardsOn[c.view.id] : true);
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
