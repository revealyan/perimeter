// Хост движков как отдельный процесс (срез 1, шаг 6): держит Claude Code, реестр сессий на диске, канал для хаба.
// Запуск: npx tsx packages/engine-host/scripts/host-main.ts
//   PERIMETER_DATA            папка данных (по умолчанию ~/.perimeter-v2)
//   PERIMETER_HOST_PORT       порт канала для хаба (по умолчанию 8791; слушает только 127.0.0.1)
//   PERIMETER_HOST_TOKEN_FILE файл пароля канала (по умолчанию <данные>/host-token; нет — создаётся, 0600)
//   PERIMETER_IDLE_MS         простой спокойной сессии до остановки процесса (по умолчанию 300000; 0 — не гасить)
// Аккаунт — окружение самого процесса (как у службы беты); выбор аккаунта на сессию — с профилями в хосте.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ensureHostToken } from '@perimeter/protocol';
import { sdkFactory, type SdkSessionOptions } from '@perimeter/engine';
import { FileSeedStore, startEngineHost, type SessionSeed } from '../src/index.js';

const env = process.env;
const dataDir = env['PERIMETER_DATA'] ?? join(homedir(), '.perimeter-v2');
const port = Number(env['PERIMETER_HOST_PORT'] ?? 8791);
const token = ensureHostToken(env['PERIMETER_HOST_TOKEN_FILE'] ?? join(dataDir, 'host-token'));
const accountEnv: Record<string, string> = {};
for (const [k, v] of Object.entries(env)) if (v !== undefined) accountEnv[k] = v;

/** Как поднять Claude Code сессии: параметры сессии + окружение процесса (аккаунт); resume — по claudeSessionId. */
const launch = (seed: SessionSeed, resume: boolean): SdkSessionOptions => ({
  cwd: seed.cwd,
  ...(seed.model !== undefined ? { model: seed.model } : {}),
  ...(seed.permissionMode !== undefined ? { permissionMode: seed.permissionMode as SdkSessionOptions['permissionMode'] } : {}),
  ...(seed.effort !== undefined ? { effort: seed.effort } : {}),
  ...(seed.compactWindow !== undefined ? { window: seed.compactWindow } : {}),
  ...(resume && seed.claudeSessionId !== undefined ? { resume: seed.claudeSessionId } : {}),
  env: accountEnv,
});

const { host, driver, url } = await startEngineHost({
  port, token, version: env['PERIMETER_VERSION'] ?? 'v2-dev',
  driver: {
    factory: (seed) => sdkFactory(launch(seed, false)),
    resumeFactory: (seed) => sdkFactory(launch(seed, true)),
    idleTimeoutMs: Number(env['PERIMETER_IDLE_MS'] ?? 300_000),
    store: new FileSeedStore(join(dataDir, 'sessions.json')),
  },
});
const restored = driver.load();
console.log(`[host] канал ${url} · данные ${dataDir} · сессий в реестре ${restored}`);

let stopping = false;
const stop = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  console.log(`[host] ${signal} — останавливаю движки`);
  await host.close();
  process.exit(0);
};
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
