# Оболочка и быстрый интерфейс — исследование (07.12.2026)

Воркер «оболочка и интерфейс» к v2. Отвечает на шесть вопросов из задания; в конце — развилки. Код читал в основном
дереве (`a700f2a`, v0.3.17), только чтение. Внешнее сверял 07.12.2026 через WebFetch (WebSearch отдавал 429), чего не
сверил — помечено «не сверено». Стенд не поднимал, npm не запускал: всё про тормоза — из чтения кода, с пометкой
факт (видно в коде) или гипотеза (цена не измерена).

## Саммари

1. **Тормоза — не Electron, а React.** Каждый кадр потока любого клиента дергает `setTick` корня (`App.tsx:112`), и всё
   приложение перерисовывается целиком: сайдбар, лента, панель, строка статуса. В журнале это уже есть
   (`decisions.md`, 10.11: «узкое место был React, 500 ререндеров/сек») — тогда добавили коалесценцию по rAF
   (`supervisor.ts:777–791`), то есть ограничили частоту, но не объём одного кадра.
2. **Корень — стор мутирует объекты на месте** (`supervisor.ts:2149–2293`: `s.items.push`, `target.data['result'] = …`,
   `s.printing += delta`). Ссылки не меняются → `memo`/`useMemo` по ссылкам бесполезны → их и нет: `React.memo` в
   рендерере не используется ни разу, а единственный `useMemo` в ленте (`Feed.tsx:88`) бьёт мимо из-за inline-колбэка.
3. **Дорогая работа в рендере, без кэша:** `feedBlocks` и `segments` на каждый кадр (`Feed.tsx:86, 274`); markdown и
   `hljs.highlight` для *всех* блоков истории на каждый кадр (`Markdown.tsx:45, 111`), а печать — повторный разбор всего
   накопленного текста на каждый кадр (`Feed.tsx:277`); LCS-диф `lineDiff` до 250 тыс. ячеек на каждую правку без
   `structuredPatch` (`toolFormat.ts:135–159`) — из `StepRow`, `stepsSummary`, `fileChanges` ×3, `extractPlan` ×2.
4. **Принудительный layout каждый кадр:** `useLayoutEffect` без зависимостей читает `scrollHeight` (`Feed.tsx:68–70`).
   Плюс правки раскрыты по умолчанию (`Feed.tsx:504`) — сотни `DiffView` в DOM, и `useMemo([patch])` в `DiffView.tsx:60`
   никогда не попадает (новый объект `patch` каждый рендер).
5. **Анимации:** полоса «работает» в сайдбаре анимирует `left` (`styles.css:335–336`) — layout на каждом кадре каждой
   работающей сессии; при открытии сессии все `.block`/`.step` монтируются и анимируются разом (`styles.css:1046`).
6. **Оболочка:** Electron сегодня — это ещё и Node для локального supervisor'а (`index.mjs:55–71`,
   `ELECTRON_RUN_AS_NODE`), ssh2-туннели, electron-updater. Трей в бете нет. Установщик 126 МБ (релиз v0.3.17).
7. **Tauri v2** даёт ~600 КБ hello-world и мобильные цели, но локальная среда требует Node-сайдкара (~30 МБ сжатым, не
   сверено), ssh/pty надо писать на Rust, а на маке — WKWebView (Safari), на Windows — WebView2. Выигрыш в размере
   тает, проигрыш — новый класс багов. Боли владельца это не лечит.
8. **Рекомендация:** фронтенд — обычное веб-приложение (один код: веб, PWA, Telegram Mini App, десктоп-оболочка).
   Десктоп v1 — **тонкий Electron** за интерфейсом `ShellAdapter`; Tauri — позже, если измерим, что память/старт мешают.
   Локальную среду («этот компьютер») в v1 отложить — тогда Electron вообще не нужен до второго среза.
9. **Каркас ленты:** React 19 + React Compiler (стабилен, сверено) + zustand/jotai с *неизменяемыми* срезами по
   элементам; `memo` на блоках; печать — отдельный компонент с батчингом по rAF и разбором только последнего блока;
   `content-visibility: auto` на блоках; виртуализация (TanStack Virtual / virtua) — только если не влезем в бюджет.
10. **Панель:** не 7 вкладок, а две группы — «Обзор приложения» (порты, адреса, журналы) и «Инструменты» (файлы, изменения,
    терминал, браузер); «Задачи» — в activity bar и полосой над композером; «Контекст» — шкалой в статусе. Режимы
    детализации Normal/Thinking/Verbose как в Claude Code Desktop (сверено) — лечит «много команд и размышлений».

## 0. Что читено

| Что | Где | Как |
|---|---|---|
| Требования, §3–4 | `docs/design/v2/requirements.md` (основное дерево) | чтение |
| Карта, дизайн-система | `docs/architecture/README.md`, `docs/design/design-system.md` | чтение |
| Рендерер | `Feed.tsx`, `feedModel.ts`, `supervisor.ts`, `toolFormat.ts`, `App.tsx`, `Panel.tsx`, `panelLayout.ts`, `Sidebar.tsx`, `DiffView.tsx`, `Markdown.tsx`, `markdown.ts`, `StatusBar.tsx`, `cacheModel.ts`, `activity.ts`, `styles.css` | чтение + grep |
| Оболочка | `main/index.mjs`, `tunnel.mjs`, `updater.mjs`, `npm-channel.mjs`, `local-server.mjs`, `electron-builder.yml`, `.github/workflows/release.yml` | чтение |
| Журнал решений по лагам | `docs/decisions.md`, строка 34 | grep |

## 1. Оболочка: Electron против Tauri v2 против веба/PWA

### 1.1 Что оболочка делает сегодня

| Функция | Где в бете | Нужна ли вебу/PWA/TG | В Tauri v2 |
|---|---|---|---|
| Локальный supervisor | `index.mjs:55–71`: `spawn(process.execPath)` + `ELECTRON_RUN_AS_NODE=1` — **Electron и есть Node**; node-pty и бинарь Claude (~160 МБ) докачиваются из реестра (`local-server.mjs:1–4`) | нет (среда «этот компьютер» — только десктоп) | нужен сайдкар с Node: доки Tauri прямо описывают сайдкары ради «avoid having users install additional dependencies (e.g. Node.js or Python)» ([sidecar](https://v2.tauri.app/develop/sidecar/), 07.12) |
| SSH-туннель к VPS | `tunnel.mjs` — ssh2 (чистый JS, нативные ускорители optional, `electron-builder.yml`) | **невозможен**: браузер не открывает TCP → нужен прямой WSS/HTTPS | Rust (`russh`/`ssh2`-крейты; не сверено) — новый код |
| Обновление | electron-updater + NSIS (`updater.mjs`); npm-канал (`npm-channel.mjs`); мак без подписи — вручную | браузер обновляется сам; PWA — Service Worker | updater-плагин: статический JSON или GitHub Releases, подпись minisign **обязательна** «This cannot be disabled» ([updater](https://v2.tauri.app/plugin/updater/), 07.12) |
| Уведомления | `Notification` (`index.mjs:190`) | Web Notifications / push (iOS — только для PWA «на экране домой», не сверено) | плагин уведомлений |
| Трей | **нет** (grep `Tray` по `main/` пуст) | нет | core-процесс умеет «system-tray menus» ([process model](https://v2.tauri.app/concept/process-model/), 07.12) |
| Не засыпать | `powerSaveBlocker` (`index.mjs:359`) | Wake Lock API (только экран) | не сверено |
| Автозапуск | `app.setLoginItemSettings` (`index.mjs:193`) | нет | плагин autostart (не сверено) |
| Буфер-картинка, выбор папки | `clipboard.readImage`, `dialog` (`index.mjs:223, 288`) | Clipboard API (Safari — без картинок, не сверено); File System Access — только Chromium | плагины clipboard/dialog |
| Встроенный браузер | `<iframe>` в панели (`BrowserTab.tsx:221`); `<webview>` — «следующий шаг» (`BrowserTab.tsx:5`) | iframe | Tauri multi-webview ([process model](https://v2.tauri.app/concept/process-model/), 07.12) |

Вывод из таблицы: настоящих зависимостей от Electron две — **Node для локальной среды** и **ssh-туннель**; обновление —
третье, но механика одинаково есть везде. Остальное — обёртки по 10–50 строк (`index.mjs`). Туннель нужен только пока
клиент не может дойти до supervisor'а по сети напрямую.

### 1.2 Сравнение

| | Electron (сейчас) | Tauri v2 | Веб / PWA |
|---|---|---|---|
| Размер | установщик 126,5 МБ, portable 113,8 МБ, dmg 126–134 МБ — активы v0.3.17 ([релиз](https://api.github.com/repos/revealyan/perimeter/releases/latest), 06.12) | «can be as small as 600 KB» ([tauri.app](https://v2.tauri.app/), 07.12) — hello-world без сайдкара; с Node для локальной среды ≈ +30 МБ сжатым (не сверено) | 0 (страница от supervisor'а); PWA — кэш приложения |
| Память, старт | не сверено — измерить на стенде (`chrome://tracing`, «Measure, Measure, Measure» — [Electron performance](https://www.electronjs.org/docs/latest/tutorial/performance)) | core на Rust легче Node-процесса, но WebView2 на Windows — тот же Chromium; общий выигрыш — единицы–десятки МБ (гипотеза) | вкладка браузера; PWA на Android — System WebView |
| Движок | Chromium одной версии со всеми (Electron 45.2.3 в `package.json`) | Windows — WebView2 «can update itself»; macOS — WKWebView, обновляется только с ОС; Linux — WebKitGTK «hard to compile accurate information» ([webview-versions](https://v2.tauri.app/reference/webview-versions/), 07.12) | какой есть у пользователя: Safari на iPhone — главный канал |
| История с обновлениями | electron-updater + npm-канал работают; мак — вручную (нет Apple Developer ID) | подпись minisign — своя пара ключей, Apple-сертификат для самого апдейтера не нужен; NSIS/MSI; на Windows «automatically exited when the install step is executed» ([updater](https://v2.tauri.app/plugin/updater/), 07.12); Gatekeeper на чужих маках — та же история, что сейчас | мгновенно у всех; кэш-инвалидация — своя забота |
| Мобильное | нет | iOS/Android из того же кода: Windows 10+, macOS 10.15+, iOS 9+, Android 7+ ([README](https://github.com/tauri-apps/tauri)) | основная цель: PWA (Safari «на экран домой»), Telegram Mini App |
| Rust-сайдкар | — | туннели, pty, автообновление сервера — всё на Rust или Node-сайдкар; кросс-компиляция, три WebView | — |
| Трудозатраты | 0 (есть) | 3–5 недель на паритет: туннель, pty, апдейтер, докачка node-pty, CI под Rust (оценка) | 1–2 недели: supervisor раздаёт статику и WSS, авторизация |
| Риски | память/старт Chromium (измерить) | новый язык в команде из одного человека + агентов; WKWebView-специфика; движок, зависящий от ОС пользователя | транспорт наружу (порт/домен/Cloudflare — вопрос «Каналов и транспорта»); нет ssh-фолбэка |

### 1.3 Что из этого следует

- **Каналы решают транспорт, а транспорт решает оболочку.** Раз «PWA-мобилка, ТГ, веб — это точно», supervisor обязан
  быть достижим по WSS/HTTPS напрямую. Тогда ssh-туннель в десктопе — не основа, а фолбэк «порт нельзя открывать».
  Electron перестаёт быть обязательным.
- **Tauri не решает боль владельца.** «Микролаги и проблемы с рендерингом» — это §2; там ни одной строки про оболочку.
  Менять оболочку до переделки рендера — платить 3–5 недель и получить те же лаги в WKWebView.
- **Tauri имеет смысл позже**, если после переделки рендера профили покажут, что память/старт Electron мешают, или
  понадобится «полноценная мобилка». Чтобы это было переездом на 1–2 недели, а не переписыванием, — `ShellAdapter`.

```ts
// одно место, где окно отличается от страницы; веб-реализация — no-op или Web API
interface ShellAdapter {
  transport(kind: 'direct' | 'ssh', target): Stream;      // WSS напрямую | ssh2-туннель (только Electron)
  notify(title: string, body: string): void;
  openExternal(url: string): void;
  pickFolder?(): Promise<string | null>;
  clipboardImage?(): Promise<string | null>;
  keepAwake?(on: boolean): void;
  autostart?(on: boolean): void;
  startLocalSupervisor?(): AsyncIterable<Frame>;          // Electron: ELECTRON_RUN_AS_NODE; веба нет
}
```

## 2. Почему тормозит текущий интерфейс

### 2.1 Корень: один стор на всё и мутации на месте

`SupervisorClient` — класс с `Map<string, SessionView>`; события мутируют `SessionView` и `FeedItem.data` на месте
(`supervisor.ts:2181–2183` push, `2196–2198` запись результата в карточку, `2187` конкатенация `printing`), затем один
`notify()` на всех слушателей (`:778–791`). Единственный слушатель — `App.tsx:112`, `setTick(t + 1)`. Поэтому:

- React не может узнать, *что* изменилось — объект тот же; единственный безопасный путь — перерисовать всё, что и сделано.
- Любой `useMemo`/`memo` по ссылкам либо бесполезен, либо опасен (пропустит обновление). React Compiler здесь тоже
  не поможет: он мемоизирует по ссылкам на props/state и требует Rules of React ([compiler](https://react.dev/learn/react-compiler/introduction), 07.12),
  а мутация пропсов — их нарушение. Сначала неизменяемые данные, потом компилятор.
- Поток в **чужой** сессии или **другой среды** дергает и вашу ленту: один `setTick` на всё.

### 2.2 Причины по местам

| # | Где | Что происходит | Тип | Цена |
|---|---|---|---|---|
| 1 | `App.tsx:112`; `supervisor.ts:777–791` | каждый кадр (rAF, ≤60/с) — полный рендер App: Sidebar, Feed, Panel, StatusBar, Composer | факт | пропорциональна размеру сессии, а не дельте |
| 2 | `Feed.tsx:85–86` | `items.filter(isQueued)` + `feedBlocks(items)` без memo — два прохода по всей ленте на кадр | факт | O(n) аллокаций на кадр |
| 3 | `Feed.tsx:88–97` + `App.tsx:537` | `useMemo` с зависимостью от inline-стрелки `onOpenSession` → всегда мимо → `bindDelegateWorkers` по всем items на кадр | факт | «мимо memo» |
| 4 | `Feed.tsx:274`, `:400` | `segments()` на каждый AgentBlock и `stepsSummary()` на каждую группу шагов на кадр; `stepsSummary` зовёт `editStats` → `editPatch` | факт | O(шагов) + LCS на каждую правку |
| 5 | `toolFormat.ts:135–159`, `172–198` | `lineDiff` — LCS с таблицей до 250 000 ячеек; вызывается для правок без `structuredPatch` (история после ресинка, `Write`, диф ACP во входе) | факт (код) / гипотеза (мс) | до 250 тыс. операций + 2 МБ мусора на вызов |
| 6 | `Feed.tsx:498–500` | `StepRow` на каждый рендер: `toolHead` (→ `inputDiff` → `lineDiff`), `stepResult` (→ `editPatch`), `resultView` (→ `editPatch`, fallback `JSON.stringify` через `compactJson`) | факт | три раза диф на строку на кадр |
| 7 | `Feed.tsx:504` | правки и ошибки раскрыты по умолчанию → `DiffView` смонтирован у каждой правки сессии | факт | сотни дифов в DOM |
| 8 | `DiffView.tsx:60` | `useMemo(() => withMutations(hunks), [patch])` — `patch` новый объект из `resultView()` каждый рендер → memo никогда не попадает, пословный диф на кадр на каждый открытый диф | факт | «мимо memo», O(строк дифа) на кадр |
| 9 | `Markdown.tsx:110–112`, `:45` | `Markdown` без memo: `parseMarkdown` всего текста и `hljs.highlight` каждого блока кода **синхронно** на главном потоке — для всех блоков истории на кадр | факт | O(всего текста сессии) на кадр |
| 10 | `Feed.tsx:277` | печать: `<Markdown text={printing}>` — весь накопленный ответ заново на каждый кадр; незакрытый fence подсвечивается целиком | факт | O(длины²) за время ответа |
| 11 | `Feed.tsx:68–70` | `useLayoutEffect` без deps → после каждого commit `scrollHeight` → принудительный синхронный layout; пока пользователь прилип к низу — каждый кадр | факт (код) / гипотеза (мс) | десятки мс при тысячах узлов |
| 12 | `Feed.tsx:296`, `:253` | `ActivityLine`: `[...items].reverse().find` — копия всей ленты на рендер; `useNow` тикает раз в секунду и перерисовывает живой блок со всеми шагами | факт | O(n) на кадр + ежесекундный рендер |
| 13 | `App.tsx:370, 390`; `Panel.tsx:153–154`; `StatusBar.tsx:58` | `extractPlan` ×2, `fileChanges` ×3 на каждый рендер App — каждый проход по всем items с `editPatch` на правки | факт | 5 проходов + LCS × правки |
| 14 | `Sidebar.tsx:269–289`, `:189` | `layoutEnvs`, `mergedProjectGroups`, `projects.find` на каждую сессию, свежие объекты `props()` на каждую строку; `lastAction(items)` на каждую работающую | факт | O(сессий × проекты) на кадр |
| 15 | `supervisor.ts:697–724`; `cacheModel.ts:48` | раз в 2 с после изменения: `feedFits` → `JSON.stringify(items)` всей ленты синхронно + structured clone в IndexedDB | факт (код) / гипотеза (мс) | периодический «микролаг» при потоке |
| 16 | `styles.css:335–336` | полоса прогресса строки сайдбара: `@keyframes indet { left: -40% → 100% }` — анимация `left`, свойство layout, каждый кадр каждой работающей сессии | факт | layout на кадр |
| 17 | `styles.css:1046`, `:508` | `.block, .step { animation: fadeSlideIn }` — при открытии сессии все блоки и шаги монтируются и анимируются одновременно; `.step.flash` анимирует `background` (paint) | гипотеза | всплеск paint на открытии |
| 18 | нет виртуализации, нет `content-visibility`/`contain` (grep по css/ts пуст) | вся сессия в DOM, с раскрытыми дифами | факт | layout/paint пропорциональны длине сессии |
| 19 | `Panel.tsx:302–304`, `:210–224` | скрытый дубль вкладок для замера + `offsetWidth` в `useLayoutEffect` при смене бейджа | гипотеза | редкий forced layout |
| 20 | `Feed.tsx:733` | вложения — base64 data-URL прямо в DOM | гипотеза | большие атрибуты, память |

Порядок внимания: 1 → 9/10 → 7/8 → 5/6 → 11 → 15 → 16. Причины 2–4, 12–14 — следствия первой: достаточно
перестать перерисовывать всё, и они исчезнут сами.

### 2.3 Как проверить на стенде (не запускал)

1. **Синтетика.** Демо-сервер (`demo-server.ts`) → сценарий с 2 000 items: 500 правок (без `structuredPatch`, как после
   ресинка), 300 текстовых блоков с fence по 40 строк, 30 правок ACP-типа (`input.diff`), одна «работающая» сессия рядом.
2. **Профиль кадра.** DevTools → Performance, 20 с потока с 40–60 дельтами/с: считать long task (>50 мс) и время в
   `Recalculate Style / Layout` после каждого commit. Ожидание по коду: layout после `useLayoutEffect` в каждом кадре.
3. **Почему рендерится.** React DevTools → Profiler → «Record why each component rendered» на один кадр. Ожидание:
   `App` → все; причина «props changed»/«hook changed» у каждого блока.
4. **Замеры на месте (в DEV-сборке).** `console.time` вокруг `feedBlocks`, `parseMarkdown`, `hljs.highlight`,
   `lineDiff` (счётчик вызовов за кадр). Ожидание: `lineDiff` ≥ 4 × правок на кадр; `parseMarkdown` = число текстовых
   блоков + 1 на кадр.
5. **A/B без правки кода:** в DevTools добавить `.block { content-visibility: auto; contain-intrinsic-size: auto 200px }`
   — layout/paint должны упасть, React — нет. Затем в DEV обернуть `fileChanges`/`extractPlan` в кэш по
   `items.length:lastId` и сравнить Scripting.
6. **Анимации.** Rendering → Paint flashing + Frame rendering при двух работающих сессиях: мигание на полосе `left`.
7. **Микролаг раз в 2 с:** Performance с таймлайном ≥ 10 с — искать повторяющийся long task с `JSON.stringify` в стеке.
8. **Память:** heap snapshot после 10 мин потока — рост объектов `DiffLine`/`Hunk` (мусор от `lineDiff`/`withMutations`).

## 3. Приёмы для быстрой длинной ленты

| Приём | Что даёт | Инструмент | Когда брать |
|---|---|---|---|
| Неизменяемые срезы + подписка на уровне блока | рендерится только изменившийся элемент; чужой поток не трогает вашу ленту | zustand: «Use the hook anywhere, no providers are needed», селекторы со strict-equality, `useShallow`, transient `subscribe` вне React ([README](https://github.com/pmndrs/zustand)); jotai — атомы, «reactive and read dependencies are tracked» ([atom](https://jotai.org/docs/core/atom)) | сразу, это фундамент |
| `memo` на блоках + React Compiler | автоматический memo вместо ручного | React Compiler стабилен: «now stable and has been tested extensively in production», React 17/18/19, Babel/Vite ([compiler](https://react.dev/learn/react-compiler/introduction)) | сразу после п.1; помнит «only memoizes React components and hooks, not every function» |
| Печать отдельным компонентом, батчинг по rAF | один commit на кадр, а не на дельту; текст — дописыванием в текстовый узел, markdown — только последний блок | свой `useStreamingText` (стор обновляется вне React, flush в state раз в кадр); streamdown — «drop-in replacement for react-markdown», «Memoized rendering for efficient updates», незакрытые блоки через `remend` ([README](https://github.com/vercel/streamdown)) | сразу; streamdown — если понадобится GFM/математика/Mermaid (тянет Tailwind и KaTeX — вес, не сверено) |
| Инкрементальный разбор markdown | парсится хвост, готовые блоки не трогаются | существующий `lib/markdown.ts` (140 строк): резать по последней пустой строке, хвост — один абзац | сразу, без новой зависимости |
| Подсветка вне главного потока | длинные fence не замирают ввод | hljs (есть, синхронный) → Worker + кэш по `hash(code+lang)`; shiki — точнее (TextMate/WASM), но старт и грамматики тяжелее (не сверено) | кэш — сразу; Worker — если fence > 200 строк; shiki — не в v1 |
| CSS containment | браузер пропускает layout/paint вне вьюпорта; доступность сохраняется | `content-visibility: auto` + `contain-intrinsic-size: auto 500px`: «skips its contents», off-screen «remains in the… accessibility tree»; Baseline с сентября 2024 ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/content-visibility)) | сразу: одно правило на `.block`; учесть: `scrollHeight` становится оценкой — «к последнему» перевести на IntersectionObserver sentinel |
| Виртуализация | в DOM только видимое | TanStack Virtual — headless, React/Solid/Svelte/Vue, гайд по чатам ([intro](https://tanstack.com/virtual/latest/docs/introduction)); virtua — «zero-config», динамические высоты, reverse, «~3kB gzipped», React 16.14+ ([README](https://github.com/inokawa/virtua)); react-virtuoso — «Variable-sized items work automatically», sticky-to-bottom, Message List — коммерческая ([site](https://virtuoso.dev/)) | если после memo + containment 10 000 элементов не влезут в бюджет; из трёх — TanStack (тот же API при смене фреймворка) или virtua (меньше) |
| Анимации только transform/opacity | без layout/paint на кадр | заменить `left` на `transform: translateX` (`styles.css:336`), `background` у `.step.flash` — на псевдоэлемент с `opacity` | сразу |
| Signals | обновление DOM без ререндера компонента | TC39 Signals — Stage 1, «April 2024 TC39 agenda for Stage 1» ([proposal](https://github.com/tc39/proposal-signals)); Preact Signals / Solid / Svelte 5 — свои реализации | не в v1: в React то же даёт п.1 + Compiler |
| Альтернативы фреймворка | мелкозернистая реактивность без VDOM | Solid, Svelte 5 (runes), Preact (`@preact/compat`) | не в v1 — см. §6.1 |

Что берём по порядку: (1) стор с неизменяемыми элементами и подпиской на блок → (2) `memo` + Compiler → (3) печать
отдельным компонентом → (4) кэш подсветки и дифов → (5) `content-visibility` → (6) анимации → (7) виртуализация, если
нужно. Шаги 1–5 — дни; 7 — неделя с тестами раскладки.

## 4. Как рисуют длинные диалоги агентов другие

| Кто | Как сворачивают | Что перенимаем | Источник |
|---|---|---|---|
| Claude Code Desktop | режимы детализации: Normal — «Tool calls collapsed into summaries, with full text responses», Thinking — «+ Claude's thinking», Verbose — всё; переключение Ctrl+O; «panes you can arrange in any layout: chat, diff, browser, terminal, file, plan, tasks, and subagent»; «tasks pane shows the background work… subagents, background shell commands»; diff по файлам; побочные вопросы `Cmd+;` | три режима на всю ленту (одна клавиша), задачи — отдельной панелью фона, панелей больше двух | [desktop docs](https://code.claude.com/docs/en/desktop), 07.12 |
| Zed | «Responses stream in with indicators showing which tools the model is using»; Review Changes → мульти-буфер, «accept or reject each individual change hunk»; «Context Compacted entry that you can expand»; стрелки к последнему промпту/началу; «Messages sent while the agent is in the generating state get, by default, queued»; раскладки Agentic/Classic | компакция — раскрытой записью (в бете уже так), очередь реплик (уже есть), ревью по хункам | [agent-panel](https://zed.dev/docs/ai/agent-panel), 07.12 |
| opencode | «terminal-based interface, desktop app, or web app»; сервер в Docker; `opencode pair` — «Links work once and expire in 5 minutes» | один сервер, разные клиенты; pairing-ссылка вместо пароля для веба | [docs](https://opencode.ai/docs/), 07.12 |
| VS Code | см. §5.1 | модель панелей | [custom-layout](https://code.visualstudio.com/docs/configure/custom-layout), 07.12 |
| Claude.ai, ChatGPT, Cursor, v0, Warp | по знаниям: Claude.ai — «Thought for N s» одной строкой, инструменты группой в строку с раскрытием, артефакт справа; ChatGPT — «Thought for…» и шаги чипами; Cursor — вызовы по файлам с чекпоинтами, ревью справа; v0 — чат слева, превью/код справа; Warp — блоки «команда + вывод» | **не сверено** (WebSearch 429) | — |

Общее: никто не показывает поток инструментов развёрнутым по умолчанию; свернутое — одной строкой с глаголом и
итогом (в бете `StepRow` так и делает — проблема в том, что правки раскрыты, `Feed.tsx:504`); уровень детализации —
глобальный переключатель, а не клик по каждому блоку.

## 5. Информационная архитектура «пульта»

### 5.1 Модели

- **VS Code** (сверено): Primary Side Bar с Activity Bar → Editor area → Panel снизу (Problems/Terminal/Output) →
  Secondary Side Bar напротив; views перетаскиваются между контейнерами, «VS Code will remember the layout of views
  and panels across your sessions», Reset View Locations, Zen mode, locked groups.
- **Zed** (сверено): docks слева/справа/снизу, панели (проект, терминал, агент), Agent Panel + Threads Sidebar рядом в
  раскладке Agentic.
- **Warp** (не сверено): терминал блоками, агент — панелью с шагами.
- **Бета** (`panelLayout.ts`, `Panel.tsx`): одна панель, dock right/bottom/left/floating, «на весь экран», 7 вкладок →
  4 группы («Изменения · Задачи · Контекст · Инструменты»), подвкладки у «Инструментов». Механика панели хорошая;
  беда — в группировке и в том, что панель одна.

### 5.2 Принципы v2

1. **Пять зон, как VS Code:** activity bar (иконки) · side bar (список) · центр (лента + композер) · правая панель
   (инструменты) · нижняя панель (терминал/журналы — опционально). Две панели видны одновременно (файлы + терминал).
2. **Activity bar — по ролям, не по инструментам:** Сессии · Задачи (доска проекта — `requirements.md` §7) · Знания (КБ) ·
   Поиск · Настройки. «Задачи» уходят из правой панели: задачи проекта — уровень activity bar, план сессии — полоса над
   композером (в бете `TaskStrip` уже есть) и раскрывающаяся карточка в ленте.
3. **Правая панель — две группы, а не семь вкладок:**
   - *Приложение* (новое, закрывает «мало инфы о поднятых приложениях»): что запущено, порты и адреса, журналы,
     превью. Порты — внутри, отдельной вкладкой не нужны.
   - *Инструменты:* Файлы · Изменения · Терминал · Браузер. Вкладки — пилюли с drag&drop и порядком; «Браузер» и
     «Терминал» — по клику на порт/в «Файлах».
4. **Контекст** — не вкладка, а шкала в строке статуса с поповером (категории, «сжать сейчас»). В строке не больше пяти
   пунктов — правило дизайн-системы уже это говорит.
5. **Раскладка сохраняется** (dock, ширины, порядок вкладок, режим детализации) — на пользователя, в localStorage; на
   сервер — позже, когда появится «команда».
6. **Режим детализации ленты** — Normal / Thinking / Verbose, как Claude Code Desktop: одна клавиша, состояние в
   настройках сессии. Это и есть ответ на «много команд и размышлений»: по умолчанию — Normal, шаги одной строкой
   группой («12 шагов · 3 мин» — в бете есть), правки свернуты, счётчик «Изменения N» — в шапку сессии.

### 5.3 Мобильные раскладки

- **Нижние вкладки** (4): Сессии · Лента · Приложение · Ещё. Лента — «дом»; панель инструментов — **шторка** снизу:
  пол-экрана/весь экран, свайп вниз; как в Telegram Mini App `mode=compact` против full-screen ([Bot API](https://core.telegram.org/bots/webapps), 07.12).
- **Композер над клавиатурой:** `visualViewport`, не `window.innerHeight`; в Telegram — `viewportStableHeight`
  («should not be used to pin interface elements to the bottom of the visible area» — про `viewportHeight`), запрет
  свайпа-закрытия при открытом композере (`disableVerticalSwipes`), `safeAreaInset`.
- **Telegram Mini App** = тот же веб-бандл + `telegram-web-app.js`: авторизация по `initData` (HMAC от токена бота,
  «initDataUnsafe… should not be trusted»), сервер выдаёт сессию; полный экран с Bot API 8.0; прямые ссылки
  `t.me/<bot>/<app>` («Starting from Bot API 7.6, by default, Mini Apps of this type open to full-screen height»).
- **Правая панель на телефоне** — не «сбоку», а режим: открытый файл/диф занимает экран, назад — в ленту. «Нужно от
  тебя» — карточкой поверх композера с большим Y/N.

### 5.4 Просмотр html и md

- **md** — тем же `Markdown`-компонентом в панели «Файлы»; относительные ссылки — по дереву проекта; файлы правки —
  с дифом. Сегодня `FilesTab` открывает текст без рендера (боль §4 требований).
- **html** — в «Браузер»: supervisor раздаёт папку проекта (или только запрошенный файл) на loopback-порту с
  read-only-префиксом, панель «Браузер» умеет `127.0.0.1:<порт>` (умеет — `architecture/README.md` про карту).
  Для веб/PWA — тот же порт наружу через транспорт канала. Движок браузера панели сегодня — `<iframe>`; для
  «выбрать элемент» нужны `<webview>`/multi-webview (заметка в `BrowserTab.tsx:5`), для просмотра достаточно iframe.

## 6. Рекомендация

### 6.1 Стек

| Слой | Рекомендация | Почему не иначе |
|---|---|---|
| Фреймворк | **React 19** + React Compiler (Vite) | команда и экосистема (xterm, TanStack/virtua, streamdown — React-first); компилятор стабилен; боли — в архитектуре стора, не в VDOM. Solid/Svelte 5 — точный прирост дают только на «всё перерисовывается», а это чинится подписками. Preact — совместимость с React 19 не сверена |
| Состояние | **zustand** (или jotai): normalized store, `items: Map<id, FeedItem>`, обновление = новый объект элемента; каждый `AgentBlock`/`StepRow` — `memo` + свой селектор по id | «Doesn't wrap your app in context providers», селекторы «efficient for atomic state picks»; jotai — если больше производных величин (контекст, usage) |
| Лента | блоки `memo`; печать — `StreamingText` (стор вне React, flush rAF, разбор хвоста); `content-visibility: auto`; виртуализация — по бюджету | §3 |
| Подсветка | hljs + кэш, Worker при длинных fence | уже есть, легче shiki |
| Диф | `lineDiff` — в кэш по `(old,new)` и в Worker; для истории — хранить готовые хунки на сервере (в `transcript.get`), как SDK отдаёт `structuredPatch` | убирает LCS из рендера совсем |
| Оболочка | **веб-приложение + тонкий Electron за `ShellAdapter`**; Tauri — за измеренным порогом | §1 |
| Транспорт клиента | прямой WSS как основной; ssh-туннель — режим `ShellAdapter` для десктопа | решает «Каналы и транспорт»; здесь только зависимость |

### 6.2 Бюджет производительности

| Метрика | Бюджет | Как мерить |
|---|---|---|
| Поток | ≤ 1 commit на кадр; 0 long task (>50 мс) на главном потоке во время печати; видимое обновление текста ≥ 30 fps | Performance, `PerformanceObserver({type:'longtask'})` |
| Ввод | нажатие клавиши → символ в композере < 16 мс при любом потоке | Event Timing API / ручные метки |
| Лента | 10 000 элементов в модели: скролл 60 fps, в DOM ≤ 50 блоков (виртуализация) или layout/paint только видимых (containment) | сценарий «длинная сессия» на стенде |
| Переключение сессии | из кэша < 200 мс до первого кадра, из сети < 1 с; позиция скролла сохраняется | метки `performance.mark` |
| Первый экран, телефон | < 1 с на среднем Android по 4G: начальный JS ≤ 200 КБ gz, xterm/hljs/диф — лениво | Lighthouse; разбивка chunks — Vite `manualChunks` |
| Память | рендерер < 150 МБ на сессии из 10 000 элементов после 10 мин потока; без роста между ходами | heap snapshot |
| Старт десктопа | окно → интерактив < 1,5 с | метка в main |

### 6.3 Путь по этапам

| Этап | Что | Выход |
|---|---|---|
| 0. Протокол ленты | сервер шлёт элементы с готовыми хунками и «версией» элемента; `transcript.get` страницами | старый клиент читает, новый — без LCS |
| 1. Веб + VPS | React 19 + zustand + `ShellAdapter` (веб-реализация), supervisor раздаёт статику и WSS, авторизация | владелец открывает с телефона; профили §2.3 — в бюджет |
| 2. PWA + Telegram | Service Worker, manifest, `initData`-вход, шторки | мобилка «без нативного приложения» |
| 3. Десктоп | Electron: `ShellAdapter` (ssh-фолбэк, уведомления, автозапуск, тре — по нужде), локальная среда с `ELECTRON_RUN_AS_NODE` | установщик, автообновление как сегодня |
| 4. Tauri? | только если этап 3 показал память/старт вне бюджета или нужна нативная мобилка | тот же фронтенд, другой адаптер |

Этапы 1–2 не требуют решений по локальной среде и подписи установщика. Этап 3 переиспользует `tunnel.mjs`,
`updater.mjs`, `npm-channel.mjs` как есть.

### 6.4 Риски

- **Транспорт.** Если владелец не открывает порт и не хочет домен/Cloudflare — веб-каналы упираются в релей; тогда
  десктоп остаётся на ssh, а мобильный канал — через релей («Каналы и транспорт»).
- **WKWebView.** При переезде на Tauri маковская Safari-специфика (containment, Clipboard, File System Access)
  становится нашей; Electron этого не имеет.
- **React Compiler** на коде с мутациями может замемоить устаревшее: включать только после п.1 и с eslint-плагином.
- **Виртуализация** ломает «найти на странице» и выделение через блоки — mitigation: containment до последнего.
- **Node-сайдкар** в Tauri: ещё ~30 МБ и своя история обновлений (не сверено).

## Развилки для владельца

1. **Оболочка десктопа.** А) тонкий Electron за `ShellAdapter` *(рекомендую)*; Б) Tauri v2 сейчас; В) вообще без
   оболочки — PWA. Рекомендую А с порядком «сначала веб»: боль — в рендере, Electron даёт Node для локальной среды
   и рабочий апдейтер; Б — 3–5 недель и WKWebView/WebView2/WebKitGTK вместо лагов; В возможна, только если
   локальная среда не нужна (см. 2).
2. **Локальная среда («этот компьютер») в v1.** А) отложить, v1 = VPS + веб *(рекомендую)*; Б) делать сразу.
   В требованиях — «не дошёл»; отложив, убираем из v1 Node-рантайм, ssh-фолбэк и подпись установщика разом.
3. **Транспорт.** А) прямой WSS (порт/домен/Cloudflare Tunnel — что решит «Каналы и транспорт»), ssh — фолбэк
   десктопа *(рекомендую)*; Б) только ssh-туннели — тогда веб/PWA/TG идут через релей, который надо строить и держать.
4. **Каркас ленты.** А) React 19 + Compiler + zustand, порядок «подписки → containment → виртуализация по бюджету»
   *(рекомендую)*; Б) Solid/Svelte 5 для ленты; В) Preact + signals. А чинит причину (§2.1) за дни и сохраняет
   экосистему; Б/В — выигрыш только там, где всё ещё «всё перерисовывается».
5. **Правая панель.** А) две группы «Приложение» и «Инструменты», «Задачи» — в activity bar, «Контекст» — в статус,
   режимы Normal/Thinking/Verbose *(рекомендую)*; Б) оставить четыре вкладки беты. А закрывает три жалобы сразу:
   «группировка — UX-хуйня», «мало инфы о приложениях», «много команд и размышлений».

## Не сверено

- Память и старт Electron против Tauri на этом приложении — чисел нет, только артефакты релиза.
- Размер Node-бинарника для сайдкара (~30 МБ сжатым — по памяти).
- claude.ai, ChatGPT, Cursor, v0, Warp — по знаниям; WebSearch был недоступен.
- Telegram Mini App: какие именно движки webview на платформах — в документации не названо; iOS-пуш для PWA — по знаниям.
- Совместимость Preact/`@preact/compat` с React 19; стоимость `withMutations` (пословный диф) в мс.
- Tauri: плагины autostart и «не засыпать»; крейты ssh/pty в проде.
- Все «гипотезы» из §2.2 (11, 15, 17, 19, 20) — до профилирования на стенде по §2.3.
