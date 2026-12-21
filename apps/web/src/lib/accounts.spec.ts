// Аккаунты пульта (ЭП-4, lib/accounts.ts): разбор ответов хоста (profileInfo, лимиты, ход входа, проверка ключа —
// битное не роняет список), подписи и состояния аккаунтов словами, варианты лимитов и окна, шаблоны ключей и имена,
// ошибки словами по кодам беты (PROFILE_EXISTS, PROFILE_IN_USE, LOGIN_NOT_NEEDED, NO_TOKEN, MODELS_FAILED…), провал
// проверки ключа — что случилось и что делать.
import { describe, expect, it } from 'vitest';
import { ClientError, type ProfileInfo } from './client';
import {
  ACCOUNTS_FEATURE, accountError, accountKind, accountState, cardSub, checkFail, compactOptions, highOptions, KEY_TEMPLATES, keyOk, loginBusy, loginOver, loginText, modelText,
  modelsCount, nameProblem, normalOptions, orderWindows, parseKeyCheck, parseLoginEvent, parseProfileInfo, parseProfileList, parseProfileOf, parseUsage, parseUsageData, profileLabel,
  resetIn, restartNote, sourceText, templateOf, urlOk, usageLine, usageTone,
} from './accounts';

const ZAI: ProfileInfo = { name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai GLM · кодинг-план', model: 'glm-5.3', models: [{ id: 'glm-5.3', label: 'GLM-5.3' }, { id: 'glm-5.3-flash' }], modelsSource: 'manual', ultracode: false, autoModeServer: true, delegate: true, nativeAgents: false, tasks: true, effortFallback: true, compact: {}, keyHint: '…ABCD', keyEditable: true, gatewayHost: 'api.z.ai', usage: true, usageSource: 'zai' };

describe('разбор ответов хоста', () => {
  it('profileInfo — по схеме протокола (ключ — только последние символы, вход, источник лимитов, флаги); запись не той формы, но с именем — имя и строки; без имени — null', () => {
    expect(parseProfileInfo(ZAI)).toEqual(ZAI);
    expect(parseProfileInfo({ name: 'yan', displayName: 'Ян', delegate: false, bogus: 1 })).toEqual({ name: 'yan', displayName: 'Ян', delegate: false });
    expect(parseProfileInfo({ name: 'x', auth: { loggedIn: false } })).toEqual({ name: 'x', auth: { loggedIn: false } });
    expect(parseProfileInfo({ name: '' })).toBeNull();
    expect(parseProfileInfo('nope')).toBeNull();
    expect(parseProfileInfo({ name: 'bad', models: 'nope', tasks: 'yes' })).toEqual({ name: 'bad' });
    expect(parseProfileList([ZAI, { nope: 1 }, { name: 'yan' }]).map((p) => p.name)).toEqual(['zai', 'yan']);
    expect(parseProfileList(undefined)).toEqual([]);
    expect(parseProfileOf({ profile: ZAI })).toEqual(ZAI);
    expect(parseProfileOf({})).toBeNull();
  });

  it('лимиты: usage по схеме (окна, сброс, used/limit), cmd:profile.usage → { usage, note } — null и заметка, когда источника нет', () => {
    const u = { source: 'zai', windows: [{ id: 'zai:5h', label: '5 часов', pct: 32.5, resetsAt: 1_700_000_000_000 }, { id: 'zai:week', label: 'неделя', pct: 71, used: 71, limit: 100 }], at: 1_700_000_000_000, plan: 'GLM Coding Plan' };
    expect(parseUsage(u)).toEqual(u);
    expect(parseUsage({ source: 'zai' })).toBeNull();
    expect(parseUsage(null)).toBeNull();
    expect(parseUsageData({ usage: u, note: '' })).toEqual({ usage: u });
    expect(parseUsageData({ usage: null, note: 'у этого аккаунта нет лимитов подписки' })).toEqual({ usage: null, note: 'у этого аккаунта нет лимитов подписки' });
    expect(parseUsageData(undefined)).toEqual({ usage: null });
    expect(parseUsageData('x')).toEqual({ usage: null });
  });

  it('ход входа: loginId и state обязательны (starting → waiting (url, rbId) → verifying → done (profile, email, plan) | failed (error) | cancelled); прочее — null', () => {
    expect(parseLoginEvent({ loginId: 'l1', state: 'waiting', url: 'https://claude.com/x', rbId: 'rb1', ts: 1, v: 1, seq: 0, type: 'event:profile.login' })).toEqual({ loginId: 'l1', state: 'waiting', url: 'https://claude.com/x', rbId: 'rb1' });
    expect(parseLoginEvent({ loginId: 'l1', state: 'waiting', url: 'https://claude.com/x', rbError: '' })).toEqual({ loginId: 'l1', state: 'waiting', url: 'https://claude.com/x' });
    expect(parseLoginEvent({ loginId: 'l1', state: 'done', profile: 'alex', email: 'alex@example.com', plan: 'Claude Max' })).toEqual({ loginId: 'l1', state: 'done', profile: 'alex', email: 'alex@example.com', plan: 'Claude Max' });
    expect(parseLoginEvent({ loginId: 'l1', state: 'failed', error: 'Claude Code не выдал ссылку входа' })).toEqual({ loginId: 'l1', state: 'failed', error: 'Claude Code не выдал ссылку входа' });
    expect(parseLoginEvent({ loginId: 'l1', state: 'cancelled' })).toEqual({ loginId: 'l1', state: 'cancelled' });
    expect(parseLoginEvent({ loginId: 'l1', state: 'nope' })).toBeNull();
    expect(parseLoginEvent({ state: 'waiting' })).toBeNull();
    expect(parseLoginEvent({ loginId: '', state: 'waiting' })).toBeNull();
    expect(loginOver(null)).toBe(false);
    expect(loginOver({ loginId: 'l', state: 'waiting' })).toBe(false);
    expect(loginOver({ loginId: 'l', state: 'done' })).toBe(true);
    expect(loginOver({ loginId: 'l', state: 'cancelled' })).toBe(true);
    expect(loginBusy(undefined)).toBe(true);
    expect(loginBusy({ loginId: 'l', state: 'verifying' })).toBe(true);
    expect(loginBusy({ loginId: 'l', state: 'failed' })).toBe(false);
  });

  it('проверка ключа: { ok, ms, status?, message? }; не объект — ok:false с текстом', () => {
    expect(parseKeyCheck({ ok: true, ms: 120 })).toEqual({ ok: true, ms: 120 });
    expect(parseKeyCheck({ ok: false, ms: 90, status: 401, message: 'invalid x-api-key' })).toEqual({ ok: false, ms: 90, status: 401, message: 'invalid x-api-key' });
    expect(parseKeyCheck('x')).toEqual({ ok: false, ms: 0, message: 'хост ответил не о том' });
  });
});

describe('подписи и состояния', () => {
  it('вид аккаунта: подписка (вход в папке), ключ, шлюз; карточка — провайдер · ключ/вход; состояние — «вошёл · почта», «не вошёл», «ключ …ABCD», «без ключа»', () => {
    const sub = { name: 'alex', displayName: 'alex@example.com', keyEditable: false, usageSource: 'claude' as const, auth: { loggedIn: false } };
    expect(accountKind(ZAI)).toBe('gateway');
    expect(accountKind({ name: 'api', keyEditable: true, keyHint: '…wXyZ' })).toBe('key');
    expect(accountKind(sub)).toBe('subscription');
    expect(accountKind({ name: 'yan' })).toBe('unknown');
    expect(cardSub(ZAI)).toBe('z.ai · ключ …ABCD');
    expect(cardSub({ name: 'gw', keyEditable: true, gatewayHost: 'gw.example.com', description: 'свой адрес' })).toBe('gw.example.com · свой адрес');
    expect(cardSub({ name: 'api', keyEditable: true, keyHint: '…wXyZ' })).toBe('ключ API · ключ …wXyZ');
    expect(cardSub(sub)).toBe('подписка · не вошёл');
    expect(cardSub({ ...sub, auth: { loggedIn: true, email: 'alex@example.com', plan: 'Claude Max' } })).toBe('подписка · alex@example.com');
    expect(cardSub({ ...sub, auth: undefined })).toBe('подписка');
    expect(cardSub({ name: 'yan', description: 'рабочий' })).toBe('рабочий');
    expect(cardSub({ name: 'yan' })).toBe('аккаунт');
    expect(accountState(ZAI)).toEqual({ text: 'ключ …ABCD', tone: 'ok' });
    expect(accountState({ name: 'api', keyEditable: true })).toEqual({ text: 'без ключа', tone: 'warn' });
    expect(accountState(sub)).toEqual({ text: 'не вошёл', tone: 'warn' });
    expect(accountState({ ...sub, auth: { loggedIn: true, email: 'alex@example.com' } })).toEqual({ text: 'alex@example.com', tone: 'ok' });
    expect(accountState({ ...sub, auth: undefined })).toEqual({ text: 'вход не проверен', tone: 'dim' });
    expect(accountState({ name: 'yan' })).toEqual({ text: 'сведения — от хоста', tone: 'dim' });
    expect(profileLabel(ZAI)).toBe('z.ai · GLM — zai');
    expect(profileLabel({ name: 'zai', displayName: 'zai' })).toBe('zai');
    expect(profileLabel({ name: 'yan' })).toBe('yan');
    expect(ACCOUNTS_FEATURE).toBe('accounts');
  });

  it('модели: источник словами, счётчик, подпись модели; лимиты — порядок окон, тон, сброс, строкой', () => {
    expect(sourceText(ZAI)).toBe('модели вручную');
    expect(sourceText({ name: 'a', modelsSource: 'manual' })).toBe('модели не получены');
    expect(sourceText({ name: 'a', modelsSource: 'auto', modelsFrom: 'claude-code' })).toBe('модели из Claude Code');
    expect(sourceText({ name: 'a', modelsSource: 'auto', modelsFrom: 'provider' })).toBe('модели от провайдера');
    expect(sourceText({ name: 'a' })).toBe('хост не отдаёт сведения о моделях');
    expect([1, 2, 5, 11, 21].map(modelsCount)).toEqual(['1 модель', '2 модели', '5 моделей', '11 моделей', '21 модель']);
    expect(modelText({ id: 'glm-5.3', label: 'GLM-5.3' })).toBe('GLM-5.3');
    expect(modelText({ id: 'x', description: 'Best' })).toBe('Best');
    expect(modelText({ id: 'x' })).toBe('x');
    const now = 1_700_000_000_000;
    const ws = [{ id: 'seven_day', label: 'неделя', pct: 80, resetsAt: now + 3 * 3600_000 + 11 * 3600_000 }, { id: 'five_hour', label: '5 часов', pct: 95, resetsAt: now + 125 * 60_000 }, { id: 'zai', label: 'квота', pct: 10 }];
    expect(orderWindows(ws).map((w) => w.id)).toEqual(['five_hour', 'seven_day', 'zai']);
    expect(usageTone(95)).toBe('err');
    expect(usageTone(80)).toBe('warn');
    expect(usageTone(10)).toBe('ok');
    expect(resetIn(now + 125 * 60_000, now)).toBe('через 2 ч 5 мин');
    expect(resetIn(now + 3 * 3600_000, now)).toBe('через 3 ч');
    expect(resetIn(now + 30_000, now)).toBe('скоро');
    expect(resetIn(undefined, now)).toBe('');
    expect(resetIn(now + (3 * 24 + 11) * 3600_000, now)).toBe('через 3 дн. 11 ч');
    expect(resetIn(now + 8 * 24 * 3600_000, now)).toBe('через 8 дн.');
    const u = { source: 'zai' as const, windows: ws.slice(0, 2), at: now };
    expect(usageLine(u)).toBe('5 часов 95% · неделя 80%');
    expect(usageLine({ ...u, windows: [] })).toBe('');
    expect(usageLine({ ...u, windows: [], note: 'появятся после первого хода' })).toBe('появятся после первого хода');
    expect(usageLine(null)).toBe('');
  });

  it('варианты: лимит ответа обычно / на xhigh (по умолчанию + шаги + нестандартное текущее), окно автокомпакта', () => {
    expect(normalOptions(undefined).map((o) => o.label)).toEqual(['по умолчанию · 32K', '64K', '96K', '128K']);
    expect(normalOptions(50_000).map((o) => o.value)).toEqual([null, 50_000, 64_000, 96_000, 128_000]);
    expect(highOptions(128_000).map((o) => [o.value, o.label])).toEqual([[null, 'как обычно'], [64_000, '64K'], [96_000, '96K'], [128_000, '128K']]);
    expect(compactOptions(undefined).map((o) => o.value)).toEqual([null, 200_000, 300_000, 400_000, 500_000, 600_000, 800_000]);
    expect(compactOptions(250_000).map((o) => o.label)).toEqual(['как у Claude Code', '200K', '250K', '300K', '400K', '500K', '600K', '800K']);
  });
});

describe('шаблоны ключей и имена', () => {
  it('шаблоны: ключ (токен подписки Claude, Anthropic) и шлюз (z.ai GLM, свой адрес) — имя по умолчанию, адрес, подсказка', () => {
    expect(KEY_TEMPLATES.map((t) => [t.id, t.group, t.name])).toEqual([['claude-token', 'key', 'claude'], ['anthropic', 'key', 'api'], ['zai', 'gateway', 'zai'], ['custom', 'gateway', 'gw']]);
    expect(templateOf('zai').url).toBe('https://api.z.ai/api/anthropic');
    expect(templateOf('custom').url).toBeUndefined();
    expect(templateOf('custom' as never).hint).toMatch(/Anthropic API/);
  });

  it('имя аккаунта: пустое, не слаг, занятое — словами; годное — null; ключ 8…500 без пробелов; адрес http(s)', () => {
    expect(nameProblem('', ['a'])).toBe('введите имя аккаунта');
    expect(nameProblem('Ян', ['a'])).toMatch(/латиница/);
    expect(nameProblem('-yan', [])).toMatch(/латиница/);
    expect(nameProblem('a'.repeat(33), [])).toMatch(/латиница/);
    expect(nameProblem('yan', ['yan', 'zai'])).toBe('такой аккаунт уже есть');
    expect(nameProblem('yan-2', [{ name: 'yan' }])).toBeNull();
    expect(nameProblem('yan_2', new Set(['x']))).toBeNull();
    expect(keyOk('good-key-123')).toBe(true);
    expect(keyOk('short')).toBe(false);
    expect(keyOk('with space and long enough')).toBe(false);
    expect(keyOk(`x${'a'.repeat(500)}`)).toBe(false);
    expect(urlOk('https://api.example.com/anthropic')).toBe(true);
    expect(urlOk('http://127.0.0.1:9')).toBe(true);
    expect(urlOk('api.example.com')).toBe(false);
    expect(urlOk('ftp://x')).toBe(false);
  });

  it('ход входа словами: starting / waiting (запасной путь — ждём код) / verifying / done / failed (текст хоста) / cancelled', () => {
    expect(loginText(null, true)).toBe('Запускаем вход в Claude Code на сервере…');
    expect(loginText({ loginId: 'l', state: 'starting' }, true)).toBe('Запускаем вход в Claude Code на сервере…');
    expect(loginText({ loginId: 'l', state: 'waiting' }, true)).toBe('Ждём код со страницы Anthropic');
    expect(loginText({ loginId: 'l', state: 'waiting' }, false)).toMatch(/завершится и по коду/);
    expect(loginText({ loginId: 'l', state: 'verifying' }, true)).toBe('Проверяем код…');
    expect(loginText({ loginId: 'l', state: 'done' }, true)).toBe('Вход выполнен');
    expect(loginText({ loginId: 'l', state: 'failed', error: 'Claude Code не выдал ссылку входа' }, true)).toBe('Claude Code не выдал ссылку входа');
    expect(loginText({ loginId: 'l', state: 'failed' }, true)).toBe('вход не удался');
    expect(loginText({ loginId: 'l', state: 'cancelled' }, true)).toBe('Вход прерван');
  });

  it('проверка ключа не прошла: по статусу и тексту сервиса — что случилось и что делать (токен: 401/403/429; ключ: z.ai 1113/1211, 401, 429, 5xx)', () => {
    expect(checkFail({ ok: true, ms: 5 }, 'zai')).toBeNull();
    expect(checkFail({ ok: false, ms: 5, status: 401 }, 'claude-token')).toEqual({ title: 'Anthropic не принял токен (401)', hint: expect.stringContaining('sk-ant-oat01-') });
    expect(checkFail({ ok: false, ms: 5, status: 403 }, 'claude-token')?.title).toBe('токен не даёт доступа (403)');
    expect(checkFail({ ok: false, ms: 5, status: 429 }, 'claude-token')?.title).toBe('лимит подписки на сейчас исчерпан (429)');
    expect(checkFail({ ok: false, ms: 5 }, 'claude-token')).toEqual({ title: 'Claude Code не смог проверить токен' });
    expect(checkFail({ ok: false, ms: 5, message: '{"error":{"code":"1113"}}' }, 'zai')?.title).toBe('z.ai: у ключа нет пакета');
    expect(checkFail({ ok: false, ms: 5, message: 'Error 1211 Unknown Model' }, 'zai')?.title).toBe('z.ai: такой модели нет');
    expect(checkFail({ ok: false, ms: 5, status: 401, message: 'invalid api key' }, 'anthropic')?.title).toBe('ключ не принят');
    expect(checkFail({ ok: false, ms: 5, status: 429 }, 'zai')).toEqual({ title: 'лимит запросов', hint: expect.stringContaining('кодинг-плана') });
    expect(checkFail({ ok: false, ms: 5, status: 529, message: 'overloaded' }, 'anthropic')?.title).toBe('серверы модели перегружены');
    expect(checkFail({ ok: false, ms: 5, status: 503 }, 'custom')?.title).toBe('ошибка на стороне сервера модели');
    expect(checkFail({ ok: false, ms: 5 }, 'custom')).toEqual({ title: 'ключ не работает' });
  });

  it('что стало с сессиями после смены ключа: перезапущено / заняты / живых нет', () => {
    expect(restartNote({ restarted: 2, busy: 1 })).toBe('перезапущено сессий: 2 — следующее сообщение пойдёт уже с новым ключом · заняты ходом или карточкой ещё 1 — перезапустятся сами в конце хода');
    expect(restartNote({ restarted: 0, busy: 0 })).toBe('живых сессий нет — следующая запустится уже с новым ключом');
  });
});

describe('ошибки словами', () => {
  const err = (code: string, message = '', data?: unknown): ClientError => new ClientError(code, message, data);
  it('коды аккаунтов: занятое имя, есть сессии, вход не нужен, токена нет, модели не получены, вход не удался, нет ключа / адреса; слова сервера — с большой буквы', () => {
    expect(accountError(err('PROFILE_EXISTS', 'PROFILE_EXISTS: аккаунт «zai» уже есть — выберите другое имя'))).toBe('Аккаунт «zai» уже есть — выберите другое имя.');
    expect(accountError(err('PROFILE_EXISTS', 'PROFILE_EXISTS: имя занято'))).toBe('Такой аккаунт уже есть — выберите другое имя. Имя занято.');
    expect(accountError(err('PROFILE_IN_USE', 'PROFILE_IN_USE: у аккаунта ещё 2 сессии — удалите их или перенесите на другой аккаунт (шапка сессии)'))).toBe('У аккаунта ещё 2 сессии — удалите их или перенесите на другой аккаунт (шапка сессии).');
    expect(accountError(err('PROFILE_IN_USE'))).toMatch(/есть сессии/);
    expect(accountError(err('LOGIN_NOT_NEEDED', 'LOGIN_NOT_NEEDED: этот аккаунт работает по ключу API — входить не нужно'))).toBe('Этот аккаунт работает по ключу API — входить не нужно.');
    expect(accountError(err('NO_TOKEN'))).toMatch(/Токен ещё не выпущен/);
    expect(accountError(err('MODELS_FAILED', 'MODELS_FAILED: список моделей не получен: провайдер не ответил'))).toBe('Список моделей не получен: провайдер не ответил.');
    expect(accountError(err('MODELS_FAILED', 'MODELS_FAILED: Claude Code не запустился'))).toBe('Список моделей не получен: Claude Code не запустился');
    expect(accountError(err('MODELS_FAILED'))).toBe('Список моделей не получен: провайдер не ответил');
    expect(accountError(err('LOGIN_FAILED', 'LOGIN_FAILED: вход уже завершён или не найден'))).toBe('Вход уже завершён или не найден.');
    expect(accountError(err('LOGIN_FAILED'))).toBe('Вход не удался — начните заново.');
    expect(accountError(err('NO_KEY', 'NO_KEY: вставьте ключ API'))).toBe('Вставьте ключ API.');
    expect(accountError(err('NO_URL'))).toBe('Для «Свой адрес» нужен адрес API.');
    expect(accountError(err('PROFILE_ADD_FAILED', 'PROFILE_ADD_FAILED: аккаунт не добавлен: имя занято'))).toBe('Аккаунт не добавлен: имя занято.');
    expect(accountError(err('PROFILE_UPDATE_FAILED'))).toBe('Не получилось — попробуйте ещё раз.');
    expect(accountError(err('UNKNOWN_PROFILE', 'UNKNOWN_PROFILE: профиля «x» нет'))).toMatch(/^Этого аккаунта больше нет — обновите список\. Профиля «x» нет\.$/);
  });
  it('транспорт и права: хост без аккаунтов, нет права admin (с именем права и без), хост не подключён, таймаут, обрыв; неизвестное — слова сервера; не ClientError — как есть', () => {
    expect(accountError(err('UNSUPPORTED', 'UNSUPPORTED: управление аккаунтами не исполняет'))).toMatch(/Хост не управляет аккаунтами/);
    expect(accountError(err('UNAUTHORIZED', 'UNAUTHORIZED: нет права', { right: 'admin' }))).toBe('Недоступно по правам: устройству не положено право «администрирование» — аккаунты меняет только администратор.');
    expect(accountError(err('UNAUTHORIZED', 'UNAUTHORIZED: нет права'))).toMatch(/только соединение с правом администратора/);
    expect(accountError(err('HOST_UNAVAILABLE'))).toMatch(/Хост движков не подключён/);
    expect(accountError(err('HOST_TIMEOUT'))).toBe('Хост не ответил вовремя.');
    expect(accountError(err('TIMEOUT', 'TIMEOUT: сервер не ответил на cmd:profile.add'))).toMatch(/не ответил вовремя/);
    expect(accountError(err('CLOSED'))).toMatch(/оборвалось/);
    expect(accountError(err('WHATEVER', 'WHATEVER: странное'))).toBe('странное');
    expect(accountError(err('WHATEVER'))).toBe('Ошибка сервера: WHATEVER');
    expect(accountError(new Error('хаб не вернул аккаунт'))).toBe('хаб не вернул аккаунт');
    expect(accountError('x')).toBe('x');
  });
});
