// Хост движков как отдельный процесс (срез 1, шаг 6): держит Claude Code, реестр сессий на диске, канал для хаба.
// Харнесы codex / ACP (Э3-6): PERIMETER_CODEX_BIN, PERIMETER_GEMINI_BIN — бинари («node путь/к/поддельному.mjs» для стенда),
// иначе codex — пакет @openai/codex-<os>-<arch> из зависимостей или codex из PATH, gemini — из PATH. Папка Codex аккаунта
// (CODEX_HOME: config.toml, auth.json, нити) — <данные>/codex/<профиль> (без профиля — default), если профиль не задал
// CODEX_HOME своим env. Свои ACP-агенты — <данные>/harness.json (PERIMETER_HARNESS_FILE): {version:1, agents:[{id,name,command,env}]}.
// stderr процессов харнесов — в журнал с префиксом [codex] / [gemini] / [acp].
// Запуск: npx tsx packages/engine-host/scripts/host-main.ts
//   PERIMETER_DATA            папка данных (по умолчанию ~/.perimeter-v2)
//   PERIMETER_HOST_PORT       порт канала для хаба (по умолчанию 8791; слушает только 127.0.0.1)
//   PERIMETER_HOST_TOKEN_FILE файл пароля канала (по умолчанию <данные>/host-token; нет — создаётся, 0600)
//   PERIMETER_IDLE_MS         простой спокойной сессии до остановки процесса (по умолчанию 0: теплота — по памяти)
//   PERIMETER_WARM_IDLE_MS    N: после какого простоя сессию можно погасить при нехватке памяти (по умолчанию 600000)
//   PERIMETER_WARM_MIN_FREE_MB гасить, пока свободно меньше этого (по умолчанию 300)
//   PERIMETER_WARM_HEAVY_MB   M: легче этого — не кандидат, когда вес известен (по умолчанию 0 — вес не смотрим)
//                             ↑ четыре переменные — умолчания: настройка «Сколько живут сессии» в пульте (cmd:server.settings.set,
//                             22.12) пишет <данные>/server.json (0600) и действует сразу, файл важнее env; PERIMETER_SERVER_FILE — другой путь
//   PERIMETER_PROFILES_FILE    реестр профилей аккаунта (по умолчанию data/profiles.json; единая форма protocol/profile.ts); PERIMETER_PROFILES_DIR — их env (data/profiles)
//   PERIMETER_ACCOUNTS         0 — команды аккаунтов (cmd:profile.*) выключены: возможность `accounts` не объявляется (ЭП-3; по умолчанию включены)
//   PERIMETER_MCP              0 — команды MCP (cmd:mcp.*) выключены: возможность `mcp` не объявляется (ЭП-5; по умолчанию включены,
//                              вместе с аккаунтами). Общий список — <данные>/mcp-shared.json (0600)
//   PERIMETER_TRANSFERS_DIR    файлы ручек переноса сессий (по умолчанию data/transfers; 0700, очищаются на старте и при SIGTERM)
//   PERIMETER_PROJECTS_ROOT    корень хранилища проектов — где cmd:sys.stats мерит диск без сессии (тот же, что у хаба; по умолчанию ~/projects)
//   PERIMETER_TASKS            0 — Claude-сессии без списка задач (TaskCreate/TaskUpdate/TaskList/TaskGet в allowedTools, Э3-7b; по умолчанию включено)
//   PERIMETER_DELEGATE         0 — сабагенты выключены: инструмент delegate_to_agent не ставится ни одной сессии (ЭП-1; по умолчанию включено
//                              для всех аккаунтов; точечно — запись delegate: false в data/profiles.json). Настройки — data/delegate.json
//                              (аккаунт и режим воркера по умолчанию; cmd:delegate.settings / .set — как в бете; PERIMETER_DELEGATE_FILE — другой путь)
//   PERIMETER_DELEGATE_WAIT    1 — инструмент ждёт первый ход воркера и возвращает итог в tool_result (до PERIMETER_DELEGATE_WAIT_MS, по
//                              умолчанию 30 мин; дольше — «задача ещё идёт»); по умолчанию — сразу «запущен», итог сообщением (бета с v0.3.21);
//   PERIMETER_DELEGATE_WATCH_MS  фоновый предел наблюдения за воркером (по умолчанию 2 ч) — дольше сообщение «работает дольше обычного»
//   Пул тёплых процессов (ЭП-6, паритет с бетой): новая Claude-сессия забирает прогретый процесс своего аккаунта (SDK prewarm/claim) — init без
//   старта процесса. Холодно, как в бете: возобновление (wake/resume), окно компакта, родитель с делегированием, воркер без ветки.
//   PERIMETER_POOL_SIZE        тёплых процессов аккаунта службы (по умолчанию 0 — выкл; на VPS рекомендуем 1–2, каждый ~250 МБ)
//   PERIMETER_POOL_PROFILE_SIZE тёплых процессов на профиль (по умолчанию 1)
//   PERIMETER_POOL_PROFILES    какие аккаунты греть: «all» или список через запятую (по умолчанию — только аккаунт службы);
//                              смена ключа/инструментов профиля (cmd:profile.update) пересоздаёт его слот
//   PERIMETER_POOL_MIN_FREE_MB не греть, пока свободно меньше (по умолчанию 300; liveLimits беты — «будим заранее, держим в узде»)
//   Сводка pool {warm, target} — в hello (уровень 1), ack hello (уровень 2) и cmd:sys.stats; пульт показывает в «Общие».
// Аккаунт — окружение самого процесса (как у службы беты); профиль сессии кладёт свой env (z.ai и т. п.) поверх, причём
// без кредов и адреса службы (ACCOUNT_CRED_ENV — урок 07.12: иначе Claude Code шлёт оба заголовка на адрес службы), а аккаунт
// без своей CLAUDE_CONFIG_DIR получает оверлей запуска, гасящий чужой settings.json общей папки (data/launch, 0600).
// Аккаунты из окна (ЭП-3, parитет с бетой): cmd:profile.add/update/remove/check/login.*/token.*/models/usage исполняет хост —
// реестр data/profiles.json (пишет атомарно, чужие поля целы), env-файлы data/profiles/<имя>.env (0600), папки входа —
// data/accounts/<slug>/.claude (симлинки общего из общей папки службы); вход в подписку — процесс Claude Code хоста
// (PERIMETER_CLAUDE_BIN / пакет SDK / PATH), браузер глушится (BROWSER=true): ссылку открывает пульт кнопкой или вкладкой
// браузера на сервере (rb); после старта в фоне — вход подписок (auth status) и устаревшие списки auto-моделей.
// MCP (ЭП-5, паритет с бетой): cmd:mcp.* исполняет хост — user scope Claude Code аккаунтов (`claude mcp add-json/remove/list`,
// тот же бинарь, что вход), общий список <данные>/mcp-shared.json, набор z.ai, каталог реестра, вход OAuth вкладкой браузера
// на сервере; изменилось — event:mcp всем клиентам. PERIMETER_MCP=0 — выключено.
// Терминал (Э3-2): снаряд — оболочка пользователя службы; у службы нет login-окружения, поэтому SHELL берётся из
// /etc/passwd по uid (нет $SHELL в окружении юнита), PATH — службы из юнита.
// Удалённый браузер (Э3-3): Chromium на машине хоста — Linux с Xvfb: с окном на виртуальном экране (sites за Cloudflare
// не принимают headless), иначе headless; PERIMETER_CHROMIUM — путь к браузеру, PERIMETER_CHROMIUM_DISPLAY auto|xvfb|headless,
// PERIMETER_CHROMIUM_NO_SANDBOX=1, PERIMETER_RB_MAX (по умолчанию 3), PERIMETER_RB_IDLE_MS (простой без зрителей, по
// умолчанию 30 мин) — читает panels/rbrowser.ts. Профиль: PERIMETER_RB_PROFILE (постоянный: входы/куки переживают
// закрытие; по умолчанию <данные>/rb-profile — профиль беты ~/.perimeter/rb-profile не трогается), «temp» — временный.
// Установщик v2 ставит chromium и xvfb (status: packages_missing). Юнит DISPLAY не пишет: Xvfb поднимает сам хост.
// Мелкое от беты (ЭП-7, паритет): cmd:keys.list/create/check — ключи ~/.ssh пользователя службы (homedir() процесса, как
// бета; установщик ничего не делает), cmd:env.probe — программы этой машины (claude --version, git, ssh, python, gcc, make,
// docker, chromium, Xvfb, node-pty; live — живые процессы сессий, лимита в v2 нет), cmd:session.fork — forkFactory (SDK
// resume + forkSession: копия истории источника в новую сессию; тот же launch, что холодный старт), cmd:session.archive,
// cmd:transcript.image (транскрипт из папки Claude Code аккаунта сессии — claudeConfigDir), cmd:session.runtime.
import { mkdirSync } from 'node:fs';
import { freemem, homedir } from 'node:os';
import { join } from 'node:path';
import { fetchProviderModels, fetchZaiUsage, providerAccess } from '../src/index.js';
import { fetchSupportedModels, fetchUsageApi, ensureHostToken, writeLaunchSettings, type HarnessRuntime, type HarnessRuntimes } from '@perimeter/engine';
import { scanTakenMessages, sdkFactory, transcriptPath, type TakenMessage } from '@perimeter/engine';
import {
  accountLaunchEnv, AcpAgentFile, AcpRuntimes, claudeLaunch, CodexRuntimes, DelegatePrefsStore, FileSeedStore, HarnessRegistry, HostServerSettingsStore, hostSettingsFromEnv, launchPool, McpService, ProfileEnvs, ProfileService, ProfileStore, RemoteBrowserManager, TerminalManager,
  chromiumLauncher, findChromium, freeBytes, loginShellOf, sessionWeight, startEngineHost, sweepTmpProfiles, usageFromUsageApi,
  type SessionDriver,
} from '../src/index.js';
import type { ModelInfoFrame, UsageInfo } from '@perimeter/protocol';

const env = process.env;
const dataDir = env['PERIMETER_DATA'] ?? join(homedir(), '.perimeter-v2');
const port = Number(env['PERIMETER_HOST_PORT'] ?? 8791);
const token = ensureHostToken(env['PERIMETER_HOST_TOKEN_FILE'] ?? join(dataDir, 'host-token'));
const accountEnv: Record<string, string> = {};
for (const [k, v] of Object.entries(env)) if (v !== undefined) accountEnv[k] = v;
// реестр профилей — как у хаба: PERIMETER_PROFILES_FILE, иначе <данные>/profiles.json (без него делегирование не увидит
// ни списка аккаунтов, ни тумблера delegate: false — все аккаунты считались бы разрешёнными)
const profiles = new ProfileEnvs({ registryFile: env['PERIMETER_PROFILES_FILE'] ?? join(dataDir, 'profiles.json'), dir: env['PERIMETER_PROFILES_DIR'] ?? join(dataDir, 'profiles'), log: (l) => console.log(l) });
/** Папка Claude Code аккаунта сессии (транскрипты): профиль подменяет её своим env, иначе — окружение процесса, иначе ~/.claude. */
const claudeConfigDir = (profile: string | undefined): string => profiles.envFor(profile)?.['CLAUDE_CONFIG_DIR'] ?? env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');

/** Окружение снаряда терминала: env процесса (PATH службы из юнита) + оболочка пользователя, если $SHELL не задан. */
const loginShell = loginShellOf();
const terminals = new TerminalManager({ env: () => ({ ...accountEnv, ...(accountEnv['SHELL'] === undefined && loginShell ? { SHELL: loginShell } : {}) }) });
if (loginShell && !env['SHELL']) console.log(`[host] терминал: оболочка пользователя ${loginShell} (из /etc/passwd)`);

/**
 * Удалённый браузер (Э3-3): профиль постоянный (PERIMETER_RB_PROFILE, иначе <данные>/rb-profile) или временный («temp»);
 * браузер ищется при каждом запуске (поставили позже — без перезапуска службы). Остатки временных профилей прошлых
 * запусков (хромиум умер вместе с хостом раньше cleanup) — сметаются при старте, живые не трогаются.
 */
const rbProfile = env['PERIMETER_RB_PROFILE'] ?? join(dataDir, 'rb-profile');
const swept = sweepTmpProfiles();
if (swept > 0) console.log(`[rb] убрано временных профилей браузера прошлых запусков: ${swept}`);
const rbrowser = new RemoteBrowserManager({ launcher: chromiumLauncher(undefined, rbProfile === 'temp' ? {} : { profileDir: rbProfile }) });

/** Как поднять Claude Code сессии: параметры сессии + окружение процесса (аккаунт) + env профиля без кредов службы + инструменты
 *  списка задач (Э3-7b: PERIMETER_TASKS=0 — без них) + флаги профиля (ЭП-3: tasks, nativeAgents, ultracode, лимит ответа по усилию,
 *  окно компакта, модель по умолчанию; оверлей общей settings.json — файлом в data/launch); resume — по claudeSessionId;
 *  третий аргумент — от драйвера (ЭП-1): инструмент делегирования родителю (mcpServers), read-only воркеру без worktree. */
const sharedConfigDir = env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');
const launchDir = join(dataDir, 'launch');
const launch = claudeLaunch({ profiles, baseEnv: accountEnv, sharedConfigDir, launchDir, env });

/** Временный процесс аккаунта (список моделей у Claude Code, лимиты подписки) — с тем же окружением и оверлеем, что и сессии (иначе чужой settings.json общей папки уведёт его на чужой аккаунт). */
const probeOptions = (name: string | undefined): { env?: Record<string, string>; settings?: string } => {
  const l = accountLaunchEnv({ profiles, baseEnv: accountEnv, sharedConfigDir }, name);
  return { env: l.env, ...(l.routingEnv !== undefined ? { settings: writeLaunchSettings(launchDir, `probe-${name ?? 'default'}`, { env: l.routingEnv }) } : {}) };
};

/**
 * Аккаунты из окна (ЭП-3): реестр и env-файлы — те же, что читает launch; вход в подписку — вкладкой браузера на сервере
 * (наш подписчик следит за адресом, кадры ему не нужны), проверка ключа — настоящими запросами; модели — у провайдера
 * (/v1/models), не ответил — у самого Claude Code (временный процесс с env профиля); лимиты — z.ai по ключу, подписка Claude —
 * /usage через Claude Code. PERIMETER_ACCOUNTS=0 — выключено (хост без реестра профилей — как раньше).
 */
const profileStore = new ProfileStore({ registryFile: env['PERIMETER_PROFILES_FILE'] ?? join(dataDir, 'profiles.json'), dir: env['PERIMETER_PROFILES_DIR'] ?? join(dataDir, 'profiles'), log: (l) => console.log(l) });
const accounts = env['PERIMETER_ACCOUNTS'] === '0' ? undefined : new ProfileService({
  store: profileStore, envs: profiles, dataDir, sharedConfigDir, baseEnv: accountEnv, log: (l) => console.log(l),
  login: {
    openTab: (p) => rbrowser.open({ ...p, ackFrames: true }),
    closeTab: (rbId) => rbrowser.close(rbId),
  },
  modelsFetcher: async (name): Promise<{ models: ModelInfoFrame[]; from: 'provider' | 'claude-code' }> => {
    const access = providerAccess({ ...accountEnv, ...(profiles.envFor(name) ?? {}) });
    if (access) {
      try { return { models: await fetchProviderModels(access), from: 'provider' }; }
      catch (err) { console.log(`[models] ${name}: у провайдера список не получен (${String((err as Error)?.message ?? err)}) — беру у Claude Code`); }
    }
    return { models: await fetchSupportedModels({ ...probeOptions(name), cwd: dataDir }), from: 'claude-code' };
  },
  usageFetcher: async (name): Promise<UsageInfo | null> => {
    const env = profiles.envFor(name);
    const src = accounts?.usageSource(env);
    if (src === 'zai' && env) {
      const access = providerAccess({ ...accountEnv, ...env });
      if (!access) throw new Error('у аккаунта нет ключа');
      return fetchZaiUsage(access.baseUrl, access.key);
    }
    if (src === 'claude') return usageFromUsageApi(await fetchUsageApi({ ...probeOptions(name), cwd: dataDir }));
    return null;
  },
});

/**
 * MCP-серверы аккаунтов (ЭП-5): тот же бинарь Claude Code, что вход (PERIMETER_CLAUDE_BIN / пакет SDK / PATH), общий список —
 * <данные>/mcp-shared.json, каталог — настоящий реестр и команды машины хоста (npx/uvx/docker); вход OAuth — вкладкой браузера
 * на сервере (как вход в подписку). PERIMETER_MCP=0 или без аккаунтов — выключено (возможность `mcp` не объявляется).
 */
const mcp = accounts && env['PERIMETER_MCP'] !== '0' ? new McpService({ accounts, sharedFile: join(dataDir, 'mcp-shared.json'), baseEnv: accountEnv, serviceConfigDir: sharedConfigDir, log: (l) => console.log(l) }) : undefined;
// новый аккаунт получает общие серверы (и набор z.ai), смена ключа — старый ключ в серверах заменяется (крючки ProfileService)
if (accounts && mcp) accounts.mcp = mcp;

/**
 * Харнесы codex / ACP (Э3-6): реестр — claude/codex/gemini по переменным PERIMETER_*_BIN плюс свои агенты acp:<id> из
 * harness.json (перечитывается по mtime — правка файла не требует рестарта); рантаймы — по одному процессу на аккаунт:
 * Codex на CODEX_HOME аккаунта (<данные>/codex/<профиль>, папка создаётся), ACP-агенты — с окружением аккаунта.
 */
const agentsFile = new AcpAgentFile(env['PERIMETER_HARNESS_FILE'] ?? join(dataDir, 'harness.json'), (l) => console.log(l));
const harnesses = new HarnessRegistry({ env, agents: () => agentsFile.load() });
const harnessLog = (tag: string) => (line: string): void => console.log(`[${tag}] ${line}`);
const codexHomeOf = (profile: string | undefined): string => {
  const home = profiles.envFor(profile)?.['CODEX_HOME'] ?? join(dataDir, 'codex', profile ?? 'default');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
};
const codexRuntimes = new CodexRuntimes({ codexHome: codexHomeOf, onStderr: harnessLog('codex') });
const acpRuntimes = new AcpRuntimes({ env: (profile) => profiles.envFor(profile), onStderr: harnessLog('acp'), agents: () => agentsFile.load() });
const runtimes: HarnessRuntimes = {
  get: (harness, profile): HarnessRuntime | undefined => codexRuntimes.get(harness, profile) ?? acpRuntimes.get(harness, profile),
  stop: async () => { await codexRuntimes.stop(); await acpRuntimes.stop(); },
};

/** Очередь реплик сверяется с транскриптом Claude Code (как в бете): файл — по папке сессии и её claudeSessionId. */
let driverRef: SessionDriver | undefined;
const scanned = new Map<string, number>(); // по пути файла — сколько уже прочитано (файл растёт на десятки МБ за ход)
const queueTakenProbe = (sessionId: string, fromTs: number, full = false): TakenMessage[] => {
  const seed = driverRef?.seeds().find((x) => x.id === sessionId);
  if (!seed?.claudeSessionId) return [];
  const file = transcriptPath(claudeConfigDir(seed.profile), seed.cwd ?? process.cwd(), seed.claudeSessionId);
  // перед повтором ждущих реплик — весь файл: взята могла быть час назад, за пределами хвоста
  if (full) return scanTakenMessages(file, fromTs, 0, 1024 * 1024 * 1024).items;
  const r = scanTakenMessages(file, fromTs, scanned.get(file) ?? 0);
  scanned.set(file, r.offset);
  return r.items;
};

/** Настройки сабагентов (ЭП-1): delegate.json в данных хоста (рядом с profiles.json) — аккаунт и режим воркера по умолчанию; нет файла — «как у родителя». */
const delegatePrefs = new DelegatePrefsStore(env['PERIMETER_DELEGATE_FILE'] ?? join(dataDir, 'delegate.json'), (l) => console.log(l));

/**
 * «Сколько живут сессии» (22.12): <данные>/server.json (0600) — простой до остановки, N, порог свободной памяти, M; умолчания — из
 * env службы, файл важнее. Правка из пульта действует сразу (таймеры простоя пересчитываются, теплота — следующей проверкой памяти).
 */
const serverSettings = new HostServerSettingsStore(env['PERIMETER_SERVER_FILE'] ?? join(dataDir, 'server.json'), hostSettingsFromEnv(env), (l) => console.log(l));

/**
 * Пул тёплых процессов (ЭП-6): та же claudeLaunch, что холодный путь — слот профиля греется с окружением аккаунта, TASK_TOOLS,
 * спрятанными нативными субагентами и оверлеем общей settings.json; claim задаёт cwd/модель/режим/усилие. PERIMETER_POOL_SIZE=0
 * (по умолчанию) и без профилей — null: каждая новая сессия стартует холодно, как раньше. Памяти мало — не греем (freemem).
 */
const pool = launchPool({
  launch, profiles, size: Number(env['PERIMETER_POOL_SIZE'] ?? 0), profileSize: Number(env['PERIMETER_POOL_PROFILE_SIZE'] ?? 1),
  ...(env['PERIMETER_POOL_PROFILES'] !== undefined ? { profileSpec: env['PERIMETER_POOL_PROFILES'] } : {}),
  freeMem: freemem, minFreeBytes: Number(env['PERIMETER_POOL_MIN_FREE_MB'] ?? 300) * 1024 * 1024,
  log: (l) => console.log(l),
});

const { host, driver, url } = await startEngineHost({
  port, token, version: env['PERIMETER_VERSION'] ?? 'v2-dev',
  driver: {
    factory: (seed, extra) => sdkFactory(launch(seed, false, extra)),
    resumeFactory: (seed, extra) => sdkFactory(launch(seed, true, extra)),
    // форк (ЭП-7): та же claudeLaunch, что холодный старт, + resume источника с forkSession (новый id придёт в init);
    // оверлей общей settings.json — своим файлом по id форка (launch задаёт key: seed.id), как у любой сессии
    forkFactory: (seed, extra) => {
      const opts = launch(seed, false, extra);
      return seed.forkOf === undefined ? sdkFactory(opts) : sdkFactory({ ...opts, resume: seed.forkOf, forkSession: true });
    },
    // теплота по памяти (принцип 6): занятые не гасим, спокойных — LRU, тяжелее M, простоявших не меньше N; N / порог / M и
    // простой — в настройках хоста (server.json, правка из пульта cmd:server.settings.set — сразу, переживает рестарт),
    // умолчания — из env; здесь — как мерить память и вес
    warmth: {
      freeMem: freeBytes,
      weightOf: (c) => sessionWeight(c.claudeSessionId, env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')),
    },
    serverSettings: serverSettings,
    store: new FileSeedStore(join(dataDir, 'sessions.json')),
    queueTakenProbe,
    // перенос сессий (Э2-6): файлы ручек — <данные>/transfers (0700, живут до release/commit и ≤ 60 мин);
    // профиль цели сверяется с реестром профилей, транскрипт — из папки Claude Code аккаунта
    transfersDir: env['PERIMETER_TRANSFERS_DIR'] ?? join(dataDir, 'transfers'),
    profiles,
    claudeConfigDir,
    // панели (Э3-1): свободное место cmd:sys.stats без сессии в кадре — в корне хранилища проектов (тот же
    // PERIMETER_PROJECTS_ROOT, что у хаба, иначе ~/projects — как defaultProjectsRoot хаба); смена корня через
    // storage.set хост не видит — сессия в шапке даёт точный диск её cwd
    diskRoot: () => env['PERIMETER_PROJECTS_ROOT'] ?? join(homedir(), 'projects'),
    // терминал (Э3-2): снаряд — оболочка пользователя службы (PERIMETER_TERM_MODE: auto|pty|pipe, PERIMETER_TERM_IDLE_MS — читает TerminalManager)
    terminals,
    // удалённый браузер (Э3-3): Chromium на машине хоста; возможность `rb` объявится, когда браузер найден (findChromium)
    rbrowser,
    // харнесы codex / ACP (Э3-6): реестр (probe, судья session.new { harness }) и рантаймы на аккаунт
    harnesses, runtimes,
    // лимиты подписки приходят с ответами API в сессиях (rate_limit_event) — аккаунты копят и рассылают (event:usage)
    onRateLimit: (_sid, profile, info) => accounts?.onRateLimit(profile, info),
    // аккаунты из окна (ЭП-3): cmd:profile.* — маршруты хоста; MCP (ЭП-5): cmd:mcp.*
    ...(accounts !== undefined ? { accounts } : {}),
    ...(mcp !== undefined ? { mcp } : {}),
    // пул тёплых процессов (ЭП-6): PERIMETER_POOL_SIZE=0 — нет
    ...(pool !== null ? { pool } : {}),
    // сабагенты (ЭП-1): настройки — delegate.json, тумблер — PERIMETER_DELEGATE=0 (окружение процесса), инструмент — сразу
    // («запущен», итог — сообщением родителю, как в бете с v0.3.21); PERIMETER_DELEGATE_WAIT=1 — инструмент ждёт первый ход
    delegate: {
      prefs: delegatePrefs, env, version: env['PERIMETER_VERSION'] ?? 'v2-dev',
      ...(env['PERIMETER_DELEGATE_WAIT'] === '1' ? { waitFirstTurn: true } : {}),
      ...(env['PERIMETER_DELEGATE_WAIT_MS'] !== undefined ? { waitMs: Number(env['PERIMETER_DELEGATE_WAIT_MS']) } : {}),
      ...(env['PERIMETER_DELEGATE_WATCH_MS'] !== undefined ? { watchMs: Number(env['PERIMETER_DELEGATE_WATCH_MS']) } : {}),
    },
  },
});
driverRef = driver;
const restored = driver.load();
console.log(`[host] канал ${url} · данные ${dataDir} · сессий в реестре ${restored}`);
const dp = delegatePrefs.get();
console.log(`[host] сабагенты: ${driver.delegateEnabled ? 'включены' : 'выключены (PERIMETER_DELEGATE=0)'} · аккаунт ${dp.account ?? 'как у родителя'} · режим ${dp.mode ?? 'как у родителя'} (${env['PERIMETER_DELEGATE_FILE'] ?? join(dataDir, 'delegate.json')})`);
const ss = driver.serverSettings;
console.log(`[host] сессии живут: простой ${ss.idleTimeoutMs} мс → стоп процесса (0 — никогда) · при нехватке памяти гасить спокойных после ${ss.warmIdleMs} мс, пока свободно < ${ss.warmMinFreeMb} МБ, тяжелее ${ss.warmHeavyMb || 'любого'} МБ (${env['PERIMETER_SERVER_FILE'] ?? join(dataDir, 'server.json')})`);
const chromium = findChromium();
console.log(chromium ? `[host] браузер: ${chromium} · профиль ${rbProfile === 'temp' ? 'временный' : rbProfile}` : '[host] браузер: Chromium не найден (поставьте chromium и xvfb или укажите PERIMETER_CHROMIUM) — удалённый браузер недоступен');
console.log(`[host] харнесы: ${harnesses.list().map((h) => `${h.name}${h.installed ? '' : ' (не установлен)'}`).join(' · ')}; свои ACP-агенты — ${agentsFile.load().length} (${env['PERIMETER_HARNESS_FILE'] ?? join(dataDir, 'harness.json')})`);
console.log(accounts
  ? `[host] аккаунты: реестр ${env['PERIMETER_PROFILES_FILE'] ?? join(dataDir, 'profiles.json')} · профилей ${profiles.views().length} (${profiles.views().map((p) => p.name).join(', ') || 'только аккаунт службы'}) · команды cmd:profile.* включены`
  : '[host] аккаунты: управление из окна выключено (PERIMETER_ACCOUNTS=0)');
console.log(mcp
  ? `[host] MCP: команды cmd:mcp.* включены · общий список ${join(dataDir, 'mcp-shared.json')}`
  : `[host] MCP: управление из окна выключено (${accounts ? 'PERIMETER_MCP=0' : 'нет управления аккаунтами'})`);
// пул тёплых (ЭП-6): греем в фоне сразу; сводка warm/target — хабу (hello, cmd:sys.stats)
console.log(pool
  ? `[host] пул тёплых: цели ${pool.target} (${pool.keys().map((k) => k === '' ? 'аккаунт службы' : k).join(', ') || 'никто'}) · не греем, пока свободно меньше ${Math.round(Number(env['PERIMETER_POOL_MIN_FREE_MB'] ?? 300))} МБ (сейчас ${Math.round(freemem() / (1024 * 1024))} МБ)`
  : '[host] пул тёплых: выключен (PERIMETER_POOL_SIZE=0) — новые сессии стартуют холодно');
pool?.fill();
// auto-список моделей старше суток — спросим заново (в фоне); вход аккаунтов-подписок («не вошёл · Войти» в настройках) — тоже
const MODELS_MAX_AGE_MS = 24 * 60 * 60_000;
if (accounts) {
  void accounts.refreshAuth().catch(() => undefined);
  void accounts.refreshStaleModels(MODELS_MAX_AGE_MS).catch(() => undefined);
}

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
