def ic(name, cls='i'):
    return f'<svg class="{cls}"><use href="#{name}"/></svg>'

def sidebar(active='Переезд на большой VPS', env='Все'):
    envs = ''.join(f'<span class="{"on" if e == env else ""}">{e}<b>{n}</b></span>' for e, n in [('Все', 19), ('velohost', 14), ('xxl', 2), ('ПК', 3)])
    rows = [
        ('Переезд на большой VPS', '<span class="dot ok"></span>', '', '3 ч'),
        ('Редизайн клиента', '<span class="dot run"></span>', '', '0:12'),
        ('Figma-доступ', '<span class="dot wait"></span>', '', '1 дн'),
        ('Сон и пробуждение сессий', '', '', 'вчера'),
        ('Автокомпакт у моделей', '', '', 'вчера'),
        ('Очередь сообщений', '', '<span class="env">xxl</span>', '2 дн'),
    ]
    out = []
    for t, dot, tag, when in rows:
        on = ' on' if t == active else ''
        envtag = f'<span class="env">velohost</span>' if (t == active and env == 'Все') else tag
        out.append(f'<div class="srow{on}">{dot or "<span class=\"dot ok\"></span>" if on else dot}<span class="t">{t}</span>{envtag}<span class="m">{when}</span></div>')
    def proj(name, color, n, on=False):
        return f'<div class="proj{" on" if on else ""}">{ic("i-chev","i s")}<span class="pi" style="background:{color}"></span>{name}<span class="n">{n}</span></div>'
    return f'''<aside class="side">
  <div class="find">{ic("i-search","i s")}<span>Сессия, команда…</span><span class="kbd">Ctrl K</span></div>
  <div class="new">{ic("i-plus","i s")}Новая сессия<span class="kbd">Ctrl N</span></div>
  <div class="envs">{envs}</div>
  <div class="list">
    {proj('perimeter', '#5b6bd6', 12, True)}
    {''.join(out)}
    {proj('resharing', '#4f9b6e', 3)}
    {proj('internal-benchmarks', '#d29a3d', 4)}
    {proj('Без проекта', '#3a4150', 4)}
    <div style="height:4px"></div>
    <div class="ghost" style="color:var(--acchi)">{ic("i-spark","i s")}Вне Perimeter<span class="n">2</span>{ic("i-chevr","i s")}</div>
  </div>
  <div class="sfoot"><div class="ghost">{ic("i-archive","i s")}Архив<span class="n">2</span></div></div>
</aside>'''

def titlebar(note=''):
    return f'''<header class="tbar"><div class="name"><span class="lg">p</span>perimeter</div><span class="sp"></span>
  <span class="kbd" style="margin-right:4px">Ctrl K · поиск</span><span class="ib">{ic("i-bell")}<span class="bd">1</span></span><span class="ib">{ic("i-gear")}</span>
  <div class="win"><span>—</span><span>▢</span><span>✕</span></div></header>'''

def statusbar(left='', update=True):
    upd = '<span class="upd">↻ обновление 0.2.18 готово</span>' if update else ''
    return f'''<footer class="sbar"><span class="it"><span class="dot ok"></span><b>velohost</b> · ssh ✓</span>
    <span class="it">контекст <b>402K</b> / 1M<span class="meter"><i style="width:48%"></i></span></span>
    <span class="it">5 ч<b>3%</b><span class="meter ok"><i style="width:3%"></i></span></span>
    <span class="it">нед<b>11%</b><span class="meter ok"><i style="width:11%"></i></span></span>
    <span class="it">$<b>221.54</b></span>{left}<span class="sp"></span>{upd}</footer>'''

def header(title, state, extra='', dock_open=False, tabs=True):
    if state == 'ok':
        st = '<span class="state ok">%sГотова</span>' % ic('i-check', 'i s')
    else:
        st = '<span class="state run"><i></i>%s</span>' % ('0:41' if dock_open else 'Работает 0:41')
    tb = ''
    if tabs and not dock_open:
        tb = f'<span class="btn">{ic("i-diff","i s")}Изменения<b>2</b></span><span class="btn">{ic("i-term","i s")}Инструменты{ic("i-chev","i s")}</span>'
    return f'<header class="hd"><span class="ttl">{title}</span><span class="sel"><span class="dot ok"></span><b>velohost</b>{ic("i-chev","i s")}</span><span class="sel"><b>zai-2</b>· glm-5.4{ic("i-chev","i s")}</span>{st}<span class="sp"></span>{extra}{tb}<span class="ib">{ic("i-more")}</span><span class="ib" style="{"color:var(--acchi)" if dock_open else ""}">{ic("i-panel")}</span></header>'

def dock_tabs(active):
    names = [('Изменения', 'i-diff', '2'), ('Задачи', 'i-list', '2/4'), ('Контекст', 'i-cpu', ''), ('Инструменты', 'i-term', '')]
    out = []
    for n, i, b in names:
        cnt = f' <b style="color:var(--acchi);font-weight:600">{b}</b>' if b else ''
        out.append(f'<span class="tab{" on" if n == active else ""}">{ic(i,"i s")}{n}{cnt}</span>')
    return '<header class="dh">' + ''.join(out) + '<span class="sp"></span></header>'

ANSWER = '''<div class="a">
  <p><b>К переносу данных — да. К выключению Velohost — нет:</b> на нём живёт ещё VPN и сервисы вне Perimeter.</p>
  <h2>Что едет</h2>
  <ul><li>три проекта: <code>perimeter</code> ≈ 20 МБ, <code>resharing</code> — 2 файла, <code>internal-benchmarks</code> пустой;</li>
  <li>16 сессий с историей (53 МБ), аккаунты, настройки, журнал размышлений;</li>
  <li>сборки на 1 ГБ не едут — на новом сервере поставятся сами.</li></ul>
  <div class="call"><div class="h">''' + ic('i-alert', 'i s') + '''Нужно от тебя до переезда</div>
    <div class="chk"><i></i>На xxl: «Возможности сервера» — поставить терминал и docker</div>
    <div class="chk"><i></i>На xxl: ключ GitHub → «Проверить GitHub»</div></div>
  <h2>Порядок</h2>
  <table><tr><th>Шаг</th><th>Что</th></tr><tr><td>1</td><td>«Переезд» → «Скачать архив» — запасная копия на компьютере</td></tr><tr><td>2</td><td>«Перенести» на xxl → превью → «Импортировать»</td></tr><tr><td>3</td><td>Проверить: сессия разработки отвечает, <code>git push</code> уходит</td></tr></table>
  <p>Импорт ничего не ломает на цели: Velohost остаётся целым, пока не нажмёшь «Убрать».</p>
</div>'''

def composer(busy=False):
    if busy:
        return '''<div class="cw"><div class="composer"><div class="ph">Допишите по ходу — агент прочитает после шага…</div><div class="crow"><span class="sel"><b>zai-2</b>· glm-5.4''' + ic('i-chev', 'i s') + '''</span><span class="sel">очень высокое''' + ic('i-chev', 'i s') + '''</span><span class="sel">режим <b>Авто</b>''' + ic('i-chev', 'i s') + '''</span><span class="sp"></span><span class="ib">''' + ic('i-clip') + '''</span><span class="send stop">''' + ic('i-stop') + '''</span></div></div></div>'''
    return '''<div class="cw"><div class="composer"><div class="ph">Напишите сообщение — Enter отправить, Shift+Enter с новой строки</div><div class="crow"><span class="sel"><b>zai-2</b>· glm-5.4''' + ic('i-chev', 'i s') + '''</span><span class="sel">очень высокое''' + ic('i-chev', 'i s') + '''</span><span class="sel">режим <b>Авто</b>''' + ic('i-chev', 'i s') + '''</span><span class="sp"></span><span class="ib">''' + ic('i-clip') + '''</span><span class="send">''' + ic('i-send') + '''</span></div></div></div>'''

DIFF = '''<div class="dl"><span><span class="ln">96</span>  const keyOf = (r: Row) =&gt; `${r.env}:${r.claudeSessionId}`;</span>
<span><span class="ln">97</span>  const chosen = useMemo(() =&gt; (rows ?? []).filter((r) =&gt; picked.has(keyOf(r))), [rows, picked]);</span>
<span class="plus"><span class="ln">+</span>  const byEnv = (list: Row[]) =&gt; {</span>
<span class="plus"><span class="ln">+</span>    const m = new Map&lt;EnvId, Row[]&gt;();</span>
<span class="plus"><span class="ln">+</span>    for (const r of list) m.set(r.env, [...(m.get(r.env) ?? []), r]);</span>
<span class="plus"><span class="ln">+</span>    return m;</span>
<span class="plus"><span class="ln">+</span>  };</span>
<span><span class="ln">98</span>  // куда попадут отмеченные — по средам (проекты у каждой свои)</span>
<span class="minus"><span class="ln">−</span>  const planText = useMemo(() =&gt; {</span>
<span class="plus"><span class="ln">+</span>  const planText = useMemo(() =&gt; {</span>
<span><span class="ln">99</span>    const groups = [...byEnv(chosen)];</span>
<span><span class="ln">100</span>    return groups.map(([env, list]) =&gt; {</span>
<span><span class="ln">101</span>      const text = describePlan(planAdopt(list, clients.get(env).projects));</span>
<span><span class="ln">102</span>      return groups.length &gt; 1 ? `${envLabel(env)}: ${text}` : text;</span>
<span><span class="ln">103</span>    }).join(' · ');</span></div>'''

