// Хаб как отдельный процесс (срез 1, шаг 6): порт для клиентов, канал к хосту движков, папка данных.
// Запуск: npx tsx packages/hub/scripts/hub-main.ts
//   PERIMETER_DATA       папка данных (по умолчанию ~/.perimeter-v2 — рядом с бетой, не мешая ей)
//   PERIMETER_HUB_PORT   порт для клиентов (по умолчанию 8792; слушает только 127.0.0.1 — снаружи обратный прокси)
//   PERIMETER_HOST_URL   куда подключаться за хостом движков (по умолчанию ws://127.0.0.1:8791)
//   PERIMETER_HOST_TOKEN_FILE  файл пароля канала (по умолчанию <данные>/host-token; создаёт хост)
//   PERIMETER_PUBLIC_ORIGIN    публичный адрес пульта (например https://perimeter.example): страницы с него за
//                         обратный прокси (метка X-Perimeter-Via) входят по ключу устройства, он же — база ссылки
//                         для QR. Не задан — вход снаружи закрыт (так у стенда и туннеля)
//   PERIMETER_DEVICES_FILE     реестр устройств (по умолчанию <данные>/devices.json, 0600)
//   PERIMETER_MODELS_FILE      модели аккаунта для новых сессий (по умолчанию <данные>/models.json; нет файла — выбор не предлагается)
//   PERIMETER_PROFILES_FILE    реестр профилей аккаунта (по умолчанию <данные>/profiles.json; env профилей — в <данные>/profiles/, читает хост)
//   PERIMETER_PROJECTS_FILE    проекты среды (по умолчанию <данные>/projects.json, 0600; формат — как у беты)
//   PERIMETER_PROJECTS_ROOT    корень хранилища проектов — куда новые проекты создаются по имени (по умолчанию ~/projects;
//                         выбранный из пульта через cmd:storage.set переживает рестарт — он в файле проектов)
//   PERIMETER_DEV_ORIGINS=1    пустить страницу dev-сервера пульта (http://127.0.0.1:5174, http://localhost:5174):
//                         пульт из исходников через ssh-туннель до своих бандлов и тонкого десктопа; в продукте выключено
// Хаб не держит движков: его рестарт (и обновление) не обрывает сессий — хост буферует поток и догоняет сам.
//
// Режим адаптера «бета → хаб» (22.12, «го тогда новый ui»; v2 на паузе) — пульт уровня 2 поверх supervisor'а беты (v1):
//   PERIMETER_UPSTREAM=ws://127.0.0.1:8790  где бета (уровень 1); с этой переменной хост движков не нужен
// Данные хаба (журналы ленты, поиск, устройства) — в своей PERIMETER_DATA (приложение даёт <userData>/beta-hub/<id>);
// профили, проекты и сессии — у беты (хаб их только зеркалит). Режим локальный: без publicOrigin вход снаружи закрыт.
// Хаб — арбитр seq, seq беты лежит в журнале записями-источниками (x: beta:<n>): рестарт хаба переживается догоном из ринга беты.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readHostToken } from '@perimeter/engine/src/host-token'; // серверный помощник ядра; подпуть — чтобы бандл хаба не тащил Agent SDK
import { DeviceRegistry, FileDeviceStore, ProjectStore, startBetaHub } from '../src/index.js';
import { startHub } from '../src/index.js';
import { AccountStore } from '../src/models.js';

const env = process.env;
const dataDir = env['PERIMETER_DATA'] ?? join(homedir(), '.perimeter-v2');
const port = Number(env['PERIMETER_HUB_PORT'] ?? 8792);
const hostUrl = env['PERIMETER_HOST_URL'] ?? 'ws://127.0.0.1:8791';
const version = env['PERIMETER_VERSION'] ?? 'v2-dev';

const log = (line: string): void => console.log(line);
const publicOrigin = env['PERIMETER_PUBLIC_ORIGIN'] || undefined;
const devOrigins = /^(1|on|true|yes)$/i.test(env['PERIMETER_DEV_ORIGINS'] ?? '');

const stopOn = (close: () => Promise<void>): void => {
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[hub] ${signal} — останавливаюсь`);
    await close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
};

// ─── режим адаптера: бета (уровень 1) — источник потока, хост движков не нужен ───
const upstream = env['PERIMETER_UPSTREAM'];
if (upstream) {
  const devices = new DeviceRegistry(new FileDeviceStore(env['PERIMETER_DEVICES_FILE'] ?? join(dataDir, 'devices.json'), 200, log), Date.now, log);
  await devices.load();
  const hub = await startBetaHub({ port, feedsDir: join(dataDir, 'feeds'), version, upstream, devices, publicOrigin, devOrigins, log });
  console.log(`[hub] режим адаптера «бета → хаб»: порт ${port} · данные ${dataDir} · бета ${upstream} · устройств ${devices.size}`);
  console.log(publicOrigin ? `[hub] вход снаружи: ${publicOrigin} — по ключу устройства, спаривание по QR открыто` : '[hub] вход снаружи закрыт: не задан PERIMETER_PUBLIC_ORIGIN');
  if (devOrigins) console.log('[hub] страница dev-сервера пульта (127.0.0.1:5174) пущена как локальная — PERIMETER_DEV_ORIGINS');
  stopOn(() => hub.server.close());
} else {
  // пароль канала создаёт хост, а юниты стартуют вместе: ждём файл до 30 с, а не падаем (установщик перезапустил бы
  // хаб через RestartSec — но зачем окно без хаба, когда можно просто подождать)
  const tokenFile = env['PERIMETER_HOST_TOKEN_FILE'] ?? join(dataDir, 'host-token');
  const token = await waitForToken(tokenFile);
  const devices = new DeviceRegistry(new FileDeviceStore(env['PERIMETER_DEVICES_FILE'] ?? join(dataDir, 'devices.json'), 200, log), Date.now, log);
  const known = await devices.load();

  // слушает только 127.0.0.1: снаружи — обратный прокси
  const account = new AccountStore({ modelsFile: env['PERIMETER_MODELS_FILE'] ?? join(dataDir, 'models.json'), profilesFile: env['PERIMETER_PROFILES_FILE'] ?? join(dataDir, 'profiles.json'), log });
  // проекты среды: тот же файл, что у беты (миграция — этап 4); корень хранилища — PERIMETER_PROJECTS_ROOT, иначе ~/projects
  const projects = new ProjectStore(env['PERIMETER_PROJECTS_FILE'] ?? join(dataDir, 'projects.json'), { log });
  const hub = await startHub({ port, feedsDir: join(dataDir, 'feeds'), version, engine: { url: hostUrl, token }, devices, account, projects, publicOrigin, devOrigins, log });
  console.log(`[hub] порт ${port} · данные ${dataDir} · хост движков ${hostUrl} · устройств ${known} · проектов ${projects.list().length} (хранилище ${projects.root()})`);
  console.log(publicOrigin ? `[hub] вход снаружи: ${publicOrigin} — по ключу устройства, спаривание по QR открыто` : '[hub] вход снаружи закрыт: не задан PERIMETER_PUBLIC_ORIGIN');
  if (devOrigins) console.log('[hub] страница dev-сервера пульта (127.0.0.1:5174) пущена как локальная — PERIMETER_DEV_ORIGINS');
  stopOn(() => hub.server.close());
}

async function waitForToken(file: string): Promise<string> {
  for (let i = 0; ; i++) {
    try { return readHostToken(file); } catch (e) { if (i >= 30) throw e; }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
