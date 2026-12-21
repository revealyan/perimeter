// MCP-подключения из окна (этап 3.5, ЭП-5 — копия беты supervisor/src/mcp.ts в хосте движков): разбор `claude mcp list`,
// сведения без секретов, проверка конфига, команда add-json (запуск подменён), папка Claude Code аккаунта по умолчанию
// (в v2 — «По умолчанию»: аккаунт службы, CLAUDE_CONFIG_DIR процесса хоста или ~/.claude.json). Команды через хост —
// mcpService.spec.ts и mcp-driver.spec.ts.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loginEnv } from './accounts.js';
import { globalConfigFile, mergeMcp, mcpAdd, parseMcpList, readUserMcp, validateMcp, type McpDeps } from './mcp.js';

const LIST = `
Checking MCP server health…
context7: https://mcp.context7.com/mcp (HTTP) - ✔ Connected
notion: https://mcp.notion.com/mcp (HTTP) - ! Needs authentication
broken: https://down.example.com/mcp (HTTP) - ✘ Failed to connect
fs: npx -y @modelcontextprotocol/server-filesystem /tmp (stdio) - ✔ Connected
`;

describe('разбор и сведения', () => {
  it('статусы из `claude mcp list`', () => {
    const m = parseMcpList(LIST);
    expect(m.get('context7')).toEqual({ target: 'https://mcp.context7.com/mcp', transport: 'http', status: 'connected', statusText: 'Connected' });
    expect(m.get('notion')).toMatchObject({ status: 'needs-auth', statusText: 'Needs authentication' });
    expect(m.get('broken')).toMatchObject({ status: 'failed' });
    expect(m.get('fs')).toMatchObject({ transport: 'stdio', target: 'npx -y @modelcontextprotocol/server-filesystem /tmp', status: 'connected' });
    expect(m.has('Checking MCP server health…')).toBe(false);
  });

  it('свои серверы аккаунта — с именами заголовков и переменных, без значений; чужие — scope other', () => {
    const user = {
      notion: { type: 'http', url: 'https://mcp.notion.com/mcp', headers: { Authorization: 'Bearer SECRET-1' } },
      fs: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'], env: { TOKEN: 'SECRET-2' } },
    };
    const info = mergeMcp(parseMcpList(LIST), user);
    expect(JSON.stringify(info)).not.toMatch(/SECRET/);
    expect(info.find((s) => s.name === 'notion')).toMatchObject({ scope: 'user', headerNames: ['Authorization'], status: 'needs-auth' });
    expect(info.find((s) => s.name === 'fs')).toMatchObject({ scope: 'user', envNames: ['TOKEN'], transport: 'stdio' });
    expect(info.find((s) => s.name === 'context7')).toMatchObject({ scope: 'other' });
    expect(info.slice(0, 2).every((s) => s.scope === 'user')).toBe(true); // свои — сверху
  });

  it('проверка конфига: имя, адрес, заголовки и переменные', () => {
    expect(validateMcp('ok-name_1', { type: 'http', url: 'https://x.dev/mcp' })).toBeNull();
    expect(validateMcp('плохое имя', { type: 'http', url: 'https://x.dev/mcp' })).toMatch(/латиница/);
    expect(validateMcp('a', { type: 'http', url: 'ftp://x' })).toMatch(/http или https/);
    expect(validateMcp('a', { type: 'http', url: 'не адрес' })).toMatch(/URL/);
    expect(validateMcp('a', { type: 'http', url: 'https://x', headers: { 'Bad Header': 'v' } })).toMatch(/заголовок/);
    expect(validateMcp('a', { type: 'stdio', command: ' ' })).toMatch(/команда/);
    expect(validateMcp('a', { type: 'stdio', command: 'npx', env: { '1BAD': 'v' } })).toMatch(/переменная/);
  });

  it('добавление: add-json -s user; ошибка Claude Code — без значений секретов', async () => {
    const calls: string[][] = [];
    const d: McpDeps = { bin: ['claude'], run: async (_b, args) => { calls.push(args); return { code: 1, out: 'Error: bad header Bearer TOPSECRET-XYZ' }; } };
    await expect(mcpAdd(d, '/x', 'gh', { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer TOPSECRET-XYZ' } }))
      .rejects.toThrow(/\*\*\*/);
    expect(calls[0]!.slice(0, 4)).toEqual(['mcp', 'add-json', '-s', 'user']);
    expect(JSON.parse(calls[0]![5]!)).toEqual({ type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer TOPSECRET-XYZ' } });
  });
});

describe('папка Claude Code аккаунта по умолчанию (аккаунт службы v2)', () => {
  it('без явной папки CLAUDE_CONFIG_DIR детям не ставится, MCP читаются из ~/.claude.json', () => {
    expect(loginEnv(undefined, { CLAUDE_CONFIG_DIR: '/x', PATH: '/bin' })).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(loginEnv('/acc/.claude', { PATH: '/bin' })['CLAUDE_CONFIG_DIR']).toBe('/acc/.claude');
    // креды и адрес службы (тот же список, что accountLaunchEnv не отдаёт чужому аккаунту) — не доходят до входа
    const login = loginEnv('/acc/.claude', { PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'https://gw.example', ANTHROPIC_CUSTOM_HEADERS: 'x: 1', CLAUDE_CODE_OAUTH_TOKEN: 'o' });
    expect(login).toMatchObject({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/acc/.claude', TERM: 'xterm-256color' });
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN']) expect(login).not.toHaveProperty(k);
    expect(globalConfigFile(undefined, '/home/yan')).toBe(join('/home/yan', '.claude.json'));
    expect(globalConfigFile('/acc/.claude')).toBe(join('/acc/.claude', '.claude.json'));
    // нет файла — пусто, не исключение
    expect(readUserMcp('/nope/never')).toEqual({});
  });
});
