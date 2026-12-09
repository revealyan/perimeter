# Менеджеринг: задачи проекта, отправка агентам, пайплайны

Проект, 06.12.2026. Статус: ждёт решений владельца (§9), код не трогается. Рядом: [harness.md](harness.md) —
харнесы, шина, переиспользование сессий; [design-system.md](design-system.md) — кит и темы; формат стори —
[stories-ux.md](../stories-ux.md).

Запрос владельца: «хочу крч подумать типа в сторону хермеса, но не прям хермеса, крч не автономия, а больше
менеджеринг чтобы я внутри проектов там условно видел таски, отправлял их кого-то делать, мб пайплайны какие-то
строил из нескольких агентов и вот это вот всё».

---

## 1. Чего хотим — и чего не хотим

**Хотим.** Внутри проекта видеть задачи. Отправлять задачу кому-то делать: выбрать кого (харнес · аккаунт ·
модель) и куда (новая сессия или существующая) — и видеть, что она выполняется и кем. Собирать пайплайны из
нескольких агентов: «сделать → ревью → поправить», «перевести → вычитать». Результат принимает человек.

**Не хотим — автономия.**

- Саморасписание: ничего не запускается по cron.
- Цели без человека: агент не крутится сам «до победного», судья-модель не решает, что готово.
- Фоновые циклы, которые никто не запускал: нет диспетчера, который сам разбирает и раздаёт задачи.
- «Сам себя улучшает»: память с подталкиваниями, самостоятельные навыки.
- Агент-оркестратор, который сам создаёт задачи и будит других агентов.

Правило на все случаи: **запуск — кнопкой человека; каждый шаг — сессия, которую видно в окне; сделанная работа
ждёт принятия человеком.**

---

## 2. Hermes: берём и не берём

Hermes Agent (Nous Research) — автономный агент: живёт на сервере, сам планирует, сам учится. Он состоит из
доски (Kanban), делегирования, диспетчера и расписания. Нам нужна **форма** — карточка, ревью, цепочка по ролям —
и не нужен **мотор**: диспетчер, cron, цели. Сверено по официальным докам 06.12.2026 (Источники).

| У Hermes | Берём | Как у нас |
|---|---|---|
| **Kanban.** Карточка: title, body, assignee (profile), priority, статус, результат. «Every task is a row in `~/.hermes/kanban.db`» | да | задача проекта в `~/.perimeter/tasks.json` |
| Kanban: статус `review` — «A task can then remain in `review` until a human approves it» (`kanban.review_dispatch: false`); «Reviewer = human or human-proxy that gates "done"» | да | статус `review` + «Принять / Вернуть с правками» — только человеком |
| Kanban: итог работы отвечает на четыре вопроса — «What changed? How was it verified? What can unblock or retry this if it fails? What risk is still deliberately left open?» | да | вводная просит итог в таком виде; итог лежит в карточке |
| Kanban: «frontier orchestrator, inexpensive workers» | да | у каждого шага свой аккаунт и модель: ревью и вычитку — на дешёвый |
| Kanban: доска на проект; worktree-рабочее место на задачу | да | страница «Проект»; галка «в своей копии (ветка)» |
| Kanban: родитель передаёт итог дочерней карточке. «A worktree or branch alone is not a substitute» | да | вход шага пайплайна = итог предыдущего шага текстом |
| Kanban: «A worker's session is titled after its card» | да | имя сессии-исполнителя = заголовок задачи |
| Kanban: цепочки по ролям — «P2 Pipeline: scout → editor → writer»; Swarm: workers → verifier → synthesizer | как шаблоны | три встроенных пайплайна (§6) |
| Kanban: dispatcher — «every N seconds (default 60): … promotes ready tasks, atomically claims, spawns assigned profiles» | **нет** | отправляет человек кнопкой |
| Kanban: triage + `auto_decompose` (по умолчанию включено) — «drop a one-liner, walk away» | **нет** | «план агента → задачи» — только с подтверждением (S6) |
| Kanban: heartbeat, reclaim, circuit breaker, `scheduled_at` | **нет** | упало или остановлено → вернулась в «Свободные», решает человек |
| Kanban: goal-mode (`--goal`) — судья-модель после каждого хода | **нет** | конец хода = «на проверке» у человека |
| Kanban: `notify+wake` — событие по задаче будит создавшего агента | **нет** | будим человека уведомлением |
| Kanban: внешние CLI (Codex, Claude Code, OpenCode) как исполнители — «not yet a paved path» | у нас — основа | исполнитель — любой харнес (§7) |
| **Delegation:** `delegate_task(goal, context)` — «Subagents start with a completely fresh conversation» | да | новая сессия + самодостаточная вводная |
| Delegation: «only its final summary enters the parent's context» | да | в карточку — итог, не вся лента |
| Delegation: `/review` — независимый ревьюер со свежим контекстом; `/agents` — дерево живых субагентов с остановкой каждого | да | шаг «Ревью» новой сессией; «В работе» + бейдж в сайдбаре |
| Delegation: «The agent handles delegation automatically… You don't need to explicitly ask it to delegate» | нет | делегирование внутри сессии уже есть; на доску не выносим |
| **Cron:** «ticks the scheduler every 60 seconds, running any due jobs in isolated agent sessions» | **нет** | — |
| **Goals:** `/goal` — «our take on the Ralph loop» | **нет** | — |
| Шлюзы сообщений (Telegram, Discord, Slack…) как основной интерфейс | нет | окно приложения |
| **Bot Mode:** команда именованных ботов-специалистов со своей моделью, памятью, навыками и распорядком (из сводки по докам, страницу не перепроверял) | частично | «кто делает» = аккаунт · модель; память, навыки, распорядок — нет |
| Свой агент-цикл, SQLite, «Kanban is deliberately single-host» | нет | сессии Perimeter, JSON у supervisor |

---

## 3. На что опираемся

| Что | Где | Как используем |
|---|---|---|
| Кадры, прямая совместимость | `packages/protocol/src/frames.ts`: `cmdBase` (18), `eventBase` (21), `eventHello` (797–809), `eventTurnResult` (884–900), `eventProfiles` (1028), `KNOWN_EVENT_TYPES`/`KNOWN_CMD_TYPES` (1217, 1226), `parseFrame` (1249) | новые кадры — аддитивно, без смены версии |
| Старый supervisor молчит на незнакомую команду | `packages/supervisor/src/wss.ts` (444–446: `unknownType` → `return`, без ack) | команды задач шлются только при `hello.tasks !== undefined` |
| События не про сессию — всем, seq 0, мимо ринга | `wss.ts`: `broadcast` (391), `broadcastUsage`/`broadcastProfiles` (2169, 2175); клиент `apps/desktop/renderer/src/supervisor.ts` (ветка `event:profiles`, 1981) | `event:task.changed`, `event:pipeline.changed` — по образцу `event:profiles` |
| Создание сессии: «явное → дефолт проекта → supervisor», пул | `wss.ts`, `cmd:session.new` (483–563) | резолвер вынести в приватный метод; задача ходит тем же путём |
| Хранилище: JSON, атомарная запись, кривая запись не роняет | `packages/supervisor/src/projects.ts` (`ProjectStore`, 32), `packages/supervisor/src/state-store.ts` (`StateStore`, 80) | `board/store.ts` — так же |
| Подписка на исход чужого хода | `packages/supervisor/src/delegate.ts`: `waitChildResult` (142–183) | `board/tracker.ts` слушает `manager.subscribe` тем же способом |
| Своя копия репозитория | `delegate.ts`: `makeWorktree` (42), `worktreeChanges` (72) | «в своей копии (ветка)» |
| Отправка, остановка, пробуждение | `packages/supervisor/src/session/manager.ts`: `send` (549, остывшую будит), `interrupt` (594), `wake` (612), `stop` (658) | «Отправить», «Остановить», «Вернуть с правками» |
| Wiring supervisor'а | `packages/supervisor/src/supervisor.ts` (`state.json` — 66, `projects.json` — 81, `WssServer` — 205–251) | подключить хранилище задач и трекер |
| План агента в ленте — **не путать** | `packages/supervisor/src/session/tasks.ts` (`TASK_TOOLS`, 4) | план одного хода, не задачи проекта; не трогаем |
| Страница в рабочей области | `apps/desktop/renderer/src/App.tsx` (484–576: уведомления → настройки → сессия), `runCommand` (392–408) | `BoardPage` — первым звеном; команда «Задачи проекта» в палитре |
| Группа проекта в сайдбаре | `apps/desktop/renderer/src/components/Sidebar.tsx`: `pgroup-head` (393–414), `srow-badge` (181, 469) | кнопка «Задачи · N», бейдж «задача» |
| Действия под ответом | `apps/desktop/renderer/src/components/Feed.tsx`: `block-meta` (216, 271–272), `turn-error-actions` (167) | «Сделать задачей» |
| Пикеры «аккаунт · модель», усилие, режим | `apps/desktop/renderer/src/components/NewSession.tsx` (`ProjectPicker` — 23, пикеры — 173–176), `components/SessionPickers.tsx` (`ModelPicker` — 36, `EffortPicker` — 143, `ModePicker` — 197) | диалог «Отправить задачу» |
| Кит, темы, уведомления | `apps/desktop/renderer/src/components/ds/kit.tsx`; `lib/theme.ts` (`perimeter:theme`); `apps/desktop/renderer/src/notifications.ts` (`NoteKind` — 9) | страница на ките, обе темы, «Задача сделана — проверь» |
| Харнесы, шина, переиспользование | `docs/design/harness.md` §7, §12, §13, §16 | исполнитель = аккаунт (несёт харнес) + модель |
| Стенд | `packages/supervisor/scripts/demo-server.ts`, `ui-shot.ts` (`SHOT_LS`) | демо «доска», снимки в обеих темах |

Новый код — `packages/supervisor/src/board/`: `store.ts`, `tracker.ts`, `brief.ts`, `pipeline.ts`,
`pipelines.builtin.ts`. В окне — `apps/desktop/renderer/src/lib/boardModel.ts` и `components/board/`.

---

## 4. Задачи проекта

### 4.1 Модель

```ts
Task {
  id: string;                                   // uuid
  projectId: string | null;                     // проект из ~/.perimeter/projects.json; null — «Без проекта»
  title: string;                                // ≤ 200 знаков
  body: string;                                 // ≤ 20 000 знаков, может быть пусто
  priority: 'low' | 'normal' | 'high';
  status: 'todo' | 'doing' | 'review' | 'done' | 'cancelled';
  assignee?: { harness?: string; profile?: string; model?: string; effort?: string; mode?: string };
                          // исполнитель: харнес — из аккаунта (harness.md §13), модель — аккаунта или своя
  sessionId?: string;      // сессия-исполнитель
  worktree?: { path: string; branch: string };           // если «в своей копии»
  attempts: { sessionId: string; at: string; outcome?: 'done' | 'interrupted' | 'failed'; text?: string }[];
                          // каждая отправка — попытка; text — итог агента
  source?: { sessionId: string; itemId: string; quote: string };   // «сделать задачей» из ленты
  step?: { pipelineId: string; runId: string; index: number; total: number };   // задача-шаг пайплайна
  createdAt: string; updatedAt: string; doneAt?: string;
}
```

| Статус | Что значит | Кто ставит |
|---|---|---|
| `todo` | свободная: не отправлена или вернулась (остановлена, упала — пометка из `attempts`) | человек, трекер |
| `doing` | отправлена, сессия работает | `cmd:task.send` |
| `review` | ход закончился без ошибки — ждёт человека | трекер по `event:turn.result` |
| `done` | человек принял | `cmd:task.accept` |
| `cancelled` | отменил человек или шаг пропущен при остановке пайплайна | человек |

### 4.2 Хранение

`~/.perimeter/tasks.json` у supervisor: `{version: 1, tasks, runs}`. Атомарная запись (tmp + rename), кривая
запись не роняет supervisor — как в `state-store.ts`. Задачи живут на сервере; в окне — задачи выбранной среды.

### 4.3 Кадры

Аддитивно, `PROTOCOL_VERSION` не меняется. Схемы: `taskSchema`, `pipelineSchema`, `pipelineStepSchema`,
`pipelineRunSchema`. В `event:hello` — `tasks?`, `pipelines?`, `pipelineRuns?` (снапшот при подключении).

| Команда | Поля | Ответ |
|---|---|---|
| `cmd:task.list` | `projectId?` | `{tasks}` |
| `cmd:task.create` | `projectId?, title, body?, priority?, source?` | `{task}` |
| `cmd:task.update` | `taskId, title?, body?, priority?` | `{task}` |
| `cmd:task.delete` | `taskId` | `{}`; работающую нельзя — `TASK_BUSY` |
| `cmd:task.send` | `taskId, profile?, model?, effort?, mode?, harness?, worktree?, sessionId?` | `{task}` |
| `cmd:task.cancel` | `taskId` | `{task}` |
| `cmd:task.accept` | `taskId` | `{task}`; только из `review` — иначе `TASK_STATE` |
| `cmd:task.return` | `taskId, text` | `{task}`; из `review` в `doing` |
| `cmd:pipeline.list` | — | `{pipelines}` |
| `cmd:pipeline.run` | `pipelineId, projectId, title, body?` | `{run}` |
| `cmd:pipeline.stop` / `continue` / `skip` | `runId` | `{run}` |
| `cmd:pipeline.save` / `delete`, `cmd:task.createMany` — S6 | `{pipeline}` / `{pipelineId}`; `{projectId, tasks: [{title, body?}]}` | `{pipeline}` / `{}`; `{tasks}` |

События — seq 0, мимо ринга, всем: `event:task.changed {task}`, `event:task.removed {taskId}`,
`event:pipeline.changed {run}`. Ошибки: `TASK_NOT_FOUND`, `TASK_BUSY`, `TASK_STATE`, `PIPELINE_STATE`,
`PIPELINE_ACTIVE`.

Совместимость:

- Старый supervisor на незнакомую команду не отвечает → у клиента таймаут 15 с (`REQUEST_TIMEOUT_MS`,
  `supervisor.ts:479`). Поэтому команды задач шлются только при `hello.tasks !== undefined`; иначе страница
  показывает «Нужен supervisor новее».
- Старый клиент: новые типы → `unknownType` → тишина; новые поля `hello` отбрасываются.
- Новые типы — в `KNOWN_EVENT_TYPES`/`KNOWN_CMD_TYPES`, иначе их отбросит собственный парсер клиента.

### 4.4 Статус следует за сессией

`board/tracker.ts` подписан на события менеджера — как `waitChildResult` в `delegate.ts` (162–172).

| Случай | Переход |
|---|---|
| `cmd:task.send` | → `doing`; `sessionId`; новая попытка |
| `event:turn.result` без `isError`/`interrupted` | → `review`; в попытку — итог (последний text-блок агента) |
| `event:turn.result` с `isError` или `interrupted` | → `todo`, пометка «остановлено или упало — отправить снова» |
| `event:error` с кодом `ENGINE…` или сессия `dead`, пока `doing` | → `todo`, та же пометка |
| Рестарт supervisor'а | `doing` → `todo` («supervisor перезапускался»); запуск пайплайна `running` → `waiting` |
| Сессию удалили | ссылка снимается; `doing` → `todo`; `review` остаётся — итог сохранён |

Итог принимает только человек: «Принять» → `done`; «Вернуть с правками» → правки сообщением в ту же сессию →
`doing` → конец успешного хода → снова `review`.

Известный предел: задача следует за ходом, а не за смыслом. Если писать в сессию-исполнителя руками, конец
первого успешного хода после отправки и есть «на проверке». Судья-модель не заводим.

### 4.5 Окно

- **Страница «Проект»** в рабочей области — сайдбар и строка статуса остаются, как у уведомлений и настроек
  (`App.tsx` 484–493). Открытие — кнопка «Задачи · N» в заголовке группы проекта (`Sidebar.tsx`) и команда
  «Задачи проекта» в палитре. Вкладки: «Задачи» | «Пайплайны».
- **Список, не доска** (развилка 2): секции «В работе» / «На проверке» / «Свободные» / «Готово (свёрнуто)»; внутри —
  приоритет, потом время. «+ Задача» — заголовок, описание, приоритет.
- **Строка:** заголовок · приоритет · исполнитель («yan · sonnet») · время · действия. **Карточка справа:**
  описание, «Откуда» (сессия и цитата), итог последней попытки, все попытки, «Открыть сессию».

| Статус | Действия |
|---|---|
| `todo` | «Отправить…», «Изменить», «Удалить» |
| `doing` | «Открыть сессию», «Остановить» |
| `review` | «Открыть сессию», «Принять», «Вернуть с правками…» |
| `done`, `cancelled` | «Открыть сессию», «Удалить» |

- **«Сделать задачей»** — действие под блоком ответа в ленте и на своём сообщении. Диалог: проект (по умолчанию
  проект сессии), заголовок, описание (текст блока), приоритет.
- **В ленте исполнителя:** плашка «Задача проекта: …» в шапке сессии; при `review` — карточка «Готово — ждёт
  проверки» с итогом и кнопками (как «Нужно от тебя»). **В сайдбаре:** бейдж «задача». **Уведомление:**
  «Задача „…" сделана — проверь» с действием «Открыть».

---

## 5. Отправка

### 5.1 Кому

Исполнитель = харнес · аккаунт · модель. Аккаунт несёт харнес (harness.md §13), поэтому выбор — аккаунт, затем
его модель, усилие и режим; пикеры те же, что в «Новой сессии». До среза 0 (harness.md §16) харнес один — Claude
Code, пикер харнеса скрыт; после — группы по `hello.harnesses`.

Папка — проект. Дефолты те же, что у новой сессии: явное → дефолт проекта → supervisor (`wss.ts` 490–511).
Резолвер выносится из `cmd:session.new` в приватный метод, и `cmd:task.send` ходит тем же путём: тёплый процесс
из пула, проверки `UNKNOWN_PROFILE`, `EFFORT_UNSUPPORTED`, `CWD_NOT_FOUND`.

### 5.2 Куда

| Вариант | Когда | Что делает supervisor |
|---|---|---|
| **Новая сессия** (по умолчанию) | нужен свежий контекст | сессия в папке проекта, имя = заголовок задачи, первая реплика — вводная |
| В существующую | исполнителю нужна её история | выбор из спокойных сессий проекта (`idle`, `interrupted`, `dead`, `error` — остывшую разбудит сообщение, `manager.send` 554–558); занятая → `TASK_BUSY` |
| Галка «в своей копии (ветка)» | только git-проект и новая сессия | worktree `perimeter/w-<hex>` в `<корень>/.perimeter/wt/` от `HEAD` (`makeWorktree`) — незакоммиченные правки проекта в копию не попадают; режим `acceptEdits`; в итог — `worktreeChanges` |

Почему новая по умолчанию: субагент у Hermes «starts with a completely fresh conversation», а длинная сессия у
нас перегревается и растёт («Сессия перегрелась», «Транскрипт 130 МБ» в `docs/backlog.md`). «В существующую» —
возобновление из harness.md §12.1; после среза 4 добавится «в новую, со выжимкой этой сессии» (эстафета, §12.4).

Сессия-исполнитель — обычная сессия верхнего уровня: делегирование — по аккаунту, как у сессий из окна.

### 5.3 Вводная

`board/brief.ts` — чистая функция `buildBrief(task, project, opts)`:

```
Задача: <заголовок>
Проект: <имя> (<путь>)
<описание, если есть>
Откуда: сессия «<имя>», цитата: «<до 500 знаков>»     — для задачи из ленты
Вход — итог шага «<название>»: <текст>                  — для шага пайплайна
Что вернуть в конце — одним сообщением, самым последним:
- что сделано — файлы, ветка;
- как проверено — команды и результат;
- что осталось и что не проверено.
```

Контекст проекта — папка: харнес сам читает `CLAUDE.md`/`AGENTS.md`. После шины (harness.md §13) в вводную
добавляется строка «нужен контекст — спроси через `ask` у сессии-источника». Итог хранится в попытке и становится
входом следующего шага пайплайна.

### 5.4 Где видно, что задача выполняется и кем

Страница «Проект» → «В работе» (исполнитель, время с отправки, «Открыть сессию»). Сайдбар — бейдж «задача» у
сессии в группе проекта. Лента — плашка «Задача проекта: …». Уведомление — когда задача ушла в `review`.

---

## 6. Пайплайны

### 6.1 Определение

```ts
PipelineDef { id: string; name: string; description?: string; builtin: boolean; steps: StepDef[] }
StepDef {
  id: string; name: string;
  prompt: string;            // шаблон: {{задача}}, {{вход}}, {{проект}}, {{путь}}
  run: { in: 'new'; profile?: string; model?: string; effort?: string; mode?: string; worktree?: boolean }
     | { in: 'same-as'; step: string };   // в сессии более раннего шага — контекст ещё жив
  gate: 'auto' | 'human';    // после шага: дальше сразу или ждёт владельца
}
PipelineRun { id; pipelineId; projectId; title; body?; state: 'running' | 'waiting' | 'done' | 'stopped';
               taskIds: string[]; cursor: number; startedAt; endedAt?; note?: string }
```

Где живут: встроенные шаблоны — в коде (`board/pipelines.builtin.ts`, те же поля, приходят с приложением);
свои — `~/.perimeter/pipelines.json` у supervisor (S6); запуски — в `tasks.json`. Визуальный построитель — потом.

| Шаблон | Шаги и шлюзы |
|---|---|
| «Сделать → Ревью → Поправить» | 1. Сделать (дальше автоматически) → 2. Ревью (новая сессия, другой аккаунт или модель — свежий взгляд; **ждёт владельца**) → 3. Поправить (`same-as` шаг 1) |
| «Перевести → Вычитать» | 1. Перевести (автоматически) → 2. Вычитать (новая сессия, дешёвая модель) |
| «План → Сделать» | 1. План (режим плана; **ждёт владельца**) → 2. Сделать (`same-as` шаг 1) |

### 6.2 Запуск и ход

«Запустить» на вкладке «Пайплайны»: шаблон → проект → заголовок и описание (встанут в `{{задача}}`) →
`cmd:pipeline.run`. На каждый шаг сразу создаётся задача с пометкой шага — всё видно на вкладке «Задачи»; первый
шаг отправляется сразу.

| Событие | Что делает supervisor |
|---|---|
| Шаг дошёл до `review`, шлюз `auto`, шаг не последний | следующий шаг отправляется сразу |
| Шлюз `human` | запуск → `waiting`: «Продолжить / Пропустить / Остановить» |
| Последний шаг дошёл до `review` | запуск → `done` |
| Шаг остановлен или упал (`todo` с пометкой) | → `waiting`: «Повторить / Пропустить / Остановить» |
| «Остановить» | `manager.interrupt` сессии текущего шага; не начатые задачи → `cancelled`; запуск → `stopped` |
| Рестарт supervisor'а | `running` → `waiting` — «перезапускался, продолжить с шага N» |

Каждый шаг — настоящая сессия в окне: ничего не спрятано, в ленту можно писать. Промежуточные шаги остаются «на
проверке» — в конце «Готово — ждёт проверки · N задач». Если шаг вернули с правками, а пайплайн уже ушёл дальше,
кнопка одна — «Остановить пайплайн и вернуть» (`PIPELINE_ACTIVE`).

Автоматика пайплайна ровно одна — «сразу следующий шаг». Остановить, пропустить, повторить — только человек.

---

## 7. Любой харнес

Исполнитель — аккаунт (несёт харнес) + модель: Claude Code, Codex, Gemini, свой ACP — без отдельных веток кода.
Трекер слушает нейтральные события менеджера (`event:turn.result`, `event:session.state`), общие для всех движков
после среза 0 (harness.md §16); новые поля `errorCode?` и `stopReason?` (harness.md §7) он учитывает:
`stopReason: 'refusal'` или `'max_turn_requests'` — «упало».

Шина (harness.md §13, срез 3): шаг «Ревью» — через `review` (Codex — родной `review/start`, иначе сессия-ревьюер
на чтение); исполнитель — `ask` сессии-источника. До шины то же делается промптом в новой сессии, поэтому
задачи и пайплайны работают уже на одном Claude Code.

---

## 8. Стори

Формат — [stories-ux.md](../stories-ux.md): вертикальный срез protocol → supervisor → desktop, порядок пунктов =
порядок исполнения. **Критерий готовности каждой:** `npm run typecheck` и `npm test` зелёные, снимки стенда в
обеих темах сняты сценарием через `ui-shot.ts` (тема — `perimeter:theme` в `SHOT_LS`) и просмотрены глазами.
Стенд — по CLAUDE.md: демо-сервер на `PERIMETER_PORT=8899`, сиды `perimeter:ws` и `perimeter:ws-local` только на
него, прод `8790` — никогда. Сокращённые имена файлов в стори — относительно путей из §3; `board/`,
`wss-board.spec.ts`, `lib/boardModel.*`, `components/board/` — новые.

### S1. Задачи проекта: модель, хранение, кадры, страница
- protocol: `taskSchema`; `event:hello` + `tasks?`; `cmd:task.list/create/update/delete`; `event:task.changed`,
  `event:task.removed`; типы — в `KNOWN_*`; ошибки `TASK_NOT_FOUND`, `TASK_BUSY`
- supervisor: `board/store.ts` — `~/.perimeter/tasks.json`, атомарная запись, кривая запись → пустой список и
  строка в журнал; `wss.ts` — обработчики, `broadcast` изменений, `hello.tasks`; wiring в `supervisor.ts`
- desktop: `lib/boardModel.ts` — секции, сортировка, счётчики; клиент — `tasks` из `hello`, применение
  `event:task.changed`; `components/board/BoardPage.tsx` на ките; кнопка «Задачи · N» в сайдбаре; команда
  «Задачи проекта» в палитре; при `hello.tasks === undefined` — «Нужен supervisor новее»
- стенд: `demo-server.ts` — сид `DEMO_BOARD=1` (задачи во всех состояниях)
- тесты: `packages/protocol/src/frames.spec.ts` (новые кадры, `hello` без `tasks`); `board/store.spec.ts`
  (кривая запись, лимиты полей); `wss-board.spec.ts` — сторитест по образцу `s1.spec.ts` (CRUD, событие всем,
  `TASK_BUSY` при удалении работающей); renderer `lib/boardModel.spec.ts`, `supervisor.spec.ts`; снимки: список и
  карточка в тёмной и светлой теме, пустой список

### S2. «Сделать задачей» из ленты
- protocol: `source` в `cmd:task.create` (уже в S1)
- supervisor: цитату присылает клиент — текст блока уже в ленте; сервер режет её до 2000 знаков
- desktop: действие «Сделать задачей» под блоком ответа (`Feed.tsx`) и на своём сообщении;
  `components/board/MakeTaskDialog.tsx` — проект, заголовок, описание, приоритет; в карточке задачи — «Откуда»
  со ссылкой в ленту; уведомление «Задача создана» с «Открыть»
- тесты: `wss-board.spec.ts` (создание с источником, длинная цитата); renderer `lib/boardModel.spec.ts`
  (подстановка проекта и текста блока); снимки: действие под ответом, диалог, карточка с источником — обе темы

### S3. Отправка: кому, куда, вводная; статус следует за сессией
- protocol: `cmd:task.send`; `assignee`, `sessionId`, `worktree`, `attempts` в `taskSchema`; `TASK_BUSY`
- supervisor: резолвер из `cmd:session.new` → приватный метод `wss.ts` (поведение сессий не меняется —
  `wss.spec.ts` зелёный без правки утверждений); `board/brief.ts`; `board/tracker.ts` — переходы по §4.4,
  восстановление после рестарта, снятие ссылки при удалении сессии; worktree через `makeWorktree`/
  `worktreeChanges`; имя сессии = заголовок задачи
- desktop: `components/board/SendDialog.tsx` — «Кому» (пикеры `SessionPickers.tsx`), «Куда» (новая /
  существующая / галка «в своей копии»), предпросмотр вводной; в списке — исполнитель и время; бейдж «задача» в
  сайдбаре; плашка «Задача проекта: …» в шапке сессии; после среза 0 — пикер харнеса по `hello.harnesses`
- стенд: сценарий по первой строке вводной «Задача:» — движок отвечает итогом «что сделано / как проверено / что
  осталось» за ~20 с (слово «задач» занято планом агента, `demo-server.ts:154`)
- тесты: `board/brief.spec.ts` (все варианты вводной, лимиты); `board/tracker.spec.ts` (успех → `review`,
  interrupt → `todo`, `ENGINE…` → `todo`, рестарт, удаление сессии, чужой `turn.result` не трогает задачу);
  `wss-board.spec.ts` (занятая сессия → `TASK_BUSY`, остывшая просыпается, worktree в git-проекте и без git);
  renderer `supervisor.spec.ts` (диалог подставляет дефолты проекта); снимки: диалог с предпросмотром, «В
  работе» с исполнителем, лента с плашкой, бейдж — обе темы

### S4. Приёмка: принимает человек
- protocol: `cmd:task.accept`, `cmd:task.return`, `cmd:task.cancel`; `TASK_STATE`
- supervisor: `accept` — только из `review` → `done`; `return` — из `review`: текст правок сообщением в ту же
  сессию (`manager.send`), → `doing`, новая попытка; `cancel` — из `doing`: `manager.interrupt`, → `todo`
- desktop: карточка «Готово — ждёт проверки» в ленте с итогом и «Принять / Вернуть с правками…»; те же кнопки на
  странице задач; уведомление «Задача „…" сделана — проверь» с «Открыть»; «Остановить» у `doing`; «Вернуть» —
  текст и отправка
- тесты: `board/tracker.spec.ts` (приёмка не из `review` → `TASK_STATE`; возврат → `doing` → `review`);
  `wss-board.spec.ts`; renderer `supervisor.spec.ts` (уведомление, действие на месте); снимки: карточка в ленте,
  секция «На проверке», уведомление — обе темы

### S5. Пайплайны: встроенные шаблоны, запуск, шлюзы, остановка
- protocol: `pipelineSchema`, `pipelineStepSchema`, `pipelineRunSchema`; `hello` + `pipelines?`, `pipelineRuns?`;
  `cmd:pipeline.list/run/stop/continue/skip`; `event:pipeline.changed`; `PIPELINE_STATE`, `PIPELINE_ACTIVE`
- supervisor: `board/pipeline.ts` — задачи-шаги, курсор, шлюзы, `same-as`; `board/pipelines.builtin.ts` — три
  шаблона; трекер зовёт пайплайн на исход шага; восстановление после рестарта
- desktop: вкладка «Пайплайны» — шаблоны («Запустить») и запуски со строкой шага («шаг 2 из 3 · Ревью · yan»);
  панель запуска «Продолжить / Пропустить / Остановить» и «Повторить»; у задачи-шага пометка «Пайплайн „…" ·
  шаг 2/3»; «Остановить пайплайн и вернуть»
- стенд: `DEMO_BOARD=1` — запуск стоит в `waiting`; сценарий шагов по строке вводной «Вход — итог шага»
- тесты: `board/pipeline.spec.ts` (шаблоны корректны: `same-as` только назад, плейсхолдеры заполнены; `auto` →
  следующий сразу; `human` → `waiting`; упавший шаг → `waiting`; остановка → interrupt + `cancelled`; рестарт →
  `waiting`); `wss-board.spec.ts` (запуск «Перевести → Вычитать» на подставном движке доходит до `done`);
  renderer `lib/boardModel.spec.ts`; снимки: вкладка «Пайплайны» с запуском в `waiting`, панель запуска, задачи с
  пометками шагов — обе темы

### S6. Свой шаблон и «План → задачи»
- protocol: `cmd:pipeline.save {pipeline}`, `cmd:pipeline.delete {pipelineId}`;
  `cmd:task.createMany {projectId, tasks: [{title, body?}]}`
- supervisor: `~/.perimeter/pipelines.json`; проверка: встроенный не менять и не удалять, `same-as` только назад,
  1–10 шагов; `session/tasks.ts` не трогается
- desktop: форма шаблона (имя; шаги списком: название, промпт с подсказкой плейсхолдеров, исполнитель, шлюз); в
  доке «Задачи» у плана агента — «Сделать задачами»: план уже собран в окне из ленты (`extractPlan` в
  `lib/feedModel.ts`, вид — `lib/planView.ts`), галки и правка → «Создать N задач», без отправки
- тесты: `board/pipeline.spec.ts` (валидация своих шаблонов); `wss-board.spec.ts`; снимки: форма шаблона, диалог
  «Сделать задачами» — обе темы

---

## 9. Развилки владельца

1. **Порядок с харнессами.** Менеджеринг их не ждёт: S1, S2, S4 не зависят от харнесов, S3 и S5 работают на одном
   Claude Code; пикер харнеса и `review`/`ask` по шине добавляются полями после срезов 0 и 3 (harness.md §16).
   *Рекомендация:* S1–S2 делать сразу, S3–S5 — после среза 0, чтобы исполнитель сразу был «харнес · аккаунт ·
   модель» и правки `wss.ts` не столкнулись.
2. **Список или доска.** *Рекомендация:* список по секциям — пять статусов, перетаскивание не нужно. Доска — если
   захочется обзор «всё сразу».
3. **Новая сессия или существующая.** *Рекомендация:* по умолчанию новая; существующая — когда исполнителю нужна
   её история; галка «в своей копии» — при параллельных задачах в git-проекте.
4. **Шлюзы: между шагами автоматически или каждый шаг ждёт владельца.** *Рекомендация:* автоматически там, где
   выход механически переходит дальше («перевести → вычитать», «сделать → ревью»); владелец — там, где нужно
   решение (после плана, после ревью), и всегда в конце.
5. **Свои шаблоны и кто создаёт задачи.** *Рекомендация:* сначала три встроенных шаблона, свои — простой формой
   (S6), визуальный построитель потом. Задачи создаёт и отправляет только человек; «план агента → задачи» — с
   подтверждением. «Drop a one-liner, walk away» у Hermes — не берём.

---

## 10. Чего не делать в первой версии

- Автономия в любом виде: cron, цели и циклы «до победного», судья-модель, диспетчер, который сам разбирает и
  раздаёт, агент-оркестратор, который создаёт задачи и будит других агентов.
- Визуальный построитель пайплайнов; ветвления, циклы, параллельные шаги.
- Доска с перетаскиванием, метки, дедлайны, комментарии к задаче, деревья подзадач, зависимости между задачами.
- Шаги «в фоне»: шаг без сессии в окне не существует.
- Трогать `session/tasks.ts` — план агента в ленте это другое.
- Переезд задач вместе с пакетом переезда между серверами — потом; пока задачи живут там же, где сессии.
- «Цель сессии», критик, арена — это harness.md §14, не сюда.
- Шлюзы сообщений как интерфейс к задачам (Telegram и т. п.) — потом, и только «сообщить», не «запустить».

---

## Источники

- Hermes Agent, официальные доки, сверены 06.12.2026: Kanban — `hermes-agent.nousresearch.com/docs/user-guide/features/kanban`;
  Worker lanes — `…/kanban-worker-lanes`; Subagent Delegation — `…/delegation`; Persistent Goals — `…/goals`;
  Scheduled Tasks (Cron) — `…/cron`.
- Bot Mode (именованные боты-специалисты, групповые чаты, @mentions), закрытый цикл обучения, терминальные
  бэкенды и шлюзы в 20+ платформ — из сводки по докам, подготовленной к этой задаче; эти страницы отдельно не
  сверялись.
- Perimeter: `docs/design/harness.md` §7, §12–§14, §16; `docs/design/design-system.md` §3–§5;
  `docs/backlog.md` («Сессия перегрелась», «Транскрипт 130 МБ»); код — пути в §3, строки сверены по репозиторию.
