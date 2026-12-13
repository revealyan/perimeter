// Хаб как отдельный процесс (срез 1, шаг 6): порт для клиентов, канал к хосту движков, папка данных.
// Запуск: npx tsx packages/hub/scripts/hub-main.ts
//   PERIMETER_DATA       папка данных (по умолчанию ~/.perimeter-v2 — рядом с бетой, не мешая ей)
//   PERIMETER_HUB_PORT   порт для клиентов (по умолчанию 8792; слушает только 127.0.0.1 — снаружи обратный прокси, срез 2)
//   PERIMETER_HOST_URL   куда подключаться за хостом движков (по умолчанию ws://127.0.0.1:8791)
//   PERIMETER_HOST_TOKEN_FILE  файл пароля канала (по умолчанию <данные>/host-token; создаёт хост)
// Хаб не держит движков: его рестарт (и обновление) не обрывает сессий — хост буферует поток и догоняет сам.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readHostToken } from '@perimeter/engine'; // протокол общий с браузером: серверные помощники в ядре
import { startHub } from '../src/index.js';

const env = process.env;
const dataDir = env['PERIMETER_DATA'] ?? join(homedir(), '.perimeter-v2');
const port = Number(env['PERIMETER_HUB_PORT'] ?? 8792);
const hostUrl = env['PERIMETER_HOST_URL'] ?? 'ws://127.0.0.1:8791';
const token = readHostToken(env['PERIMETER_HOST_TOKEN_FILE'] ?? join(dataDir, 'host-token'));
const version = env['PERIMETER_VERSION'] ?? 'v2-dev';

// слушает только 127.0.0.1: снаружи — обратный прокси (срез 2)
const hub = await startHub({ port, feedsDir: join(dataDir, 'feeds'), version, engine: { url: hostUrl, token } });
console.log(`[hub] порт ${port} · данные ${dataDir} · хост движков ${hostUrl}`);

let stopping = false;
const stop = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  console.log(`[hub] ${signal} — останавливаюсь`);
  await hub.server.close();
  process.exit(0);
};
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
