// Рукописная часть карты программы: то, что нельзя вычесть из кода сканированием, — группировка файлов,
// описания ключевых модулей, дорожки сообщений, причины переходов, данные на диске, карта починок из журнала.
// Числа (файлы, строки, кадры, переходы) build.mjs берёт из кода и сверяет с тем, что записано здесь.

/** Части карты кода. Файлы, не попавшие ни в одну часть, build.mjs относит в «Прочее» пакета и предупреждает. */
export const areas = [
  {
    id: 'proto', pkg: 'protocol', title: 'Схема кадров', dirs: ['packages/protocol/src'],
    note: 'Единственное место, где описаны кадры UI ↔ supervisor (zod). Типы клиента и сервера выводятся отсюда.',
  },
  {
    id: 'core', pkg: 'supervisor', title: 'Ядро сессии', files: [
      'packages/supervisor/src/session/manager.ts', 'packages/supervisor/src/session/engine.ts', 'packages/supervisor/src/session/sdk.ts',
      'packages/supervisor/src/session/types.ts', 'packages/supervisor/src/session/state.ts', 'packages/supervisor/src/session/asyncQueue.ts',
      'packages/supervisor/src/session/tasks.ts', 'packages/supervisor/src/session/liveLimits.ts', 'packages/supervisor/src/session/outputTokens.ts',
      'packages/supervisor/src/transcript.ts', 'packages/supervisor/src/thinkingStore.ts', 'packages/supervisor/src/state-store.ts',
      'packages/supervisor/src/ringbuffer.ts', 'packages/supervisor/src/compactSummary.ts',
    ],
    note: 'Реестр сессий, вывод состояний, очередь реплик, сон и возобновление; одна сессия = один движок поверх Agent SDK.',
  },
  {
    id: 'server', pkg: 'supervisor', title: 'Сервер и сборка', files: [
      'packages/supervisor/src/wss.ts', 'packages/supervisor/src/supervisor.ts', 'packages/supervisor/src/main.ts',
      'packages/supervisor/src/index.ts', 'packages/supervisor/src/version.ts', 'packages/supervisor/src/pool.ts', 'packages/supervisor/src/delegate.ts',
    ],
    note: 'Один сокет на клиента (или stdio), разбор команд, догон по lastSeq; сборка всех частей в supervisor.ts.',
  },
  {
    id: 'acc', pkg: 'supervisor', title: 'Аккаунты, модели, MCP', files: [
      'packages/supervisor/src/profiles.ts', 'packages/supervisor/src/accounts.ts', 'packages/supervisor/src/providerModels.ts', 'packages/supervisor/src/usage.ts',
      'packages/supervisor/src/mcp.ts', 'packages/supervisor/src/mcpShared.ts', 'packages/supervisor/src/mcpCatalog.ts', 'packages/supervisor/src/sessionSearch.ts',
      'packages/supervisor/src/serverKeys.ts', 'packages/supervisor/src/envProbe.ts', 'packages/supervisor/src/dockerEnv.ts',
    ],
    note: 'Профиль аккаунта = окружение процесса Claude Code (папка конфига, ключи, модели). Вход и MCP делаются самим Claude Code.',
  },
  {
    id: 'proj', pkg: 'supervisor', title: 'Проекты и переезд', files: [
      'packages/supervisor/src/projects.ts', 'packages/supervisor/src/storage.ts', 'packages/supervisor/src/migrate.ts',
      'packages/supervisor/src/migratePackage.ts', 'packages/supervisor/src/migrateImport.ts',
    ],
    note: 'Проект = имя → папка в каждой среде. Переезд пакетом: аккаунты, MCP, проекты git-бандлом, сессии с транскриптами.',
  },
  {
    id: 'panels', pkg: 'supervisor', title: 'Панели', dirs: ['packages/supervisor/src/panels'],
    note: 'Терминал (PTY), файлы, git, порты, браузер на сервере. Живут в supervisor и переживают реконнект; их потоки идут мимо seq.',
  },
  {
    id: 'scripts', pkg: 'scripts', title: 'Стенд и живые проверки', dirs: ['packages/supervisor/scripts'],
    note: 'Демо-сервер без токенов, подставной шлюз, сценарии e2e на настоящем CLI, пробы поведения SDK, сборка сервера.',
  },
  {
    id: 'main', pkg: 'desktop', title: 'Electron, main-процесс', dirs: ['apps/desktop/main'],
    note: 'Туннель до сервера, мост IPC, локальный supervisor, установщик сервера, обновления.',
  },
  {
    id: 'client', pkg: 'desktop', title: 'Клиент supervisor\'а', files: [
      'apps/desktop/renderer/src/supervisor.ts', 'apps/desktop/renderer/src/connections.ts', 'apps/desktop/renderer/src/cache.ts',
      'apps/desktop/renderer/src/notifications.ts', 'apps/desktop/renderer/src/terminals.ts', 'apps/desktop/renderer/src/ports.ts',
      'apps/desktop/renderer/src/files.ts', 'apps/desktop/renderer/src/composeBus.ts',
    ],
    note: 'По одному клиенту на подключение: WSS или ipc://, реконнект с догоном, запросы с ответом, кэш в IndexedDB.',
  },
  {
    id: 'lib', pkg: 'desktop', title: 'Модель интерфейса (чистые функции)', dirs: ['apps/desktop/renderer/src/lib'],
    note: 'Лента, формат инструментов, группы сайдбара, очередь, ошибки API, markdown — без React, покрыто тестами.',
  },
  {
    id: 'ui', pkg: 'desktop', title: 'Интерфейс (компоненты)', dirs: ['apps/desktop/renderer/src/components'],
    files: ['apps/desktop/renderer/src/App.tsx', 'apps/desktop/renderer/src/main.tsx', 'apps/desktop/renderer/src/ipc.d.ts', 'apps/desktop/renderer/src/styles.css'],
    note: 'Сайдбар, лента, поле ввода, панели, страницы настроек, кит дизайн-системы; токены тем в styles.css.',
  },
];

/** Описания ключевых файлов (перекрывают первый комментарий файла). */
export const fileNotes = {
  'packages/protocol/src/frames.ts': 'Схема кадров: команды, события, профили, окружение. Единственный источник типов.',
  'packages/supervisor/src/wss.ts': 'Сервер: разбор команд, догон по lastSeq, ринг на сессию, панели, переезд, аккаунты, MCP.',
  'packages/supervisor/src/supervisor.ts': 'Сборка: менеджер, сервер, профили, пул, персистентность; фабрики процессов.',
  'packages/supervisor/src/main.ts': 'Точка входа: порт, транспорт, лимиты из env.',
  'packages/supervisor/src/session/manager.ts': 'Реестр сессий, seq, вывод состояний, очередь реплик, сон и лимит живых, возобновление и форк.',
  'packages/supervisor/src/session/engine.ts': 'Одна сессия: сообщения SDK → кадры, карточки разрешений, interrupt, флаги.',
  'packages/supervisor/src/session/sdk.ts': 'Адаптер Agent SDK → фабрика движка. Единственное место, зависящее от SDK.',
  'packages/supervisor/src/session/types.ts': 'Узкие типы на границе с SDK.',
  'packages/supervisor/src/session/state.ts': 'Таблица переходов состояний и счётчик seq.',
  'packages/supervisor/src/transcript.ts': 'Чтение транскрипта Claude Code: ресинк ленты, сверка очереди, картинки из истории.',
  'packages/supervisor/src/thinkingStore.ts': 'Журнал текста размышлений — в транскрипте его нет.',
  'packages/supervisor/src/state-store.ts': 'Реестр сессий в state.json, переживает kill -9.',
  'packages/supervisor/src/ringbuffer.ts': 'Ринг событий сессии для догона после обрыва.',
  'packages/supervisor/src/pool.ts': 'Пул тёплых процессов Claude (prewarm SDK).',
  'packages/supervisor/src/delegate.ts': 'Делегирование: инструмент воркеру, воркер-сессия в worktree, итог родителю.',
  'packages/supervisor/src/profiles.ts': 'Профили аккаунтов: окружение процесса, модели, умолчания.',
  'packages/supervisor/src/accounts.ts': 'Добавление аккаунта и вход в подписку на сервере.',
  'packages/supervisor/src/providerModels.ts': 'Список моделей у провайдера (GET /v1/models).',
  'packages/supervisor/src/usage.ts': 'Лимиты аккаунта: подписка Claude, квота z.ai.',
  'packages/supervisor/src/mcp.ts': 'MCP-подключения аккаунта — командами самого Claude Code.',
  'packages/supervisor/src/mcpShared.ts': 'Общий список MCP среды с выключателями по аккаунтам.',
  'packages/supervisor/src/mcpCatalog.ts': 'Каталог официального реестра MCP.',
  'packages/supervisor/src/sessionSearch.ts': 'Поиск сессий, начатых вне Perimeter.',
  'packages/supervisor/src/envProbe.ts': 'Что стоит в среде и чего не хватает.',
  'packages/supervisor/src/serverKeys.ts': '«С сервера»: ssh-ключи, проверка GitHub.',
  'packages/supervisor/src/projects.ts': 'Проекты: имя → папка среды.',
  'packages/supervisor/src/storage.ts': 'Корень проектов: превью и создание.',
  'packages/supervisor/src/migrate.ts': 'Переезд, опись: что хранит сервер.',
  'packages/supervisor/src/migratePackage.ts': 'Пакет переезда: аккаунты, MCP, проекты, сессии.',
  'packages/supervisor/src/migrateImport.ts': 'Импорт пакета на цель, не ломая существующее.',
  'packages/supervisor/src/panels/terminal.ts': 'Терминалы панели: PTY на сервере, живут в supervisor.',
  'packages/supervisor/src/panels/rbrowser.ts': 'Браузер на сервере: Chromium, кадры JPEG по CDP, поиск и запуск браузера.',
  'packages/supervisor/src/panels/ports.ts': 'Что слушает машина supervisor.',
  'packages/supervisor/src/panels/fs.ts': 'Файлы сессии: список и чтение внутри папки.',
  'packages/supervisor/src/panels/git.ts': 'git status папки сессии.',
  'packages/supervisor/src/panels/index.ts': 'Реестр панелей и маршрутизация их команд.',
  'packages/supervisor/src/panels/paths.ts': 'Конфайнмент путей: всё относительно папки сессии.',
  'packages/supervisor/scripts/demo-server.ts': 'Стенд без Claude и токенов: настоящий сервер, сценарный движок вместо SDK.',
  'packages/supervisor/scripts/ui-shot.ts': 'Снимки стенда: Chromium без окна, сценарий на JS.',
  'packages/supervisor/scripts/fake-gateway.ts': 'Подставной Anthropic-совместимый шлюз: видно, что реально ушло в API.',
  'packages/supervisor/scripts/fake-claude.mjs': 'Подставной Claude Code для тестов аккаунтов и MCP.',
  'packages/supervisor/scripts/e2e-gateway.ts': 'e2e: настоящий supervisor + настоящий Claude Code против подставного шлюза.',
  'packages/supervisor/scripts/e2e-queue.ts': 'e2e очереди реплик на настоящем CLI.',
  'packages/supervisor/scripts/e2e-compact.ts': 'e2e сжатия контекста на настоящем CLI.',
  'packages/supervisor/scripts/e2e-migrate.ts': 'e2e переезда: два supervisor\'а, настоящий Claude Code.',
  'packages/supervisor/scripts/e2e-bundle.ts': 'Прогон серверной сборки перед релизом.',
  'packages/supervisor/scripts/killtest.ts': 'kill -9 supervisor → рестарт → лента идентична.',
  'packages/supervisor/scripts/build-server.mjs': 'Сборка supervisor для сервера: один файл + package.json с зависимостями.',
  'packages/supervisor/scripts/bench.ts': 'Нагрузочный замер: события через WSS.',
  'apps/desktop/main/index.mjs': 'Окно Electron, подключения VPS, локальный supervisor.',
  'apps/desktop/main/tunnel.mjs': 'Встроенный ssh-туннель (ssh2): keepalive, backoff, сброс.',
  'apps/desktop/main/connections.mjs': 'Список подключений в ~/.perimeter-client.',
  'apps/desktop/main/preload.mjs': 'Мост IPC main ↔ рендерер.',
  'apps/desktop/main/local-sup.mjs': 'Локальный supervisor: докачка движка, запуск, один запуск за раз.',
  'apps/desktop/main/local-server.mjs': 'Локальная среда в собранном приложении.',
  'apps/desktop/main/server-install.mjs': 'Установщик supervisor на сервер по ssh.',
  'apps/desktop/main/server-autoupdate.mjs': 'Supervisor на серверах обновляется за приложением.',
  'apps/desktop/main/updater.mjs': 'Обновление приложения.',
  'apps/desktop/main/npm-channel.mjs': 'Канал npm: новая версия из реестра.',
  'apps/desktop/main/ssh-keys.mjs': 'Первый вход на сервер паролем → ключ приложения.',
  'apps/desktop/renderer/src/supervisor.ts': 'Клиент supervisor\'а: по одному на подключение; WSS или ipc://, реконнект с догоном, дедупликация по seq, запросы ack/err, пульс.',
  'apps/desktop/renderer/src/App.tsx': 'Корень интерфейса: выбранная сессия, страницы, панели, горячие клавиши.',
  'apps/desktop/renderer/src/connections.ts': 'Подключения в рендерере: транспорт, включённость.',
  'apps/desktop/renderer/src/cache.ts': 'Кэш в IndexedDB: списки и ленты открытых сессий.',
  'apps/desktop/renderer/src/terminals.ts': 'xterm вне React: переживают переключение вкладок.',
  'apps/desktop/renderer/src/ports.ts': 'Проброс портов на компьютер владельца.',
  'apps/desktop/renderer/src/lib/feedModel.ts': 'Модель ленты: блоки «ты» / «агент», группы шагов, карточки.',
  'apps/desktop/renderer/src/lib/toolFormat.ts': 'Форматирование вызовов и результатов инструментов.',
  'apps/desktop/renderer/src/lib/queued.ts': '«В очереди»: сверка ленты с серверной очередью.',
  'apps/desktop/renderer/src/lib/sessionGroups.ts': 'Группы сайдбара: ждут тебя, работает, готова, остыла.',
  'apps/desktop/renderer/src/lib/envSections.ts': 'Обе среды в одном сайдбаре.',
  'apps/desktop/renderer/src/lib/apiErrors.ts': 'Ошибки API человеческим языком.',
  'apps/desktop/renderer/src/lib/markdown.ts': 'Мини-разбор маркдауна без HTML.',
  'apps/desktop/renderer/src/lib/providers.ts': 'Матрица способностей провайдеров и слот компонента.',
  'apps/desktop/renderer/src/components/Feed.tsx': 'Лента.',
  'apps/desktop/renderer/src/components/Sidebar.tsx': 'Сайдбар: проекты по группам через все среды, «Ждут тебя», архив.',
  'apps/desktop/renderer/src/components/Composer.tsx': 'Поле ввода и выбор аккаунт · модель · режим.',
  'apps/desktop/renderer/src/components/Panel.tsx': 'Система панелей: положение, док, плавающее окно.',
  'apps/desktop/renderer/src/components/PanelTabs.tsx': 'Вкладки панели: Изменения, Задачи, Контекст, Инструменты.',
  'apps/desktop/renderer/src/components/Ask.tsx': 'Карточка разрешения и вопроса агента.',
  'apps/desktop/renderer/src/styles.css': 'Токены тем и стили интерфейса.',
};

/** Слои: из чего собрана программа и чем они соединены. */
export const layers = [
  {
    id: 'window', title: 'Окно (Electron)', sub: 'apps/desktop',
    boxes: [
      { title: 'main-процесс', lines: ['ssh-туннель до сервера, мост IPC, локальный supervisor', 'установщик сервера, обновления приложения и supervisor\'ов'], area: 'main' },
      { title: 'рендерер (React)', lines: ['клиент supervisor\'а, лента, панели, страницы настроек', 'кэш в IndexedDB — окно открывается мгновенно'], area: 'client' },
    ],
    linkInside: 'IPC (preload)',
  },
  {
    id: 'proto', title: 'Кадры', sub: 'packages/protocol', area: 'proto',
    boxes: [{ title: 'zod-схемы команд и событий', lines: ['один источник типов для окна и сервера', 'неизвестное поле отбрасывается, неизвестный кадр игнорируется'] }],
  },
  {
    id: 'sup', title: 'Supervisor (Node)', sub: 'packages/supervisor · systemd на VPS или локально', area: 'server',
    boxes: [
      { title: 'wss.ts — сервер', lines: ['сокет на клиента или stdio, разбор команд', 'догон по lastSeq, ринг 2000 кадров на сессию'] },
      { title: 'manager.ts — реестр', lines: ['состояния из событий, очередь реплик, сон и лимит живых'] },
      { title: 'engine.ts → sdk.ts', lines: ['сообщения Agent SDK → кадры', 'карточки разрешений, interrupt'] },
      { title: 'вокруг ядра', lines: ['профили и аккаунты, проекты, панели, переезд, MCP'], area: 'acc' },
    ],
  },
  {
    id: 'claude', title: 'Движок', sub: 'внешний по отношению к коду',
    boxes: [{ title: 'процесс Claude Code', lines: ['один процесс на сессию, stream-json по stdio', 'транскрипт пишет сам: ~/.claude/projects/**/*.jsonl'] }],
  },
  {
    id: 'disk', title: 'Данные на диске', sub: '~/.perimeter · ~/.claude · ~/.perimeter-client',
    boxes: [{ title: 'реестр, профили, проекты, журнал размышлений', lines: ['переживают kill -9: сессия возрождается по transcript + session id'] }],
  },
];
/** Чем соединены слои (между соседними строками layers). */
export const layerLinks = [
  { label: 'JSON-кадры: websocket по ssh-туннелю, stdio-relay без портов или IPC (локальная среда)', both: true },
  { label: 'кадры уходят в supervisor и возвращаются событиями с seq', both: true },
  { label: 'Agent SDK: stream-json по stdin/stdout', both: true },
  { label: 'файлы: реестр и транскрипты', both: false },
];

/** Дорога сообщения. Шаги сверены с кодом (wss.ts handleCmd/handleHello, manager.ts, engine.ts, supervisor.ts клиента). */
export const flows = [
  {
    id: 'send', title: 'Реплика туда', note: 'От поля ввода до процесса Claude Code.',
    steps: [
      ['Композер → sendText', 'Клиент ставит реплику в ленту с локальной меткой и сразу переводит сессию в «работает».'],
      ['Кадр cmd:message.send', 'Сессия, текст, метка клиента. Локальная среда — через IPC в main, VPS — через ssh-туннель.'],
      ['manager.send()', 'Мёртвая — возрождается (процесс с --resume). Занятая — реплика встаёт в очередь сессии. Состояние → working.'],
      ['engine → SDK → stdin', 'Реплика уходит в очередь ввода; SDK пишет её в процесс Claude Code.'],
      ['Ответ с очередью', 'Клиент получает ack и текущую очередь сессии — «в очереди» теперь знает сервер.'],
    ],
  },
  {
    id: 'events', title: 'События обратно', note: 'От процесса Claude Code до ленты.',
    steps: [
      ['SDK → engine', 'Сообщение SDK (текст, вызов инструмента, результат, итог хода) превращается в черновик кадра.'],
      ['manager.dispatch', 'Вывод состояния, проверка по схеме, номер seq — монотонный на сессию, без дыр.'],
      ['Сервер: ринг и рассылка', 'Кадр кладётся в ринг сессии и уходит всем подключённым клиентам.'],
      ['Клиент', 'Дедупликация по seq, живые карточки разрешений, модель ленты, кэш.'],
      ['Панели — отдельно', 'Терминал и браузер на сервере идут своим потоком, мимо seq; при обрыве восстанавливаются переподпиской.'],
    ],
  },
  {
    id: 'resync', title: 'После обрыва', note: 'Соединение рвётся — лента догоняется без потерь.',
    steps: [
      ['cmd:hello с lastSeq', 'Клиент переподключается и говорит, какой seq он видел по каждой известной сессии.'],
      ['Догон из ринга', 'Сервер шлёт пропущенные кадры; клиент «впереди» сервера — номера будут переиспользованы.'],
      ['RESYNC_NEEDED', 'Глубже ринга — клиент просит transcript.get: читается транскрипт Claude Code, размышления подставляются из журнала.'],
      ['Висящие карточки', 'В транскрипте их нет, поэтому сервер досылает их отдельно.'],
      ['Пульс', 'Каждые 10 с ping; два промаха подряд — окно рвёт соединение само и начинает заново.'],
    ],
  },
];

/** Причины переходов (manager.ts deriveState, send, interrupt, respawn, stop; engine). build.mjs сверяет с таблицей переходов. */
export const triggers = [
  { from: 'creating', to: ['initializing'], what: 'create() → launch(): запись в реестре, первый движок' },
  { from: 'initializing', to: ['idle'], what: 'процесс поднялся и ответил на initialize (onReady), либо пришёл session.init' },
  { from: 'initializing', to: ['working'], what: 'реплика пришла до готовности — Claude Code стартует лениво' },
  { from: 'idle', to: ['working'], what: 'send(), либо сам агент начал писать, либо началось сжатие контекста' },
  { from: 'idle', to: ['waiting_permission'], what: 'карточка разрешения сразу после возобновления или автохода' },
  { from: 'working', to: ['waiting_permission'], what: 'event:permission.request — вызов инструмента или вопрос агенту' },
  { from: 'working', to: ['interrupted'], what: 'interrupt() — Esc' },
  { from: 'working', to: ['idle'], what: 'event:turn.result — ход закончен' },
  { from: ['waiting_permission', 'waiting_input'], to: ['working'], what: 'последняя карточка отвечена (permission.result)' },
  { from: ['waiting_permission', 'waiting_input'], to: ['interrupted'], what: 'interrupt() — Esc' },
  { from: ['waiting_permission', 'waiting_input'], to: ['idle'], what: 'ход кончился, пока стояли на карточке' },
  { from: 'interrupted', to: ['idle'], what: 'итог прерванного хода (turn.result с флагом «остановлено»)' },
  { from: ['creating', 'initializing', 'idle', 'working', 'waiting_permission', 'waiting_input', 'interrupted'], to: ['dead'], what: 'процесс ушёл (ENGINE_EXIT, ENGINE_CRASH) либо stop(): простой, смена аккаунта, лимит живых' },
  { from: ['creating', 'initializing', 'idle', 'working', 'waiting_permission', 'waiting_input', 'interrupted'], to: ['error'], what: 'в таблице есть; код состояние не ставит' },
  { from: ['working', 'waiting_permission'], to: ['waiting_input'], what: 'в таблице есть; код состояние не ставит (вопрос агента показывает то же waiting_permission)' },
  { from: 'dead', to: ['initializing'], what: 'respawn(): сообщение, wake при открытии сессии' },
  { from: 'error', to: ['idle', 'dead'], what: 'в таблице есть; состояние error не ставится' },
];

/** Что лежит на диске. Пути — из кода (supervisor.ts, accounts.ts, wss.ts, connections.mjs, cache.ts). */
export const disk = [
  { where: 'Сервер', path: '~/.perimeter/state.json', what: 'реестр сессий: id, состояние, модель, профиль, очередь реплик, lastSeq', who: 'state-store.ts' },
  { where: 'Сервер', path: '~/.perimeter/profiles.json', what: 'аккаунты: окружение процесса, модели, умолчания; ключи — только здесь', who: 'profiles.ts' },
  { where: 'Сервер', path: '~/.perimeter/profiles-cache.json', what: 'кэш списков моделей аккаунтов', who: 'profiles.ts' },
  { where: 'Сервер', path: '~/.perimeter/accounts/<slug>/', what: 'папка аккаунта Claude (свой CLAUDE_CONFIG_DIR): ключ, настройки, транскрипты', who: 'accounts.ts' },
  { where: 'Сервер', path: '~/.perimeter/projects.json', what: 'проекты: имя → папка', who: 'projects.ts' },
  { where: 'Сервер', path: '~/.perimeter/mcp-shared.json', what: 'общий список MCP среды и выключатели по аккаунтам', who: 'mcpShared.ts' },
  { where: 'Сервер', path: '~/.perimeter/thinking.log', what: 'текст размышлений по подписи блока', who: 'thinkingStore.ts' },
  { where: 'Сервер', path: '~/.perimeter/rb-profile/', what: 'профиль серверного браузера (входы на сайты переживают закрытие)', who: 'panels/rbrowser.ts' },
  { where: 'Сервер', path: '~/.perimeter/migrations/', what: 'пакеты переезда: out — собранные здесь, in — принятые', who: 'wss.ts' },
  { where: 'Сервер', path: '~/.perimeter/server/<версия>/ + current, previous', what: 'сборки supervisor: установщик, откат', who: 'main/server-install.mjs' },
  { where: 'Сервер', path: '~/.claude/projects/<слаг>/<id>.jsonl', what: 'транскрипты Claude Code (или папка аккаунта) — ресинк ленты, сверка очереди', who: 'transcript.ts' },
  { where: 'Окно', path: '~/.perimeter-client/connections.json', what: 'подключения: адрес, ssh-порт, пользователь, ключ, транспорт', who: 'main/connections.mjs' },
  { where: 'Окно', path: '~/.perimeter-client/keys/', what: 'ключи приложения для входа на серверы', who: 'main/ssh-keys.mjs' },
  { where: 'Окно', path: 'IndexedDB «perimeter-cache»', what: 'списки сессий, проекты, аккаунты, ленты открытых сессий', who: 'cache.ts' },
  { where: 'Окно', path: 'localStorage perimeter:*', what: 'настройки интерфейса: тема, транспорт, видимые модели, черновики', who: 'connections.ts и др.' },
];

/** Группы кадров протокола по второй части имени. */
export const frameGroups = [
  { key: 'session', title: 'Сессии и ход' },
  { key: 'profile', title: 'Аккаунты' },
  { key: 'mcp', title: 'MCP' },
  { key: 'project', title: 'Проекты и хранилище' },
  { key: 'migrate', title: 'Переезд' },
  { key: 'term', title: 'Терминал' },
  { key: 'rb', title: 'Браузер на сервере' },
  { key: 'panel', title: 'Файлы, git, порты', keys: ['fs', 'git', 'net'] },
  { key: 'env', title: 'Окружение и ключи', keys: ['env', 'keys'] },
  { key: 'sessions', title: 'Поиск чужих сессий' },
  { key: 'misc', title: 'Соединение и служебные', keys: ['hello', 'ping', 'sys', 'interrupt', 'transcript'] },
];

/**
 * Карта починок: записи журнала решений (docs/decisions.md) о найденном и починенном, руками собранные по областям.
 * Формат: дата | что видели | почему | чем закрыто. Даты — как в журнале.
 */
export const incidents = {
  net: { title: 'Соединение и реконнект', items: [
    ['10.11', '«supervisor не ответил» при правке аккаунта', 'туннель ~150 КБ/с; истории семи сессий грузились при подключении и держали очередь команд', 'история — по открытию сессии'],
    ['26.11', 'медленный канал до VPS', 'исходящий TCP хостера режется (до 75% повторов сегментов), UDP цел', 'замеры; переезд на другой сервер'],
    ['01.12', '«перезапустил — все проекты сбросились»', 'hello нёс lastSeq −1 у перенесённых сессий; схема требовала неотрицательное — сервер отвергал, клиент молча жил по кэшу', 'lastSeq — подсказка; отказ hello — повтор и ошибка вслух'],
    ['01.12', '«черкнул — не отвечало» 4,5 минуты', 'транскрипт 130 МБ и xhigh: Claude Code пережёвывает файл при resume', 'в бэклоге: резать транскрипт, мерить'],
    ['06.12', '«инет пропал — появился: supervisor не отвечает»', 'TCP умирает молча, сокет открыт; переподключение шло только по close', 'пульс каждые 10 с, два промаха — рвём сами, сброс туннеля'],
    ['01.12', '«в очереди» висело, хотя агент взял реплику', 'клиент 5 секунд игнорировал кадр очереди после своей отправки', 'реплика, известная серверу, снимается сразу'],
    ['01.12', 'красный «ход упал» при отправке', 'состояние «работает» приходило с задержкой по туннелю', 'отправка сама ставит «работает»'],
    ['23.11', '«долго жду, пока каждый чат прогрузится»', 'все истории тянулись при подключении', 'кэш в IndexedDB, hello с seq кэша'],
  ] },
  queue: { title: 'Очередь реплик и ход', items: [
    ['30.11', '«в очереди» пропадали после закрытия окна', 'очередь жила в ленте окна; в транскрипт реплика попадала, только когда CLI её брал', 'очередь — собственность supervisor, едет в state.json'],
    ['30.11', '«queued · 33 мин» висело вечно', 'CLI приклеивает реплику к результату инструмента и пишет её записью queue-operation; сверка искала user и читала лишь хвост 512 КБ файла в 105 МБ', 'разбор queue-operation, чтение с места прошлого прохода'],
    ['01.12', 'после рестарта взятая реплика в конце ленты и ложное «ход упал»', 'взятие узнавали поздно — реплика ехала в конец', 'встаёт в конец того хода, где прочитана'],
    ['02.12', 'Esc → красный «ход прерван: смените модель»', 'SDK закрывает прерванный ход как ошибку', 'флаг «остановлено», тихая строка'],
    ['28.11', '«компакт прожимал — написано, что ход упал»', '/compact — ход без текста агента, считался ошибкой', 'итог хода различает ошибку API'],
    ['25.11', 'реплика посреди хода «как будто учтена, а потом второй ответ»', 'движок слал её без parent_tool_use_id: null — CLI не подмешивал', 'поле добавлено, проверено подставным шлюзом'],
  ] },
  claude: { title: 'Дрейф Claude Code и шлюзов', items: [
    ['23.11', 'размышления пропадали после переподключения', 'Claude Code пишет thinking в транскрипт без текста, только подпись', 'свой журнал по подписи блока'],
    ['01.12', 'GLM «режет» размышления', 'max_tokens 32000 у моделей вне списка Claude Code', 'лимит ответа — настройка аккаунта, адаптив по усилию'],
    ['23.11', 'нет списка задач у GLM', 'TaskCreate/Update в режиме SDK даются только старым моделям', 'явный allowedTools'],
    ['12.11', 'z.ai 1211 Unknown Model', 'Claude Code подменяет лишь opus/sonnet/haiku и отрезает [1m]; fable уходит как есть', 'список моделей шлюза фильтруется'],
    ['01.12', 'кольцо «81% при окне 1M»', 'окно искали по суффиксу id, а флаг — в настройке аккаунта', 'контекст считается от long аккаунта'],
    ['12.11', '«пропали все MCP владельца»', 'аккаунту supervisor без явной папки ставился CLAUDE_CONFIG_DIR', 'без явной папки — не ставим'],
    ['16.11', 'режим «Авто» молча блокировал делегирование', 'классификатор шлюза отвергал инструмент с always_ask', 'свой сервер всегда спрашивает карточкой'],
    ['23.11', 'окно автосжатия не менялось на ходу', 'Claude Code читает окно только при старте процесса', 'смена между ходами: процесс гасится'],
    ['12.11', 'GLM из службы уходил в сессии подписки', 'PERIMETER_MODEL применялся ко всем аккаунтам', 'модель по умолчанию — у профиля'],
    ['12.11', 'Cloudflare не пускает на вход', 'безоконный Chromium, IP дата-центра', 'окно на Xvfb; надёжный путь — токен подписки'],
    ['26.11', '«на маке аккаунт не подтянулся»', 'Claude Desktop хранит вход отдельно; не вошедший аккаунт прятался', '«не вошёл» показывается, вход через браузер этой машины'],
  ] },
  ui: { title: 'Клиент: стор и рендер', items: [
    ['23.11', '«моргают, раздражает», «висит», «скачут туда-сюда»', 'превью «Нового проекта» и настройки проектов перезапрашивались на каждое событие; сайдбар пересортировывался на каждом кадре', 'запрос по ключу; сортировка заморожена на время хода'],
    ['30.11', 'пустое окно вместо ошибки', 'любая ошибка рендера гасила окно целиком — поймали на стене', 'граница ошибки у корня'],
    ['30.11', 'слот без провайдера гасил всё', 'providerOf не принимал готовое описание и терял объект', 'принимает и id, и описание'],
    ['01.12', 'после импорта «проекты не создались — по крайней мере в UI»', 'проекты приходили только в hello, клиент обновил лишь сессии', 'список проектов перезапрашивается'],
    ['26.11', '«задачи зависли, крутятся, ничего не делается»', 'крутилка «в работе» стояла и между ходами', 'статичный значок между ходами'],
    ['26.11', 'пустая картинка у агента', 'Windows отдаёт отложенный файл в 0 байт', 'пустые не берём, битмап из буфера'],
    ['23.11', '«подвис — выглядело, что ничего не происходит»', 'модель минутами писала ввод длинного Write', 'строка активности внизу ленты'],
    ['15.11', 'измеритель вкладок панели разъезжал скролл', 'контейнер не сжимался по содержимому', 'max-width + overflow: clip'],
  ] },
  sup: { title: 'Supervisor: сон, панели, память', items: [
    ['26.11', 'шов сна: строка прыгала, «сессия готова» посреди ленты, отправка в гонке', 'будили впритык к отправке, не дожидаясь истории', 'wake при выборе и наборе; отправка ждёт пробуждения'],
    ['10.11', 'терминал: двойное эхо', 'bash -i без PTY на Linux', 'script -qfc и пайпы'],
    ['11.11', 'кадры браузера отставали на 16 с за 20 с', 'сервер жал кадры без оглядки на клиента', 'кадры по подтверждению'],
    ['11.11', 'snap-Chromium из службы не стартует', 'нет пользовательской сессии systemd, старый glibc', 'chrome-headless-shell в домашней папке, профиль AppArmor'],
    ['15.11', 'Chrome ≥157 на Windows: браузер не открывается', 'стартовый процесс выходит с кодом 0, порт CDP не в stderr', 'порт читается из DevToolsActivePort'],
    ['23.11', 'сироты Xvfb на сервере', 'тест с настоящим браузером оставлял виртуальный экран', 'экран гаснет сам, добивается при выходе'],
    ['30.11', '/tmp на сервере переполнен', '219 временных профилей браузера (1,9 ГБ): Chromium умирал раньше уборки', 'временные профили чистятся при старте'],
  ] },
  acc: { title: 'Аккаунты и вход', items: [
    ['12.11', '«ошибка ключ не принят»', 'проверка мини-запросом: Claude Code отвечает success и кодом 0 даже при отказе API', 'смотрим is_error и статус API'],
    ['23.11', 'статусы MCP «не проверялся» затирались', 'быстрый ответ без проверки перезаписывал известные статусы', 'известные статусы сохраняются'],
    ['10.11', 'ENGINE_CRASH с текстом про libc', 'сессия в несуществующей папке', 'честная ошибка «папки нет»'],
  ] },
  install: { title: 'Установка и сборка', items: [
    ['25.11', 'node-pty не собрался на большом VPS', 'npm ci без компилятора молча выкинул необязательный пакет; npm rebuild по отсутствующему — «успешно» вхолостую', 'недостающее доставляется по lock-файлу'],
    ['25.11', 'docker без root: «демон поднялся, но не готов»', 'клиент docker в Debian 13 — отдельный пакет; установщик выходит до включения автозапуска', 'клиент ставим, автозапуск включаем сами'],
    ['25.11', 'CI v0.2.5 «Malformed OpenSSH private key»', 'около 0,6% пар ed25519 от генератора ssh2 битые', 'пара с проверкой, битая — заново'],
    ['23.11', 'CI v0.2.1 собрался с третьей попытки', 'тесты прав 700/600 и ожидание PowerShell падали на Windows-раннере', 'POSIX-проверки под условие, тайминги с запасом'],
    ['01.12', 'CI v0.3.11 упал с той же ошибкой ключа', 'в тесте хост-ключ брали у голого генератора', 'проверенная пара и в тестах'],
    ['23.11', '«No handler registered» в онбординге', 'в main не было обработчика invoke из preload', 'сторож-тест: на каждый invoke есть handle'],
    ['06.12', 'ID сборки сервера зависит от каталога запуска', 'esbuild подписывает модули путями относительно cwd', 'не починено, в бэклоге'],
  ] },
  migrate: { title: 'Переезд', items: [
    ['01.12', '«переезд странно прошёл, без проектов»', 'на цели нет git: клон бандла падал, сессии вставали «без проекта», отчёт был только в окне', 'превью предупреждает, отчёт в журнал, повтор привязывает'],
    ['29.11', 'коммиты на новом сервере падали бы «Author identity unknown»', 'git-имя задано только локально в репозитории', 'git-имя едет с проектом'],
  ] },
  stand: { title: 'Стенд и проверки', items: [
    ['26.11', 'снимок стенда без сида подключался к проду', 'ui-shot выставлял localStorage после запуска приложения', 'сида до запуска, прод только явным флагом'],
    ['01.12', 'стендовый сценарий включил 1M всем моделям реального аккаунта', 'сценарий без сида ушёл в прод 8790', 'сида обязательна, 8790 под запретом'],
  ] },
};

/** Повторяющиеся причины — что общего у большинства починок. */
export const patterns = [
  ['Состояние живёт в двух местах', 'Окно и сервер по-разному понимали «что сейчас» (очередь, «работает», проекты). Правило, к которому пришли: источник истины — supervisor, окно — проекция.'],
  ['Внешний движок меняется молча', 'Claude Code и шлюзы ведут себя не по докам: thinking без текста, max_tokens 32000, окно только при старте. Поведение проверяют пробами на настоящем CLI (scripts/probe-*.ts, fake-gateway), а не по памяти.'],
  ['Сеть ненадёжна по умолчанию', 'Туннель умирает молча, кадры теряются. Поэтому seq без дыр, ринг, ресинк из транскрипта и пульс — каждый из них появился после своего бага.'],
  ['Старый клиент, новый сервер', 'Строгий enum в hello стоил вечера. Кадры с неизвестными полями и типами не роняют приёмник; новые значения — в новых полях.'],
  ['Платформы', 'Windows-раннер CI: прав нет, PowerShell медленный, файл приходит с задержкой. POSIX-проверки — под условие, тайминги с запасом.'],
  ['Стенд не ходит в прод', 'Дважды стендовые сценарии уходили в прод 8790. Сида обязательна, прод — только явным флагом.'],
];

/** Куда смотреть по симптому. */
export const triage = [
  ['Окно показывает не то, что сервер (очередь, состояние, лента)', 'renderer/src/supervisor.ts, lib/queued.ts, lib/feedModel.ts; на сервере — wss.ts (handleHello), session/manager.ts (deriveState)', 'журнал supervisor [ws], кадр event:session.queue'],
  ['После рестарта или переподключения «всё пропало»', 'wss.ts (handleHello, RESYNC_NEEDED), renderer/src/supervisor.ts (sendHello), state-store.ts, transcript.ts', 'строка [boot] в журнале; transcript.get на месте'],
  ['Реплика пропала или вечно «в очереди»', 'session/manager.ts (очередь), transcript.ts (scanTakenMessages), lib/queued.ts', 'e2e-queue.ts, probe-queue.ts на настоящем CLI'],
  ['Ход не идёт, упал, модель не та', 'session/engine.ts, session/sdk.ts, profiles.ts (окружение, модель), lib/apiErrors.ts', 'fake-gateway.ts + e2e-gateway.ts: видно, что ушло в API'],
  ['Моргает, скачет, подвисает', 'App.tsx (эффекты), lib/sessionGroups.ts, SupervisorClient.notify', 'демо-сервер + ui-shot.ts со сценарием'],
  ['Панель: терминал, файлы, браузер, порты', 'supervisor/src/panels/*, renderer/src/terminals.ts, files.ts', 'wss-panels.spec.ts, fake-cdp.ts, настоящий браузер на стенде'],
  ['Установка или обновление сервера', 'main/server-install.mjs, main/server-autoupdate.mjs, packages/supervisor/server/perimeter-server.sh', 'server:install … status, журнал установщика в окне'],
  ['Переезд', 'migrate.ts, migratePackage.ts, migrateImport.ts, components/MigrateTab.tsx', 'e2e-migrate.ts: два supervisor\'а'],
];

/** Что меняется дальше — проект харнесов (docs/design/harness.md). */
export const harness = {
  title: 'Что дальше: шов для других харнесов',
  now: ['engine.ts знает SDK: сам мапит сообщения Agent SDK в кадры', 'один процесс на сессию, сон и лимиты — про процессы', 'ресинк глубже ринга читает транскрипт Claude Code', 'делегирование — инструмент внутри процесса Claude'],
  plan: ['движок ест нейтральные события, каждый харнес мапит свои (Claude, Codex, Gemini, любой ACP)', 'рантайм на аккаунт: один процесс держит много сессий, возобновление — RPC', 'своя лента: журнал событий каждой сессии у supervisor', 'шина делегирования — общий MCP-сервер для всех харнессов'],
  link: '../design/harness.md',
};
