# Perimeter — правила работы агента в этом репозитории

Electron-приложение + supervisor, которые держат сессии Claude Code на серверах. Владелец пишет коротко и
по-русски, ждёт самостоятельной работы без встречных вопросов и **проверенной** — тестами и снимками стенда
(«ты как будто чек вижн не делаешь», «проверяй че ты рисуешь»). Непонятный статус и непроверенная работа бесят.

Контекст: `docs/backlog.md` — открытое и текущее состояние, `docs/decisions.md` — журнал решений (хвост —
актуальнее всего). Обновлять оба с каждым изменением; строка журнала — `дата | что случилось | почему | как
проверено | версия/дальше`.

## Чего нельзя

- **Ничего не ставить на серверы вручную** (ssh-скрипты, npm/pip «своими руками») — только через продукт:
  установщик и автообновление в приложении. «А зачем ты сам ставишь? Это не флоу пользователя».
- **Не перезапускать и не убивать прод-supervisor** (velohost: `perimeter.service`, пользователь `yan`,
  `127.0.0.1:8790`; xxl: служба под пользователем `perimeter`). Перезапускает владелец из приложения.
- **Не печатать секреты** (токены, ключи). Host key принимаем только после сверки отпечатка с владельцем.
- Коммит и пуш в `main`, релиз — тегом; теги не переписывать. Коммит — `git commit -F <файл>`, в конце
  `Co-Authored-By: Claude Code <noreply@anthropic.com>`; описание PR заканчивать
  `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- Перед удалением чего-либо ради места — сказать владельцу.
- Figma — только когда попросили.

## Проверка и релиз

- Перед коммитом: `npm run typecheck` и `npm test` (vitest; если `/tmp` маленький или битый —
  `TMPDIR=<домашняя папка>/.cache/tmp`).
- Версия — `apps/desktop/package.json` и корневая строка `version` в `package-lock.json`. Пуш тега `vX.Y.Z`
  запускает `.github/workflows/release.yml` (win + mac, ~10–15 мин).
- Слежение: `python3 scripts/relwatch.py vX.Y.Z 25 <полный sha>` (в фоне). Статус релиза:
  `curl https://api.github.com/repos/revealyan/perimeter/releases/tags/<tag>`. Логи джобов дают 403, для
  упавшего — `/repos/.../check-runs/<job_id>/annotations`. `gh` локально нет.

## Стенд (визуальная проверка любого изменения UI)

```
# из apps/desktop:
npx vite dev --config renderer/vite.config.ts            # :5173
# из корня:
HOME=<временная папка> PERIMETER_PORT=8899 npx tsx packages/supervisor/scripts/demo-server.ts
SHOT_LS='{"perimeter:ws":"ws://127.0.0.1:8899","perimeter:ws-local":"ws://127.0.0.1:8899"}' \
  npx tsx packages/supervisor/scripts/ui-shot.ts http://localhost:5173 <сценарий.js> <снимок.png> 1440 900
```

- Стенд **никогда** не подключается к прод `8790` (сида `perimeter:ws` обязательна). Процессы стенда останавливать
  по PID: `ss -ltnp | grep ":<порт> "`.
- В сценарии: Enter не отправляет — кликать `[aria-label="Отправить"]` после ввода `setv` (подождать ~300 мс);
  шаг раскрывается кликом `.step-row[aria-expanded="false"]`; перед действиями ждать `window.__connections`.
- Демо-сервер стартует с чистыми данными во временной папке — после рестарта сессии стенда надо заводить заново.
- Снимок смотреть глазами, а не только assertions сценария.

## Доступы

- velohost `185.119.17.62` — этот репозиторий (`/home/yan/projects/perimeter`), прод-supervisor.
- xxl `185.119.17.115` — `perimeter@185.119.17.115`, ключ `~/.ssh/id_ed25519` (comment `perimeter-velohost`),
  отпечаток `SHA256:VAmWS4UBL3nT53+1J+40Z09X8+lecbFk+x7qcXBwN48`. Только чтение для диагностики (journalctl,
  реестры, `transcript.get` на месте), без sudo и без изменений.
