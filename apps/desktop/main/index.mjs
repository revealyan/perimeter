// Electron-оболочка: окно + подключения VPS (у каждого свой встроенный SSH-туннель) + локальная среда «Этот компьютер»
// двух поколений: бета — локальный supervisor (local-sup.mjs, stdio-транспорт по умолчанию), v2 — хост движков и хаб
// как дочерние процессы main (v2-local.mjs, Э2-2). Сервер беты с «новым интерфейсом» (Н2) — хаб-адаптер «бета → хаб»
// как ребёнок main (beta-hub.mjs), по одному на среду; пульт v2 в окне подключается к нему.
// Логика — в рендерере (React); supervisor-соединение рендерер тянет сам на 127.0.0.1:<localPort подключения>.
import { app, BrowserWindow, Notification, clipboard, dialog, ipcMain, powerMonitor, powerSaveBlocker, protocol, session, shell } from 'electron';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { Tunnel, testConnection } from './tunnel.mjs';
import { ConnectionManager, migrateClientDir, validateInput } from './connections.mjs';
import { ServerInstaller, publicProbe } from './server-install.mjs';
import { V2ServerInstaller, accountEnvText, accountModelsJson, cleanDomain, localProfiles, sslipDomain } from './server-install-v2.mjs';
import { ensureLocalServer, localSupervisorEnv } from './local-server.mjs';
import { installKeyWithPassword, keysDir } from './ssh-keys.mjs';
import { LocalSupervisor } from './local-sup.mjs';
import { V2Local, betaCliPath, makeV2Prepare, spawnNode } from './v2-local.mjs';
import { BetaHubs, makeBetaHubPrepare } from './beta-hub.mjs';
import { AppUpdater } from './updater.mjs';
import { ServerAutoUpdate } from './server-autoupdate.mjs';
import { npmChannel } from './npm-channel.mjs';
import { preloadPath } from './paths.mjs';
import electronUpdater from 'electron-updater';

// имя приложения (профиль %APPDATA%/Perimeter вместо scoped-имени пакета «@perimeter/desktop»)
app.setName('Perimeter');

// Как запущено: packaged — установщик/dmg (electron-builder); npm — пакет из реестра (`npx @revealyan/perimeter`:
// Electron из зависимостей + это приложение, без подписей — npm не ставит пометок «скачано из интернета», владелец
// 2026-11-26: «делаем, пока нет подписки»); dev — репозиторий. packaged и npm — «готовые»: рендерер собран,
// бандлы supervisor'а лежат в resources (у npm — рядом с приложением, а не в process.resourcesPath Electron'а).
const DIST = app.isPackaged ? 'packaged' : process.env.PERIMETER_DIST === 'npm' ? 'npm' : 'dev';
const shipped = DIST !== 'dev';
const resourcesDir = DIST === 'packaged' ? process.resourcesPath : join(import.meta.dirname, '..', 'resources');

// готовые: серверная сборка для VPS едет в resources (исходников в установке нет);
// devBundle установщика читает её через PERIMETER_SERVER_BUNDLE
if (shipped) process.env.PERIMETER_SERVER_BUNDLE = join(resourcesDir, 'app-server');

const devUrl = process.env.PERIMETER_DEV_URL ?? 'http://localhost:5173';

// Пульт v2 (apps/web) в окне приложения: готовая сборка едет в resources/web, в разработке — apps/web/dist;
// отдаётся схемой app://perimeter (статика с правильными типами, https-подобное доверенное окружение — WebCrypto и
// IndexedDB ключа устройства работают), хаб — через ssh-туннель подключения (?live=ws://127.0.0.1:<порт>).
const webDir = DIST === 'packaged' ? join(process.resourcesPath, 'web') : DIST === 'npm' ? join(resourcesDir, 'web') : join(import.meta.dirname, '..', '..', 'web', 'dist');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp', '.wasm': 'application/wasm' };

// Профиль приложения назывался «@codecode» до переименования (Electron берёт имя пакета): первого запуска
// под новым именем переносим старую папку целиком — настройки интерфейса, localStorage и кэш не теряются
// (миграция ключей codecode:* → perimeter:* в рендерере затем дообрабатывает содержимое).
{
  const userData = app.getPath('userData');
  const legacy = join(app.getPath('appData'), '@codecode');
  if (!existsSync(userData) && existsSync(legacy)) {
    try { renameSync(legacy, userData); } catch { /* перенос не вышел — начнём с пустого профиля */ }
  }
}

// Локальный supervisor (среда «Этот компьютер»): клиент сам поднимает его (local-sup.mjs — один запуск за раз);
// транспорт — по умолчанию stdio (кадры по строкам stdin/stdout процесса, без порта), иначе websocket на :8791.
function setLocalStatus(s) {
  if (win && !win.isDestroyed()) win.webContents.send('perimeter:local-sup-status', s);
}

/** Процесс supervisor'а: process.execPath в Electron — сам electron.exe, без ELECTRON_RUN_AS_NODE он поднимет второе окно. */
function spawnProc(args, cwd, extraEnv) {
  const stdio = extraEnv.PERIMETER_TRANSPORT === 'stdio';
  return spawn(process.execPath, args, {
    cwd,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PERIMETER_PORT: '8791',
      PERIMETER_HOST: '127.0.0.1',
      PERIMETER_POOL_SIZE: '0',
      ...extraEnv,
    },
    // stdio-транспорт: stdin — кадры окна, stdout — только кадры (журнал supervisor в stdio-режиме идёт в stderr)
    stdio: [stdio ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

/** Остановить вместе с дочерними процессами claude: на Windows kill() не доставляет SIGTERM и оставляет сирот. */
function killTree(child) {
  const pid = child.pid;
  if (process.platform === 'win32' && pid) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}

/** Установка packaged-локального supervisor (докачка движка) — один промис на все вызовы. */
let localSupInstall = null;

/** Что запускать: готовые (packaged, npm) — бандл из resources и движок в профиле (докачка один раз на версию); dev — исходники. */
async function prepareLocal(onStatus, transport = 'stdio') {
  if (shipped) {
    if (!localSupInstall) {
      localSupInstall = ensureLocalServer({
        bundleDir: join(resourcesDir, 'app-supervisor'),
        installRoot: join(app.getPath('userData'), 'local-server'),
        onStatus,
      }).catch((e) => { localSupInstall = null; throw e; });
    }
    const inst = await localSupInstall;
    return { args: [join(inst.dir, 'supervisor.mjs')], cwd: inst.dir, env: { ...localSupervisorEnv({ app, installDir: inst.dir }), PERIMETER_TRANSPORT: transport } };
  }
  // dev: из исходников репозитория (tsx), состояние рядом с репо
  const repoRoot = join(import.meta.dirname, '..', '..', '..');
  return {
    args: ['--import', 'tsx', 'packages/supervisor/src/main.ts'],
    cwd: repoRoot,
    env: {
      PERIMETER_STATE: join(repoRoot, '.local-state.json'),
      PERIMETER_LOCAL: '1',
      // хранилище проектов этого компьютера: по умолчанию — папка рядом с репозиторием (у владельца это C:/devs/revealyan)
      PERIMETER_PROJECTS_ROOT: process.env.PERIMETER_PROJECTS_ROOT ?? dirname(repoRoot),
      PERIMETER_TRANSPORT: transport,
      // dev-окно грузится с vite (Origin http://localhost:5173): локальный supervisor в режиме «порт» пускает его
      PERIMETER_DEV_ORIGINS: '1',
    },
  };
}

/** id среды «Этот компьютер» в окне (renderer/src/connections.ts: LOCAL) */
const LOCAL_ID = 'local';
const localSup = new LocalSupervisor({
  prepare: prepareLocal, spawnProc, killTree, onStatus: setLocalStatus,
  // stdio-транспорт локальной среды: кадры процесса ↔ окно по IPC
  onFrame: (data) => send('perimeter:transport-frame', { connId: LOCAL_ID, data }),
  onFrameClose: () => send('perimeter:transport-close', { connId: LOCAL_ID }),
});
const startLocalSupervisor = (transport = 'stdio') => localSup.start(transport === 'tcp' ? 'tcp' : 'stdio');
const stopLocalSupervisor = () => localSup.stop();

// Локальная среда v2 («Этот компьютер» на v2, Э2-2): хост движков и хаб — дочерние процессы main (v2-local.mjs): данные
// <userData>/perimeter-v2, порты 8791/8792 (заняты — свободные), профили этого компьютера → данные v2 при каждом старте,
// перезапуск после падения. Окно (Э2-3) подключается к хабу само по wsUrl из статуса. Спавн — свой, без переменных беты.
const v2Local = new V2Local({
  prepare: makeV2Prepare({
    dist: DIST,
    resourcesDir,
    repoRoot: join(import.meta.dirname, '..', '..', '..'),
    dataDir: join(app.getPath('userData'), 'perimeter-v2'),
    version: app.getVersion(),
    // профили этого компьютера (~/.perimeter/profiles.json): значения — только в файлы 0600 в данных v2, в окно — ничего
    profiles: () => localProfiles(),
    // CLI докачанной беты, если она установлена; иначе движок v2 ищет claude сам (PATH, ~/.local/bin, PERIMETER_CLAUDE_BIN)
    cliPath: () => betaCliPath({ userData: app.getPath('userData'), resourcesDir }),
  }),
  spawnProc: spawnNode,
  killTree,
  onStatus: (view) => send('perimeter:v2-local-status', view),
});

let win = null;
/** сырой статус первого подключения — для старого onTunnelStatus ('up' | 'connecting' | 'down' | текст ошибки) */
let tunnelStatus = 'нет конфига';

function send(channel, value) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, value);
}

// Подключения VPS (как в Happy): несколько, у каждого свой туннель; «Этот компьютер» — локальный supervisor выше.
/** автообновление supervisor'а на серверах — создаётся ниже, рядом с установщиком */
let serverAuto = null;
const conns = new ConnectionManager({
  TunnelClass: Tunnel,
  // stdio-транспорт VPS: кадры ssh-канала ↔ окно по IPC (по id подключения)
  onFrame: (connId, data) => send('perimeter:transport-frame', { connId, data }),
  onFrameClose: (connId) => send('perimeter:transport-close', { connId }),
  onChange: (list) => {
    send('perimeter:connections', list);
    // автообновление supervisor'а беты — только для серверов беты (v2 обновляется сам, таймером на сервере)
    serverAuto?.onConnections(list.filter((c) => c.product !== 'v2'));
    // хаб-адаптер беты: выключенному и удалённому подключению VPS хаб не нужен («этот компьютер» гасит окно — setLocalEnabled)
    for (const id of betaHubs.ids()) {
      if (id === LOCAL_ID) continue;
      const c = list.find((x) => x.id === id);
      if (!c || !c.enabled) betaHubs.stop(id);
    }
    const f = conns.first();
    const raw = !f ? 'нет конфига' : !f.conn.enabled ? 'down' : f.raw || 'connecting';
    if (raw !== tunnelStatus) {
      tunnelStatus = raw;
      send('perimeter:tunnel-status', raw);
    }
  },
  onForwards: (list) => send('perimeter:forwards', list),
  onError: (msg) => console.error(`[подключения] ${msg}`),
});

// Хаб-адаптер «бета → хаб» (Н2, beta-hub.mjs): новый пульт в окне поверх supervisor'а беты — по одному хабу на среду.
// Где бета: сервер — туннель подключения (только транспорт «порт»: stdio-канал — кадры окна, адаптеру он недоступен);
// «этот компьютер» — локальный supervisor в режиме «порт» (окно переключает транспорт само). PERIMETER_BETA_UPSTREAM в
// окружении запуска — стенд: хаб локальной среды направляется на демо-сервер. Данные — <userData>/beta-hub/<id среды>.
const LOCAL_BETA_PORT = 8791;
const betaHubUpstream = (connId) => {
  if (connId === LOCAL_ID) {
    if (process.env.PERIMETER_BETA_UPSTREAM) return process.env.PERIMETER_BETA_UPSTREAM;
    if (localSup.mode === 'stdio') throw new Error('локальной бете с новым интерфейсом нужен транспорт «порт»');
    return `ws://127.0.0.1:${LOCAL_BETA_PORT}`;
  }
  const c = conns.config(connId);
  if (c.transport === 'stdio') throw new Error('подключению с новым интерфейсом нужен транспорт «порт» (сейчас — «без портов»)');
  return `ws://127.0.0.1:${c.localPort}`;
};
const betaHubs = new BetaHubs({
  prepareFor: (connId, port, onStage) => makeBetaHubPrepare({
    dist: DIST,
    resourcesDir,
    repoRoot: join(import.meta.dirname, '..', '..', '..'),
    userData: app.getPath('userData'),
    envId: connId,
    version: app.getVersion(),
    upstream: betaHubUpstream(connId),
  })(port),
  spawnProc: spawnNode,
  killTree,
  onStatus: (connId, view) => send('perimeter:beta-hub-status', { connId, ...view }),
});

// новые окна (ссылки с target=_blank, всплывающие окна превью) — во внешний браузер, не окном Electron без защиты.
// Обработчик — на каждый webContents: у пульта v2 в <webview> (Э3-4: allowpopups, «Открыть здесь») гость — свой
// webContents, обработчик главного окна его window.open не видит; без обработчика Electron открыл бы второе окно.
// Открыть не вышло (нет xdg-open, ОС отказала) — тихо: адрес виден в пульте, Reject не роняет main.
const openExternal = ({ url }) => {
  if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => undefined);
  return { action: 'deny' };
};
app.on('web-contents-created', (_e, contents) => contents.setWindowOpenHandler(openExternal));

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#171614',
    title: 'perimeter',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: preloadPath(import.meta.url),
      // пульт v2 в окне — <webview> со схемой app://perimeter (без nodeIntegration, свой раздел хранения)
      webviewTag: true,
    },
  });
  // готовые: собранный рендерер из файлов; dev: vite-сервер
  if (shipped) win.loadFile(join(import.meta.dirname, '..', 'dist-renderer', 'index.html'));
  else win.loadURL(devUrl);
  win.webContents.on('did-finish-load', () => {
    send('perimeter:tunnel-status', tunnelStatus);
    setLocalStatus(localSup.status);
    send('perimeter:v2-local-status', v2Local.view());
    for (const v of betaHubs.list()) send('perimeter:beta-hub-status', v);
    send('perimeter:connections', conns.list());
    send('perimeter:forwards', conns.forwards());
    send('perimeter:update', appUpdater.state);
  });
}

migrateClientDir(); // до первого чтения: конфиги времён «codecode» переезжают в ~/.perimeter-client
conns.start();

ipcMain.handle('perimeter:tunnel-status', () => tunnelStatus);
// уведомление ОС: окно беты (конец хода, «ждёт разрешения») и пульт v2 по мосту (Э3-7c: lib/pultBridge.ts perimeter:notify);
// строка в журнале — что показали (стенд scripts/notify-shot.mts читает stdout; тексты не секретны)
ipcMain.handle('perimeter:notify', (_e, { title, body }) => {
  const t = String(title);
  const b = String(body);
  if (Notification.isSupported()) new Notification({ title: t, body: b }).show();
  console.log(`[notify] ${t} — ${b}`);
});
ipcMain.handle('perimeter:auto-launch', () => app.getLoginItemSettings().openAtLogin);
ipcMain.handle('perimeter:set-auto-launch', (_e, enabled) => {
  app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
  return app.getLoginItemSettings().openAtLogin;
});
ipcMain.handle('perimeter:local-supervisor', () => localSup.status);
ipcMain.handle('perimeter:start-local-supervisor', (_e, transport) => startLocalSupervisor(transport));
ipcMain.handle('perimeter:stop-local-supervisor', () => { stopLocalSupervisor(); return 'остановлен'; });
// локальная среда v2: вид { status, wsUrl, hostPort, hubPort, version } — текущий и по событию; запустить (промис до
// запуска хаба или отказа), остановить. Статус строкой: «не запущен», «запускается…», «запущен · ws://…», «остановлен», «упал…», «не запущен: …»
ipcMain.handle('perimeter:v2-local-status', () => v2Local.view());
ipcMain.handle('perimeter:start-v2-local', () => v2Local.start());
ipcMain.handle('perimeter:stop-v2-local', () => v2Local.stop());
// хаб-адаптер «бета → хаб» (Н2): по одному на среду ('local' или id VPS) — вид { status, wsUrl, hubPort, upstream, version }
// текущий, список видов, запустить (промис до готовности или отказа), остановить; статус — как у V2Local
ipcMain.handle('perimeter:beta-hub-status', (_e, arg) => betaHubs.view(String(arg?.connId ?? '')));
ipcMain.handle('perimeter:beta-hubs', () => betaHubs.list());
ipcMain.handle('perimeter:start-beta-hub', (_e, arg) => betaHubs.start(String(arg?.connId ?? '')));
ipcMain.handle('perimeter:stop-beta-hub', (_e, arg) => betaHubs.stop(String(arg?.connId ?? '')));
// stdio-транспорт из окна: открыть поток кадров (локальная среда — процесс supervisor'а, VPS — ssh-канал) и слать кадры
ipcMain.handle('perimeter:transport-open', async (_e, arg) => {
  const connId = String(arg?.connId ?? '');
  if (connId === LOCAL_ID) {
    const status = await startLocalSupervisor('stdio');
    return { ok: localSup.mode === 'stdio' && localSup.proc !== null, status };
  }
  return conns.transportOpen(connId, {
    onFrame: (data) => send('perimeter:transport-frame', { connId, data }),
    onFrameClose: () => send('perimeter:transport-close', { connId }),
  });
});
// окно решило, что туннель мёртв (hello/пинг не доходят, сеть пропадала): ssh и локальный порт заново
ipcMain.handle('perimeter:transport-reset', (_e, arg) => conns.resetTransport(String(arg?.connId ?? '')));
ipcMain.on('perimeter:transport-send', (_e, arg) => {
  const data = typeof arg?.data === 'string' ? arg.data : '';
  if (!data) return;
  const connId = String(arg?.connId ?? '');
  if (connId === LOCAL_ID) localSup.sendFrame(data);
  else conns.sendFrame(connId, data);
});
// выбор папки на этой машине (привязка проекта в среде «Этот компьютер»)
ipcMain.handle('perimeter:pick-folder', async () => {
  const r = await dialog.showOpenDialog(win ?? undefined, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0] ?? null;
});
ipcMain.handle('perimeter:path-exists', (_e, p) => typeof p === 'string' && p !== '' && existsSync(p));
// подключения VPS: список, добавить, правка (в т. ч. включить/выключить), удалить, пробное подключение
ipcMain.handle('perimeter:connections', () => conns.list());
ipcMain.handle('perimeter:add-connection', (_e, c) => conns.add(c ?? {}));
ipcMain.handle('perimeter:update-connection', (_e, arg) => conns.update(String(arg?.id ?? ''), arg?.patch ?? {}));
ipcMain.handle('perimeter:remove-connection', (_e, id) => conns.remove(String(id ?? '')));
ipcMain.handle('perimeter:test-connection', async (_e, c) => {
  let v;
  try { v = validateInput(c ?? {}); } catch (e) { return { ok: false, message: e.message }; }
  return testConnection({
    host: v.host,
    port: v.port ?? 22,
    user: v.user,
    remotePort: v.remotePort ?? 8790,
    ...(v.privateKey ? { privateKeyPath: v.privateKey } : {}),
  });
});
// новый сервер по паролю (docs/design/onboarding.md): один вход паролем → ключ приложения в authorized_keys →
// дальше подключение ходит ключом. Пароль только в памяти этого вызова — не пишется и не логируется.
ipcMain.handle('perimeter:setup-key', async (_e, arg) => {
  const host = String(arg?.host ?? '').trim();
  const user = String(arg?.user ?? '').trim();
  const port = arg?.port === undefined || arg?.port === null || arg?.port === '' ? 22 : Number(arg.port);
  const password = typeof arg?.password === 'string' ? arg.password : '';
  if (!host || !user || !Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, message: 'нужны хост, пользователь и порт ssh' };
  if (!password) return { ok: false, message: 'введите пароль' };
  try {
    const r = await installKeyWithPassword({ host, port, user, password });
    return { ok: true, privateKeyPath: r.privateKeyPath, message: 'ключ приложения на сервере — дальше вход по нему' };
  } catch (e) {
    return { ok: false, message: String(e?.message ?? e) };
  }
});
// выбор файла ключа ssh для формы подключения (открывается в ~/.ssh)
ipcMain.handle('perimeter:pick-key-file', async () => {
  const r = await dialog.showOpenDialog(win ?? undefined, {
    title: 'Ключ ssh',
    defaultPath: join(homedir(), '.ssh'),
    properties: ['openFile', 'showHiddenFiles'],
  });
  return r.canceled ? null : r.filePaths[0] ?? null;
});
// проброс портов VPS (как в VS Code Remote SSH) через ssh-коннект подключения; без connId — первое подключение
const portOf = (v) => {
  const p = Number(v);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('неверный номер порта');
  return p;
};
ipcMain.handle('perimeter:forward-port', async (_e, arg) => conns.forwardPort(portOf(arg?.remotePort), arg?.connId ? String(arg.connId) : undefined));
ipcMain.handle('perimeter:unforward-port', (_e, arg) => conns.unforwardPort(portOf(arg?.remotePort), arg?.connId ? String(arg.connId) : undefined));
ipcMain.handle('perimeter:forwards', () => conns.forwards());
// supervisor на сервере (АДР 004): статус, установка/обновление и откат — только по кнопке в настройках подключения
const installer = new ServerInstaller();

// настройки приложения (не окна): автообновление supervisor'а на серверах — по умолчанию да
const appSettingsFile = join(app.getPath('userData'), 'app-settings.json');
let appSettings = { autoServerUpdate: true };
try { appSettings = { ...appSettings, ...JSON.parse(readFileSync(appSettingsFile, 'utf8')) }; } catch { /* нет файла — умолчания */ }
ipcMain.handle('perimeter:app-settings', () => appSettings);
// Картинка из буфера обмена напрямую из ОС: вставка в окне иногда даёт файл 0 байт (Windows отдаёт отложенный
// файл — мессенджеры, проводник), а битмап в буфере есть; null — картинки в буфере нет.
ipcMain.handle('perimeter:clipboard-image', () => {
  const img = clipboard.readImage();
  return img.isEmpty() ? null : img.toDataURL();
});
ipcMain.handle('perimeter:set-app-settings', (_e, patch) => {
  if (patch && typeof patch.autoServerUpdate === 'boolean') appSettings.autoServerUpdate = patch.autoServerUpdate;
  try { writeFileSync(appSettingsFile, JSON.stringify(appSettings, null, 2)); } catch { /* профиль недоступен — до перезапуска */ }
  return appSettings;
});
// supervisor на серверах — за приложением: подключились, там прошлая версия, ходов нет — обновляем (server-autoupdate.mjs)
serverAuto = new ServerAutoUpdate({
  installer,
  config: (id) => conns.config(id),
  enabled: () => appSettings.autoServerUpdate !== false,
  packaged: shipped,
  onEvent: (e) => send('perimeter:server-update', e),
  onLine: (id, line) => send('perimeter:server-log', { connId: id, line }),
});
serverAuto.onConnections(conns.list());
const connOf = (id) => conns.config(String(id ?? ''));
const logTo = (id) => (line) => send('perimeter:server-log', { connId: id, line });
ipcMain.handle('perimeter:server-status', async (_e, id) => {
  try { return await installer.status(connOf(id)); } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:server-install', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try {
    // пользователь службы (ssh под root) сохраняется в подключении — дальше статус и откат берут его
    if (arg?.serviceUser !== undefined) await conns.update(id, { serviceUser: String(arg.serviceUser) });
    return await installer.install(connOf(id), logTo(id));
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:server-rollback', async (_e, id) => {
  try { return await installer.rollback(connOf(id), logTo(String(id))); } catch (e) { return { ok: false, message: e.message }; }
});
// возможности сервера группами (git · терминал · браузер · docker): что ставить — решает скрипт сервера
ipcMain.handle('perimeter:server-feature', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try { return await installer.feature(connOf(id), String(arg?.name ?? ''), logTo(id)); } catch (e) { return { ok: false, message: e.message }; }
});
// «Чистка после себя»: убрать Perimeter с сервера после переезда. Ключ приложения передаём, только если подключение
// ходит его ключом (~/.perimeter-client/keys) — свой ключ владельца из authorized_keys не убираем.
const appPublicKeyOf = async (conn) => {
  const k = conn?.privateKey;
  if (typeof k !== 'string' || dirname(k) !== keysDir()) return undefined;
  try { return readFileSync(`${k}.pub`, 'utf8').trim() || undefined; } catch { return undefined; }
};
ipcMain.handle('perimeter:server-uninstall-plan', async (_e, id) => {
  try { return await installer.uninstallPlan(connOf(id), await appPublicKeyOf(connOf(id))); } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:server-uninstall', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try {
    const opts = { projects: arg?.projects === true, claudeHome: arg?.claudeHome === true, docker: arg?.docker === true, dry: arg?.dry === true };
    return await installer.uninstall(connOf(id), { ...opts, appKey: await appPublicKeyOf(connOf(id)) }, logTo(id));
  } catch (e) { return { ok: false, message: e.message }; }
});
// «Установить недостающее» (git, xvfb, сборка node-pty…): только имена пакетов — без опций apt (ведущий «-»)
ipcMain.handle('perimeter:server-packages', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  const pkgs = (Array.isArray(arg?.pkgs) ? arg.pkgs : []).map(String).filter((p) => /^[a-z0-9][a-z0-9+.-]{0,63}$/.test(p));
  if (pkgs.length === 0) return { ok: false, message: 'нечего ставить' };
  try { return await installer.packages(connOf(id), pkgs, logTo(id)); } catch (e) { return { ok: false, message: e.message }; }
});
// ─── публичный адрес беты (23.12): Caddy на сервере, наружу только /hooks/* — установщик perimeter public <домен|off> ───
ipcMain.handle('perimeter:public-status', async (_e, id) => {
  try { return await installer.publicStatus(connOf(String(id ?? ''))); } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:public-enable', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try {
    const cur = connOf(id);
    // пользователь службы (вход под root) и публичный домен запоминаются в подключении — статус и вебхук берут их оттуда
    if (arg?.serviceUser !== undefined) await conns.update(id, { serviceUser: String(arg.serviceUser) });
    const r = await installer.publicEnable({ ...cur, serviceUser: arg?.serviceUser !== undefined ? String(arg.serviceUser) : cur.serviceUser }, { domain: typeof arg?.domain === 'string' ? arg.domain : '', sslip: arg?.sslip === true }, logTo(id));
    if (r.ok && r.domain && r.domain !== cur.publicDomain) await conns.update(id, { publicDomain: r.domain });
    return r;
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:public-disable', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try { return await installer.publicDisable(connOf(id), logTo(id)); } catch (e) { return { ok: false, message: e.message }; }
});
/** «Отвечает ли публичный адрес»: GET https://<домен>/hooks/github из main (код чужого источника окну не виден) */
ipcMain.handle('perimeter:public-check', async (_e, arg) => {
  const domain = cleanDomain(String(arg?.domain ?? ''));
  if (!domain) return { ok: false, error: 'домен не задан' };
  return publicProbe(domain);
});
/** Какой автоматический адрес (<имя>.<ip>.sslip.io) получится на этом сервере — показать до включения */
ipcMain.handle('perimeter:public-sslip', async (_e, id) => {
  const cur = connOf(String(id ?? ''));
  return { domain: cur?.publicDomain || sslipDomain(cur?.host) };
});
// ─── Perimeter v2 на сервере: установка одной командой, публичный доступ, спаривание по QR, уход ──────────────
const installer2 = new V2ServerInstaller();
/** id подключения → идущее спаривание { handle, done } — подтверждение и отмена приходят из окна */
const pairings = new Map();
ipcMain.handle('perimeter:v2-status', async (_e, id) => {
  try { return await installer2.status(connOf(id)); } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:v2-install', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try {
    // пользователь службы (вход под root / sudo) и публичный адрес запоминаются в подключении — статус и спаривание их берут
    if (arg?.serviceUser !== undefined) await conns.update(id, { serviceUser: String(arg.serviceUser) });
    const cur = connOf(id);
    const domain = arg?.sslip === true ? (cur.publicDomain || sslipDomain(cur.host)) : cleanDomain(arg?.domain);
    const r = await installer2.install({ ...cur, serviceUser: arg?.serviceUser !== undefined ? String(arg.serviceUser) : cur.serviceUser }, { domain, envText: arg?.envText }, logTo(id));
    if (r.ok && domain && domain !== cur.publicDomain) await conns.update(id, { publicDomain: domain });
    return { ...r, domain };
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:v2-sslip', async (_e, id) => {
  const cur = connOf(String(id ?? ''));
  return { domain: cur?.publicDomain || sslipDomain(cur?.host) };
});
ipcMain.handle('perimeter:v2-pair-start', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try {
    pairings.get(id)?.handle.close();
    pairings.delete(id);
    const r = await installer2.pair(connOf(id), { name: arg?.name, onEvent: (ev) => send('perimeter:v2-pair', { connId: id, ...ev }) });
    if (!r.ok) return r;
    pairings.set(id, r);
    r.done.finally(() => { if (pairings.get(id) === r) pairings.delete(id); });
    return { ok: true };
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:v2-pair-confirm', async (_e, id) => {
  const p = pairings.get(String(id ?? ''));
  if (!p) return { ok: false, message: 'спаривание не идёт' };
  p.handle.confirm();
  return { ok: true };
});
ipcMain.handle('perimeter:v2-pair-cancel', async (_e, id) => {
  const p = pairings.get(String(id ?? ''));
  if (!p) return { ok: false, message: 'спаривание не идёт' };
  p.handle.cancel();
  return { ok: true };
});
ipcMain.handle('perimeter:v2-devices', async (_e, id) => {
  try { return await installer2.devices(connOf(id)); } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:v2-revoke', async (_e, arg) => {
  try { return await installer2.revoke(connOf(String(arg?.id ?? '')), arg?.deviceId); } catch (e) { return { ok: false, message: e.message }; }
});
/** Профили аккаунтов этого компьютера — имена, описание, модель и ключи env без значений (для «Аккаунт → на сервер»). */
ipcMain.handle('perimeter:v2-profiles', async () => {
  try {
    return { ok: true, profiles: localProfiles().map((p) => ({ name: p.name, description: p.description, model: p.model, envKeys: Object.keys(p.env).sort(), transferable: Object.keys(p.env).length > 0, models: p.models.map((m) => m.id) })) };
  } catch (e) { return { ok: false, message: e.message }; }
});
/**
 * Аккаунты для сессий на сервере: action=default — профиль этого компьютера → аккаунт по умолчанию (profile null — убрать);
 * add — профиль этого компьютера → профиль на сервере <name> (по умолчанию — имя профиля); remove — убрать профиль <name>.
 * env и модели берутся по имени профиля внутри main-процесса (в окне только имена).
 */
ipcMain.handle('perimeter:v2-account', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try {
    const action = arg?.action === 'add' || arg?.action === 'remove' ? arg.action : 'default';
    const name = typeof arg?.name === 'string' ? arg.name.trim() : '';
    if (action === 'remove') return await installer2.account(connOf(id), { action, name }, logTo(id));
    let envText = null;
    let modelsJson = '';
    let profileName = '';
    let description = '';
    if (typeof arg?.profile === 'string' && arg.profile !== '') {
      const p = localProfiles().find((x) => x.name === arg.profile);
      if (!p) return { ok: false, message: `профиля «${arg.profile}» нет в ~/.perimeter/profiles.json` };
      envText = accountEnvText(p);
      if (!envText) return { ok: false, message: 'у этого профиля нет env (аккаунт по входу в браузере) — файлом на сервер не передаётся' };
      modelsJson = accountModelsJson(p);
      profileName = p.name;
      description = p.description;
    } else if (action === 'add') return { ok: false, message: 'не выбран профиль этого приложения' };
    return await installer2.account(connOf(id), { action, name: action === 'add' ? (name || profileName) : '', envText, modelsJson, description }, logTo(id));
  } catch (e) { return { ok: false, message: e.message }; }
});
/** Что за аккаунты на сервере: аккаунт по умолчанию и профили (perimeter-v2 account list). */
ipcMain.handle('perimeter:v2-account-list', async (_e, id) => {
  try { return await installer2.accountList(connOf(String(id ?? ''))); } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:v2-uninstall-plan', async (_e, id) => {
  try { return await installer2.uninstallPlan(connOf(id)); } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('perimeter:v2-uninstall', async (_e, arg) => {
  const id = String(arg?.id ?? '');
  try {
    const r = await installer2.uninstall(connOf(id), { keepData: arg?.keepData === true }, logTo(id));
    if (r.ok) await conns.update(id, { publicDomain: '' });
    return r;
  } catch (e) { return { ok: false, message: e.message }; }
});
// хост первого VPS для ссылок «Открыть в VS Code (Remote SSH)» — без ключей и прочих секретов
ipcMain.handle('perimeter:tunnel-info', () => {
  const f = conns.first();
  return f ? { host: f.conn.host, user: f.conn.user, port: f.conn.port } : null;
});
// «не засыпать», пока идёт работа сессий (тумблер в настройках; включается, когда хоть одна сессия работает)
let keepAwakeId = null;
ipcMain.handle('perimeter:keep-awake', (_e, enabled) => {
  const want = enabled === true;
  if (want && keepAwakeId === null) keepAwakeId = powerSaveBlocker.start('prevent-app-suspension');
  else if (!want && keepAwakeId !== null) {
    if (powerSaveBlocker.isStarted(keepAwakeId)) powerSaveBlocker.stop(keepAwakeId);
    keepAwakeId = null;
  }
  return keepAwakeId !== null;
});
// внешние ссылки: VS Code и браузер ОС; прочие схемы не открываем
ipcMain.handle('perimeter:open-external', async (_e, url) => {
  if (typeof url !== 'string' || !/^(vscode|vscode-insiders|https?):/i.test(url)) return false;
  await shell.openExternal(url);
  return true;
});

// обновление приложения: установленная версия (NSIS) — сама, portable и dev — нет (updater.mjs)
const appUpdater = new AppUpdater({
  updater: app.isPackaged ? electronUpdater.autoUpdater : null,
  version: app.getVersion(),
  portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR),
  packaged: shipped,
  // npm: новая версия — из реестра npm, ставит её npm (после выхода приложения: свои файлы занятыми не обновить)
  ...(DIST === 'npm' ? { npm: npmChannel({ spec: process.env.PERIMETER_NPM_SPEC ?? '@revealyan/perimeter', mode: process.env.PERIMETER_NPM_MODE === 'npx' ? 'npx' : 'global', quit: () => app.quit() }) } : {}),
  // macOS без подписи Apple: автоустановка невозможна — находим версию и ведём на страницу релиза
  manual: process.platform === 'darwin',
  openUrl: (url) => void shell.openExternal(url),
  onState: (s) => send('perimeter:update', s),
});
// версия — синхронно (пока main не ответил состоянием обновления, «Общие» всё равно показывает версию)
ipcMain.on('perimeter:app-version', (e) => { e.returnValue = app.getVersion(); });
ipcMain.handle('perimeter:update-state', () => appUpdater.state);
ipcMain.handle('perimeter:update-check', () => appUpdater.check());
ipcMain.handle('perimeter:update-install', () => appUpdater.install());

// app://perimeter/<путь> → файл из сборки пульта (спа: неизвестный путь — index.html); выхода за папку нет.
// Обработчик — на каждую сессию: webview пульта живёт в своём разделе хранения (partition), это другая сессия.
const serveWeb = async (req) => {
  try {
    const u = new URL(req.url);
    if (u.host !== 'perimeter') return new Response('not found', { status: 404 });
    let p = decodeURIComponent(u.pathname);
    if (p === '/' || p === '') p = '/index.html';
    let file = join(webDir, p);
    if (!file.startsWith(join(webDir))) return new Response('forbidden', { status: 403 });
    if (!existsSync(file) || file.endsWith('/')) file = join(webDir, 'index.html');
    const ext = file.slice(file.lastIndexOf('.'));
    return new Response(await readFile(file), { headers: { 'Content-Type': MIME[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' } });
  } catch {
    return new Response('bad request', { status: 400 });
  }
};
const registerWeb = (ses) => { try { ses.protocol.handle('app', serveWeb); } catch { /* схема уже зарегистрирована в этой сессии */ } };
app.on('session-created', registerWeb);
app.whenReady().then(() => {
  registerWeb(session.defaultSession);
  createWindow();
  appUpdater.start();
  // после сна ноутбука сеть другая, а ssh-сессии этого не знают (могут висеть зомби до таймаута keepalive):
  // туннели VPS пересобираем сразу, окно переподключится обычным порядком
  powerMonitor.on('resume', () => { try { conns.resetRemote(); } catch { /* туннелей нет */ } });
});
app.on('before-quit', () => { stopLocalSupervisor(); v2Local.stop(); betaHubs.stopAll(); });
app.on('window-all-closed', () => {
  conns.stopAll();
  stopLocalSupervisor();
  v2Local.stop();
  betaHubs.stopAll();
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
