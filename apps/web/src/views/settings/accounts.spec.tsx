// «Настройки → Аккаунты и модели» (ЭП-4) — рендер в строку (без браузера): список аккаунтов с состояниями (ключ …ABCD,
// подписка «не вошёл · Войти», запись без сведений хоста, строка «По умолчанию»), карточка аккаунта (модели, умолчания,
// флаги запуска переключателями → cmd:profile.update, лимиты, ключ, «Убрать»), диалог «Добавить аккаунт» (вкладки;
// подписка — ссылка и код; ключ — пароль и «Проверить»; ошибки словами, PROFILE_IN_USE — «есть сессии»), телефон —
// только чтение, раздел — по возможности `accounts`. Клики — на стенде scripts/accounts-shot.mts в настоящем Chromium.
import { renderToString } from 'react-dom/server';
import type { UsageInfo } from '@perimeter/protocol';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider } from '../../app/Console';
import { PhoneProvider } from '../../app/layout';
import { LiveSource } from '../../data/live';
import type { ClientFrame } from '../../lib/client';
import { ClientError, type ProfileInfo } from '../../lib/client';
import { flagPatch } from '../../lib/accounts';
import { visibleSections } from '../../lib/liveUi';
import { Accounts, AccountDetail, AccountErrorNote, AccountsPhone, AddAccountDialog, DEFAULT_ACCOUNT, DefaultDetail, KeyAccount, LiveAccounts, LoginPanel, UsageBars, modelOptions } from './Accounts';
import { Agents, AgentsRows } from './Agents';
import { SettingsPage } from '../SettingsPage';

const txt = (html: string): string => html.replace(/<!-- -->/g, '');
let search = '';
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, body: {}, fonts: { ready: Promise.resolve() } });
  vi.stubGlobal('location', { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', protocol: 'http:', pathname: '/', get search() { return search; } });
});

const NOW = 1_760_000_000_000;
const ZAI: ProfileInfo = { name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai GLM · кодинг-план', model: 'glm-5.3', models: [{ id: 'glm-5.3', label: 'GLM-5.3' }, { id: 'glm-5.3-flash', label: 'GLM-5.3 Flash', description: 'лёгкая' }], modelsSource: 'manual', ultracode: false, delegate: true, nativeAgents: false, tasks: true, effortFallback: true, compact: {}, keyHint: '…ABCD', keyEditable: true, gatewayHost: 'api.z.ai', usage: true, usageSource: 'zai', maxOutput: 32_000, compactWindow: 400_000 };
const SUB: ProfileInfo = { name: 'alex', displayName: 'alex@example.com', modelsSource: 'auto', modelsFrom: 'claude-code', modelsAt: NOW, models: [], ultracode: true, autoModeServer: true, delegate: true, nativeAgents: true, tasks: true, effortFallback: false, compact: {}, keyEditable: false, usageSource: 'claude', usage: true, auth: { loggedIn: false } };
const API: ProfileInfo = { name: 'api', displayName: 'Anthropic · консоль', modelsSource: 'auto', modelsFrom: 'provider', modelsAt: NOW, models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'high'] }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }], model: 'claude-sonnet-5-5', ultracode: true, delegate: true, nativeAgents: true, tasks: true, compact: {}, keyHint: '…wXyZ', keyEditable: true, maxOutputHigh: 64_000 };
// сброс окон — относительно настоящего времени (строка «через …» считается от Date.now())
const USAGE: UsageInfo = { source: 'zai', windows: [{ id: 'zai:5h', label: '5 часов', pct: 32, resetsAt: Date.now() + 125 * 60_000 }, { id: 'zai:week', label: 'неделя', pct: 92, resetsAt: Date.now() + 3 * 24 * 3600_000 }], at: NOW, plan: 'GLM Coding Plan' };

/** Хаб с аккаунтами: реестр — имена, хост — полные сведения (по профилю); event:usage по zai; модели службы — из ack. */
async function hub(o: { infos?: Record<string, ProfileInfo>; registry?: ProfileInfo[]; features?: string[]; usage?: Record<string, unknown> } = {}) {
  const sent: ClientFrame[] = [];
  const registry = o.registry ?? [ZAI, SUB, API, { name: 'yan' }];
  const infos = o.infos ?? { zai: ZAI, alex: SUB, api: API };
  const client = {
    cmd: async (f: ClientFrame) => {
      sent.push(f);
      const t = String(f['type']);
      if (t === 'cmd:profile.list') return { ok: true, data: { profiles: registry.map(({ name, displayName, delegate }) => ({ name, ...(displayName ? { displayName } : {}), ...(delegate !== undefined ? { delegate } : {}) })) } };
      if (t === 'cmd:profile.models') { const p = infos[String(f['profile'])]; return p ? { ok: true, data: { profile: p } } : { ok: false, code: 'UNKNOWN_PROFILE', message: `профиля «${String(f['profile'])}» нет` }; }
      if (t === 'cmd:profile.usage') return { ok: true, data: { usage: null, note: 'Лимиты появятся после первого хода в сессии этого аккаунта: Claude Code узнаёт их из ответов API' } };
      return { ok: true, data: {} };
    },
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    features: o.features ?? ['subscribe', 'accounts'], profiles: [{ name: 'zai' }],
    models: [{ id: 'glm-5.4', label: 'GLM-5.4' }, { id: 'glm-5.3-air' }], defaultModel: 'glm-5.4',
  };
  const source = new LiveSource(client as never, { env: 'vps' });
  await source.loadAccounts();
  for (const [name, u] of Object.entries(o.usage ?? { zai: USAGE })) source.ingest({ type: 'event:usage', profile: name, usage: u });
  return { source, sent };
}
const render = (source: LiveSource, ui: React.ReactNode): string => renderToString(<ConsoleProvider live={source}>{ui}</ConsoleProvider>);
const between = (html: string, open: string, close: string): string => { const i = html.indexOf(open); if (i < 0) return ''; const j = html.indexOf(close, i); return html.slice(i, j < 0 ? undefined : j); };
/** Открывающий тег элемента с меткой (data-live): атрибуты — в порядке React (disabled раньше data-live). */
const tagOf = (html: string, marker: string): string => { const i = html.indexOf(marker); if (i < 0) return ''; const a = html.lastIndexOf('<button', i); const b = html.indexOf('>', i); return a < 0 ? '' : html.slice(a, b + 1); };

describe('раздел «Аккаунты и модели» в живом режиме', () => {
  it('видимость: в живом режиме — только когда хост объявил accounts (после «Внешний вид», перед «Доступом»); в подставном — как раньше', () => {
    expect(visibleSections(true, { accounts: true, delegate: true }).map((s) => s.id)).toEqual(['general', 'appearance', 'accounts', 'access', 'projects', 'agents']);
    expect(visibleSections(true, { delegate: true }).map((s) => s.id)).not.toContain('accounts');
    expect(visibleSections(false).map((s) => s.id)).toContain('accounts');
  });

  it('список: «По умолчанию» (аккаунт службы: модели из рукопожатия), карточки аккаунтов с провайдером · ключом и состоянием (ключ …ABCD / подписка · не вошёл / сведения — от хоста), мини-шкалы лимитов; выбран первый — его карточка', async () => {
    const { source } = await hub();
    const html = render(source, <LiveAccounts live={source} />);
    expect(html).toContain('data-live="accounts"');
    expect(txt(html)).toContain('Аккаунты и модели');
    expect(html).toContain('data-live="add-account"'); // локальному — все права
    const list = between(html, 'data-live="account-list"', 'data-live="account-detail"');
    const d = between(list, 'data-account="default"', 'data-account="zai"');
    expect(txt(d)).toContain('По умолчанию');
    expect(txt(d)).toContain('аккаунт службы · 2 модели · модель GLM-5.4');
    expect(txt(d)).toContain('только чтение');
    expect(list).toContain('data-account="zai" data-kind="gateway"');
    expect(txt(between(list, 'data-account="zai"', 'data-account="alex"'))).toContain('z.ai · GLM — zai');
    expect(txt(between(list, 'data-account="zai"', 'data-account="alex"'))).toContain('z.ai · ключ …ABCD');
    expect(between(list, 'data-account="zai"', 'data-account="alex"')).toContain('data-live="usage-mini"');
    expect(between(list, 'data-account="zai"', 'data-account="alex"')).toMatch(/data-live="account-state" data-tone="ok"/);
    expect(between(list, 'data-account="zai"', 'data-account="alex"')).toContain('ключ …ABCD');
    expect(list).toMatch(/aria-selected="true" class="acc-card on" data-live="account" data-account="zai"/);
    expect(list).toMatch(/aria-selected="false" class="acc-card" data-live="account" data-account="alex"/);
    expect(list).toMatch(/aria-selected="false" class="acc-card default"/);
    const alex = between(list, 'data-account="alex"', 'data-account="api"');
    expect(alex).toContain('data-kind="subscription"');
    expect(txt(alex)).toContain('подписка · не вошёл');
    expect(alex).toMatch(/data-live="account-state" data-tone="warn"/);
    expect(alex).toContain('не вошёл');
    const yan = list.slice(list.indexOf('data-account="yan"'));
    expect(yan).toContain('data-kind="unknown"');
    expect(yan).toMatch(/data-live="account-state" data-tone="dim"/);
    expect(txt(yan)).toContain('сведения — от хоста');
    // ключ целиком в списке нет — только последние символы
    expect(html).not.toContain('zai-secret-key');
  });

  it('карточка аккаунта: источник моделей и счётчик, модели (модель по умолчанию — отмечена), селекты умолчаний (модель, окно, лимит ответа), флаги запуска переключателями (tasks/delegate/nativeAgents/ultracode → cmd:profile.update), лимиты полосами, ключ паролем, «Убрать»', async () => {
    const { source } = await hub();
    const html = render(source, <AccountDetail live={source} p={ZAI} admin usage={USAGE} usageNote={undefined} onLogin={() => undefined} onRemoved={() => undefined} />);
    expect(html).toContain('data-live="account-detail" data-account="zai" data-kind="gateway"');
    expect(txt(html)).toContain('z.ai · GLM — zai');
    expect(txt(html)).toContain('z.ai GLM · кодинг-план');
    expect(txt(html)).toContain('модели вручную');
    expect(txt(html)).toContain('2 модели');
    expect(html).toContain('data-live="refresh-models"'); // спросить у провайдера можно и у ручного списка
    const models = between(html, 'data-live="models"', '</div>');
    expect(models).toMatch(/class="am on"[^>]*>GLM-5\.3</);
    expect(models).toMatch(/GLM-5\.3 Flash/);
    expect(html).toContain('aria-label="Модель по умолчанию"');
    expect(modelOptions(ZAI)).toEqual([['', '—'], ['glm-5.3', 'GLM-5.3'], ['glm-5.3-flash', 'GLM-5.3 Flash']]);
    expect(modelOptions({ name: 'x', model: 'gone' })).toEqual([['', 'решает Claude Code'], ['gone', 'gone']]);
    expect(between(html, 'data-live="default-model"', '</button>')).toContain('GLM-5.3');
    expect(between(html, 'data-live="compact-window"', '</button>')).toContain('400K');
    expect(between(html, 'data-live="max-output"', '</button>')).toContain('32K');
    expect(between(html, 'data-live="max-output-high"', '</button>')).toContain('как обычно');
    for (const s of ['aria-label="Модель по умолчанию"', 'aria-label="Окно автокомпакта"', 'aria-label="Лимит ответа обычно"']) expect(tagOf(html, s)).not.toContain('disabled');
    // флаги запуска: переключатели с состоянием записи; правятся (нет aria-disabled)
    const flags = between(html, 'class="acc-checks"', 'data-live="usage"');
    expect(flags).toMatch(/role="switch" aria-checked="true" aria-label="Список задач" data-live="flag" data-flag="tasks" data-on="true"/);
    expect(flags).toMatch(/role="switch" aria-checked="true" aria-label="Делегирование" data-live="flag" data-flag="delegate" data-on="true"/);
    expect(flags).toMatch(/role="switch" aria-checked="false" aria-label="Нативные субагенты" data-live="flag" data-flag="nativeAgents" data-on="false"/);
    expect(flags).toMatch(/role="switch" aria-checked="false" aria-label="Ultracode" data-live="flag" data-flag="ultracode" data-on="false"/);
    expect(flags).not.toContain('aria-disabled');
    expect(txt(flags)).toContain('выключен: кнопки в поле ввода нет');
    expect(flagPatch('tasks', false)).toEqual({ tasks: false });
    expect(flagPatch('delegate', true)).toEqual({ delegate: true });
    // лимиты: квота z.ai — окна полосами с процентами и сбросом, «Обновить лимиты»
    const usage = between(html, 'data-live="usage"', 'data-live="key-row"');
    expect(txt(html)).toMatch(/Лимитыквота GLM Coding Plan \(z\.ai\)|Лимиты[^<]*<small>квота GLM Coding Plan \(z\.ai\)/);
    expect(txt(usage)).toContain('5 часов');
    expect(usage).toContain('width:32%');
    expect(txt(usage)).toContain('92%');
    expect(usage).toContain('tone-err'); // ≥ 90 — красный
    expect(txt(usage)).toContain('через 2 ч 5 мин');
    expect(txt(usage)).toContain('тариф GLM Coding Plan');
    expect(usage).toContain('data-live="usage-refresh"');
    // ключ: пароль, подсказка …ABCD, «Сохранить ключ» (пустое поле — нельзя)
    const key = between(html, 'data-live="key-row"', 'acc-foot');
    expect(key).toContain('type="password"');
    expect(key).toContain('aria-label="Ключ API · z.ai · GLM — zai"');
    expect(key).toMatch(/задан · <code class="mono">…ABCD<\/code>/);
    expect(tagOf(key, 'data-live="key-save"')).toMatch(/disabled=""/);
    expect(key).toContain('Personal Coding Plan');
    expect(html).toContain('data-live="remove-account"');
    expect(html).not.toContain('data-live="login"'); // ключ, не подписка
    expect(html).not.toContain('data-live="remove-confirm"');
  });

  it('подписка без входа: «Войти», модели из Claude Code со временем, «Обновить модели», пустой список — подсказка, лимиты подписки — заметка источника; без права admin — только чтение', async () => {
    const { source } = await hub({ usage: {} });
    const html = render(source, <AccountDetail live={source} p={SUB} admin usage={undefined} usageNote="Лимиты появятся после первого хода в сессии этого аккаунта: Claude Code узнаёт их из ответов API" onLogin={() => undefined} onRemoved={() => undefined} />);
    expect(txt(html)).toContain('модели из Claude Code');
    expect(txt(html)).toMatch(/обновлено \d{1,2} \S+[^\d]*\d{2}:\d{2}/);
    expect(html).toContain('data-live="refresh-models"');
    expect(txt(html)).toContain('0 моделей');
    expect(html).toContain('data-live="models-empty"');
    expect(txt(html)).toContain('Список ещё не получен — нажмите «Обновить модели».');
    expect(html).toContain('data-live="login"'); // не вошёл — «Войти»
    expect(txt(html)).toContain('окна подписки Claude: 5 часов и неделя');
    expect(between(html, 'data-live="max-output"', '</button>')).toContain('по умолчанию · 32K'); // лимит не задан
    expect(txt(html)).toContain('Лимиты появятся после первого хода');
    expect(html).not.toContain('data-live="key-row"'); // ключ подписке не нужен
    const ro = render(source, <AccountDetail live={source} p={SUB} admin={false} usage={undefined} usageNote={undefined} onLogin={() => undefined} onRemoved={() => undefined} />);
    expect(ro).not.toContain('data-live="login"');
    expect(ro).not.toContain('data-live="remove-account"');
    expect(ro).not.toContain('data-live="refresh-models"');
    expect(ro).not.toContain('data-live="usage-refresh"');
    expect(ro).toMatch(/role="switch" aria-checked="true" aria-label="Список задач" aria-disabled="true"/);
    expect(tagOf(ro, 'aria-label="Модель по умолчанию"')).toContain('aria-disabled="true"');
    // хост старой версии (нет источника моделей) — честная заметка, без умолчаний и флагов
    const old = render(source, <AccountDetail live={source} p={{ name: 'yan', displayName: 'Ян' }} admin usage={undefined} usageNote={undefined} onLogin={() => undefined} onRemoved={() => undefined} />);
    expect(old).toContain('data-live="old-host"');
    expect(old).not.toContain('role="switch"');
    expect(old).not.toContain('data-live="remove-account"');
    expect(txt(old)).toContain('хост не отдаёт сведения о моделях');
  });

  it('лимиты без окон — заметка источника или «спрашиваю»; обновление — только с правом', () => {
    const note = renderToString(<ConsoleProvider><UsageBars usage={null} note="z.ai не ответил лимитами" can onRefresh={() => undefined} /></ConsoleProvider>);
    expect(txt(note)).toContain('z.ai не ответил лимитами');
    expect(note).toContain('data-live="usage-refresh"');
    const loading = renderToString(<ConsoleProvider><UsageBars usage={undefined} loading /></ConsoleProvider>);
    expect(txt(loading)).toContain('спрашиваю лимиты…');
    expect(loading).not.toContain('data-live="usage-refresh"');
  });

  it('«По умолчанию»: карточка чтения — что есть у аккаунта службы и почему остальное — установщиком', () => {
    const html = renderToString(<ConsoleProvider><DefaultDetail models={[{ id: 'glm-5.4', label: 'GLM-5.4' }]} defaultModel="glm-5.4" /></ConsoleProvider>);
    expect(html).toContain(`data-live="account-detail" data-account="${DEFAULT_ACCOUNT}" data-kind="default"`);
    expect(txt(html)).toContain('По умолчанию');
    expect(txt(html)).toContain('модели из рукопожатия');
    expect(txt(html)).toContain('1 модель');
    expect(txt(html)).toContain('perimeter-v2 account');
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain('data-live="remove-account"');
    const empty = renderToString(<ConsoleProvider><DefaultDetail models={[]} defaultModel={undefined} /></ConsoleProvider>);
    expect(txt(empty)).toContain('Список моделей не отдаётся');
  });

  it('хост без управления аккаунтами: раздел видит список реестра только чтением (заметка, без «Добавить»); пусто — подсказка словами', async () => {
    const { source } = await hub({ features: ['subscribe'], registry: [], infos: {} });
    const html = render(source, <LiveAccounts live={source} />);
    expect(html).toContain('data-live="no-accounts"');
    expect(html).not.toContain('data-live="add-account"');
    // в строку эффекты не идут — список ещё «читается»; пустой реестр словами — на стенде
    expect(html).toContain('data-live="accounts-empty"');
    expect(txt(html)).toContain('Читаю аккаунты…');
    expect(html).toContain(`data-account="${DEFAULT_ACCOUNT}"`);
    // подставный режим — макет, без хаба
    const mock = renderToString(<ConsoleProvider><Accounts /></ConsoleProvider>);
    expect(txt(mock)).toContain('Аккаунты и модели');
    expect(txt(mock)).toContain('Авто-режим');
    expect(mock).not.toContain('data-live="accounts"');
  });

  it('ошибки словами: занятое имя, есть сессии (PROFILE_IN_USE), вход не нужен — с role=alert', () => {
    const e = (code: string, message: string): string => txt(renderToString(<ConsoleProvider><AccountErrorNote e={new ClientError(code, message)} /></ConsoleProvider>));
    expect(e('PROFILE_EXISTS', 'аккаунт «zai» уже есть — выберите другое имя')).toContain('Аккаунт «zai» уже есть');
    expect(e('PROFILE_IN_USE', 'у аккаунта ещё 1 сессия — удалите их или перенесите на другой аккаунт (шапка сессии)')).toContain('У аккаунта ещё 1 сессия');
    expect(e('LOGIN_NOT_NEEDED', 'этот аккаунт работает по ключу API — входить не нужно')).toContain('входить не нужно');
    expect(renderToString(<ConsoleProvider><AccountErrorNote e="" /></ConsoleProvider>)).toBe('');
    expect(renderToString(<ConsoleProvider><AccountErrorNote e={null} /></ConsoleProvider>)).toBe('');
  });
});

describe('диалог «Добавить аккаунт»', () => {
  it('вкладки «Подписка Claude · Ключ API · Шлюз»; подписка: пока вход запускается — кнопка ссылки выключена, кода нет', async () => {
    const { source } = await hub();
    const html = render(source, <AddAccountDialog live={source} onClose={() => undefined} onAdded={() => undefined} />);
    expect(html).toContain('data-live="add-account-dialog"');
    expect(txt(html)).toContain('Добавить аккаунт');
    for (const t of ['Подписка Claude', 'Ключ API', 'Шлюз']) expect(txt(html)).toContain(t);
    expect(html).toContain('data-live="login-panel" data-state="starting"');
    expect(tagOf(html, 'data-live="open-login"')).toMatch(/^<button[^>]*disabled=""/);
    expect(txt(html)).toContain('Запускаем вход в Claude Code на сервере…');
    expect(html).not.toContain('data-live="copy-login"');
    expect(html).toContain('data-live="dialog-cancel"');
    const login = render(source, <AddAccountDialog live={source} loginProfile={SUB} onClose={() => undefined} onAdded={() => undefined} />);
    expect(txt(login)).toContain('Вход: alex@example.com');
    expect(login).not.toContain('aria-label="Тип аккаунта"');
  });

  it('подписка со ссылкой: шаги 1–3, «Открыть страницу входа» (включена), «Скопировать ссылку», поле «Код входа», «Войти» (пустой код — нельзя), «Отменить»; rbError — слова; done / failed / cancelled — своими словами', () => {
    const url = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x';
    const ev = { loginId: 'L1', state: 'waiting' as const, url, rbId: 'rb1' };
    const html = renderToString(<ConsoleProvider><LoginPanel ev={ev} can code="" codeErr="" onOpen={() => undefined} onCopy={() => undefined} onCode={() => undefined} onCancel={() => undefined} onRestart={() => undefined} onDone={() => undefined} onCodeChange={() => undefined} /></ConsoleProvider>);
    expect(html).toContain('data-live="login-panel" data-state="waiting"');
    expect(txt(html)).toContain('1');
    expect(txt(html)).toContain('Откройте страницу входа у себя в браузере');
    expect(html).toMatch(/data-live="open-login"/);
    expect(tagOf(html, 'data-live="open-login"')).not.toContain('disabled');
    expect(txt(html)).toContain('Открыть страницу входа');
    expect(html).toContain('data-live="copy-login"');
    expect(txt(html)).toContain('Скопировать ссылку');
    expect(txt(html)).toContain('Войдите в Claude — страница покажет код');
    expect(txt(html)).toContain('Вставьте код сюда');
    expect(html).toContain('aria-label="Код входа"');
    expect(tagOf(html, 'data-live="login-code-send"')).toContain('disabled');
    expect(html).toContain('data-live="login-cancel"');
    expect(txt(html)).toContain('Ждём код со страницы Anthropic');
    expect(txt(html)).not.toContain('Браузер на сервере недоступен');
    // браузера на сервере нет — сразу слова
    const rb = renderToString(<ConsoleProvider><LoginPanel ev={{ loginId: 'L1', state: 'waiting', url, rbError: 'Chromium не найден' }} can code="abc" codeErr="" onOpen={() => undefined} onCopy={() => undefined} onCode={() => undefined} onCancel={() => undefined} onRestart={() => undefined} onDone={() => undefined} onCodeChange={() => undefined} /></ConsoleProvider>);
    expect(rb).toContain('data-live="login-rb-error"');
    expect(txt(rb)).toContain('Браузер на сервере недоступен (Chromium не найден)');
    expect(tagOf(rb, 'data-live="login-code-send"')).not.toContain('disabled');
    const bad = renderToString(<ConsoleProvider><LoginPanel ev={{ loginId: 'L1', state: 'waiting', url }} can code="abc" codeErr="LOGIN_FAILED: вход уже завершён" onOpen={() => undefined} onCopy={() => undefined} onCode={() => undefined} onCancel={() => undefined} onRestart={() => undefined} onDone={() => undefined} onCodeChange={() => undefined} /></ConsoleProvider>);
    expect(bad).toContain('data-live="login-code-error"');
    expect(txt(bad)).toContain('вход уже завершён');
    const done = renderToString(<ConsoleProvider><LoginPanel ev={{ loginId: 'L1', state: 'done', profile: 'alex', email: 'alex@example.com', plan: 'Claude Max' }} can code="" codeErr="" onOpen={() => undefined} onCopy={() => undefined} onCode={() => undefined} onCancel={() => undefined} onRestart={() => undefined} onDone={() => undefined} onCodeChange={() => undefined} /></ConsoleProvider>);
    expect(done).toContain('data-live="login-done"');
    expect(txt(done)).toContain('Вошли: alex@example.com');
    expect(txt(done)).toContain('Claude Max · аккаунт «alex»');
    expect(done).toContain('data-live="login-close"');
    expect(txt(done)).toContain('Готово');
    expect(done).not.toContain('data-live="login-cancel"');
    const failed = renderToString(<ConsoleProvider><LoginPanel ev={{ loginId: 'L1', state: 'failed', error: 'Claude Code не выдал ссылку входа' }} can code="" codeErr="" onOpen={() => undefined} onCopy={() => undefined} onCode={() => undefined} onCancel={() => undefined} onRestart={() => undefined} onDone={() => undefined} onCodeChange={() => undefined} /></ConsoleProvider>);
    expect(failed).toContain('data-live="login-error"');
    expect(txt(failed)).toContain('Claude Code не выдал ссылку входа');
    expect(txt(failed)).toContain('Начать заново');
    expect(failed).not.toContain('data-live="login-cancel"');
    const cancelled = renderToString(<ConsoleProvider><LoginPanel ev={{ loginId: 'L1', state: 'cancelled' }} can code="" codeErr="" onOpen={() => undefined} onCopy={() => undefined} onCode={() => undefined} onCancel={() => undefined} onRestart={() => undefined} onDone={() => undefined} onCodeChange={() => undefined} /></ConsoleProvider>);
    expect(txt(cancelled)).toContain('Вход прерван — аккаунт не создан.');
    expect(txt(cancelled)).toContain('Начать заново');
  });

  it('ключ API: шаблоны (токен подписки Claude, Anthropic) и «Получить токен», имя-слаг, подпись, адрес только для чтения, ключ паролем (в состоянии источника его нет), «Проверить», «Добавить» (пустой ключ / занятое имя — нельзя), модель по умолчанию', async () => {
    const { source } = await hub();
    const html = render(source, <KeyAccount live={source} group="key" onDone={() => undefined} />);
    expect(html).toContain('data-live="key-form" data-template="claude-token"');
    expect(txt(html)).toContain('Токен подписки Claude');
    expect(txt(html)).toContain('Anthropic');
    expect(txt(html)).not.toContain('z.ai GLM');
    expect(html).toContain('data-live="token-start"');
    expect(txt(html)).toContain('Получить токен');
    expect(html).toContain('aria-label="Имя аккаунта"');
    expect(html).toContain('value="claude"');
    expect(html).toContain('aria-label="Подпись аккаунта"');
    expect(html).toContain('aria-label="Ключ API"');
    expect(html).toContain('type="password"');
    expect(html).toContain('api.anthropic.com (по умолчанию)');
    expect(html).toContain('data-live="check-key"');
    expect(tagOf(html, 'data-live="add-key"')).toContain('disabled'); // ключ пуст
    expect(txt(html)).toContain('Проверка — один короткий запрос через сам Claude Code на сервере');
    const filled = render(source, <KeyAccount live={source} group="key" initial={{ template: 'anthropic', name: 'api2', displayName: 'Консоль', apiKey: 'good-key-123', model: 'claude-sonnet-5-5' }} onDone={() => undefined} />);
    expect(filled).toContain('data-template="anthropic"');
    expect(filled).toContain('value="good-key-123"'); // ключ — в поле (паролем) и только в кадре команды
    expect(JSON.stringify(source.accounts)).not.toContain('good-key-123');
    expect(tagOf(filled, 'data-live="add-key"')).not.toContain('disabled');
    expect(tagOf(filled, 'data-live="check-key"')).not.toContain('disabled');
    expect(txt(filled)).toContain('Проверка — один короткий запрос к API (max_tokens 1)');
    expect(filled).toContain('value="claude-sonnet-5-5"');
    const taken = render(source, <KeyAccount live={source} group="key" initial={{ template: 'anthropic', name: 'api' }} onDone={() => undefined} />);
    expect(txt(taken)).toContain('такой аккаунт уже есть');
    expect(tagOf(taken, 'data-live="add-key"')).toContain('disabled');
    const badName = render(source, <KeyAccount live={source} group="key" initial={{ template: 'anthropic', name: 'Ян' }} onDone={() => undefined} />);
    expect(txt(badName)).toContain('латиница, цифры');
  });

  it('шлюз: шаблоны z.ai GLM и «Свой адрес» (адрес — поле, проверка http(s)), имя zai по умолчанию, адрес z.ai только для чтения', async () => {
    const { source } = await hub();
    const html = render(source, <KeyAccount live={source} group="gateway" onDone={() => undefined} />);
    expect(html).toContain('data-template="zai"');
    expect(txt(html)).toContain('z.ai GLM');
    expect(txt(html)).toContain('Свой адрес');
    expect(txt(html)).not.toContain('Anthropic');
    expect(html).toContain('readOnly="" aria-label="Адрес API" value="https://api.z.ai/api/anthropic"');
    expect(html).toContain('value="zai"');
    const custom = render(source, <KeyAccount live={source} group="gateway" initial={{ template: 'custom', name: 'gw', apiKey: 'good-key-123', baseUrl: 'ftp://nope' }} onDone={() => undefined} />);
    expect(custom).toContain('data-template="custom"');
    expect(custom).toContain('aria-label="Адрес API"');
    expect(txt(custom)).toContain('Нужен адрес http(s)://…');
    expect(tagOf(custom, 'data-live="add-key"')).toContain('disabled');
    const ok = render(source, <KeyAccount live={source} group="gateway" initial={{ template: 'custom', name: 'gw', apiKey: 'good-key-123', baseUrl: 'https://gw.example.com/anthropic' }} onDone={() => undefined} />);
    expect(tagOf(ok, 'data-live="add-key"')).not.toContain('disabled');
  });
});

describe('«Субагенты» (ЭП-2) с управлением аккаунтами', () => {
  it('переключатель «делегирование» профиля: хост с accounts и право admin — пишет (data-editable), иначе — только чтение с подсказкой', () => {
    const profiles: ProfileInfo[] = [{ name: 'yan' }, { name: 'kodex', delegate: false }];
    const editable = renderToString(<ConsoleProvider><AgentsRows s={{ account: null, mode: null }} profiles={profiles} admin delegateEditable onDelegate={() => undefined} /></ConsoleProvider>);
    expect(editable).toMatch(/role="switch" aria-checked="true" aria-label="Делегирование: yan" title="[^"]*" data-live="profile-delegate" data-on="true" data-editable="true"/);
    expect(editable).toMatch(/role="switch" aria-checked="false" aria-label="Делегирование: kodex" title="[^"]*" data-live="profile-delegate" data-on="false" data-editable="true"/);
    expect(editable).not.toContain('aria-disabled');
    expect(txt(editable)).toContain('cmd:profile.update');
    expect(txt(editable)).not.toContain('perimeter-v2 account');
    const err = renderToString(<ConsoleProvider><AgentsRows s={null} profiles={profiles} admin delegateEditable onDelegate={() => undefined} delegateErr="У аккаунта есть сессии" /></ConsoleProvider>);
    expect(err).toContain('data-live="profile-delegate-error"');
    expect(txt(err)).toContain('У аккаунта есть сессии');
    const ro = renderToString(<ConsoleProvider><AgentsRows s={null} profiles={profiles} admin delegateEditable={false} /></ConsoleProvider>);
    expect(ro).toMatch(/role="switch" aria-checked="true" aria-disabled="true" aria-label="Делегирование: yan"/);
    expect(ro).not.toContain('data-editable');
    expect(txt(ro)).toContain('perimeter-v2 account');
  });
});

describe('телефон: «Настройки → Аккаунты и модели» только чтение', () => {
  it('строки-карточки: «По умолчанию», аккаунты с состоянием (ключ, не вошёл), модель и счётчик моделей, мини-шкалы лимитов; без переключателей, кнопок и полей ключа', async () => {
    const { source } = await hub();
    const html = render(source, <PhoneProvider><SettingsPage section="accounts" /></PhoneProvider>);
    expect(html).toContain('data-live="accounts-phone"');
    expect(txt(html)).toContain('Только чтение');
    expect(html).toContain(`data-account="${DEFAULT_ACCOUNT}"`);
    expect(txt(html)).toContain('По умолчанию');
    for (const name of ['zai', 'alex', 'api', 'yan']) expect(html).toContain(`data-account="${name}"`);
    expect(txt(html)).toContain('ключ …ABCD');
    expect(txt(html)).toContain('не вошёл');
    expect(txt(html)).toContain('сведения — от хоста');
    expect(txt(html)).toContain('модель glm-5.3');
    expect(txt(html)).toContain('2 модели');
    expect(txt(html)).toContain('5 часов');
    expect(txt(html)).toContain('92%');
    expect(html).toContain('data-live="usage-mini"');
    for (const fake of ['role="switch"', 'data-live="add-account"', 'data-live="remove-account"', 'type="password"', 'data-live="login"', 'data-live="refresh-models"']) expect(html).not.toContain(fake);
    // список читает и AccountsPhone сам
    const list = renderToString(<ConsoleProvider><AccountsPhone accounts={[ZAI, SUB]} models={[]} defaultModel={undefined} usageOf={(n) => (n === 'zai' ? USAGE : undefined)} /></ConsoleProvider>);
    expect(txt(list)).toContain('z.ai · GLM — zai');
    expect(txt(list)).toContain('ключ …ABCD');
    expect(txt(list)).toContain('не вошёл');
    expect(renderToString(<ConsoleProvider><AccountsPhone accounts={[]} models={[]} defaultModel={undefined} usageOf={() => undefined} /></ConsoleProvider>)).toContain('Профилей нет');
  });

  it('в окне (без PhoneProvider) — полный раздел: кнопка «Добавить аккаунт», переключатели', async () => {
    const { source } = await hub();
    const html = render(source, <SettingsPage section="accounts" />);
    expect(html).toContain('data-live="accounts"');
    expect(html).not.toContain('data-live="accounts-phone"');
    expect(html).toContain('data-live="add-account"');
    expect(html).toContain('role="switch"');
    expect(render(source, <Agents />)).toContain('data-live="agents"');
  });
});
