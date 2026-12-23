// Сборка v2 (deploy/v2/build.mjs) с терминалом (Э3-2): серверный lock — node-pty optional с зависимостями (не собрался
// без gcc/make/python3 — npm ci проходит, терминал запасным путём); lock приложения — node-pty обычной зависимостью
// (prepare-pack ставит с --ignore-scripts --omit=optional: готовые сборки darwin/win32 едут в пакете), node-addon-api —
// в замыкании без пометки optional; бандл приложения содержит ленивый импорт node-pty (external) и host.panel.
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { appDeps, buildV2App, NODE_PTY } from '../../../deploy/v2/build.mjs';

/** build-server.mjs — без объявлений (как в build-server.spec.ts): нужные две функции — с типами здесь. */
interface BuildServerModule {
  lockEntry(lock: unknown, name: string): Record<string, unknown> | undefined;
  serverDeps(lock: unknown, names: string[]): { optionalDependencies: Record<string, string>; packages: Record<string, Record<string, unknown>> };
}
// URL файла — как есть: .pathname у file:///D:/… даёт «/D:/…», и pathToFileURL от него собирал бы D:\D:\… (Cannot find module на windows-latest)
const m = (await import(new URL('../../../packages/supervisor/scripts/build-server.mjs', import.meta.url).href)) as BuildServerModule;
const { lockEntry, serverDeps } = m;

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const rootLock = JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8')) as { packages: Record<string, Record<string, unknown>> };

describe('сборка v2: зависимости с терминалом', () => {
  it('сервер: serverDeps с node-pty — optional, с install-скриптом и node-addon-api в замыкании (тоже optional)', () => {
    const d = serverDeps(rootLock, ['@anthropic-ai/claude-agent-sdk-linux-x64', '@anthropic-ai/claude-agent-sdk-linux-arm64', NODE_PTY]);
    expect(d.optionalDependencies[NODE_PTY]).toBe(lockEntry(rootLock, NODE_PTY)!.version);
    const pty = d.packages[`node_modules/${NODE_PTY}`]!;
    expect(pty.optional).toBe(true);
    expect(pty.hasInstallScript).toBe(true);
    expect(pty.resolved).toMatch(/node-pty-/);
    expect(pty.integrity).toMatch(/^sha512-/);
    expect(d.packages['node_modules/node-addon-api']).toMatchObject({ optional: true, version: '7.1.1' });
    expect(Object.keys(d.optionalDependencies).sort()).toEqual(['@anthropic-ai/claude-agent-sdk-linux-arm64', '@anthropic-ai/claude-agent-sdk-linux-x64', 'node-pty']);
  });

  it('приложение: appDeps — JS Agent SDK и node-pty обычными зависимостями, node-addon-api в замыкании без optional; install-скрипт node-pty сохранён', () => {
    const d = appDeps(rootLock);
    expect(Object.keys(d.dependencies).sort()).toEqual(['@anthropic-ai/claude-agent-sdk', 'node-pty']);
    expect(d.dependencies[NODE_PTY]).toBe(lockEntry(rootLock, NODE_PTY)!.version);
    const pty = d.packages[`node_modules/${NODE_PTY}`]!;
    expect(pty.optional).toBeUndefined();
    expect(pty.hasInstallScript).toBe(true);
    expect(pty.dependencies).toEqual({ 'node-addon-api': '^7.1.0' });
    expect(d.packages['node_modules/node-addon-api']).toMatchObject({ version: '7.1.1' });
    expect(d.packages['node_modules/node-addon-api']!.optional).toBeUndefined();
    expect(d.packages['node_modules/@anthropic-ai/claude-agent-sdk']!.peerDependencies).toBeUndefined();
  });

  it('buildV2App: lock приложения — node-pty в dependencies корня, пакеты в замыкании; host.mjs — node-pty external (ленивый импорт) и запись host.panel; hub.mjs — режим адаптера беты', async () => {
    // временная папка системы (TMPDIR уважается и os.tmpdir): «/tmp» на Windows — корень диска D:\tmp
    const out = join(tmpdir(), `pm-build-v2-${process.pid}-test`);
    const { dir } = await buildV2App({ outRoot: out, version: '2.0.0-test' });
    try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; optionalDependencies?: unknown };
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@anthropic-ai/claude-agent-sdk', 'node-pty']);
    expect(pkg.optionalDependencies).toBeUndefined();
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')) as { packages: Record<string, Record<string, unknown>> };
    expect(Object.keys(lock.packages).sort()).toEqual(['', 'node_modules/@anthropic-ai/claude-agent-sdk', 'node_modules/node-addon-api', 'node_modules/node-pty']);
    expect(lock.packages['']!.dependencies).toEqual(pkg.dependencies);
    expect(lock.packages['node_modules/node-pty']!.hasInstallScript).toBe(true);
    const host = readFileSync(join(dir, 'host.mjs'), 'utf8');
    expect(host).toContain('const spec = "node-pty"'); // ленивый import(spec) с @vite-ignore — модуль не в бандле, ставит npm ci
    expect(host).toContain('/* @vite-ignore */');
    expect(host).toContain('"host.panel"');
    expect(host).toContain('"hub.detach"');
    // кириллица в бандле — unicode-escape: смотрим латинскую часть строки журнала загрузки
    expect(host).toContain('[term] node-pty ');
    // хаб из бандла умеет режим адаптера «бета → хаб» (22.12): PERIMETER_UPSTREAM читается, адаптер и источник beta: в бандле,
    // без хост-токена — readHostToken импортирован, но в режиме адаптера не зовётся (живой прогон бандла — стенд beta-ui-shot)
    const hub = readFileSync(join(dir, 'hub.mjs'), 'utf8');
    expect(hub).toContain('PERIMETER_UPSTREAM');
    expect(hub).toContain('beta-adapter');
    expect(hub).toContain('BETA_SOURCE = "beta"');
    expect(hub).toContain('startBetaHub');
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { packages: Record<string, string>; target: string };
    expect(manifest.target).toBe('desktop-local');
    expect(manifest.packages['node-pty']).toBe(lockEntry(rootLock, NODE_PTY)!.version);
    } finally { rmSync(out, { recursive: true, force: true }); }
  }, 60_000);
});
