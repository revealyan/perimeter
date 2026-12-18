# @perimeter/engine — ядро сессии

Нейтральный движок сессии, контракт харнеса, адаптер Claude и фабрика Agent SDK — общие для supervisor'а беты
(`packages/supervisor`) и хоста движков v2 (`packages/engine-host`). Выделено из `packages/supervisor/src` 12.12
(срез 1, шаг 4): по старым путям там осталась перепродажа (`export *`), импорты и тесты беты не менялись.

## Состав

- `session/engine.ts` — `SessionEngine`: события харнеса → черновики кадров протокола, карточки разрешений (таймаут,
  отмена), прерывание. Кто крутит сессию (Claude Code, Codex, ACP-агент), решает адаптер.
- `session/state.ts` — машина состояний сессии (переходы вне таблицы запрещены) и `SeqCounter`.
- `session/types.ts` — узкие типы на границе с Agent SDK (`QueryLike`, `SdkMsg`, `SdkUserInput`) и `SpawnInfo`.
- `session/asyncQueue.ts`, `session/outputTokens.ts`, `session/launchSettings.ts` — очередь ввода, лимит ответа,
  файл оверлея настроек запуска (креды аккаунта — не в командной строке).
- `session/sdk.ts` — фабрика Agent SDK (`sdkFactory`): `Options` из параметров сессии; имя сервера делегирования.
- `session/claude-cli.ts` — какой Claude Code запускать (`resolveClaudeCli` → `pathToClaudeCodeExecutable`):
  `PERIMETER_CLI_PATH` (packaged-бета) → `PERIMETER_CLAUDE_BIN` → платформенный пакет рядом с SDK (тогда SDK найдёт
  сам: dev-дерево, сервер v2) → `claude` из PATH пользователя (бандл v2 в приложении, `resources/v2`) → `~/.local/bin`;
  нет нигде — ошибка старта сессии «Claude Code не найден…». Чистая функция без SDK — тест `claude-cli.spec.ts`.
- `harness/types.ts`, `harness/bus.ts` — контракт харнеса и шина событий; `harness/claude/` — адаптер Claude
  (маппинг сообщений SDK в нейтральные события); `compactSummary.ts` — изложение после сжатия контекста; `transcript.ts` — реплики человека из транскрипта Claude
  Code (`scanTakenMessages`, `takenHas`): сверка очереди реплик в бете и в хосте движков v2 — один код.
  `host-token.ts` — пароль канала «хост ↔ хаб» файлом. Серверное живёт здесь, а не в протоколе: протокол
  импортирует и браузер (пульт), а `node:crypto` там недоступен.

## Зависимости

`@perimeter/protocol` и Agent SDK. Версия SDK закреплена ровно как у supervisor'а (`0.3.319`): по диапазону npm
ставил пакету более новую (0.3.346) — вторую копию с другими типами; серверная сборка берёт SDK из lock-файла, и
две версии там не нужны.

Подпути `./src/*` в `exports` — для перепродажи по старым путям supervisor'а и для хоста движков; публичное —
через корень пакета. Тесты ядра пока живут в `packages/supervisor/src` и гоняют этот же код через перепродажу.
