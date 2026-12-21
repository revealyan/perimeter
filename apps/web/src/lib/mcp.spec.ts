// MCP пульта (ЭП-5) — чистые функции lib/mcp.ts: разбор ответов хоста (серверы аккаунта, общий список, каталог, набор),
// подписи статусов и худший статус строки, имена серверов, ошибки словами по кодам беты, итог «добавить всем».
import { describe, expect, it } from 'vitest';
import { ClientError } from './client';
import { keepKnownStatuses } from './mcpStatus';
import {
  MCP_FEATURE, SERVICE_ACCOUNT, mcpError, nameError, needsAuthAt, parseMcpCatalog, parseMcpPreset, parseMcpServers, parseMcpShared, parseResults, resultsProblem, rowStatus, serversCount, STATUS, transportLabel,
  type McpShared, type McpSharedRow,
} from './mcp';

const GH = { name: 'gh', transport: 'http', target: 'https://api.githubcopilot.com/mcp/', status: 'connected', statusText: 'Connected', scope: 'user', headerNames: ['Authorization'] };
const ROW: McpSharedRow = { name: 'gh', transport: 'http', target: 'https://api.githubcopilot.com/mcp/', accountKey: false, stored: true, on: { default: { status: 'connected', statusText: 'Connected' }, zai: { status: 'needs-auth', statusText: 'Needs authentication' } } };

describe('разбор ответов', () => {
  it('серверы аккаунта (cmd:mcp.list): как есть; неизвестные транспорт/статус — умолчания; битые — пропуск; не объект — пусто', () => {
    expect(parseMcpServers({ servers: [GH] })).toEqual([GH]);
    expect(parseMcpServers({ servers: [{ name: 'x', transport: 'carrier-pigeon', status: 'weird' }, { name: '' }, 'junk', { target: 'no name' }] })).toEqual([{ name: 'x', transport: 'stdio', target: '', status: 'unknown', statusText: 'не проверялся', scope: 'user' }]);
    expect(parseMcpServers(null)).toEqual([]);
    expect(parseMcpServers({})).toEqual([]);
    expect(parseMcpServers({ servers: [{ name: 'other', scope: 'other', status: 'failed', statusText: 'ECONNREFUSED' }] })[0]).toMatchObject({ scope: 'other', status: 'failed', statusText: 'ECONNREFUSED' });
  });

  it('общий список (cmd:mcp.shared): цели, строки с on по целям, прочие, набор; битые строки — пропуск; без объекта — пусто', () => {
    const raw = {
      targets: [{ id: 'default', profiles: ['default', 'shares'] }, { id: 'zai', profiles: ['zai'] }, { id: '', profiles: 'x' }],
      servers: [ROW, { target: 'no name' }, { name: 'bare' }, { name: 'fs', transport: 'stdio', target: 'npx -y x', envNames: ['TOKEN', 3], accountKey: true, stored: false, on: { zai: { status: 'pending' } } }],
      other: [{ name: 'plugin', transport: 'sse', target: 'https://p/mcp', targets: ['zai'] }, { transport: 'http' }],
      presets: [{ id: 'zai', missing: ['zread'] }, { id: 'other', missing: ['x'] }],
    };
    const d = parseMcpShared(raw);
    expect(d.targets).toEqual([{ id: 'default', profiles: ['default', 'shares'] }, { id: 'zai', profiles: ['zai'] }]);
    expect(d.servers.map((r) => r.name)).toEqual(['gh', 'bare', 'fs']);
    expect(d.servers[0]).toEqual(ROW);
    expect(d.servers[1]).toEqual({ name: 'bare', transport: 'stdio', target: '', accountKey: false, stored: false, on: {} });
    expect(d.servers[2]).toEqual({ name: 'fs', transport: 'stdio', target: 'npx -y x', envNames: ['TOKEN'], accountKey: true, stored: false, on: { zai: { status: 'pending', statusText: 'не проверялся' } } });
    expect(d.other).toEqual([{ name: 'plugin', transport: 'sse', target: 'https://p/mcp', targets: ['zai'] }]);
    expect(d.presets).toEqual([{ id: 'zai', missing: ['zread'] }]);
    expect(parseMcpShared(undefined)).toEqual({ targets: [], servers: [], other: [] });
    expect(parseMcpShared({ servers: [ROW] }).presets).toBeUndefined();
  });

  it('каталог (cmd:mcp.catalog.search) и набор (cmd:mcp.preset), результаты «добавить всем»', () => {
    const cat = parseMcpCatalog({ entries: [{ id: 'com.notion/mcp', title: 'Notion', description: 'd', version: '1.0.0', publisher: 'notion.com', suggestedName: 'notion', variants: [
      { id: 'remote-0', kind: 'remote', label: 'HTTP · mcp.notion.com', template: { type: 'http', url: 'https://mcp.notion.com/{{host}}/mcp', headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }] }, fields: [{ key: 'token', label: 'Токен', required: true, secret: true }, { key: 'host', label: 'Хост', required: false }] },
      { id: 'npm-1', kind: 'npm', label: 'npm · @x/y', runtime: 'npx', template: { type: 'stdio', command: 'npx', args: [{ tokens: ['-y'], field: 'flag' }, { tokens: ['@x/y'] }], env: [{ name: 'K', value: '{{token}}' }] }, fields: [{ key: 'flag', label: 'Флаг', required: false, secret: false, choices: ['a', 'b'] }], missing: 'нет npx' },
      { kind: 'remote' },
    ] }, { title: 'no id' }], skipped: 2 });
    expect(cat.skipped).toBe(2);
    expect(cat.entries).toHaveLength(1);
    const e = cat.entries[0]!;
    expect(e).toMatchObject({ id: 'com.notion/mcp', title: 'Notion', publisher: 'notion.com', suggestedName: 'notion' });
    expect(e.variants).toHaveLength(2);
    expect(e.variants[0]).toEqual({ id: 'remote-0', kind: 'remote', label: 'HTTP · mcp.notion.com', template: { type: 'http', url: 'https://mcp.notion.com/{{host}}/mcp', headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }] }, fields: [{ key: 'token', label: 'Токен', required: true, secret: true }, { key: 'host', label: 'Хост', required: false, secret: false }] });
    expect(e.variants[1]).toMatchObject({ id: 'npm-1', kind: 'npm', runtime: 'npx', missing: 'нет npx' });
    expect(e.variants[1]!.template.args).toEqual([{ tokens: ['-y'], field: 'flag' }, { tokens: ['@x/y'] }]);
    expect(e.variants[1]!.template.env).toEqual([{ name: 'K', value: '{{token}}' }]);
    expect(e.variants[1]!.fields[0]!).toMatchObject({ key: 'flag', choices: ['a', 'b'] });
    expect(parseMcpCatalog(null)).toEqual({ entries: [], skipped: 0 });
    expect(parseMcpCatalog({ entries: [{ id: 'a/b' }] }).entries[0]).toMatchObject({ title: 'a/b', suggestedName: 'mcp', variants: [] });
    expect(parseMcpPreset({ added: ['zread', 4], results: { zread: [{ profile: 'zai', ok: true }, { profile: 'default', ok: false, error: 'уже есть' }], x: 'junk' } })).toEqual({ added: ['zread'], results: { zread: [{ profile: 'zai', ok: true }, { profile: 'default', ok: false, error: 'уже есть' }], x: [] } });
    expect(parseResults([{ profile: 'a', ok: true }, 'x'])).toEqual([{ profile: 'a', ok: true }]);
  });
});

describe('подписи', () => {
  it('худший статус строки: failed > needs-auth > pending > connected; выключен у всех — null; неизвестный — unknown', () => {
    expect(rowStatus(ROW)).toBe('needs-auth');
    expect(rowStatus({ ...ROW, on: { a: { status: 'connected', statusText: '' }, b: { status: 'failed', statusText: '' } } })).toBe('failed');
    expect(rowStatus({ ...ROW, on: {} })).toBeNull();
    expect(rowStatus({ ...ROW, on: { a: { status: 'unknown', statusText: '' } } })).toBe('unknown');
    expect(needsAuthAt(ROW)).toEqual(['zai']);
    expect(STATUS.failed.text).toBe('не подключается');
    expect(transportLabel('sse')).toBe('SSE');
    expect(transportLabel('stdio')).toBe('stdio');
    expect([serversCount(1), serversCount(2), serversCount(5), serversCount(11)]).toEqual(['1 сервер', '2 сервера', '5 серверов', '11 серверов']);
  });

  it('имя сервера: пустое / не по правилу / занятое — словами; годится — null', () => {
    expect(nameError('', [])).toBe('нужно имя');
    expect(nameError('плохое имя', [])).toMatch(/латиница/);
    expect(nameError('9bad', [])).toBeNull();
    expect(nameError('-bad', [])).toMatch(/латиница/);
    expect(nameError('gh', ['gh'])).toBe('такой сервер уже есть');
    expect(nameError('ok-name_1', new Set(['x']))).toBeNull();
  });

  it('известные статусы не затираются быстрым ответом без проверки (тот же сервер, адрес, цель)', () => {
    const prev: McpShared = { targets: [{ id: 'default', profiles: ['default'] }], servers: [ROW], other: [] };
    const next: McpShared = { targets: [{ id: 'default', profiles: ['default'] }], servers: [{ ...ROW, on: { default: { status: 'unknown', statusText: 'не проверялся' } } }, { name: 'new', transport: 'stdio', target: '', accountKey: false, stored: false, on: { default: { status: 'unknown', statusText: 'не проверялся' } } }], other: [] };
    const kept = keepKnownStatuses(prev, next);
    expect(kept.servers[0]!.on.default).toEqual({ status: 'connected', statusText: 'Connected' });
    expect(kept.servers[1]!.on.default!.status).toBe('unknown');
    expect(kept.servers[1]).toBe(next.servers[1]); // та же ссылка, когда менять нечего
    expect(keepKnownStatuses(null, next)).toBe(next);
  });
});

describe('ошибки словами', () => {
  const err = (code: string, message: string, data?: unknown): unknown => new ClientError(code, message, data as never);
  it('по кодам беты: MCP_FAILED — слова сервера с большой буквы; UNKNOWN_PROFILE — обновить; LOGIN_FAILED; CATALOG_FAILED; UNSUPPORTED — PERIMETER_MCP; права; транспорт', () => {
    expect(mcpError(err('MCP_FAILED', 'MCP_FAILED: сервер ждёт ключ шлюза api.z.ai, а у аккаунта шлюза нет'))).toBe('Сервер ждёт ключ шлюза api.z.ai, а у аккаунта шлюза нет.');
    expect(mcpError(err('MCP_FAILED', 'MCP_FAILED: адрес сервера не похож на URL.'))).toBe('Адрес сервера не похож на URL.');
    expect(mcpError(err('UNKNOWN_PROFILE', 'UNKNOWN_PROFILE: аккаунта «x» нет среди тех, кому доступны MCP'))).toBe('Этого аккаунта больше нет среди тех, кому доступны MCP, — обновите список. Аккаунта «x» нет среди тех, кому доступны MCP.');
    expect(mcpError(err('LOGIN_FAILED', 'LOGIN_FAILED: вход не начался: нет процесса'))).toBe('Вход не начался: нет процесса.');
    expect(mcpError(err('CATALOG_FAILED', 'CATALOG_FAILED: каталог MCP недоступен: 503'))).toBe('Каталог MCP недоступен: 503.');
    expect(mcpError(err('UNSUPPORTED', 'UNSUPPORTED: x'))).toMatch(/PERIMETER_MCP=0/);
    expect(mcpError(err('UNAUTHORIZED', 'UNAUTHORIZED: не положено', { right: 'admin' }))).toMatch(/право «администрирование»/);
    expect(mcpError(err('UNAUTHORIZED', 'UNAUTHORIZED: не положено'))).toMatch(/только соединение с правом администратора/);
    expect(mcpError(err('HOST_TIMEOUT', 'HOST_TIMEOUT: хост не ответил'))).toMatch(/до минуты/);
    expect(mcpError(err('TIMEOUT', 'TIMEOUT: сервер не ответил'))).toMatch(/Попробуйте ещё раз/);
    expect(mcpError(err('CLOSED', 'CLOSED: оборвалось'))).toMatch(/оборвалось/);
    expect(mcpError(err('SCHEMA', 'SCHEMA: имя не по схеме'))).toBe('Имя не по схеме.');
    expect(mcpError(err('WHATEVER', 'WHATEVER: буквы'))).toBe('буквы');
    expect(mcpError(new Error('plain'))).toBe('plain');
    expect(MCP_FEATURE).toBe('mcp');
    expect(SERVICE_ACCOUNT).toBe('default');
  });

  it('итог «добавить всем»: не у всех / ни у кого — по аккаунтам словами; все удачно — null', () => {
    const label = (id: string) => (id === 'default' ? 'По умолчанию' : id.toUpperCase());
    expect(resultsProblem([{ profile: 'a', ok: true }], label)).toBeNull();
    expect(resultsProblem([{ profile: 'zai', ok: true }, { profile: 'default', ok: false, error: 'у аккаунта уже есть сервер с таким именем' }], label)).toBe('Не у всех: По умолчанию — у аккаунта уже есть сервер с таким именем');
    expect(resultsProblem([{ profile: 'zai', ok: false }], label)).toBe('Ни у кого: ZAI — ошибка');
    expect(resultsProblem([], label)).toBeNull();
  });
});
