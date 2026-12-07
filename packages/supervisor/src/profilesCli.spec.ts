// Регресс engine-1 (07.12) на настоящем Claude Code: env из applyProfile → CLI → подставной шлюз, смотрим заголовки
// запроса. До правки профиль-шлюз наследовал ключ службы из окружения supervisor'а — CLI клал в запрос ОБА заголовка
// (x-api-key от службы и Authorization от профиля) и шлёт на адрес профиля: ключ службы уходил стороннему шлюзу.
// SDK передаёт Options.env в spawn как есть (core.mjs: env:v={...process.env} — дефолт, только если env не задан),
// поэтому CLI здесь запускается напрямую с тем же env. Значения ключей фиктивные.
// Настоящий CLI — если есть на этой машине; PERIMETER_SKIP_REAL_CLI=1 — пропустить.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveClaudeBin } from './accounts.js';
import { applyProfile, profileFromTemplate } from './profiles.js';

const [claudeBin] = resolveClaudeBin();
const hasCli = claudeBin !== undefined && claudeBin !== 'claude' && existsSync(claudeBin);

/** Один ход `-p` настоящим CLI; папка настроек — пустая временная (настройки машины разработчика не участвуют). */
function runCli(bin: string, env: Record<string, string>, home: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-p', 'привет', '--output-format', 'json', '--model', 'claude-haiku-5-5'], {
      env: { ...env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      cwd: home,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Claude Code не завершился за 45 с; вывод: ${out.slice(-1500)}`)); }, 45_000);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('exit', () => { clearTimeout(timer); resolve(); });
    child.stdout.on('data', (c) => { out += String(c); });
    child.stderr.on('data', (c) => { out += String(c); });
  });
}

describe.skipIf(!hasCli || process.env['PERIMETER_SKIP_REAL_CLI'] === '1')('applyProfile → настоящий Claude Code → подставной шлюз', () => {
  const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN'];
  const saved: Record<string, string | undefined> = {};
  let home = '';
  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    // у службы (юнит, shell) ключ и адрес; адрес — закрытый порт: запрос туда не должен уходить вовсе
    process.env['ANTHROPIC_API_KEY'] = 'service-key';
    process.env['ANTHROPIC_BASE_URL'] = 'http://127.0.0.1:9';
    delete process.env['ANTHROPIC_AUTH_TOKEN'];
    home = mkdtempSync(join(tmpdir(), 'cc-profile-cli-'));
  });
  afterEach(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    rmSync(home, { recursive: true, force: true });
  });

  it('профиль-шлюз: в запросе только токен профиля — ключ службы не доходит до чужого адреса', async () => {
    const seen: Array<{ url?: string; headers: IncomingHttpHeaders }> = [];
    // 400 invalid_request_error — CLI не ретраит и выходит сам (на 401 уходит в экспоненциальные повторы на минуты)
    const srv = createServer((req, res) => {
      seen.push({ url: req.url, headers: req.headers });
      req.on('data', () => undefined);
      req.on('end', () => {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'stub gateway' } }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const stub = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const env = applyProfile(profileFromTemplate({ name: 'gw', template: 'custom', baseUrl: stub, apiKey: 'profile-token' }), {}).env!;
      await runCli(claudeBin!, env, home);
      const msgs = seen.filter((s) => s.url?.startsWith('/v1/messages'));
      expect(msgs.length).toBeGreaterThan(0); // CLI дошёл до запроса и ходил именно на шлюз профиля
      for (const m of msgs) {
        expect(m.headers['authorization']).toBe('Bearer profile-token');
        expect(m.headers['x-api-key']).toBeUndefined(); // до правки: 'service-key'
      }
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }, 60_000);
});
