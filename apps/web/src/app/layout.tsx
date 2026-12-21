// Раскладка пульта — контекст (ЭП-4): телефон (PWA до 640px, views/phone/Phone.tsx) рендерит те же страницы настроек,
// что и окно, внутри контейнера `.phone`; разделам нужно знать это без опроса ширины окна (рендер в строку — тесты):
// на телефоне «Аккаунты и модели» только читает (список, состояние, лимиты) — правки профилей и ключи оставлены окну.
import { createContext, useContext, type ReactNode } from 'react';

const PhoneCtx = createContext(false);

/** Всё внутри — раскладка телефона. */
export function PhoneProvider({ children }: { children: ReactNode }) {
  return <PhoneCtx.Provider value={true}>{children}</PhoneCtx.Provider>;
}

/** Этот рендер — внутри телефона (PWA): разделы настроек рисуют читающий вариант. */
export function usePhone(): boolean { return useContext(PhoneCtx); }
