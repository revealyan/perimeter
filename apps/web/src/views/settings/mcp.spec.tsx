// «Настройки → MCP» (ЭП-5) — рендер в строку (без браузера): карточка серверов аккаунта (включённые с состоянием и
// переключателями → cmd:mcp.toggle, «Войти» для needs-auth, доступные общие, прочие, подсказка), общие серверы (строки с
// переключателями по аккаунтам, «Удалить» с подтверждением, набор z.ai), ошибки словами, хост без списка, раздел — по
// возможности `mcp`, диалог добавления (вкладки каталог / из документации / вручную; поля паролем, проверка имени и
// заглушек словами, «ключ аккаунта» только шлюзу), вход OAuth (ошибка старта словами, панель), телефон — только чтение.
// Секреты в состоянии пульта не остаются: значения — только в полях формы. Клики и поиск каталога — на стенде
// scripts/mcp-shot.mts (эффекты в строке не выполняются).
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider } from '../../app/Console';
import { PhoneProvider } from '../../app/layout';
import { LiveSource } from '../../data/live';
import type { ClientFrame } from '../../lib/client';
import { ClientError, type ProfileInfo } from '../../lib/client';
import { visibleSections } from '../../lib/liveUi';
import { accountLabelOf, type McpShared, type McpSharedRow } from '../../lib/mcp';
import { AccountServers, LiveMcp, Mcp, McpErrorNote, McpPhone, SharedRow } from './Mcp';
import { ADD_TABS, AddMcpDialog, DraftEditor, McpLoginPanel } from './McpInstall';
import { SettingsPage } from '../SettingsPage';

const txt = (html: string): string => html.replace(/<!-- -->/g, '');
let search = '';
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, body: {}, fonts: { ready: Promise.resolve() } });
  vi.stubGlobal('location', { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', protocol: 'http:', pathname: '/', get search() { return search; } });
});

const ZAI: ProfileInfo = { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', modelsSource: 'manual', ultracode: false, keyHint: '…ABCD', keyEditable: true, gatewayHost: 'api.z.ai' };
const GH: McpSharedRow = { name: 'gh', transport: 'http', target: 'https://api.githubcopilot.com/mcp/', headerNames: ['Authorization'], accountKey: false, stored: true, on: { default: { status: 'connected', statusText: 'Connected' }, zai: { status: 'needs-auth', statusText: 'Needs authentication' } } };
const FS: McpSharedRow = { name: 'fs', transport: 'stdio', target: 'npx -y @modelcontextprotocol/server-filesystem /tmp', envNames: ['TOKEN'], accountKey: false, stored: false, on: { zai: { status: 'failed', statusText: 'ECONNREFUSED' } } };
const ZREAD: McpSharedRow = { name: 'zread', transport: 'http', target: 'https://api.z.ai/api/mcp/zread/mcp', headerNames: ['Authorization'], accountKey: true, stored: true, on: {} };
const SHARED: McpShared = { targets: [{ id: 'default', profiles: ['default'] }, { id: 'zai', profiles: ['zai'] }], servers: [GH, FS, ZREAD], other: [{ name: 'plugin', transport: 'sse', target: 'https://p/mcp', targets: ['zai'] }], presets: [{ id: 'zai', missing: ['zread'] }] };

/** Хаб с хостом MCP: список по replies, каталог и вход — подставные. */
async function hub(o: { features?: string[]; shared?: McpShared | null; fail?: Record<string, Error> } = {}) {
  const sent: ClientFrame[] = [];
  const client = {
    cmd: async (f: ClientFrame) => {
      sent.push(f);
      const t = String(f['type']);
      if (o.fail?.[t]) throw o.fail[t];
      if (t === 'cmd:mcp.shared') return { ok: true, data: o.shared === null ? {} : o.shared ?? SHARED };
      if (t === 'cmd:mcp.catalog.search') return { ok: true, data: { entries: [], skipped: 0 } };
      if (t === 'cmd:mcp.login.start') return { ok: true, data: { loginId: 'l1', url: 'https://mcp.example.com/authorize?x=1', rbId: 'rb1' } };
      if (t === 'cmd:profile.list') return { ok: true, data: { profiles: [{ name: 'zai', displayName: 'z.ai · GLM' }] } };
      if (t === 'cmd:profile.models') return { ok: true, data: { profile: ZAI } };
      return { ok: true, data: { results: [] } };
    },
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    features: o.features ?? ['subscribe', 'accounts', 'mcp'], profiles: [{ name: 'zai', displayName: 'z.ai · GLM' }],
  };
  const source = new LiveSource(client as never, { env: 'vps' });
  await source.loadAccounts();
  if (o.shared !== null) await source.loadMcp(false);
  return { source, sent };
}
/** Устройство без права admin: источник с правами только на чтение. */
function readOnly(features: string[]): LiveSource {
  return new LiveSource({ cmd: async () => ({ ok: true }), subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1, features, profiles: [], rights: new Set(['read']) } as never, { env: 'vps', keyed: true });
}
const render = (source: LiveSource, ui: React.ReactNode): string => renderToString(<ConsoleProvider live={source}>{ui}</ConsoleProvider>);
const between = (html: string, open: string, close: string): string => { const i = html.indexOf(open); if (i < 0) return ''; const j = html.indexOf(close, i); return html.slice(i, j < 0 ? undefined : j); };

describe('раздел «MCP» в живом режиме', () => {
  it('видимость: в живом режиме — только когда хост объявил mcp (в конце, после «Субагентов»); в подставном — скрыт, страница — заметка', () => {
    expect(visibleSections(true, { accounts: true, delegate: true, mcp: true }).map((s) => s.id)).toEqual(['general', 'appearance', 'accounts', 'access', 'projects', 'agents', 'mcp']);
    expect(visibleSections(true, { mcp: true }).map((s) => s.id)).not.toContain('accounts');
    expect(visibleSections(false).map((s) => s.id)).not.toContain('mcp');
    expect(renderToString(<ConsoleProvider><SettingsPage section="mcp" /></ConsoleProvider>)).toContain('MCP-серверы читает и правит хост');
    expect(renderToString(<ConsoleProvider><Mcp /></ConsoleProvider>)).toContain('data-live="mcp-mock"');
  });

  it('подпись аккаунта цели: «default» — «По умолчанию», профиль — подписью реестра, неизвестный — имя', () => {
    expect(accountLabelOf([ZAI], 'default')).toBe('По умолчанию');
    expect(accountLabelOf([ZAI], 'zai')).toBe('z.ai · GLM — zai');
    expect(accountLabelOf([], 'x')).toBe('x');
  });

  it('карточка серверов аккаунта: включённые (состояние значком, адрес, имена заголовков и переменных — без значений, переключатель «Выключить»), «Войти» для needs-auth, доступные общие с «Включить», прочие, подсказка; без admin — только чтение', () => {
    const html = renderToString(<AccountServers account="zai" label="z.ai · GLM — zai" servers={[GH, FS]} available={[ZREAD]} other={SHARED.other} admin busy={false} onToggle={() => undefined} onLogin={() => undefined} />);
    expect(html).toContain('data-live="mcp-account" data-account="zai"');
    expect(txt(html)).toContain('Серверы аккаунта «z.ai · GLM — zai»');
    expect(txt(html)).toContain('2 сервера');
    const gh = between(html, 'data-name="gh"', 'data-name="fs"');
    expect(gh).toContain('data-on="true"');
    expect(gh).toMatch(/data-live="mcp-state" data-tone="warn"/);
    expect(txt(gh)).toContain('Needs authentication');
    expect(txt(gh)).toContain('HTTP');
    expect(txt(gh)).toContain('https://api.githubcopilot.com/mcp/ · заголовки: Authorization');
    expect(gh).not.toContain('Bearer');
    expect(gh).toContain('aria-label="Выключить gh"');
    expect(gh).toContain('data-live="mcp-login"');
    const fs = between(html, 'data-name="fs"', 'Доступные общие');
    expect(fs).toMatch(/data-live="mcp-state" data-tone="err"/);
    expect(txt(fs)).toContain('переменные: TOKEN');
    expect(fs).toContain('aria-label="Выключить fs"');
    const available = between(html, 'data-live="mcp-available"', 'Ещё доступны');
    expect(available).toMatch(/data-name="zread"[^>]*data-on="false"/);
    expect(available).toContain('aria-label="Включить zread"');
    expect(txt(html)).toContain('Ещё доступны сессиям — из проекта, плагина или claude.ai');
    expect(html).toContain('data-name="plugin"');
    expect(txt(html)).toContain('Серверы аккаунта видны его сессиям; перезапускать ничего не нужно — Claude Code читает их при старте сессии');
    // чтение: без переключателя — «включён», «Войти» нет
    const ro = renderToString(<AccountServers account="zai" label="zai" servers={[GH]} available={[]} other={[]} admin={false} busy={false} />);
    expect(ro).not.toContain('role="switch"');
    expect(ro).not.toContain('data-live="mcp-login"');
    expect(txt(ro)).toContain('включён');
    expect(renderToString(<AccountServers account="zai" label="zai" servers={[]} available={[]} other={[]} admin busy={false} />)).toContain('У этого аккаунта своих MCP-серверов нет');
  });

  it('строка общего сервера: точка-статус худший по аккаунтам, «ключ аккаунта» для шаблона, переключатели по аккаунтам, «Войти · аккаунт» для needs-auth, «Удалить» / подтверждение; чтение — без кнопок', () => {
    const html = renderToString(<SharedRow r={GH} targets={SHARED.targets} labelOf={(id) => accountLabelOf([ZAI], id)} admin busy={false} confirm={false} onToggle={() => undefined} onLogin={() => undefined} onConfirm={() => undefined} onRemove={() => undefined} />);
    expect(html).toContain('data-live="mcp-shared-row" data-name="gh"');
    expect(html).toMatch(/data-live="mcp-state" data-tone="warn"/);
    expect(html).toContain('aria-label="Аккаунты · gh"');
    expect(html).toMatch(/data-live="mcp-acct" data-target="default" data-on="true"/);
    expect(html).toMatch(/data-live="mcp-acct" data-target="zai" data-on="true"/);
    expect(txt(html)).toContain('По умолчанию');
    expect(txt(html)).toContain('z.ai · GLM — zai');
    expect(html).toContain('data-live="mcp-shared-login" data-target="zai"');
    expect(txt(html)).toContain('Войти · z.ai · GLM — zai');
    expect(html).toMatch(/data-live="mcp-shared-remove" data-confirm="false"/);
    expect(txt(html)).toContain('Удалить');
    const tpl = renderToString(<SharedRow r={ZREAD} targets={SHARED.targets} labelOf={(id) => id} admin busy={false} confirm onToggle={() => undefined} onConfirm={() => undefined} onRemove={() => undefined} />);
    expect(txt(tpl)).toContain('ключ аккаунта');
    expect(tpl).toMatch(/data-live="mcp-acct" data-target="default" data-on="false"/);
    expect(tpl).toMatch(/data-live="mcp-shared-remove" data-confirm="true"/);
    expect(txt(tpl)).toContain('Точно удалить у всех?');
    const ro = renderToString(<SharedRow r={GH} targets={SHARED.targets} labelOf={(id) => id} admin={false} busy={false} confirm={false} />);
    expect(ro).not.toContain('<button');
    expect(ro).not.toContain('data-live="mcp-shared-remove"');
  });

  it('живой раздел: шапка с «Проверить» и «Добавить MCP-сервер», выбор аккаунта (несколько целей), карточка первого аккаунта, «Общие серверы» со строками и набором z.ai; без права admin — только чтение; хост без списка; ошибки словами', async () => {
    const { source } = await hub();
    const html = render(source, <LiveMcp live={source} />);
    expect(html).toContain('data-live="mcp"');
    expect(txt(html)).toContain('MCP');
    expect(html).toContain('data-live="mcp-check"');
    expect(html).toContain('data-live="add-mcp"');
    expect(html).toContain('data-live="mcp-account-select"');
    expect(html).toMatch(/data-live="mcp-account" data-account="default"/);
    expect(html).toContain('data-live="mcp-preset-install"');
    expect(txt(html)).toContain('Стандартные MCP-серверы z.ai');
    expect(txt(html)).toContain('zread');
    const list = between(html, 'data-live="mcp-shared-list"', '</section>');
    expect(list).toContain('data-live="mcp-shared-row" data-name="gh"');
    expect(list).toContain('data-live="mcp-shared-row" data-name="fs"');
    expect(html).not.toContain('Bearer');
    // без права admin (устройство): заметка, без «Добавить» и переключателей
    const keyed = readOnly(['mcp']);
    await keyed.loadMcp(false);
    const ro = render(keyed, <LiveMcp live={keyed} />);
    expect(txt(ro)).toContain('Только чтение: у этого устройства нет права администратора');
    expect(ro).not.toContain('data-live="add-mcp"');
    expect(ro).not.toContain('role="switch"');
    // хост без серверов: карточка «0 серверов» с подсказкой, выбора аккаунта нет (одна цель)
    const empty = await hub({ shared: { targets: [{ id: 'default', profiles: ['default'] }], servers: [], other: [] } });
    const eh = render(empty.source, <LiveMcp live={empty.source} />);
    expect(txt(eh)).toContain('0 серверов');
    expect(eh).not.toContain('data-live="mcp-account-select"');
    expect(eh).toContain('Общие серверы');
    expect(renderToString(<McpErrorNote e={new ClientError('MCP_FAILED', 'MCP_FAILED: сервер ждёт ключ шлюза api.z.ai, а у аккаунта шлюза нет')} />)).toContain('Сервер ждёт ключ шлюза api.z.ai');
    expect(renderToString(<McpErrorNote e={null} />)).toBe('');
    expect(renderToString(<McpErrorNote e="" />)).toBe('');
  });

  it('диалог «Добавить MCP-сервер»: вкладки каталог / из документации / вручную, кому (аккаунт / всем); вручную — поля паролем, «ключ аккаунта» — только аккаунту-шлюзу с ключом, имя и заглушки словами; без admin — слова', async () => {
    const { source } = await hub();
    const base = { live: source, servers: [] as never[], taken: new Set(['gh']), onClose: () => undefined, onAdded: () => undefined };
    const html = render(source, <AddMcpDialog {...base} target={{ kind: 'account', profile: 'zai' }} keyProfile={ZAI} />);
    expect(html).toContain('data-live="add-mcp-dialog" data-tab="catalog"');
    expect(txt(html)).toContain('Добавить MCP-сервер');
    expect(txt(html)).toContain('Кому: z.ai · GLM — zai');
    for (const [, label] of ADD_TABS) expect(html.includes(label)).toBe(true);
    expect(html).toContain('data-live="mcp-catalog-q"');
    expect(html).toContain('Официальный каталог MCP (registry.modelcontextprotocol.io)');
    const all = render(source, <AddMcpDialog {...base} target={{ kind: 'shared' }} keyProfile={undefined} />);
    expect(txt(all)).toContain('Кому: всем аккаунтам — выключить у отдельного аккаунта можно в списке');
    // вручную: заголовок-секрет — паролем; «ключ аккаунта» — шлюзу z.ai с ключом и только серверу домена шлюза
    const manual = renderToString(<DraftEditor d={{ name: 'zread', type: 'http', url: 'https://api.z.ai/api/mcp/zread/mcp', headers: [{ name: 'Authorization', value: 'Bearer SECRET-1' }], command: '', args: '', env: [] }} onChange={() => undefined} taken={new Set()} keyProfile={ZAI} />);
    expect(manual).toContain('type="password"');
    expect(manual).toContain('data-live="mcp-use-account-key"');
    expect(txt(manual)).toContain('значения уходят только на сервер');
    expect(txt(manual)).toContain('Заголовки');
    // чужой домен (notion) — ключ z.ai не предлагается; профиль без ключа — тоже
    const noKey = renderToString(<DraftEditor d={{ name: 'x', type: 'http', url: 'https://mcp.notion.com', headers: [], command: '', args: '', env: [] }} onChange={() => undefined} taken={new Set()} keyProfile={ZAI} />);
    const plain = renderToString(<DraftEditor d={{ name: 'x', type: 'http', url: 'https://api.z.ai/api/mcp/zread/mcp', headers: [], command: '', args: '', env: [] }} onChange={() => undefined} taken={new Set()} keyProfile={{ name: 'plain' }} />);
    expect(noKey).not.toContain('data-live="mcp-use-account-key"');
    expect(plain).not.toContain('data-live="mcp-use-account-key"');
    expect(txt(renderToString(<DraftEditor d={{ name: 'gh', type: 'stdio', url: '', headers: [], command: 'npx', args: 'your_api_key', env: [] }} onChange={() => undefined} taken={new Set(['gh'])} keyProfile={undefined} />))).toContain('такой сервер уже есть');
    const warn = renderToString(<DraftEditor d={{ name: 'x', type: 'stdio', url: '', headers: [], command: 'npx', args: 'YOUR_API_KEY', env: [{ name: 'API_KEY', value: 'your_api_key' }] }} onChange={() => undefined} taken={new Set()} keyProfile={undefined} />);
    expect(warn).toContain('data-live="mcp-warning"');
    expect(txt(warn)).toContain('в аргументах заглушка');
    expect(txt(warn)).toContain('API_KEY: похоже на заглушку');
    expect(warn).toContain('type="password"'); // переменная с «ключом» в имени — секрет
    // без права admin
    const ro = renderToString(<AddMcpDialog live={readOnly(['mcp'])} target={{ kind: 'account', profile: 'zai' }} servers={[]} taken={new Set()} keyProfile={undefined} onClose={() => undefined} onAdded={() => undefined} />);
    expect(txt(ro)).toContain('Нет права администратора');
  });

  it('вход OAuth: диалог «Вход: <сервер>» без вкладок; ошибка старта словами; панель входа — старт, «Отменить»', async () => {
    const fail = await hub({ fail: { 'cmd:mcp.login.start': new ClientError('LOGIN_FAILED', 'LOGIN_FAILED: вход не начался: нет процесса') } });
    const html = render(fail.source, <AddMcpDialog live={fail.source} target={{ kind: 'account', profile: 'zai' }} servers={[]} taken={new Set()} keyProfile={undefined} login={{ profile: 'zai', name: 'notion', onDone: () => undefined }} onClose={() => undefined} onAdded={() => undefined} />);
    expect(html).toContain('aria-label="Вход: notion"');
    expect(html).toContain('data-live="add-mcp-dialog"');
    expect(html).not.toContain('role="tablist"');
    const { source } = await hub();
    const panel = renderToString(<McpLoginPanel live={source} profile="zai" name="notion" onDone={() => undefined} />);
    expect(panel).toContain('data-live="mcp-login-panel" data-state="starting"');
    expect(txt(panel)).toContain('Запускаем вход на сервере');
    expect(panel).toContain('data-live="mcp-login-cancel"');
  });

  it('телефон: только чтение — серверы строками-карточками (состояние, у кого включён), без переключателей и кнопок; живой раздел под PhoneProvider — телефонный', async () => {
    const html = renderToString(<McpPhone shared={SHARED} labelOf={(id) => accountLabelOf([ZAI], id)} />);
    expect(html).toContain('data-live="mcp-phone"');
    expect(txt(html)).toContain('Только чтение');
    expect(html).toContain('data-name="gh" data-live="mcp-row"');
    expect(txt(html)).toContain('нужен вход');
    expect(txt(html)).toContain('По умолчанию, z.ai · GLM — zai');
    expect(txt(html)).toContain('выключен у всех');
    expect(txt(html)).toContain('Ещё доступны сессиям (проект, плагин): plugin');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('role="switch"');
    expect(renderToString(<McpPhone shared={null} labelOf={(id) => id} />)).toContain('Читаю настройки аккаунтов…');
    const { source } = await hub();
    const phone = renderToString(<PhoneProvider><ConsoleProvider live={source}><LiveMcp live={source} /></ConsoleProvider></PhoneProvider>);
    expect(phone).toContain('data-live="mcp-phone"');
    expect(phone).not.toContain('data-live="mcp-account"');
  });
});
