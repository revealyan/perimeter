# Воркер w-4ced6dad — новый интерфейс: полноценность (25.12, на 0.3.45)

Заметки воркера: что сделано, как проверено, что осталось. Правки не закоммичены (ветка `perimeter/w-4ced6dad`).
Файл — временный, ведущему можно удалить.

## Сделано

1. **Шапки окна нет.** `apps/desktop/renderer/src/components/V2Console.tsx` — без `<header>`/меню «…», webview на всю высоту;
   список сред окно передаёт пульту адресом `envs=<json [{id,name,ui,blocked,local,product}]>` и событием моста `perimeter:envs`
   после handshake и при изменении списка (`lib/pultBridge.ts`: `envsForPult`, `PultHost.switchEnv/reload`,
   `attachPultBridge(...).envs()`). Пульт: `apps/web/src/components/Sidebar.tsx` — «Этот компьютер ▾» вверху сайдбара (дизайн
   «Стекло»: среда на месте ветки), меню сред (`lib/url.ts parseEnvs` — из адреса, стор `lib/bridge.ts appEnvs` — событие),
   выбор → `perimeter:env.switch` → окно `App.setActiveEnv`; «без портов» — серым с подсказкой, не выбирается. Пункты
   бывшего меню «…»: «Настройки приложения…», «Старый интерфейс», «Перезагрузить пульт» (новый мост `perimeter:pult.reload`),
   страница среды («Среда → Настроить…» → `app.settings tab=servers`) — в «Настройки → Общие → Приложение» пульта
   (`views/settings/General.tsx AppRows` — блок показывается и у v2, без строки «Интерфейс»).
2. **Скроллы везде** (`apps/web/src/styles/app.css`): страница настроек/задач/поиска/БЗ прокручивается (`.page`), разделы
   настроек сайдбара — отдельно (`.snav-sections`), диалоги (`.modal` max-height + скролл), меню/палитра (`.pop`), база
   знаний (`.kbtree/.kbart`), карточка «Задачи» с большим планом, «Ещё»/разделы настроек на телефоне (`pscroll`).
3. **Открытие сессии — вниз** (`components/Feed.tsx useStickyBottom`): прилипание держится, пока человек не уедет вверх
   (воля человека — прокрутка после колеса/пальца/клика; наша программная и укладочная не отпускают; пока scroll-событие
   жеста не пришло — автоприлипание молчит, иначе рост контента между колесом и scroll вернул бы ленту вниз); ResizeObserver
   на контейнере и контенте (шрифты, картинки, webview встал на место, окно сузилось), смена сессии — снова вниз, переход
   из поиска — не прилипаем; кнопка «вниз» (`.feedwrap`/`.feed-down`). Телефон (`views/phone/Phone.tsx`) — тот же хук.
4. **Композер сессии** (`components/SessionPickers.tsx`, `lib/sessionSettings.ts`, `data/live.ts sessionSettings`,
   `Console.setSessionSettings`): «аккаунт · модель» (группы аккаунтов, модели, «своя модель»), усилие (если модель знает),
   режим разрешений — всё через `cmd:session.settings`; отказ хаба (аккаунт между ходами — BUSY) — тостом «для новых
   сессий»; чужая правка приходит `event:session.updated`. В «новой сессии» — усилие и режим уходят в `cmd:session.new`.
   Клавиатура: меню открывается с фокусом на текущем пункте, стрелки/Home/End, Esc возвращает фокус кнопке
   (`components/Menu.tsx`, `role="menu"` по умолчанию).
5. **Мелочи**: таблица проектов — колонка «Хранилище» 150 px, «вне хранилища» целиком + подсказка.

## Как проверено

- `npm run typecheck` — чисто; `npm test` — 2593 теста / 272 файла (было 2571 / 270), зелёные; мигающий `wss-watch`
  перезапускал отдельно — зелёный.
- Новые тесты: `apps/web/src/lib/sessionSettings.spec.ts`, `apps/web/src/components/pickers.spec.tsx`; дополнены
  `bridge.spec.ts`, `url.spec.ts`, `feed.spec.tsx`, `liveMode.spec.tsx`; desktop — `pultBridge.spec.ts`, `betaUi.spec.tsx`,
  `localV2.spec.tsx`, `connections.spec.ts`, `serverV2Views.spec.tsx`.
- Стенд Electron `apps/desktop/scripts/beta-ui-shot.mts` (переписан под пульт без шапки: среды в сайдбаре, меню среды с серым
  VPS, мост env.switch, длинная лента внизу + кнопка «вниз», настройки прокручиваются в 960×720) — «всё сошлось», снимки
  `/tmp/wt-4ced6dad/beta-ui/shots`.
- Стенд `apps/web/scripts/feed-shot.mts` (фаза C, 10 000 элементов): после открытия внизу, через 3 с и 10 с — внизу; колесо
  вверх отпускает, кнопка «вниз» возвращает — все ✓.
- Прогулка ui-walk (dev-стенд, изолированный HOME): снимки «до» (основное дерево, HEAD) и «после» (worktree) в
  `/tmp/wt-4ced6dad/shots`: 1440×900 — `before-1440-start.png` / `after-1440-start.png`, `before-1440-settings.png` /
  `after-1440-settings.png`; 1000×700 — `before-1000-start.png` / `after-1000-start.png`, `before-1000-settings.png` /
  `after-1000-settings.png` (+ `after-1000-settings-bottom.png`); меню среды, пикеры композера, длинная лента и кнопка
  «вниз» — `after-*.png` там же.

## Осталось

- Телефон: пикеры композера сессии (аккаунт/модель/усилие/режим) в `PComposer` не переносил — там свой select модели в черновике.
- «Размышления» — не настройка сессии у хаба (нет в `cmd:session.settings`); в пульте это режим ленты Normal/Thinking/Verbose в шапке.
- В окне 1000 с колонкой карточек композер уже 300 px: пикер режима скрывается (container ≤330 px), аккаунт и усилие остаются.
- `apps/desktop/scripts/local-v2-shot.mts` ссылался на шапку до 24.12 (`.v2bar-status`) и до этой задачи был устаревшим — не трогал.
