// Настройки: «Статус» (плитки B + график A), «Архив и хранение» с удалением, «Доступ» (структура C), «База знаний».
import { ic, kbd, act, settingsSide, page, frame, status } from './lib.mjs';
import { QR_PATH } from './qr.mjs';

const spark = (pts, last = 8) => `<svg viewBox="0 0 120 24" preserveAspectRatio="none"><polyline points="${pts}" fill="none" class="spl" stroke-width="1.5" vector-effect="non-scaling-stroke"/><circle cx="120" cy="${last}" r="3" fill="var(--accent)"/></svg>`;

const STATUS_PAGE = page(`
  <div class="pg-h"><div><h1 class="pg">Статус</h1><p>Живые процессы, память и подгрузки по всем средам · обновляется раз в 5 с</p></div>
    <div class="h-act"><span class="inp sm sel">Среда: все</span><span class="inp sm sel">Период: 12 часов</span><span class="btn">${ic('refresh')}Сейчас</span></div></div>
  <div class="tiles">
    <div class="tile"><div class="l"><i class="dot run"></i>Живые процессы</div><div class="v">5<small>из 13</small></div><div class="s">2 заняты ходом · 1 ждёт субагентов</div>${spark('0,16 12,15 24,17 36,12 48,13 60,10 72,9 84,11 96,8 108,9 120,8')}</div>
    <div class="tile"><div class="l">Память живых</div><div class="v">6,7<small>ГБ</small></div><div class="s">из 8 ГБ · под правилом 2</div>${spark('0,17 12,16 24,18 36,13 48,11 60,14 72,10 84,8 96,9 108,11 120,10', 10)}</div>
    <div class="tile"><div class="l">Остывшие на диске</div><div class="v">23</div><div class="s">ленты 2,1 ГБ · поиск работает</div>${spark('0,14 12,15 24,14 36,16 48,15 60,17 72,16 84,18 96,17 108,18 120,17', 17)}</div>
    <div class="tile"><div class="l">Подгрузки за час</div><div class="v">3</div><div class="s">в среднем 2,1 с · дольше всех 4,8 с</div>${spark('0,12 12,16 24,9 36,19 48,14 60,12 72,20 84,13 96,10 108,15 120,12', 12)}</div>
  </div>
  <div class="chart" style="margin-top:10px">
    <div class="legend"><span class="t sm fg2">Память живых процессов по средам · за 12 ч · ГБ</span><span class="sp"></span><span class="li">VPS velohost <b>4,8</b></span><span class="li s2">Этот компьютер <b>1,9</b></span><span class="lim"><i></i>лимит машины, 8 ГБ</span></div>
    <svg viewBox="0 0 1052 140" role="img" aria-label="Линейный график: память живых процессов, VPS выросла с 3,1 до 4,8 ГБ, Этот компьютер — с 1,2 до 1,9 ГБ">
      <path class="gl" d="M44 14H940M44 44H940M44 74H940"/><path class="ax" d="M44 104H940"/>
      <text x="36" y="17.5" text-anchor="end">6</text><text x="36" y="47.5" text-anchor="end">4</text><text x="36" y="77.5" text-anchor="end">2</text><text x="36" y="107.5" text-anchor="end">0</text>
      <text x="44" y="128">03:00</text><text x="193" y="128" text-anchor="middle">06:00</text><text x="342" y="128" text-anchor="middle">09:00</text><text x="492" y="128" text-anchor="middle">12:00</text><text x="641" y="128" text-anchor="middle">15:00</text><text x="790" y="128" text-anchor="middle">18:00</text><text x="940" y="128" text-anchor="end">сейчас</text>
      <text x="36" y="128" text-anchor="end" class="dim">ГБ</text>
      <polyline class="s1" points="44,59.0 122,54.7 200,62.0 279,48.3 357,42.0 435,51.3 514,39.0 592,31.3 670,36.0 749,43.7 827,37.5 905,34.4 940,32.8"/>
      <polyline class="s2" points="44,90.4 122,92.0 200,96.6 279,99.6 357,87.4 435,79.7 514,75.0 592,82.7 670,85.8 749,88.9 827,84.2 905,81.1 940,79.5"/>
      <circle class="a1" cx="940" cy="32.8" r="4.5"/><circle class="a2" cx="940" cy="79.5" r="4.5"/>
      <text x="950" y="36.6" class="gv">4,8</text><text x="950" y="83.3" class="gv">1,9</text>
    </svg>
    <div class="chart-f"><span>Шаг — час. В 09:00 по правилу памяти погашены две сессии, −0,6 ГБ</span><span class="sp"></span><span class="lnk">Таблица</span><span>·</span><span class="lnk">Гашения — в аудите</span></div>
  </div>
  <div class="two" style="grid-template-columns:minmax(0,1fr) 320px;gap:16px;margin-top:12px;align-items:start">
    <div class="card"><div class="ch">${ic('sessions')}Сессии<span class="h-act"><span class="csub">13 процессов · 2 под защитой · сначала тяжёлые</span><span class="inp sm sel">Среда: все</span></span></div>
      <div class="cb tbl"><table class="t">
        <tr><th>Сессия</th><th>Проект · среда</th><th>Состояние</th><th class="n">Память</th><th class="n">Простой</th><th class="n"></th></tr>
        <tr class="prot"><td class="nw"><b>карточки приложений</b></td><td class="fg2 nw">perimeter · VPS</td><td><span class="st warn">${ic('spark', 's')}ждёт субагентов · 2</span></td><td class="n">1,4 ГБ</td><td class="n">14 мин</td><td class="n dim xs">не гасим</td></tr>
        <tr><td class="nw"><b>редизайн клиента</b></td><td class="fg2 nw">perimeter · VPS</td><td><span class="st run">${ic('act', 's')}ход агента</span></td><td class="n">612 МБ</td><td class="n">—</td><td class="n dim xs">занята</td></tr>
        <tr><td class="nw"><b>Деплой на VPS</b></td><td class="fg2 nw">Делой · VPS</td><td><span class="st run">${ic('act', 's')}ждёт разрешения</span></td><td class="n">384 МБ</td><td class="n">2 мин</td><td class="n dim xs">ждёт вас</td></tr>
        <tr><td class="nw"><b>документация v2</b></td><td class="fg2 nw">perimeter · ПК</td><td><span class="st run">${ic('act', 's')}живой процесс</span></td><td class="n">1,6 ГБ</td><td class="n">20 мин</td><td class="n"><span class="lnk xs">погасить</span></td></tr>
        <tr class="hi"><td class="nw"><b>codex: чистка ленты</b></td><td class="fg2 nw">perimeter · ПК</td><td><span class="st idle">${ic('refresh', 's')}подгружается · 1,2 с</span></td><td class="n">96 МБ</td><td class="n">—</td><td class="n dim xs">вы разбудили</td></tr>
        <tr><td class="nw"><b>протокол v2</b></td><td class="fg2 nw">perimeter · VPS</td><td><span class="st idle">${ic('ring', 's')}остывшая · на диске</span></td><td class="n dim">41 МБ</td><td class="n">вчера</td><td class="n"><span class="lnk xs">разбудить</span></td></tr>
        <tr><td class="nw"><b>перенос на xxl</b></td><td class="fg2 nw">Делой · VPS</td><td><span class="st idle">${ic('ring', 's')}остывшая · на диске</span></td><td class="n dim">38 МБ</td><td class="n">2 дня</td><td class="n"><span class="lnk xs">разбудить</span></td></tr>
      </table></div></div>
    <div class="card pol"><div class="ch">${ic('act')}Политика памяти<span class="h-act"><span class="btn sm primary">Сохранить${kbd('Ctrl S')}</span></span></div>
      <div class="cb">
        <div class="row"><label>Гасить сессию<small>Простой от N минут и памяти больше M.</small></label><div class="ctl"><span class="dim sm">простой ≥</span><span class="inp sel num-w">30 мин</span><span class="dim sm">и память &gt;</span><span class="inp sel num-w">1,5 ГБ</span></div></div>
        <div class="row"><label>Держать живых до<small>Сверх лимита гасится старейшая по простою.</small></label><div class="ctl"><span class="inp sel num-w">12</span><span class="after">процессов на среду</span></div></div>
        <div class="row"><label>Никогда не гасить<small>Ждущих субагентов и занятых — всегда.</small></label><div class="ctl"><span class="chk"><i></i>ждущих субагентов</span><span class="chk"><i></i>занятых ходом или карточкой</span></div></div>
      </div>
      <div class="foot"><div class="callout warn" style="padding:9px 12px"><div><div class="t">Под правило подходят 2 сессии</div><p>«документация v2» — 20 мин, 1,6 ГБ; «субагент 2» — 24 мин, 1,1 ГБ.</p></div></div></div>
    </div>
  </div>
`, null, true);

const ARCHIVE = page(`
  <div class="pg-h"><div><h1 class="pg">Архив и хранение</h1><p>Что хранится, сколько занимает и когда уходит в архив · VPS velohost</p></div><div class="h-act"><span class="inp sm sel">Среда: VPS velohost</span></div></div>
  <div class="sec"><div class="sh"><h2 class="sec">Хранилище</h2><p>2,7 ГБ из 40 ГБ</p><span class="h-act"><span class="dim sm">своя лента — не зависит от харнеса</span></span></div>
    <div class="sbar"><i class="seg1" style="width:66%"></i><i class="seg2" style="width:24%"></i><i class="seg3" style="width:8%"></i><i class="seg4" style="width:2%"></i></div>
    <div class="sleg"><span><i class="seg1"></i>Ленты активных <b>1,8 ГБ</b><span class="dim"> · 13 сессий</span></span><span><i class="seg2"></i>Архив <b>640 МБ</b><span class="dim"> · 48</span></span><span><i class="seg3"></i>Холодный архив <b>210 МБ</b><span class="dim"> · 71</span></span><span><i class="seg4"></i>Индекс поиска <b>96 МБ</b></span></div>
  </div>
  <div class="sec"><div class="sh"><h2 class="sec">Автоматически</h2><p>пересчёт — раз в час</p><span class="h-act"><span class="btn sm">Сбросить</span><span class="btn sm primary">Сохранить${kbd('Ctrl S')}</span></span></div>
    <div class="row wl"><label>Консервировать после<small>Сессия без активности уходит из списка в архив. Поиск и возврат одним кликом остаются.</small></label><div class="ctl"><span class="inp sel num-w">30 дней</span><span class="after">простоя</span></div></div>
    <div class="row wl"><label>Сжимать после<small>Лента в zstd — в 6–8 раз меньше. Открытие дольше на секунду, поиск по заголовкам остаётся.</small></label><div class="ctl"><span class="inp sel num-w">180 дней</span><span class="after">в архиве</span></div></div>
    <div class="row wl"><label>Удалять автоматически<small>Необратимо. По умолчанию выключено — только руками, строкой ниже.</small></label><div class="ctl"><span class="seg tone-warn"><span class="on">Никогда</span><span>Через год</span><span>Через 2 года</span></span><span class="tag warn">${ic('warn', 's')}выключено</span></div></div>
    <div class="row wl"><label>Или вручную — выбранное в архиве<small>Спрашивает подтверждение. Файлы харнеса не трогаем — их срок дело харнеса.</small></label><div class="ctl"><span class="tag">${ic('box', 's')}выбрано 3 · 14 МБ</span><span class="btn danger">${ic('x', 's')}Удалить безвозвратно</span><span class="dim sm">или одну сессию — в её меню</span></div></div>
  </div>
  <div class="sec"><div class="sh"><h2 class="sec">Что уходит в архив правилом</h2><p>чтобы список не загрязнялся</p></div>
    <div class="rules"><span class="chk"><i></i>Пустые сессии без реплик</span><span class="chk"><i></i>Воркеры вне родителя</span><span class="chk"><i></i>Одноразовые старше месяца</span><span class="chk"><i></i>Покинутые при переезде</span></div>
    <div class="callout" style="margin-top:10px">${ic('bot', 'dim')}<div><div class="t">Файлы харнеса — его дело</div><p>Claude Code чистит свои транскрипты сам (<code>cleanupPeriodDays</code>, по умолчанию 30 дней). Perimeter хранит свою ленту и ставит в настройках аккаунта 3650 дней — чтобы харнес не удалил раньше нас.</p></div></div>
  </div>
  <div class="sec"><div class="sh"><h2 class="sec">Импорт старых сессий</h2><p>Claude Code и Codex — в свою ленту</p></div>
    <div class="row" style="grid-template-columns:1fr;padding-top:4px"><div class="ctl"><span class="btn sm">${ic('file', 's')}Найти сессии Claude</span><span class="btn sm">${ic('file', 's')}Найти сессии Codex</span><span class="dim sm">два режима: «только читать» и «продолжить»</span></div></div>
  </div>
`, ['Хранилище', 'Автоматически', 'Правила архива', 'Импорт']);

const rights = (on, half = -1) => `<span class="rights">${['ч', 'з', 'р', 'а'].map((c, i) => `<i class="${i < on ? 'on' : ''}${i === half ? ' half' : ''}">${c}</i>`).join('')}</span>`;
const ACCESS = page(`
  <div class="pg-h"><div><h1 class="pg">Доступ</h1><p>Кто и как входит: домен, TLS, второй вход, устройства с правами</p></div><div class="h-act"><span class="inp sm sel">Среда: VPS velohost</span></div></div>
  <div class="setcards">
    <div class="card"><div class="ch">${ic('key')}Вход<span class="sp"></span><span class="st ok">${ic('shield', 's')}TLS действует</span></div><div class="cb" style="padding-top:10px">
      <div class="srow2"><div class="tx"><b>Домен</b><span>пульт открывается по <code>perimeter.pp.yan.dev</code> — ставит установщик</span></div><span class="r"><span class="btn">Изменить</span></span></div>
      <div class="srow2"><div class="tx"><b>TLS</b><span>Let’s Encrypt · до 12 марта 2027 · продлевает Caddy</span></div><span class="r"><span class="tag">ACME</span></span></div>
      <div class="srow2"><div class="tx"><b>Прокси</b><span>Caddy 2.10 · <code>:443 → 127.0.0.1:8790</code> · HTTP/3 · supervisor слушает только loopback</span></div><span class="r"><span class="tag">установщик</span></span></div>
      <div class="srow2"><div class="tx"><b>SSH</b><span>порт 22 · только ключи · запасной транспорт десктопа и проброс портов</span></div><span class="r"><span class="st ok">${ic('dot', 's')}открыт</span></span></div>
    </div></div>
    <div class="card" style="display:flex;flex-direction:column"><div class="ch">${ic('globe')}Второй вход «без забот»<span class="sp"></span><span class="st warn">${ic('dash', 's')}выключен</span></div><div class="cb" style="display:flex;flex-direction:column;flex:1;padding-top:10px">
      <div class="rads" style="gap:9px">
        <span class="rad on">Выключен<span class="dim"> — только свой домен и TLS, третьих лиц в пути нет</span></span>
        <span class="rad">Tailscale Funnel<span class="dim"> — без домена, имя *.ts.net, лимит полосы</span></span>
        <span class="rad">Cloudflare Tunnel<span class="dim"> — нужен домен на Cloudflare; трафик видит Cloudflare</span></span>
      </div>
      <div class="note" style="margin:10px 0 0">${ic('info')}<span>Основной вход — всегда свой домен и TLS. Второй включается одной настройкой и остаётся запасным: когда домен недоступен, пульт открывается по имени <code>*.ts.net</code> или через туннель Cloudflare.</span></div>
      <div style="margin-top:auto;display:flex;align-items:center;gap:10px;padding-top:10px"><span class="dim xs">Меняет окружение сервера — с десктопа или после подтверждения</span><span class="sp"></span><span class="btn sm off">Включить</span></div>
    </div></div>
  </div>
  <div class="card" style="margin-top:20px"><div class="ch">${ic('phone')}Устройства<span class="sp"></span><p>права — устройству, не каналу · отзыв действует сразу</p><span class="h-act"><span class="btn sm primary">${ic('qr', 's')}Добавить по QR</span></span></div>
    <div class="acc-grid">
      <div class="qr" style="border:0;background:none;padding:0;text-align:center">
        <svg class="qimg" viewBox="0 0 25 25" shape-rendering="crispEdges" role="img" aria-label="QR-код для спаривания устройства"><rect width="25" height="25" fill="#fff"/><path d="${QR_PATH}" fill="#111"/></svg>
        <div style="font-size:13px;font-weight:600;margin-top:8px">Наведи камеру телефона</div>
        <p style="margin:2px 0 0">ссылка живёт 5 минут · затем введи код</p>
        <div class="code">482 139</div>
        <div class="f"><span class="btn sm primary">Подтвердить</span><span class="btn sm">Отмена</span></div>
      </div>
      <table class="t" style="align-self:start;table-layout:fixed"><colgroup><col style="width:31%"><col style="width:31%"><col style="width:17%"><col></colgroup>
        <tr><th>Устройство</th><th>Права</th><th>Последний вход</th><th class="n"></th></tr>
        <tr class="hi"><td><b>Ноутбук Yan</b><div class="dim xs">десктоп · SSH-ключ · это устройство</div></td><td>${rights(4)}</td><td class="num">сейчас</td><td class="n"><span class="lnk xs">изменить</span></td></tr>
        <tr><td><b>iPhone Yan</b><div class="dim xs">PWA · Safari · ключ устройства</div></td><td>${rights(3, 3)}<div class="dim xs">админ — после Face ID</div></td><td class="num">14:02</td><td class="n"><span class="lnk xs">изменить</span></td></tr>
        <tr><td><b>ПК · офис</b><div class="dim xs">десктоп</div></td><td>${rights(2)}</td><td class="num">вчера</td><td class="n"><span class="lnk xs">изменить</span></td></tr>
        <tr><td class="dim"><b>Старый телефон</b><div class="dim xs">отозван 5 декабря</div></td><td class="dim">—</td><td class="num">—</td><td class="n"><span class="lnk xs">удалить запись</span></td></tr>
      </table>
    </div>
    <p class="tbl-note" style="margin:0 12px 12px">Права растут ступенью: запись включает чтение, разрешение — запись, админ с телефона — после Face ID. Отзыв действует сразу.</p>
  </div>
  <div class="card" style="margin-top:20px;padding:0"><div class="note info" style="margin:0;border:0;background:none">${ic('shield')}<span>Внешний канал всегда «вниз по доверию» относительно десктопа: всё, что меняет окружение, — с десктопа или после явного подтверждения. Утерял телефон — отзови ключ здесь, supervisor отрежет его на следующем кадре.</span></div></div>
`, ['Вход', 'Второй вход', 'Устройства']);

const ti = (d, icon, nm, mr, cls = '') => `<div class="ti ${d} ${cls}">${icon ? `<i class="ic ${icon}"></i>` : ''}<span class="nm">${nm}</span>${mr ? `<span class="mr ${cls === 'cur' ? '' : ''}">${mr}</span>` : ''}</div>`;
const KB = `<section class="center">
  <div class="mdtool"><span class="crumb2">${ic('d', 's')}perimeter › docs › kb › Протокол ленты.md</span><span class="seg mini"><span class="on">Рендер</span><span>Исходник</span></span><span class="btn sm">${ic('git', 's')}История</span><span class="btn sm">${ic('ext', 's')}В редакторе</span><span class="btn sm">${ic('edit', 's')}Править${kbd('Ctrl E')}</span></div>
  <div class="page"><div class="page-in" style="padding-top:4px"><div class="inner" style="max-width:780px">
    <div class="callout warn">${ic('draft', 'warn')}<div><div class="t">Черновик от агента — записать?</div><p>Сессия «протокол v2» предлагает страницу на 48 строк. В git её нет, в оглавление она не входит, агентам в контекст не попадает.</p></div>
      <div class="acts"><span class="btn sm">Скрыть</span><span class="btn sm">Правка</span><span class="btn sm primary">Записать в docs/kb${kbd('⏎')}</span></div></div>
    <div class="md" style="margin-top:18px">
      <h1>Протокол ленты</h1>
      <div class="meta"><span class="tag warn">${ic('draft', 's')}черновик</span><span>агент · сессия «протокол v2»</span><span>·</span><span class="num">9 декабря, 14:10</span><span>·</span><span class="num">48 строк</span><span>·</span><span>в оглавление не входит</span></div>
      <h2>Зачем</h2>
      <p>Лента — единственная правда о ходе. Пока элементы живут в памяти окна, длинная сессия стоит <code>1,1 fps</code>. Протокол v2 делает элемент неизменяемым: у него есть версия и готовые хунки правки.</p>
      <ul>
        <li>элемент — <code>{id, v, kind, hunks?}</code>, версии только растут;</li>
        <li>подписка на уровне блока: чужой поток не перерисовывает открытую ленту;</li>
        <li>печать — отдельным компонентом, батч дельт 30–50 мс.</li>
      </ul>
      <h2 class="ins">Подписки <span class="tag warn">${ic('spark', 's')}дописал агент</span></h2>
      <p class="ins">Клиент подписывается на сессию явно. Без подписки приходят только сигналы: конец хода, карточка разрешения, сессия умерла.</p>
      <table class="ins"><tr><th>Кадр</th><th>Куда</th><th>Что несёт</th></tr><tr><td><code>cmd:session.subscribe</code></td><td>→</td><td>id сессии и уровень: сигнал / лента / поток</td></tr><tr><td><code>event:snapshot</code></td><td>←</td><td>состояние, очередь, висящие карточки, хвост ленты</td></tr></table>
      <h2>Размер кадра</h2>
      <pre>кадр ≤ 256 КБ
история — страницами по 200 элементов, назад от курсора</pre>
      <p>Дальше — хранение: своя лента в <code>~/.perimeter/feeds/</code>, архив и сжатие по политике.</p>
      <div class="rel">${ic('git', 's')}Связанное<span class="chip">решение 009 · протокол</span><span class="chip">${ic('file', 's')}Быстрая лента.md</span><span class="chip">${ic('tasks', 's')}задача «Протокол v2: версии элементов»</span></div>
    </div>
  </div></div>
  <nav class="ol"><p class="t">Содержание</p><a>Зачем</a><a class="on">Подписки</a><a>Размер кадра</a><a>Хранение</a></nav></div>
</section>`;
const kbSide = `<aside class="side">
  <div class="kbnav"><div class="search">${ic('search')}<span>Поиск по базе</span>${kbd('Ctrl K')}</div><div class="kbproj">${ic('git')}perimeter<span class="sp"></span><span class="st ok xs">${ic('check', 's')}синк</span>${ic('r', 's')}</div></div>
  <div class="tree">
    <div class="th">${ic('d', 's')}Проект<span class="n">perimeter · main</span></div>
    ${ti('', 'ic-fold', '.claude/skills', '4 скилла')}
    ${ti('', 'ic-file', 'AGENTS.md', 'старт')}
    ${ti('', 'ic-file', 'docs/kb/INDEX.md', 'оглавление')}
    ${ti('d2', 'ic-file', 'Релизы и версии.md', '')}
    ${ti('d2', 'ic-file', 'Стенд.md', '')}
    ${ti('d2', 'ic-file', 'Быстрая лента.md', '')}
    ${ti('d2', 'ic-file', 'Протокол ленты.md', '', 'cur').replace('</div>', '<i class="ic ic-draft s"></i></div>')}
    <div class="th">${ic('r', 's')}Глобальная база<span class="n">3</span></div>
    ${ti('', 'ic-file', 'CLAUDE.md', 'старт')}
    ${ti('', 'ic-file', 'Правила коммита и релиза.md', '')}
    ${ti('', 'ic-file', 'Стенд и снимки.md', '')}
  </div>
  <div class="s-foot">${ic('git')}docs/kb<span class="n">8 страниц · 1 черновик</span>${ic('r', 's')}</div>
</aside>`;

export const settingsFrames = () => `
<section class="g-sec">Настройки</section>
${frame('d6', null, 'Настройки → «Статус»: единственное место, где видна теплота. Плитки-показатели, память по средам за 12 часов, политика N/M и таблица сессий: живой процесс, ждёт субагента, ждёт разрешения, подгружается, остывшая — с памятью и простоем', `<div class="win set">${act('set')}${settingsSide('Статус')}${STATUS_PAGE}${status()}</div>`, '6')}
${frame('d7a', null, 'Настройки → «Архив и хранение»: автоматически только консервировать и сжимать; удаление — по выбору, по умолчанию никогда; вручную — только выбранное в архиве и с подтверждением', `<div class="win set">${act('set')}${settingsSide('Архив и хранение')}${ARCHIVE}${status()}</div>`, '7a')}
${frame('d7b', null, 'Настройки → «Доступ»: свой домен и TLS от установщика, второй вход «без забот» на выбор, устройства = ключи: спаривание по QR, права ступенью, отзыв одной кнопкой', `<div class="win set">${act('set')}${settingsSide('Доступ')}${ACCESS}${status()}</div>`, '7b')}
<section class="g-sec">База знаний</section>
${frame('d8', null, 'Раздел «База знаний»: дерево страниц проекта и глобальной базы — с пометками, что агент получает на старте; страница с рендером markdown; «черновик от агента — записать?» решает человек', `<div class="win set">${act('kb')}${kbSide}${KB}${status()}</div>`, '8')}
`;
