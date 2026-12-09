# Браузер и информация о поднятых приложениях — исследование для v2

Дата: 07.12.2026. Отвечает на боли §4–5 `requirements.md`: «мало инфы о поднятых приложениях», «браузер с пробросом
портов нужен пиздец как… со стороны сервера страдает от клаудфеера», «не могу открыть html-ку… md без рендера».
Внутреннее — код беты (v0.3.17, `a700f2a`) и `docs/decisions.md`; внешнее сверено 07.12.2026 по источникам §9,
непроверенное помечено «не сверено». Код не менял, стенд и npm не запускал, прод не трогал.

## Саммари

1. «Приложение» в бете — строка порта из `ss` (`:5173 · node`): нет сессии, состояния, журнала. Нужна сущность на
   сервере: порты + дерево процессов + cwd + хвост журнала + HTTP-проба, привязанная к сессии (§2).
2. Привязка к сессии — подъём по ppid от слушающего процесса до якоря (терминал сессии или CLI агента); запасные
   метки — переменная окружения, cwd проекта, строка `Local: http://localhost:5173` из журнала (§2.4).
3. Проброс: основной путь — `ssh -L` в main (уже есть, обобщить до «приложение → адреса»); встроенному браузеру
   оболочки — SOCKS по тому же ssh2; веб/PWA и телефону без ssh — шлюз в supervisor с токеном (§3).
4. Прокси по пути-префикку ломает куки (общие на хост), OAuth-редиректы, абсолютные ссылки и HMR — только запасной;
   поддомены на своём домене снимают большую часть. Публичный порт dev-сервера — нет, никогда.
5. Поделиться с командой или с телефона: именованный Cloudflare Tunnel (Access) либо Tailscale (serve/funnel);
   quick tunnel — «показать на минуту»: 200 запросов одновременно, без SSE, кто угодно со ссылкой.
6. Серверный браузер и Cloudflare: IP дата-центра + пустой профиль + автоматизация = проверка (в бете упирались
   не раз). По умолчанию — браузер пользователя поверх проброса; серверный Chromium — инструмент агента (§4).
7. Файлы: html — «как страница» с отдельного origin (файловый сервер supervisor + CSP `sandbox` без
   `allow-same-origin`), md — рендер в клиенте с sanitize и Mermaid `strict`, картинки и относительные ссылки —
   через тот же файловый сервер (§5).
8. Claude Code Desktop, по issue от 16.04.2026, рендерит html/PDF/картинки, а md показывает сырым (закрыт как
   устаревший) — для md образец не он, а VS Code.
9. VS Code за 2026 пришёл к тому же: встроенный браузер с прокси через удалённое соединение, «Private»-проброс по
   умолчанию; Cursor — тот же Ports (форк VS Code) и встроенный браузер агента (§2.1, §5.1).
10. Развилки — §10: ssh -L как основной, серверный браузер = инструмент агента, шлюз в supervisor для веб-канала,
    карточки приложений в сессии, файловый сервер с отдельным origin.

## 1. Что есть в бете

| Часть | Где | Что делает | Чего не хватает |
|---|---|---|---|
| Список портов | `packages/supervisor/src/panels/ports.ts`, кадр `cmd:net.ports` | `ss -ltnpH` (Linux) или `netstat -ano` (Windows); только loopback-адреса; `pid`/`process` видны лишь у процессов своего пользователя | имени по `cmdline` (Node 24 без `process.title` = «MainThread»), cwd, времени запуска, принадлежности |
| Порты в окне | `renderer/src/ports.ts`, `lib/portsModel.ts`, `components/PortsTab.tsx` | таблица, ручной проброс, автопроброс раз в 8 с по регулярке имён `DEV_PROC`, подписи в localStorage, «игнор» в памяти окна | привязки к сессии, состояния («поднимается/упал»), журнала, уведомления; автопроброс по имени процесса, не по сессии |
| Проброс | `apps/desktop/main/tunnel.mjs` | ssh2 `forwardOut`: локальный сервер на `127.0.0.1`, тот же номер порта, если свободен; переживает переподключение ssh | SOCKS, реверса, проброса «приложения» одним действием; только в Electron |
| Превью | `components/BrowserTab.tsx`, `lib/browserNav.ts` | iframe с `sandbox="allow-scripts allow-same-origin …"` на проброшенный адрес; чипы портов; «Десктоп/Телефон» | консоли и выбора элемента (в коде — «следующий шаг»); Electron `<webview>` не рекомендует — `iframe` или `WebContentsView` [26] |
| Браузер на сервере | `panels/rbrowser.ts`, `components/RemoteBrowser.tsx` | один Chromium на supervisor, вкладки, JPEG-кадры CDP, ввод назад; на Linux с Xvfb — с окном на виртуальном экране (`auto`); профиль по умолчанию постоянный `~/.perimeter/rb-profile` | это «сёрфинг через сервер» — то, что страдает от Cloudflare |
| Файлы | `panels/fs.ts`, `components/FilesTab.tsx`, `lib/markdown.ts` | только текст до 512 КБ; бинарный — заглушка; мини-парсер markdown без HTML — лишь для ленты | html как страница, md с рендером, картинки |

Из журнала решений: вход в подписку через серверный браузер упирался в Cloudflare — headless не пускал, с Xvfb
прошло один раз, потом галочка и «клики через CDP не засчитываются», маскировать не стали (12.11.2026); канал до
Velohost: исходящий TCP VPS резался до 15–21 КБ/с, UDP шёл — поставили AmneziaWG (11.11.2026).

## 2. Информация о поднятых приложениях

### 2.1 Как у VS Code и Cursor

VS Code — Ports view + автопроброс. Настройки из исходника VS Code (файл remote.contribution.ts, ветка main) [1]:

| Настройка | По умолчанию | Смысл |
|---|---|---|
| `remote.autoForwardPorts` | `true` | новые процессы с портами пробрасываются сами |
| `remote.autoForwardPortsSource` | `process` | `process` — слежка за процессами; `output` — чтение вывода терминала и отладчика; `hybrid` — оба. На Windows/macOS-серверах работает только `output` |
| `remote.autoForwardPortsFallback` | `20` | после стольких автопробросов уйти на `hybrid` (защита от шума) |
| `remote.forwardOnOpen` | `true` | ссылку `localhost:порт`, открытую из терминала, пробросить |
| `remote.portsAttributes` | `{ "443": { "protocol": "https" }, "8443": … }` | ключ — порт, диапазон, `хост:порт` или регекс по командной строке; поля `label` («Application»), `onAutoForward` (`notify` — по умолчанию, `openBrowser`, `openBrowserOnce`, `openPreview`, `silent`, `ignore`), `elevateIfNeeded`, `requireLocalPort`, `protocol` |
| `remote.otherPortsAttributes` | — | то же для портов, не попавших в `portsAttributes` |
| `remote.localPortHost` | `localhost` | где слушать на клиенте: `localhost` или `allInterfaces` |
| `remote.restoreForwardedPorts` | `true` | восстановить пробросы при повторном открытии |

Колонки Ports view («Running Process», «Origin») и регекс поиска `localhost:`-ссылок в выводе — по знаниям, не сверено.
Документация VS Code с 2026 в двух местах подтверждает курс: встроенный браузер умеет проксировать http/https через
удалённое соединение «без проброса порта» (экспериментально, `workbench.browser.enableRemoteProxy`), открывает
локальные `.html/.htm/.mhtml`, умеет «Add Element to Chat» и отдавать страницу агенту («Share with Agent») [3]; новый
«Port Forwarding» через Microsoft dev tunnels делает порт Private по умолчанию (вход по аккаунту GitHub), Public —
«любой со ссылкой» [2]. Remote-SSH — обычный `ssh -L` (в конфиге `LocalForward 127.0.0.1:3000 127.0.0.1:3000`) [4].

Cursor — форк VS Code: та же панель Ports и те же настройки (в release notes правка под `remote.autoForwardPorts` —
по сниппету поиска [8]); встроенный браузер агента — GA с 29.10.2025 (версия 2.0), встроен в редактор, «выбрать
элемент и отдать DOM агенту» [6]. Страница `cursor.com/docs/agent/tools/browser` 07.12.2026 ответила редиректом 308
на `docs.grok.com` (продукт назван Grok Build, ссылки — `cursor://`): браузер — «secure web view» под управлением
MCP-сервера, скриншоты в чат, журнал — в файлы, «Agent is prompted to detect running development servers»;
подключения к своему Chrome на странице нет [7]. Отдельной страницы про Ports не нашёл.

### 2.2 Как узнать, какое приложение поднято

| Сигнал | Что даёт | Ограничения |
|---|---|---|
| Слушающие порты (`ss -ltnpH`) | порт, адрес, pid и comm своего пользователя | чужие процессы и `docker-proxy` (root) — без pid; comm обрезан до 15 знаков; `MainThread` у Node 24 без `process.title` |
| Дерево процессов (`/proc/<pid>/stat`: ppid, pgrp, session; `cmdline`; `cwd`) | кто запустил, из какой папки, какой командой (`vite --port 5173`, `next dev`) | macOS — `ps`; Windows — `Win32_Process.ParentProcessId` (не сверено) |
| Имя и командная строка | тип (`vite`, `next`, `uvicorn`, `postgres`) и фреймворк | голый `node` не различим; обёртки `npm run dev` — смотреть детей npm |
| Журнал терминала / инструмента Bash | `Local: http://localhost:5173/`, ошибки, «ready in 300 ms» | фоновые (`&`) процессы агента журнала не имеют |
| HTTP-проба (`GET /`, таймаут 1–2 с) | статус, `<title>`, `Server`/`X-Powered-By`, `Content-Type` | не для БД (TCP открыт, HTTP нет) — так и узнаём тип `db` |
| Файлы проекта | `package.json` scripts, `vite.config`, `.env PORT`, `docker-compose` ports | подсказка, не факт |

### 2.3 Модель «работающее приложение»

Одно приложение = поддерево процессов с общим корнем (задание терминала или команда агента) и все его слушающие
порта; `concurrently` → одно приложение с двумя адресами (веб и API); `postgres` рядом — отдельное с типом `db`.

| Поле | Что в нём |
|---|---|
| `id` | стабильный `env:pgid` (или `env:pid`), переживает переподключение |
| `envId`, `sessionId?`, `projectId?` | принадлежность; `origin.source`: `marker` \| `group` \| `tree` \| `cwd` \| `log` \| `manual` \| `unknown` — чем доказана (§2.4) |
| `kind` | `ui` \| `api` \| `db` \| `other` — по командной строке, порту и пробе |
| `name` | подпись пользователя → `<title>` → `package.json` name → процесс + порт |
| `rootPid`, `pgid`, `cwd`, `command` | корень поддерева; группа (стоп — сигналом группе); папка; командная строка корня (для рестарта) |
| `startedAt` | starttime из `/proc/<pid>/stat` |
| `endpoints[]` | `{ port, host, protocol, http: { status, title, server }, probeAt }` на каждый порт |
| `state` | `starting` (процесс жив, проба молчит) → `up` (2xx/3xx) → `error` (5xx/ошибка два раза подряд) → `down` (процесс ушёл; карточка серая минуту) |
| `stats` | CPU и RSS суммой по поддереву, раз в 5 с, только для закреплённых |
| `log` | последние N строк + источник: `termId` или хвост вывода инструмента Bash |
| `link` | адреса для человека: `local` (проброшен), `server` (`localhost:порт` на сервере), `shared { url, expiresAt }` |

### 2.4 Привязка к сессии и проекту

Якоря — то, что supervisor запускает сам и знает pid: оболочка терминала сессии (node-pty: у дочернего процесса
своя сессия процессов, sid = его pid; pipe-режим — `detached`) и CLI агента (сессии через Agent SDK; свою группу
supervisor не ставит, что ставит SDK — не сверено → в v2 запускать CLI в отдельной сессии процессов). Порядок
доказательства, сильнее — первым:

1. Маркер при запуске: `PERIMETER_SESSION_ID` в окружении якоря — читается из `/proc/<pid>/environ` своего пользователя.
2. Группа или сессия процесса совпадает с группой якоря (задание интерактивной оболочки получает свою группу;
   фоновые `&` наследуют группу CLI).
3. Подъём по ppid до якоря; корень приложения — самый верхний предок ниже якоря.
4. cwd внутри папки проекта → `projectId` (сессия неизвестна).
5. Строка `Local: http://localhost:PORT` в выводе терминала сессии или инструмента Bash — как `output` в VS Code.
6. Ручная подпись или закрепление; остальное — «не моё», скрыто.

### 2.5 Что показывать и как не шуметь

| Класс | Примеры | Где показывать |
|---|---|---|
| Приложение сессии | vite, next, flask, storybook | карточка в панели сессии + список среды |
| БД среды | postgres 5432, redis 6379, mongo 27017 | список среды как `db`, без проб и автопроброса |
| Служебное supervisor | 8790/8791, CDP-порт Chromium (случайный, дочерний), Xvfb | никогда |
| Системное | sshd 22, resolver 53, 80/443, `docker-proxy` | по кнопке «Системные» (как сейчас), docker — с именем контейнера |
| Чужой пользователь | без root pid не виден | «чужое» — в системных, без действий |

Правила против шума: автопроброс и уведомление — только `kind=ui` с доказанной сессией; портов больше 20 — как VS Code,
перестать ходить по процессам и слушать только вывод (`fallback`); «игнор» хранить на сервере (сейчас — в памяти
окна); автооткрытие — настройкой проекта, по умолчанию уведомление.

## 3. Проброс портов на машину пользователя

| Вариант | Безопасность | WebSocket/HMR | Куки и домены | Задержка | Настраивать | Каналы |
|---|---|---|---|---|---|---|
| A. `ssh -L` в main (ssh2 `forwardOut` [19]; в OpenSSH — `-L` [20]) | высокая: ключ, слушает `127.0.0.1` | да, любой TCP | каждый порт — свой origin `127.0.0.1:N`, как у самого dev-сервера | RTT до VPS (TCP; в бете лечили AmneziaWG) | ничего — ключ уже есть | только где есть ssh: десктоп-оболочка |
| B. SOCKS (`-D`) по тому же ssh | как A | да | `localhost:5173` резолвится на сервере → origin и `Host` те же, что на VPS | как A + прокси | прокси у сессии встроенного браузера (свой SOCKS-сервер на `forwardOut` [19]) | встроенный браузер оболочки; внешний — только с системным прокси |
| C. HTTP-прокси supervisor, путь `/apps/<id>/` | средняя: нужен токен, ссылка уходит наружу | да, если прокси поднимает Upgrade; Vite ждёт, что реверс-прокси умеет WebSocket [18] | куки общие на хост: `Path` — не граница безопасности [24]; OAuth-редиректы по точному адресу ломаются | +1 хоп на VPS | ничего у пользователя | все с HTTP: веб, PWA, телефон, команда |
| D. HTTP-прокси, поддомен `<id>.preview.<домен>` | средняя–высокая: токен + TLS | да, обычный реверс-прокси | изолированы по хосту; чужой `Host` → Vite требует `server.allowedHosts` [18] | как C | домен + wildcard-сертификат + DNS | все с HTTP |
| E. Обратный туннель cloudflared: quick / named | quick: кто угодно со ссылкой (`--allowed-mail` — пускать по письму); named: свой домен, при желании Access (не сверено) | да (для Cloudflare Tunnel — по общим докам, не сверено) | свой домен `trycloudflare.com` или ваш | VPS → край Cloudflare → пользователь; исходящий TCP VPS в бете был узким местом (QUIC-транспорт cloudflared — по знаниям, не сверено) | quick: ничего; named: аккаунт, домен, туннель — ставить через установщик | любой браузер |
| F. Публичный порт dev-сервера (`--host 0.0.0.0`; по умолчанию Vite слушает `localhost` [18]) | низкая: dev-сервер наружу — source maps, уязвимости, без auth | да | как на VPS | минимум | открыть порт файрвола | любой — и чужие тоже |
| G. Tailscale / WireGuard / AmneziaWG | высокая: WireGuard, ACL tailnet; funnel — публично [21] | да | origin `machine.<tailnet>.ts.net` — чужой для OAuth `localhost` | прямой UDP, иначе DERP-релей [21] | клиент на сервере и на каждом устройстве | устройства в tailnet; funnel — публично |

Ограничения прокси по пути (C), почему он только запасной: абсолютные `/assets/…` в html и `fetch('/api')` уходят
мимо префикса; `Location` в редиректах абсолютный; куки без `Path` кладутся в `/` и видны всем приложениям этого
хоста [24]; `Secure`-куки и OAuth-провайдеры с зарегистрированным `redirect_uri` на `localhost` не работают; `CSP`
и `X-Frame-Options` страницы мешают показу во frame [25]. Quick tunnels: 200 одновременных запросов, потом 429, нет
SSE, имя меняется при каждом запуске, без гарантий времени работы; вход по письму — `--allowed-mail`, cloudflared
2026.9.2+ [12].

Рекомендация по каналам:

| Канал | Основной | Дополнительно |
|---|---|---|
| Десктоп-оболочка | A — «приложение → пробросить все порты одним действием», автопроброс по сущности «приложение» | B для панели «Браузер»: открывает `localhost:порт` без проброса каждого порта |
| Веб/PWA, телефон владельца | D, если есть домен; иначе G (tailnet) | C — только «посмотреть», с плашкой об ограничениях |
| Команда | named tunnel + Access или G | никогда F |
| «Показать на минуту» | quick tunnel с кнопкой «выключить» | — |

Если v2 уходит от Electron, ssh в main пропадает вместе с ним: в браузере ssh нет — тогда всем каналам нужны
D/E/G, и это решение транспорта, а не браузера (исследование «Каналы и транспорт»).

## 4. Серверный браузер и Cloudflare

| Почему ловит | Что происходит | Основание |
|---|---|---|
| Отпечаток | старый headless — отдельный бинарник `chrome-headless-shell`; новый `--headless=new` — «настоящий Chrome», но UA, по побочным данным, всё равно `HeadlessChrome`; Cloudflare прямо пишет, что JS-детекции нацелены на «headless browsers and other malicious fingerprints» | [15], [9]; UA — не сверено |
| Адрес | IP дата-центра без истории | в прочитанных доках IP сигналом не назван — не сверено; в бете «с IP дата-центра держит галочку» (журнал, 12.11.2026) |
| Нет кук | `cf_clearance` живёт 30 минут по умолчанию [11]; `__cf_bm` меряет шаблон запросов, оценка — ML по заголовкам, сессии и сигналам браузера [9], [10]; пустой профиль = новый посетитель | [11], [9] |
| Поведение | ввод через CDP `Input.*`; в бете «клики через CDP не засчитываются» | журнал, 12.11.2026 |

В бете профиль уже постоянный по умолчанию (`~/.perimeter/rb-profile`; `PERIMETER_RB_PROFILE=temp` — временный), Xvfb
на Linux — `auto`. Это правильная половина решения.

Легальные варианты:

| Вариант | Что даёт | Цена |
|---|---|---|
| Браузер пользователя + проброс (A/B) | настоящий отпечаток, пароли, 2FA, расширения; Cloudflare видит обычного пользователя | нужен проброс; OAuth-потоки — вход у пользователя, код или токен забирает сервер (уже так: `claude setup-token`) |
| Постоянный профиль на среду | куки и `cf_clearance` переживают запуск, руками входят один раз | профиль = секрет уровня аккаунта; IP всё равно дата-центровый |
| Настоящий Chrome вместо chromium/headless-shell | «аутентичнее, больше функций» [15] | ставить через установщик (сейчас так: chrome-headless-shell в домашней папке) |
| Подключение к браузеру пользователя по CDP | Playwright MCP: `--extension` — «подключается к вашим вкладкам, переиспользует входы, куки и расширения», или `--cdp-endpoint` [16]; chrome-devtools-mcp — «control and inspect a live Chrome browser» [17] | агент на VPS, браузер у пользователя → нужен обратный канал (оболочка держит WS к supervisor и релеит CDP); так делает VS Code («Share with Agent») [3] |

Обход (stealth): не решение. Гонка вооружений с ML Cloudflare, в бете решили не маскировать; для Claude — прямое
нарушение Consumer Terms §3 («bypassing any of our systems or protective measures») [14]; в Application Terms
Cloudflare прямой оговорки об обходе чужих проверок не нашёл (Self-Serve Agreement не читал — не сверено) [13].

Когда серверный браузер всё-таки нужен: агент сам проверяет своё приложение (localhost — без Cloudflare), скриншоты
для отладки, мобильная эмуляция (`Emulation.setDeviceMetricsOverride`), воспроизводимые прогоны. Для входов в
сторонние сервисы — один раз руками в постоянном профиле, иначе токен.

Рекомендация: по умолчанию — «Превью здесь» (браузер пользователя поверх проброса); серверный Chromium —
«браузер агента» (тот же `rb.*`): им управляет агент, человек смотрит; режим «сёрфить с сервера» не развивать;
входы в аккаунты — как сейчас (серверный браузер, токен запасом).

## 5. Просмотр файлов из панели

| Тип | Как открывать | Безопасность |
|---|---|---|
| `.html` | «как страница» в iframe с **отдельного origin**: файловый сервер supervisor отдаёт папку сессии на loopback, страница открывается через тот же проброс A или шлюз D | заголовок `Content-Security-Policy: sandbox` — по умолчанию без `allow-scripts`, по кнопке «разрешить скрипты» — `sandbox allow-scripts allow-forms allow-popups`; без `allow-same-origin` origin opaque, чужие куки и хранилище недоступны [23]; отдельный хост или порт от интерфейса пульта; `connect-src`/`img-src` — только адреса этой среды (страница из репозитория не должна ходить на `127.0.0.1` машины пользователя) |
| `.html` самодостаточный | `srcdoc` + `sandbox="allow-scripts"`, без файлового сервера | относительные ссылки и картинки не резолвятся (нет базы) — только быстрый просмотр [22] |
| `.md` | рендер в клиенте: парсер → HTML → DOMPurify [28] → React; сырой вид — переключателем | сырой HTML в md — через sanitize; скрипты не выполняются (как Strict в VS Code [5]) |
| mermaid в md | блоки ` ```mermaid ` → mermaid `securityLevel: 'strict'` (по умолчанию: теги кодируются, клики выключены) или `'sandbox'` (рендер в песочнице) [27] | — |
| картинки | png/jpeg/gif/webp/svg через файловый сервер, на весь экран как сейчас | svg — только в `<img>`; `X-Content-Type-Options: nosniff`, правильный MIME |
| прочее | текст, как сейчас | — |

Отдавать так: html как `text/html` только при явном «открыть как страницу», иначе `text/plain` (агент мог написать
или склонировать страницу со скриптом); интерфейс пульта и превью никогда на одном origin; в веб-канале файлы — на
отдельном хосте (`files.<домен>`), чтобы кука шлюза не уходила в превью.

`allow-scripts` вместе с `allow-same-origin` на своём origin — документ снимает песочницу сам [22]; в бете превью
открывается именно так (`BrowserTab.tsx:228`), но origin другой — для dev-сервера допустимо, для файлов из
репозитория — нет.

### 5.1 Как у других

- VS Code: встроенный браузер открывает локальные `.html/.htm/.mhtml` [3]; превью markdown рендерит Mermaid и
  KaTeX, по умолчанию скрипты выключены и `http`-картинки заблокированы; уровни Strict / Allow insecure content /
  Disable [5].
- Cursor: форк VS Code — то же превью; браузер агента встроен в редактор [6].
- Claude Code Desktop: по issue #49353 (16.04.2026) просмотр рендерит HTML, PDF и картинки, а `.md` показывает
  сырым; закрыт как устаревший 28.05.2026 без ответа — «md с рендером» там не сделано [29]. Возможно, изменилось
  позже — не сверено.

## 6. UX: панель «Приложения»

Карточка: имя (подпись → title → package.json), адреса, состояние, время работы, нагрузка (по желанию), хвост
журнала (3–5 строк, разворачивается), чипы «сессия · проект», тип `ui/api/db`.

| Действие | Поведение |
|---|---|
| Открыть здесь | внешний браузер через проброс A; «в панели» — встроенный браузер (B) |
| Открыть на сервере | вкладка «браузера агента» на этот адрес |
| Старт | из известных команд проекта (`package.json` scripts, последняя команда корня) — в новом терминале сессии; запущенное агентом — «запустить через агента» |
| Поделиться | ссылка для команды и телефона: named tunnel или шлюз с токеном и сроком; QR для телефона; «выключить» |
| Стоп / рестарт | сигнал группе (`kill -pgid`) с подтверждением; рестарт — заново выполнить `command` корня в том же терминале; для запущенного агентом в фоне — «перезапустить через агента» |
| Закрепить, переименовать, скрыть | хранится на сервере, переживает переподключение |

Автооткрытие при `Local: http://localhost:5173`: по умолчанию — уведомление «поднялось: vite :5173 — Открыть» (как
`notify` в VS Code [1]); автооткрытие — настройкой проекта, аналог `openBrowserOnce`. В бете автопроброс внешне не
заметен вовсе (точка и метка «авто» в таблице) — уведомление и есть недостающий кусок.

Мобильная версия: список по сессиям, карточки во всю ширину, действия — нижним листом, «открыть» — в новой вкладке
браузера телефона, журнал хвостом, стоп с подтверждением; встроенного браузера нет — ссылка идёт через шлюз D/E/G.

## 7. Как ложится на архитектуру v2

| Слой | Что живёт | Чего там нет |
|---|---|---|
| supervisor | сканер портов и `/proc`, реестр приложений (состояние + события), HTTP-проба, хвосты журналов терминалов и Bash, стоп/рестарт, файловый сервер (loopback, CSP `sandbox`), шлюз по токену (выключен по умолчанию), «браузер агента» с постоянным профилем, управление туннелем (бинарник ставит только установщик) | ssh, интерфейса, чужих ключей |
| main-процесс оболочки | ssh-транспорт и `-L` («приложение → адреса»), SOCKS для встроенного браузера, «открыть снаружи», QR, кэш подписей и игнора | логики приложений |
| интерфейс | панель «Приложения», вкладка «Порты» (сырой список), просмотр файла (текст / страница / рендер), диалог «Поделиться» | решений о пробросе — только запрос |

Кадры протокола:

| Кадр | Направление | Данные |
|---|---|---|
| `cmd:apps.list { sessionId? }` | → | ack `{ apps: App[] }` |
| `event:apps.changed` | ← | `{ apps: App[], removed: string[] }` — дельта, через кольцо |
| `cmd:app.logs { appId, lines }` | → | `{ lines[] }` |
| `cmd:app.stop` / `cmd:app.restart` / `cmd:app.label` | → | ack `{ ok }` / `{ appId }` |
| `cmd:app.share { appId, ttl? }` / `cmd:app.unshare` | → | `{ url, expiresAt }` |
| `cmd:net.ports` | → | как сейчас — сырой список для вкладки «Порты» |
| `cmd:fs.file { path }` | → | бинарный ответ — или HTTP файлового сервера через проброс |
| `cmd:rb.*` | ↔ | как сейчас — «браузер агента» |
| IPC main: `forward-app { appId, ports[] }`, `socks { connId, on }` | окно ↔ main | адреса здесь |

Транспорт «без портов» (stdio-реле) не даёт TCP-пути между окном и supervisor: картинки и превью тогда идут кадрами
(base64, с лимитом) или только при TCP-транспорте — решать вместе с «Каналы и транспорт».

## 8. Не сверено и открытые вопросы

- Колонки Ports view VS Code и их регекс `localhost:`-ссылок — по знаниям.
- IP/ASN как сигнал Cloudflare — в прочитанных доках не назван.
- UA в `--headless=new` — только косвенно (пример вывода в [15], issue Sparticuz/chromium#90 — по сниппету).
- Cloudflare Self-Serve Subscription Agreement не читал; WebSocket в Cloudflare Tunnel — по общим докам.
- Канал до xxl не мерил; цифры 15–21 КБ/с — Velohost, 11.11.2026.
- Что ставит Agent SDK для группы процессов CLI — не смотрел.
- `docker-proxy` для опубликованных портов контейнера — в доках сверил только `userland-proxy` (по умолчанию `true`) [30].
- Tailscale Funnel: порты и лимиты — на прочитанной странице не было.
- Текущее поведение Claude Code Desktop по md после 05.2026 — неизвестно.
- Cursor: отдельной страницы про Ports не нашёл; доки перенаправляются на `docs.grok.com`.

## 9. Источники

Сверено 07.12.2026. В скобках — дата на самой странице. Ссылки длинные — по одной на строку.

1. VS Code, файл VS Code remote.contribution.ts (ветка main) — https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/remote/common/remote.contribution.ts
2. VS Code docs, «Port Forwarding» (02.12.2026) — https://code.visualstudio.com/docs/debugtest/port-forwarding
3. VS Code docs, «Integrated Browser» (02.12.2026) — https://code.visualstudio.com/docs/debugtest/integrated-browser
4. VS Code docs, «Remote Development using SSH» — https://code.visualstudio.com/docs/remote/ssh
5. VS Code docs, «Markdown» — https://code.visualstudio.com/docs/languages/markdown
6. Cursor changelog 2.0 (29.10.2025) — https://cursor.com/changelog/2-0
7. Cursor docs «Browser» (07.12.2026 — редирект 308 на `docs.grok.com`) — https://cursor.com/docs/agent/tools/browser
8. Cursor release notes (по сниппету поиска, страницу не читал) — https://cursor.com/docs/release-notes/ide
9. Cloudflare, «Bot scores» — https://developers.cloudflare.com/bots/concepts/bot-score/
10. Cloudflare blog, «Bot Management: machine learning and more» (06.05.2020) — https://blog.cloudflare.com/cloudflare-bot-management-machine-learning-and-more
11. Cloudflare, «Challenge Passage» — https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/challenge-passage
12. Cloudflare, «TryCloudflare» — https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/
13. Cloudflare Application Terms of Service (18.10.2024) — https://www.cloudflare.com/application/terms/
14. Anthropic Consumer Terms (действует с 08.10.2025), §3 — https://www.anthropic.com/legal/consumer-terms
15. Chrome for Developers, «chrome-headless-shell» — https://developer.chrome.com/blog/chrome-headless-shell
16. Playwright MCP, «Connecting to browsers» — https://playwright.dev/mcp/configuration/browser-extension
17. chrome-devtools-mcp — https://github.com/ChromeDevTools/chrome-devtools-mcp
18. Vite, «Server Options» (v8.4.1) — https://vite.dev/config/server-options
19. ssh2 README (методы `forwardOut`/`forwardIn`) — https://github.com/mscdex/ssh2
20. OpenSSH, ssh(1) (`-L`, `-R`, `-D`) — https://man.openbsd.org/ssh
21. Tailscale, «Serve» и «Connection types» — https://tailscale.com/kb/1312/serve, https://tailscale.com/kb/1257/connection-types
22. MDN, `<iframe>`, атрибут `sandbox` — https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe
23. MDN, CSP `sandbox` — https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox
24. MDN, `Set-Cookie` — https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
25. MDN, `X-Frame-Options` — https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Frame-Options
26. Electron, `<webview>` Tag — https://www.electronjs.org/docs/latest/api/webview-tag
27. Mermaid, `securityLevel` (v12.4.1) — https://mermaid.js.org/config/schema-docs/config.html
28. DOMPurify README (v3.5.1) — https://github.com/cure53/DOMPurify
29. anthropics/claude-code, issue #49353 (16.04.2026) — https://github.com/anthropics/claude-code/issues/49353
30. Docker, dockerd (`userland-proxy`) — https://docs.docker.com/reference/cli/dockerd/

Внутреннее: `docs/decisions.md` (11–12.11.2026 — порты, серверный браузер, Cloudflare, канал),
`docs/architecture/README.md` («MainThread»), `packages/supervisor/src/panels/{ports,rbrowser,fs,terminal}.ts`,
`apps/desktop/main/{tunnel,index}.mjs`, `apps/desktop/renderer/src/{ports.ts,lib/browserNav.ts,lib/portsModel.ts}`,
`apps/desktop/renderer/src/components/{PortsTab,BrowserTab,FilesTab}.tsx`.

## 10. Развилки для владельца

1. **Основной проброс.** A `ssh -L` в main + B SOCKS для встроенного браузера — **рекомендую**: уже работает, ноль
   настройки, родные origin и куки. Альтернатива — сразу делать D для всех каналов: одно решение, но домен,
   сертификат и ограничения OAuth/Host.
2. **Серверный браузер.** «Браузер агента» с постоянным профилем, человек смотрит — **рекомендую**. Оставить
   «сёрфинг с сервера» как есть — не советую (Cloudflare, а stealth — нарушение условий). Убрать совсем — жалко:
   входы в аккаунты и скриншоты агента.
3. **Наружный доступ.** Шлюз в supervisor на своём домене как база (веб-каналу он всё равно нужен) + именованный
   Cloudflare Tunnel по желанию — **рекомендую**. Только Tailscale — безопасно, но каждому члену команды клиент;
   только Cloudflare Tunnel — зависит от ответа «допустим ли Cloudflare» (requirements §3).
4. **Уровень приложений.** Карточки в сессии + общий список среды — **рекомендую**; только список среды — проще,
   но не отвечает «какое приложение какой сессии». Попутно: запускать CLI агента в отдельной сессии процессов,
   иначе привязка по дереву не работает.
5. **HTML-превью.** Файловый сервер supervisor с отдельным origin и CSP `sandbox` — **рекомендую**; `srcdoc` без
   сети — дешевле, но относительные ссылки и картинки мертвы.
