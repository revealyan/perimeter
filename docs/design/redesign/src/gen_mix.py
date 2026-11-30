# Страницы концепта «Смесь» (плейсхолдеры вместо шрифтов): CSS — mix.css.txt, сайдбар/шапка/композер — mix_helpers.py.
# Вызывается из build.py: python3 src/gen_mix.py src/mix.html
import pathlib, sys
HERE = pathlib.Path(__file__).resolve().parent
CSS = (HERE / 'mix.css.txt').read_text('utf8')
exec((HERE / 'mix_helpers.py').read_text('utf8'))

def shot(cap, sub, body):
    return f'<div class="shot"><div class="cap"><b>{cap}</b><span>{sub}</span></div>{body}</div>'

def page(cap, sub, inner, dock=False, sb='default'):
    s = statusbar() if sb == 'default' else sb
    return shot(cap, sub, f'<section class="screen{" with-dock" if dock else ""}">{titlebar()}{inner}{s}</section>')

def center(inner):
    return f'<div class="center">{inner}</div>'

parts = []

# 1 — сессия
feed = ('<div class="feed"><div class="col"><div class="steps">' + ic('i-chevr', 'i s') + '12 шагов · 3 мин 12 с · Bash ×5 · Edit ×4</div>'
        '<div class="who"><span class="g a">p</span>агент<span class="d">3:02</span></div>' + ANSWER +
        '<div style="display:flex;gap:6px;color:var(--dim)"><span class="btn">' + ic('i-sync', 'i s') + 'Повторить</span><span class="btn">' + ic('i-layers', 'i s') + 'Сжать контекст</span><span class="btn">' + ic('i-copy', 'i s') + 'Копировать</span></div></div></div>')
parts.append(page('D · Смесь · 01', 'сессия: читается как разговор, действия в шапке, снизу одна строка статуса без обрывов; слева проекты, сервер — меткой',
                  sidebar() + center(header('Переезд на большой VPS', 'ok') + feed + composer())))

# 2 — правка
feed = ('<div class="feed"><div class="col"><div class="who"><span class="g u">я</span>ты<span class="d">3:40</span></div><div class="umsg">Сделай строку «Вне Perimeter» заметнее и добавь галки для завода в проект</div>'
        '<div class="who"><span class="g a">p</span>агент<span class="d">3:41</span></div><div class="a"><p>Строка уже в сайдбаре, теперь галки: во вкладке «вне Perimeter» отмечаются сессии, снизу — «В проект». Правки в двух файлах, справа в доке.</p><p>Дальше прогоню тесты и сниму стену.</p></div>'
        '<div class="steps run"><span class="dot run"></span>Bash · npm test — 98 файлов<span class="sp" style="flex:1"></span>0:06</div></div></div>')
dock = ('<aside class="dock">' + dock_tabs('Изменения') + '<div class="dbody">'
        '<div class="card2"><div class="h3">' + ic('i-diff', 'i s') + 'За ход<span class="n"><span class="add">+21</span> <span class="del">−2</span> · не закоммичено</span></div>'
        '<div class="file on">' + ic('i-file', 'i s') + 'SessionSearch.tsx<span class="sp"></span><span class="add">+18</span></div>'
        '<div class="file">' + ic('i-file', 'i s') + 'supervisor.ts<span class="sp"></span><span class="add">+3</span> <span class="del">−2</span></div></div>'
        '<div class="diff"><div class="dh2">components/SessionSearch.tsx<span class="sp"></span>@@ −96,6 +96,24 @@</div>' + DIFF + '</div>'
        '<div style="display:flex;gap:6px"><span class="btn">' + ic('i-file', 'i s') + 'Открыть файл</span><span class="btn">' + ic('i-term', 'i s') + 'В терминале</span><span class="sp"></span><span class="btn">' + ic('i-copy', 'i s') + 'Патч</span></div></div></aside>')
parts.append(page('D · Смесь · 02', 'док справа: четыре вкладки вместо семи — Изменения, Задачи, Контекст, Инструменты',
                  sidebar('Редизайн клиента') + center(header('Редизайн клиента', 'run', dock_open=True) + feed + composer(True)) + dock,
                  dock=True, sb=statusbar('<span class="it">+<b>193</b> −<b>0</b></span>')))

# 3 — инструменты: терминал
feed = ('<div class="feed"><div class="col"><div class="who"><span class="g u">я</span>ты<span class="d">3:40</span></div><div class="umsg">Собери клиент и покажи стену снимков</div>'
        '<div class="who"><span class="g a">p</span>агент<span class="d">3:42</span></div><div class="a"><p>Собираю рендерер и запускаю стену: демо-supervisor на 8899, vite на 5173. Ход сборки — справа, в «Терминале».</p></div>'
        '<div class="steps run"><span class="dot run"></span>Bash · npx tsx scripts/ui-shot.ts …<span class="sp" style="flex:1"></span>0:14</div></div></div>')
tabs = dock_tabs('Инструменты') + '<div class="sub"><span class="on">Терминал</span><span>Файлы</span><span>Браузер</span><span>Порты <b style="color:var(--acchi)">3</b></span><span class="sp"></span><span class="kbd">+ вкладка</span></div>'
term = ('<div class="term"><span class="dim">yan@velohost:~/projects/perimeter$</span> <span class="p">npx tsx scripts/ui-shot.ts http://localhost:5173/ shots/search.js shots/search.png</span><br>'
        'демо-supervisor: ws://127.0.0.1:8899 · данные /tmp/perimeter-demo-UuHKKo<br>сценарий: {"row":"Вне Perimeter · 2","tab":"вне Perimeter","rows":2}<br>'
        '<span class="ok">снимок: shots/search.png ✓</span><br><span class="ok">снимок: shots/sidebar.png ✓</span><br>'
        '<span class="dim">yan@velohost:~/projects/perimeter$</span> <span class="p">▍</span></div>')
ports = ('<div class="card2"><div class="h3">' + ic('i-globe', 'i s') + 'Проброшено с этого сервера<span class="n">доступно на этом компьютере</span></div>'
         '<div class="kv"><span class="k mono">localhost:5173</span><span class="v">vite — рендерер стенда</span><span class="btn">' + ic('i-ext', 'i s') + 'Открыть</span></div>'
         '<div class="kv"><span class="k mono">localhost:8899</span><span class="v">демо-supervisor (ws)</span><span class="btn">Закрыть</span></div></div>')
dock = '<aside class="dock">' + tabs + '<div class="dbody">' + term + ports + '</div></aside>'
parts.append(page('D · Смесь · 03', 'Инструменты — одна вкладка с под-вкладками: терминал, файлы, браузер, порты',
                  sidebar('Редизайн клиента') + center(header('Редизайн клиента', 'run', dock_open=True) + feed + composer(True)) + dock,
                  dock=True, sb=statusbar('<span class="it">' + ic('i-server', 'i s') + 'живых <b>3</b> / 8 · <b>1.4</b> / 3.8 ГБ</span>')))

# 4 — контекст и задачи
feed = ('<div class="feed"><div class="col"><div class="who"><span class="g u">я</span>ты<span class="d">3:40</span></div><div class="umsg">Собери клиент и покажи стену снимков</div>'
        '<div class="steps run"><span class="dot run"></span>Bash · npm run build -w @perimeter/desktop<span class="sp" style="flex:1"></span>0:41</div>'
        '<div class="a"><p>Контекст уже на 48%: окно автокомпакта у этой модели — 400K, так что скоро сожму историю сам. Хочешь раньше — кнопка в доке, во вкладке «Контекст».</p></div></div></div>')
ctx = ('<div class="card2"><div style="display:flex;gap:14px;align-items:center"><span class="ring"><i>48%</i></span><div><div style="font-weight:600">402 100 из 1 000 000 токенов</div><div style="color:var(--dim);font-size:12px;margin-top:2px">автосжатие у модели: <b style="color:var(--text)">400K</b></div></div></div>'
       '<div class="part"><span class="n">история сессии</span><span class="bar"><i style="width:86%"></i></span><span class="v">345K</span></div>'
       '<div class="part"><span class="n">инструменты</span><span class="bar"><i style="width:8%"></i></span><span class="v">31K</span></div>'
       '<div class="part"><span class="n">системный промпт</span><span class="bar"><i style="width:6.4%"></i></span><span class="v">26K</span></div>'
       '<div class="kv"><span class="k">автокомпакт</span><span class="sel"><b>как у модели</b> · 400K' + ic('i-chev', 'i s') + '</span></div><span class="btn" style="justify-content:center">' + ic('i-layers', 'i s') + 'Сжать контекст сейчас</span></div>')
tasks = ('<div class="card2"><div class="h3">' + ic('i-list', 'i s') + 'Задачи<span class="n">2 из 4</span></div>' +
         ''.join(f'<div class="task"><i class="{c}"></i><div><div class="t">{t}</div><div class="m">{m}</div></div></div>' for c, t, m in [
             ('done', 'Строка «Вне Perimeter» в сайдбаре', 'Sidebar.tsx · готово'),
             ('done', 'Галки и «В проект» в поиске', 'SessionSearch.tsx · +18'),
             ('cur', 'Собрать рендерер', 'идёт · npm run build'),
             ('', 'Снять стену: сайдбар, поиск, настройки', 'ui-shot · 4 снимка')]) + '</div>')
dock = '<aside class="dock">' + dock_tabs('Контекст') + '<div class="dbody">' + ctx + tasks + '</div></aside>'
parts.append(page('D · Смесь · 04', 'Контекст и задачи: цифры, которые были разбросаны по строке статуса, — в одном месте',
                  sidebar('Редизайн клиента') + center(header('Редизайн клиента', 'run', dock_open=True) + feed + composer(True)) + dock, dock=True))

# 5 — поиск сессий
rows = [
    ('старый рефакторинг ленты', 'Claude Desktop · ~/projects/perimeter · реплик 12', 'Причешу ленту перед релизом: разделитель активности, очередь сообщений…', '18 ноя', True, True),
    ('протокол: кадры сжатия', 'терминал · ~/rag-toy · реплик 6', 'Опиши кадры сжатия контекста', '17 ноя', True, True),
    ('Редизайн клиента', 'velohost · perimeter · реплик 21', '…сделай строку заметнее и добавь галки для завода в проект…', '3 ч', False, False),
]
plist = ''
for t, m, s, w, chk, badge in rows:
    tag = ' <span class="tagx add" style="margin-left:6px">вне Perimeter</span>' if badge else ''
    plist += f'<div class="prow{"" if not chk else " on"}"><i class="{"on" if chk else ""}"></i><div style="flex:1;min-width:0"><div class="t">{t}{tag}</div><div class="m">{m}</div><div class="s">{s}</div></div><span class="w">{w}</span></div>'
feed = ('<div class="feed"><div class="col"><div class="who"><span class="g a">p</span>агент<span class="d">3:02</span></div><div class="a"><p><b>К переносу данных — да. К выключению Velohost — нет:</b> на нём живёт ещё VPN и сервисы вне Perimeter.</p>'
        '<h2>Что едет</h2><ul><li>три проекта: <code>perimeter</code> ≈ 20 МБ, <code>resharing</code> — 2 файла;</li><li>16 сессий с историей (53 МБ), аккаунты, настройки, журнал;</li></ul></div></div></div>')
pal = ('<div class="veil"></div><div class="pal"><div class="pin">' + ic('i-search') + '<span class="q">рефактор</span><div class="ptabs"><span>Все</span><span class="on">Вне Perimeter · 2</span><span>Команды</span><span>Настройки</span></div><span class="kbd">Esc</span></div>'
       '<div class="plist">' + plist + '</div>'
       '<div class="pprev"><div style="color:var(--dim);font-size:12px;font-weight:600">ПРЕДПРОСМОТР</div><div class="h">старый рефакторинг ленты</div>'
       '<div class="kv"><span class="k">где</span><span class="v">velohost · ~/projects/perimeter</span></div><div class="kv"><span class="k">запущена</span><span class="v">Claude Desktop</span></div><div class="kv"><span class="k">реплик</span><span class="v">12 · 18 ноября</span></div>'
       '<div style="color:var(--dim);font-size:12px;background:var(--side);border-radius:8px;padding:8px 10px;line-height:1.5;margin-top:4px">Причешу ленту перед релизом: разделитель активности, очередь сообщений, строка сжатия…</div>'
       '<div style="display:flex;gap:6px;margin-top:auto"><span class="btn">' + ic('i-chat', 'i s') + 'Открыть</span><span class="btn pri">В проект →</span></div></div>'
       '<div class="pbar"><span>Выбрано <b>2</b></span><span class="pl">→ perimeter (1) · новый проект «rag-toy» (1)</span><span class="sp"></span><span class="btn pri">' + ic('i-folder', 'i s') + 'В проект</span></div></div>')
parts.append(page('D · Смесь · 05', 'поиск Ctrl+K: одна палитра для сессий, команд и настроек; чужие сессии заводятся в проект отсюда же',
                  sidebar() + center(header('Переезд на большой VPS', 'ok') + feed + composer() + pal), sb=statusbar(update=False)))

# 6 — уведомления
notes = [
    ('i-sync', 'Обновление 0.2.18 готово', 'Скачано в фоне. Перезапустится тихо, идущие ходы не прервёт.', 'сейчас', 'Перезапустить', True),
    ('i-plug', 'Supervisor на velohost-xxl обновлён', 'До версии приложения — 0.2.18. Сессии на сервере пережили обновление.', '2 мин', None, False),
    ('i-server', 'Связь с velohost-xxl восстановлена', 'Туннель падал на 40 секунд — сессии продолжали работать на сервере.', '02:58', None, False),
    ('i-chat', 'Ход завершён · Редизайн клиента', '5 шагов за 38 секунд, правки в двух файлах.', 'вчера 23:14', 'Открыть', False),
    ('i-spark', 'Найдены 2 сессии вне Perimeter', 'Запущены Claude Desktop в ~/projects/perimeter и ~/rag-toy.', 'вчера 21:03', 'Завести в проект', False),
]
nhtml = ''.join(f'<div class="nrow{" on" if on else ""}">{ic(i)}<div><div class="t">{t}</div><div class="d">{d}</div></div><div style="display:flex;align-items:center;gap:8px"><span class="w">{w}</span>{(f"<span class=\"btn{" pri" if on else ""}\">{b}</span>" if b else "")}</div></div>' for i, t, d, w, b, on in notes)
inner = ('<header class="hd"><span class="ttl">Уведомления</span><span class="state ok">1 новое</span><span class="sp"></span><span class="btn">Прочитать все</span></header>'
         '<div class="page"><div class="pcol" style="max-width:820px"><div class="pnav"><span class="on">Все</span><span>Обновления</span><span>Связь</span><span>Сессии</span></div>' + nhtml + '</div></div>')
parts.append(page('D · Смесь · 06', 'уведомления — страница, а не поток поверх чата: обновления, связь, завершённые ходы, найденное',
                  sidebar() + center(inner), sb=statusbar(update=False)))

PNAV = ('<div class="pnav"><span{0}>' + ic('i-server', 'i s') + 'Серверы</span><span{1}>' + ic('i-cpu', 'i s') + 'Аккаунты и модели</span><span{2}>' + ic('i-box', 'i s') + 'Окружение</span><span{3}>' + ic('i-sync', 'i s') + 'Переезд</span><span>' + ic('i-gear', 'i s') + 'Общие</span></div>')
def pnav(active):
    return PNAV.format(*[(' class="on"' if i == active else '') for i in range(4)])

def shd():
    return '<header class="hd"><span class="ttl">Настройки</span><span class="sel">velohost' + ic('i-chev', 'i s') + '</span><span class="sp"></span></header>'

# 7 — серверы
def srv(icon, name, state, sup, n, on=False, warn='', extra=''):
    w = f'<div class="d warn-t">{ic("i-alert","i s")}{warn}</div>' if warn else ''
    return f'<div class="srv{" on" if on else ""}"><div class="n">{ic(icon,"i s")}{name}<span class="m">{n}</span></div><div class="d"><span>{state}</span><span>{sup}</span>{extra}</div>{w}</div>'
feats = ''.join(f'<div class="feat">{ic(i,"i s")}<span>{n}</span><span class="d">{d}</span><span class="sp"></span>{b}</div>' for i, n, d, b in [
    ('i-list', 'Git', 'панели «Файлы» и клон проектов', '<span class="tagx add">' + ic('i-check', 'i s') + 'есть</span>'),
    ('i-term', 'Терминал', 'настоящий pty в панели', '<span class="tagx add">' + ic('i-check', 'i s') + 'есть</span>'),
    ('i-globe', 'Браузер на сервере', 'chromium + xvfb', '<span class="tagx add">' + ic('i-check', 'i s') + 'есть</span>'),
    ('i-box', 'Docker для агентов', 'rootless под пользователем службы', '<span class="btn">Поставить</span>')])
inner = (shd() + '<div class="page"><div class="pcol"><div class="ph1">Серверы</div><div class="psub">Где живут сессии. Вход — ключом приложения, служба supervisor обновляется вместе с приложением.</div>' + pnav(0) +
         '<div class="two"><div style="display:flex;flex-direction:column;gap:8px">' +
         srv('i-server', 'velohost', 'ssh ✓', 'supervisor 0.2.17', '14 сессий', on=True) +
         srv('i-server', 'velohost-xxl', 'ssh ✓', 'supervisor 0.2.17', '2 сессии', warn='терминал: node-pty не собран') +
         srv('i-laptop', 'Этот компьютер', 'локально · :8791', 'свой Claude Code', '3 сессии') +
         f'<div class="btn" style="justify-content:center">{ic("i-plus","i s")}Подключить сервер</div></div>' +
         '<div style="display:flex;flex-direction:column;gap:12px">' +
         '<div class="card2"><div class="h3">velohost<span class="n">198.12.84.32 · yan · perimeter.service</span></div>'
         '<div class="kv"><span class="k">supervisor</span><span class="v"><b>0.2.17</b> — как у приложению ' + ic('i-check', 'i s') + '</span><span class="btn">Откатить</span></div>' + feats + '</div>' +
         '<div class="card2"><div class="h3">' + ic('i-key', 'i s') + 'Ключи и GitHub<span class="n">от имени пользователя службы</span></div>'
         '<div class="kv"><span class="k mono wide">perimeter@velohost</span><span class="v">ed25519 · в GitHub как revealyan ' + ic('i-check', 'i s') + '</span><span class="btn">Проверить GitHub</span></div>'
         '<div class="kv"><span class="k">ресурсы</span><span class="v">1.4 / 3.8 ГБ · живых процессов 3 из 8</span></div></div>' +
         '<div style="display:flex;gap:8px;align-items:center"><span class="btn">' + ic('i-sync', 'i s') + 'Переехать отсюда…</span><span class="sp"></span><span class="btn dng">Убрать Perimeter с этого сервера…</span></div>' +
         '</div></div></div></div>')
parts.append(page('D · Смесь · 07', 'серверы вместо трёх разных мест: статус, возможности, ключи и «убрать» — на одной странице',
                  sidebar() + center(inner), sb=statusbar(update=False)))

# 8 — переезд
def pick(t, d, b, on=True):
    return f'<div class="pick{"" if on else " off"}"><i></i><div style="flex:1;min-width:0"><div class="t">{t}</div><div class="d">{d}</div></div><span class="b">{b}</span></div>'
steps = [('1', 'Что везём', 'done'), ('2', 'Куда', 'done'), ('3', 'Превью', 'cur'), ('4', 'Импорт', ''), ('5', 'Проверка', ''), ('6', 'Убрать старый', '')]
wiz = '<div class="wiz">'
for i, (n, t, c) in enumerate(steps):
    wiz += f'<span class="{c}"><i>{"✓" if c == "done" else n}</i>{t}</span>'
    if i < len(steps) - 1:
        wiz += '<span class="ln done"></span>' if c == 'done' else '<span class="ln"></span>'
wiz += '</div>'
prev = ''.join(f'<div class="tr{" on" if on else ""}">{ic(i,"i s")}<span class="w">{t}</span><span class="mono">{m}</span><span class="tagx {c}">{l}</span></div>' for i, t, m, c, l, on in [
    ('i-box', 'проект perimeter', 'git 14 МБ + 5,6 МБ', 'add', 'добавится', True),
    ('i-box', 'проект resharing', '2 файла', 'add', 'добавится', False),
    ('i-box', 'проект internal-benchmarks', 'пустой', 'have', 'пропуск', False),
    ('i-key', 'аккаунт zai-2', 'с токеном', 'add', 'добавится', False),
    ('i-key', 'аккаунт zai', '', 'have', 'уже есть', False),
    ('i-chat', '16 сессий с историей', '53 МБ', 'add', 'остывшими', False),
    ('i-file', 'журнал размышлений', '864 КБ', 'add', 'недостающее', False),
    ('i-gear', 'git-имя perimeter', 'revealyan', 'add', 'локально в репо', False)])
inner = (shd() + '<div class="page"><div class="pcol"><div class="ph1">Переезд</div><div class="psub">С velohost на velohost-xxl. Пакет идёт через приложение по частям, на цели ничего не затирается.</div>' + pnav(3) + wiz +
         '<div class="two" style="grid-template-columns:340px minmax(0,1fr)">' +
         '<div class="card2"><div class="h3">Что в пакете<span class="n">38,4 МБ · sha256 сверен</span></div>' +
         pick('Проекты', 'perimeter, resharing — бандлами', '20 МБ') + pick('Аккаунты', 'zai-2 с ключами и токенами', '1 МБ') + pick('Сессии', '15 с историей, архив — 2', '16 МБ') +
         pick('Журнал размышлений', 'тексты размышлений перенесённых', '864 КБ') + pick('git-имя', 'задано в репозитории perimeter', '—') + pick('Профиль браузера', 'входы на сайты — проще заново', '52 МБ', False) + '</div>' +
         '<div class="card2"><div class="h3">Превью на velohost-xxl<span class="n">4 добавится · 3 уже есть · 1 пропускается</span></div>' + prev + '</div></div>' +
         '<div style="display:flex;align-items:center;gap:8px"><span class="state ok">' + ic('i-check', 'i s') + 'Пакет на месте</span><span class="warn-t" style="font-size:12.5px;display:inline-flex;align-items:center;gap:6px">' + ic('i-alert', 'i s') + 'На цели нет ключа GitHub — push из перенесённых сессий не уйдёт, пока не создашь.</span><span class="sp"></span><span class="btn">Назад</span><span class="btn pri">Импортировать</span></div>' +
         '</div></div>')
parts.append(page('D · Смесь · 08', 'переезд — мастер из шести шагов: от «что везём» до «убрать старый», с превью до импорта',
                  sidebar() + center(inner), sb=statusbar(update=False)))

# 9 — аккаунты и модели
accs = [('zai-2', 'z.ai · GLM', 'токен …4f9k · основной', '#7c8cff', True), ('zai', 'z.ai · GLM', 'токен …d02a', '#7c8cff', False), ('Claude', 'подписка', 'не вошёл', '#d97757', False)]
acc_html = ''.join(f'<div class="acc{" on" if on else ""}"><span class="av" style="background:{c}">{n[0].upper()}</span><div style="flex:1"><div class="n">{n}</div><div class="d">{d} · {s}</div></div>{ic("i-check","i s") if on else ""}</div>' for n, d, s, c, on in accs)
mrows = ''.join(f'<div class="mrow{" on" if on else ""}"><span class="radio{" on" if dflt else ""}"></span><span class="nm"><b>{n}</b><small>{full}</small></span><span class="ef">низк. → макс.</span><span class="chipx{" on" if m1 else ""}">1M</span><span class="chipx{" on" if own else ""}">авто {w}</span></div>' for n, full, eff, dflt, m1, own, w, d, on in [
    ('glm-5.4', 'GLM-5.4', 'низкое → максимальное', True, True, True, '400K', '', True),
    ('glm-5.3', 'GLM-5.3', 'низкое → максимальное', False, True, False, '300K', '', False),
    ('glm-5.3-flash', 'Flash', 'низкое → максимальное', False, True, False, '300K', '', False),
    ('glm-4.7-air', 'Air', 'низкое → максимальное', False, False, False, '300K', '', False)])
inner = (shd() + '<div class="page"><div class="pcol"><div class="ph1">Аккаунты и модели</div><div class="psub">Модели приходят от провайдера; здесь — умолчания, усилие и окно автокомпакта каждой модели.</div>' + pnav(1) +
         '<div class="two" style="grid-template-columns:300px minmax(0,1fr)"><div style="display:flex;flex-direction:column;gap:8px">' + acc_html +
         f'<div class="btn" style="justify-content:center">{ic("i-plus","i s")}Добавить аккаунт</div></div>' +
         '<div class="card2"><div class="h3">zai-2<span class="n">лимиты: 5 ч 42% · неделя 11%</span></div><div class="mrow hd2"><span></span><span>модель</span><span>усилие</span><span>1M</span><span>автокомпакт</span></div>' + mrows +
         '<div class="kv" style="margin-top:6px"><span class="k wide">модель по умолчанию</span><span class="sel"><b>glm-5.4</b>' + ic('i-chev', 'i s') + '</span></div>' +
         '<div class="kv"><span class="k wide">усилие новых сессий</span><span class="sel"><b>очень высокое</b>' + ic('i-chev', 'i s') + '</span></div>' +
         '<div class="kv"><span class="k wide">автокомпакт остальным</span><span class="sel"><b>300K</b>' + ic('i-chev', 'i s') + '</span></div></div></div></div></div>')
parts.append(page('D · Смесь · 09', 'аккаунты и модели: у каждой модели видное окно автокомпакта, усилие и контекст',
                  sidebar() + center(inner), sb=statusbar(update=False)))

# 10 — новое подключение
def pstep(n, t, d, c=''):
    tag = '<span class="tagx add">готово</span>' if c == 'ok' else ('<span class="tagx warn">идёт</span>' if c == 'cur' else '')
    return f'<div class="plan-step"><i class="{c}">{n}</i><div><div class="t">{t}</div><div class="d">{d}</div></div>{tag}</div>'
inner = (shd() + '<div class="page"><div class="pcol" style="max-width:880px"><div class="ph1">Новый сервер</div><div class="psub">Пароль нужен один раз: приложение положит свой ключ и дальше ходит им. Системное ставится под root, агент работает под пользователем службы без sudo.</div>' +
         '<div class="two" style="grid-template-columns:340px minmax(0,1fr)">' +
         '<div class="card2"><div class="h3">Подключение</div><div style="display:grid;grid-template-columns:1fr 90px;gap:8px"><div class="field"><label>Адрес</label><div class="inp mono">185.119.17.115</div></div><div class="field"><label>Порт</label><div class="inp mono">22</div></div></div>' +
         '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><div class="field"><label>Пользователь</label><div class="inp mono">perimeter</div></div><div class="field"><label>Пароль</label><div class="inp mono ph">••••••••••</div></div></div>' +
         '<div class="field"><label>Имя</label><div class="inp">velohost-xxl</div></div>' +
         f'<span class="btn pri" style="justify-content:center;margin-top:4px">{ic("i-key","i s")}Подключиться ключом</span></div>' +
         '<div class="card2"><div class="h3">Что произойдёт<span class="n">план обновляется по ходу</span></div>' +
         pstep('1', 'Ключ приложения', 'кладётся в authorized_keys, пароль больше не нужен', 'ok') + pstep('2', 'Пользователь службы', 'perimeter, без sudo, linger включён', 'ok') +
         pstep('3', 'Пакеты', 'git · build-essential · chromium · xvfb · docker.io', 'cur') + pstep('4', 'Supervisor и служба', 'perimeter.service · порт 8790 на loopback') +
         pstep('5', 'Docker для агентов', 'rootless под пользователем службы') + pstep('6', 'Аккаунт', 'вход в Claude Code с этого компьютера одной кнопкой') + '</div></div>' +
         '<div style="display:flex;align-items:center;gap:8px"><span class="state run"><i></i>Шаг 3 из 6 · ставятся пакеты</span><span class="sp"></span><span class="btn">Отмена</span></div></div></div>')
parts.append(page('D · Смесь · 10', 'новый сервер: адрес и пароль один раз — дальше приложение делает всё само и показывает план',
                  sidebar() + center(inner), sb=statusbar(update=False)))

html = ('<!doctype html>\n<html lang="ru"><head><meta charset="utf-8"><title>Perimeter × Смесь</title>\n<!--FONTS-->\n<!--BASE-->\n<style>' + CSS + '</style></head><body>\n<!--SPRITE-->\n'
        + '\n'.join(parts) + '\n</body></html>')
pathlib.Path(sys.argv[1]).write_text(html, 'utf8')
print('mix.html', len(html) // 1024, 'КБ ·', len(parts), 'экранов')
