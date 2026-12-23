// Сборка supervisor'а: менеджер сессий + WSS + SDK-фабрики + профили (мультиакк) + пул + персистентность.

import { freemem, homedir, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionManager, type LiveLimits, type SpawnInfo } from './session/manager.js';
import { defaultLiveLimits } from './session/liveLimits.js';
import { fetchSupportedModels, fetchUsageApi, sdkFactory, thinkingOption } from './session/sdk.js';
import { fetchZaiUsage, usageFromUsageApi } from './usage.js';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { StateStore } from './state-store.js';
import { ThinkingStore } from './thinkingStore.js';
import { ensureDockerHost } from './dockerEnv.js';
import { createDelegateServerConfig, DELEGATE_SERVER, DelegatePrefsStore, GITHUB_SUBSCRIBE_TOOL_NAME, WATCH_TOOL_NAME, type DelegateDeps } from './delegate.js';
import { ServerSettingsStore } from './serverSettings.js';
import { readUserMcp } from './mcp.js';
import { TASK_TOOLS } from './session/tasks.js';
import { WssServer } from './wss.js';
import { RemoteBrowserManager, chromiumLauncher, findChromium, sweepTmpProfiles } from './panels/rbrowser.js';
import { accountEnv, applyProfile, explicitConfigDir, ProfileRegistry, routingEnvOverlay } from './profiles.js';
import { launchSettingsDir, sweepLaunchSettings, writeLaunchSettings } from './session/launchSettings.js';
import { fetchProviderModels, providerAccess } from './providerModels.js';
import { accountsRoot } from './accounts.js';
import { ProjectStore } from './projects.js';
import { PrewarmPool, ProfilePools, poolProfiles } from './pool.js';
import { HarnessRegistry } from './harness/registry.js';
import { FeedJournal } from './feed/journal.js';
import { ReleaseWatchers, releaseRepo } from './watchers.js';
import { GitHubHooks } from './hooks.js';

export interface SupervisorOptions {
  port: number;
  host?: string;
  model?: string;
  permissionMode?: 'acceptEdits' | 'default' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions';
  cwd?: string;
  ringCapacity?: number;
  /** файл реестра сессий; по умолчанию ~/.perimeter/state.json */
  stateFile?: string;
  /** файл профилей аккаунтов (мультиакк); по умолчанию ~/.perimeter/profiles.json */
  profilesFile?: string;
  /** файл проектов; по умолчанию ~/.perimeter/projects.json */
  projectsFile?: string;
  /** пул тёплых процессов: 0 = выкл; дефолт из env (для VPS рекомендуем 1-2, каждый ~250 МБ) */
  poolSize?: number;
  /** 'tcp' (по умолчанию) — websocket на порту; 'stdio' — кадры JSON по строкам stdin/stdout, без порта (локальный supervisor) */
  transport?: 'tcp' | 'stdio';
  /**
   * тёплые процессы аккаунтов из profiles.json (PERIMETER_POOL_PROFILES): «all» или список через запятую;
   * по умолчанию — только аккаунт supervisor'а (сессии без профиля), как раньше
   */
  poolProfiles?: string;
  /** сколько тёплых процессов на профиль (PERIMETER_POOL_PROFILE_SIZE, по умолчанию 1) */
  poolProfileSize?: number;
  /** скашивание простоя: мс без активности до остановки процесса (0 = выкл; дефолт из env) */
  idleTimeoutMs?: number;
  /**
   * файл настроек сервера «сколько живут сессии» (server-settings.json, 22.12): по умолчанию — рядом с profiles.json
   * (~/.perimeter); значение в нём важнее idleTimeoutMs из env, переживает рестарт. PERIMETER_SERVER_SETTINGS_FILE
   */
  serverSettingsFile?: string;
  /** лимиты живых процессов (будим заранее — их надо держать в узде); по умолчанию — от памяти машины */
  liveLimits?: LiveLimits;
  /** спрашивать у Claude Code списки моделей auto-аккаунтов в фоне после старта (по умолчанию да) */
  refreshModels?: boolean;
  /**
   * профиль браузера на сервере (входы на сайты переживают закрытие): по умолчанию ~/.perimeter/rb-profile,
   * PERIMETER_RB_PROFILE — другой путь, «temp» — временный профиль на каждый запуск
   */
  rbProfileDir?: string;
}

export async function startSupervisor(opts: SupervisorOptions): Promise<{ manager: SessionManager; server: WssServer; port: number; hooks: GitHubHooks; stop: () => Promise<void>; pool: ProfilePools | null }> {
  // временные профили браузеров прошлых запусков: хромиум умирает вместе со службой раньше своего cleanup()
  // (30.11: 219 каталогов, 1.9 ГБ — tmpfs /tmp на сервере переполнился); живые браузеры не трогаем
  const swept = sweepTmpProfiles();
  if (swept > 0) console.log(`[rb] убрано временных профилей браузера прошлых запусков: ${swept}`);
  const manager = new SessionManager(opts.idleTimeoutMs ?? 0, opts.liveLimits ?? defaultLiveLimits(totalmem(), process.env, freemem));
  const stateFile = opts.stateFile ?? join(homedir(), '.perimeter', 'state.json');
  const store = new StateStore(stateFile);
  // текст размышлений — рядом с реестром (транскрипт Claude Code хранит thinking без текста)
  const thinking = new ThinkingStore(join(dirname(stateFile), 'thinking.log'));
  manager.thinkingSink = (signature, text) => thinking.put(signature, text);
  // журнал ленты (H0.4): кадры сессий — рядом с реестром, <данные>/feeds/<sessionId>.jsonl
  const feedJournal = new FeedJournal(join(dirname(stateFile), 'feeds'));
  // харнесы сервера (H0.3): способности, версии; версии бинарников спросим в фоне после старта
  const harnesses = new HarnessRegistry();

  const base = {
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.permissionMode !== undefined ? { permissionMode: opts.permissionMode } : {}),
  };
  const profilesFile = opts.profilesFile ?? join(homedir(), '.perimeter', 'profiles.json');
  const profiles = ProfileRegistry.load(profilesFile);
  // свой компьютер (приложение запускает с PERIMETER_LOCAL=1): аккаунт по умолчанию — Claude Code пользователя, не прячем
  if (process.env['PERIMETER_LOCAL'] === '1') profiles.keepBase = true;
  const projects = new ProjectStore(opts.projectsFile ?? join(homedir(), '.perimeter', 'projects.json'));
  // файлы оверлея запуска (креды аккаунта поверх чужого settings.json общей папки) — рядом с profiles.json;
  // после рестарта живых процессов с ними нет — чистим
  const launchDir = launchSettingsDir(dirname(profilesFile));
  const sweptLaunch = sweepLaunchSettings(launchDir);
  if (sweptLaunch > 0) console.log(`[launch] убрано файлов оверлея прошлых запусков: ${sweptLaunch}`);
  // временный процесс аккаунта (список моделей у Claude Code, лимиты подписки) — с тем же оверлеем, что и сессии:
  // иначе чужой settings.json общей папки уведёт и его на чужой аккаунт
  const probeOptions = (name: string | undefined): { env?: Record<string, string>; settings?: Options['settings'] } => {
    const env = applyProfile(profiles.get(name), {}).env;
    const routing = routingEnvOverlay(profiles.get(name), env);
    return {
      ...(env !== undefined ? { env } : {}),
      ...(routing !== undefined ? { settings: writeLaunchSettings(launchDir, `probe-${name ?? 'default'}`, { env: routing }) as Options['settings'] } : {}),
    };
  };

  // параметры субпроцесса: сессионные настройки поверх профиля аккаунта (мультиакк)
  // тёплые процессы пула — пересоздать (подменяется, когда пул создан ниже)
  let resetWarm: () => void = () => undefined;
  const buildOptions = (sess: SpawnInfo) => {
    // сессия без профиля — аккаунт supervisor'а: его модель по умолчанию (правится из UI) важнее PERIMETER_MODEL
    // у аккаунта из profiles.json — его модель по умолчанию (applyProfile); PERIMETER_MODEL — только аккаунту supervisor'а:
    // иначе GLM из службы уходил в сессии подписки Claude (ошибка «модель не найдена», просьба войти)
    const baseModel = sess.profile === undefined ? profiles.get(profiles.baseName())?.model ?? base.model : undefined;
    // сессия без профиля — аккаунт supervisor'а: его запись (`default`) тоже описывает процесс (настройки авто-режима
    // в env), а не только модель; get(undefined) даёт пусто — берём через forSession
    const picked = applyProfile(profiles.forSession(sess.profile), { ...(baseModel !== undefined || sess.model !== undefined ? { model: sess.model ?? baseModel } : {}) });
    // включён 1M у модели аккаунта — Claude Code получает `<id>[1m]`; своя модель — базу и окно контекста
    // docker для агентов появился после старта (кнопка в установщике) — DOCKER_HOST детям; тёплые процессы прогреты без него
    if (ensureDockerHost()) resetWarm();
    // окно автокомпакта: сессии → своей модели → умолчание аккаунта (Claude Code берёт его при старте процесса)
    const launch = profiles.launchSession(sess.profile, picked.model, sess.compactWindow);
    const withProfile = {
      ...picked,
      ...(launch.model !== undefined ? { model: launch.model } : {}),
      ...(launch.window !== undefined ? { window: launch.window } : {}),
    };
    const ultracodeKeyword = profiles.ultracodeAllowed(sess.profile);
    // лимит ответа аккаунта при усилии сессии (на ходу меняется вместе с усилием — wss → setFlags)
    const outputTokens = profiles.outputTokens(sess.profile, sess.effort);
    // аккаунт без своей папки живёт в общей settings.json: её креды/адрес/подмены моделей Claude Code кладёт поверх
    // env процесса — гасим оверлеем запуска (значения аккаунта, остальное — сброс)
    const routingEnv = routingEnvOverlay(profiles.forSession(sess.profile), picked.env);
    return {
      ...withProfile,
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(routingEnv !== undefined ? { routingEnv } : {}),
      ...(base.cwd !== undefined || sess.cwd !== undefined ? { cwd: sess.cwd ?? base.cwd } : {}),
      ...(sess.permissionMode !== undefined ? { permissionMode: sess.permissionMode as typeof base.permissionMode }
        : base.permissionMode !== undefined ? { permissionMode: base.permissionMode } : {}),
      ...(sess.effort !== undefined ? { effort: sess.effort } : {}),
      ...(sess.ultracode === true && ultracodeKeyword ? { ultracode: true } : {}),
      ...(!ultracodeKeyword ? { ultracodeKeyword: false } : {}),
    };
  };

  // Инструменты аккаунта — фиксируются на старте процесса (и на prewarm тёплого): холодный путь и пул одинаково.
  // - нативные Task/Agent внутрипроцессные (в дереве сессий не видны, чужих аккаунтов не умеют) — прячем у шлюзов
  //   (настройка nativeAgents, по умолчанию выкл: моделей Anthropic там нет);
  // - список задач (как в Claude Code Desktop): в режиме SDK Claude Code даёт TaskCreate/TaskUpdate… только старым
  //   моделям; явное перечисление в allowedTools включает их любой (проверено подставным шлюзом 23.11; env
  //   CLAUDE_CODE_ENABLE_TODO_TOOLS — нет) и заодно не спрашивает разрешения — они ничего не меняют вне сессии.
  // режим размышлений (summarized) — тоже на старте процесса: тёплому — в prewarm (thinkingOption, sdk.ts)
  const thinkingDisplay = thinkingOption();
  const prewarmBase = (profile: string | undefined): Options => ({ ...toolOptions(profile), ...(thinkingDisplay !== undefined ? { thinking: thinkingDisplay } : {}) });
  const toolOptions = (profile: string | undefined): { allowedTools?: string[]; disallowedTools?: string[] } => ({
    ...(profiles.tasksAllowed(profile) ? { allowedTools: [...TASK_TOOLS] } : {}),
    ...(!profiles.nativeAgentsAllowed(profile) ? { disallowedTools: ['Task', 'Agent'] } : {}),
  });

  // фабрика с учётом делегирования: воркер (parentSessionId) — read-only и без инструмента;
  // родителю, чьему профилю разрешён delegate — встроенный MCP-сервер (in-process, только этому query:
  // Options.mcpServers, к .claude.json аккаунта не пишется). id сессии известен заранее —
  // хендлер инструмента знает родителя, не доверяя модели.
  const factoryFor = (
    sess: SpawnInfo & { parentSessionId?: string; editable?: boolean },
    sessionId: string,
    extra: { resume?: string; forkSession?: boolean } = {},
  ) => {
    const delegateOn = sess.parentSessionId === undefined && profiles.delegateAllowed(sess.profile);
    const options = buildOptions(sess);
    const tools = toolOptions(sess.profile);
    return sdkFactory({
      ...options,
      // оверлей запуска с кредами аккаунта — файлом по id сессии (перезапуски процесса перезаписывают его)
      ...(options.routingEnv !== undefined ? { launchSettings: { dir: launchDir, key: sessionId } } : {}),
      ...extra,
      // воркер без worktree — read-only; worktree-воркер правит свою копию свободно
      ...(sess.parentSessionId !== undefined && sess.editable !== true ? { readonly: true } : {}),
      ...tools,
      ...(delegateOn
        // watch_release и github_subscribe — без вопроса (наблюдение безвредно): в allowedTools; delegate_to_agent — always_ask в конфиге сервера
        ? { allowedTools: [...(tools.allowedTools ?? []), WATCH_TOOL_NAME, GITHUB_SUBSCRIBE_TOOL_NAME], mcpServers: { [DELEGATE_SERVER]: createDelegateServerConfig(delegateDeps, { callerId: sessionId }) } }
        : {}),
    });
  };

  // resume: родительство берём из реестра (SpawnInfo его не хранит — форк родителем не становится),
  // иначе после idle-reap/respawn инструмент делегирования молча пропадёт из сессии
  const resumeFactory = (sid: string, info: SpawnInfo & { claudeSessionId?: string }) => {
    const parent = manager.get(sid)?.parentSessionId;
    return factoryFor(
      { ...info, ...(parent !== undefined ? { parentSessionId: parent } : {}) },
      sid,
      // resume по настоящему id сессии claude; если init не успели получить — резюмировать нечем
      { ...(info.claudeSessionId !== undefined ? { resume: info.claudeSessionId } : {}) },
    );
  };

  // настройки сабагентов (10.12): аккаунт и режим воркера по умолчанию — delegate.json рядом с реестром аккаунтов;
  // серверы аккаунта во user scope — инструмент скажет, чего не хватает воркеру на другом аккаунте
  const delegatePrefs = new DelegatePrefsStore(join(dirname(profilesFile), 'delegate.json'));
  // настройки сервера «сколько живут сессии»: файл рядом с остальными данными (умолчание простоя — из env), файл важнее env;
  // правка из окна применяется сразу (wss → manager.setIdleTimeout) и живёт дальше рестарта
  const serverSettings = new ServerSettingsStore(opts.serverSettingsFile ?? process.env['PERIMETER_SERVER_SETTINGS_FILE'] ?? join(dirname(profilesFile), 'server-settings.json'), { idleTimeoutMs: opts.idleTimeoutMs ?? 0 });
  // файл важнее env: строка в журнал при старте, если разошлись (само значение менеджеру даёт WssServer — в одном месте)
  if (serverSettings.get().idleTimeoutMs !== manager.idleTimeout) console.log(`[settings] sessions: idle stop after ${serverSettings.get().idleTimeoutMs} ms (file overrides env ${manager.idleTimeout})`);
  // сторожа релизов (23.12): файл рядом с реестром — переживают рестарт; репозиторий — из package.json приложения
  // (из исходников) или PERIMETER_RELEASE_REPO, иначе — репозиторий Perimeter; продолжают после старта (resume ниже)
  const watchers = new ReleaseWatchers({
    manager,
    file: join(dirname(stateFile), 'watchers.json'),
    repo: releaseRepo(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'apps', 'desktop', 'package.json')),
  });
  // вебхук GitHub (23.12): подписка и секрет — hooks.json рядом с реестром (0600, переживает рестарт); слушатель —
  // 127.0.0.1:<PERIMETER_HOOKS_PORT> (8797), наружу его выпускает Caddy публичного адреса (установщик); адрес вебхука
  // для окна — PERIMETER_HOOKS_URL службы. Занятый порт — не беда: сторож на опросе остаётся запасным путём
  const hooks = new GitHubHooks({
    manager,
    file: join(dirname(stateFile), 'hooks.json'),
    url: process.env['PERIMETER_HOOKS_URL'],
    watchers,
    log: (l) => console.log(l),
  });
  const delegateDeps: DelegateDeps = {
    manager,
    profiles,
    factoryFor: (sess, sessionId) => factoryFor(sess, sessionId),
    resumeFactory: (sid, info) => resumeFactory(sid, info),
    prefs: delegatePrefs,
    watchers,
    hooks,
    mcpNamesOf: (name) => {
      try { return Object.keys(readUserMcp(explicitConfigDir(profiles.get(profiles.external(name))))); } catch { return []; }
    },
  }; // git для worktree — настоящий (realGit по умолчанию внутри delegate)

  // форк: копия истории до текущего момента в новую сессию (SDK resume + forkSession)
  const forkFactory: NonNullable<import('./session/manager.js').SessionCreateOptions['forkFactory']> =
    (claudeSessionId, info) => {
      const options = buildOptions(info);
      return sdkFactory({
        ...options,
        ...(options.routingEnv !== undefined ? { launchSettings: { dir: launchDir, key: `fork-${claudeSessionId}` } } : {}),
        resume: claudeSessionId,
        forkSession: true,
      });
    };

  // инвариант 2: после kill -9 реестр восстанавливается, сессии resumable (и форкаемые)
  const restored = store.load();
  if (restored.length > 0) manager.restore(restored, resumeFactory, forkFactory);

  // пул тёплых процессов по аккаунтам: у профиля свой процесс (env фиксируется на prewarm), fill в фоне;
  // claim получает те же дефолты модели/режима/cwd, что и холодный путь (buildOptions)
  const poolSize = opts.poolSize ?? 0;
  const perProfile = opts.poolProfileSize ?? 1;
  const warmFor = poolProfiles(opts.poolProfiles, profiles.list().map((p) => p.name), poolSize);
  const pool = warmFor.length > 0
    ? new ProfilePools((profile) => {
        // инструменты аккаунта (задачи, нативные субагенты) — те же, что у холодного пути: фиксируются на prewarm
        // аккаунт supervisor'а: окружение — как у холодного пути через forSession (настройки авто-режима записи `default`)
        if (profile === undefined) {
          if (poolSize <= 0) return null;
          const baseEnv = applyProfile(profiles.forSession(undefined), {}).env;
          return new PrewarmPool(poolSize, { ...(baseEnv !== undefined ? { env: baseEnv } : {}), ...prewarmBase(undefined) }, { defaults: base });
        }
        if (perProfile <= 0 || !profiles.get(profile)) return null;
        // env профиля (z.ai/свой CLAUDE_CONFIG_DIR) — как у холодного пути через applyProfile; чужой settings.json
        // общей папки гасим оверлеем запуска (файл — на prewarm, в силе до первого запроса; claim его не снимает)
        const env = applyProfile(profiles.get(profile), {}).env;
        const routing = routingEnvOverlay(profiles.get(profile), env);
        return new PrewarmPool(perProfile, {
          ...(env !== undefined ? { env } : {}),
          ...(routing !== undefined ? { settings: writeLaunchSettings(launchDir, `pool-${profile}`, { env: routing }) as Options['settings'] } : {}),
          ...prewarmBase(profile),
        }, { defaults: base });
      }, warmFor)
    : null;
  pool?.fill();
  resetWarm = () => { for (const p of warmFor) pool?.reset?.(p); };

  const rbProfile = opts.rbProfileDir ?? process.env['PERIMETER_RB_PROFILE'] ?? join(homedir(), '.perimeter', 'rb-profile');
  const rbrowser = new RemoteBrowserManager({ launcher: chromiumLauncher(undefined, rbProfile === 'temp' ? {} : { profileDir: rbProfile }) });

  const server = new WssServer(manager, {
    ensureDirs: true,
    rbrowser,
    port: opts.port,
    ...(opts.host !== undefined ? { host: opts.host } : {}),
    // окно из исходников грузится с vite (Origin http://localhost:5173): его пускает только явный флаг запуска
    devOrigins: process.env['PERIMETER_DEV_ORIGINS'] === '1',
    ...(opts.ringCapacity !== undefined ? { ringCapacity: opts.ringCapacity } : {}),
    thinking,
    harnesses,
    feedJournal,
    profiles,
    projects,
    delegatePrefs,
    serverSettings,
    watchers,
    hooks,
    accounts: { root: accountsRoot(profilesFile), mcpSharedFile: join(dirname(profilesFile), 'mcp-shared.json') },
    dataPaths: { thinkingFile: join(dirname(stateFile), 'thinking.log'), rbProfileDir: rbProfile },
    ...(pool ? { pool } : {}),
    sessionFactory: (sess, id) => factoryFor(sess, id),
    resumeFactory,
    forkFactory,
    // модели аккаунта: у провайдера (/v1/models — настоящие id); нет ключа или провайдер не ответил — у Claude Code
    // (временный процесс с env профиля, без сообщения, см. fetchSupportedModels)
    // лимиты аккаунта: z.ai — квота по ключу; подписка Claude — /usage через Claude Code (без хода, без расхода)
    usageFetcher: async (name) => {
      const src = profiles.usageSource(profiles.internal(name));
      const p = profiles.get(name);
      if (src === 'zai' && p) {
        const access = providerAccess(accountEnv(p));
        if (!access) throw new Error('у аккаунта нет ключа');
        return fetchZaiUsage(access.baseUrl, access.key);
      }
      if (src === 'claude') {
        return usageFromUsageApi(await fetchUsageApi({ ...probeOptions(profiles.internal(name)), ...(base.cwd !== undefined ? { cwd: base.cwd } : {}) }));
      }
      return null;
    },
    modelsFetcher: async (name) => {
      const p = profiles.get(name);
      const access = p ? providerAccess(accountEnv(p)) : null;
      if (access) {
        try {
          return { models: await fetchProviderModels(access), from: 'provider' as const };
        } catch (err) {
          console.log(`[models] ${name}: у провайдера список не получен (${String((err as Error)?.message ?? err)}) — беру у Claude Code`);
        }
      }
      const models = await fetchSupportedModels({ ...probeOptions(profiles.internal(name)), ...(base.cwd !== undefined ? { cwd: base.cwd } : {}) });
      return { models, from: 'claude-code' as const };
    },
  });
  // stdio-транспорт (локальный supervisor): порт не слушаем, кадры — по строкам stdin/stdout; конец stdin — клиент ушёл
  let port = 0;
  if (opts.transport === 'stdio') server.attachStream(process.stdin, process.stdout);
  else port = await server.start();
  // старт в журнал: откуда читаем данные и что увидели — «после рестарта всё пропало» разбирается по этой строке
  console.log(`[boot] ${opts.transport === 'stdio' ? 'stdio' : `порт ${port}`} · данные ${homedir()}/.perimeter · проектов ${projects.list().length}, сессий ${manager.list().length}, аккаунтов ${profiles.list().length}`);
  // списки моделей auto-аккаунтов: нет или устарели — спросим в фоне (клиенты получат event:profiles)
  if (opts.refreshModels !== false) void server.refreshStaleModels();
  // вход аккаунтов-подписок — для «не вошёл · Войти» в настройках
  if (opts.refreshModels !== false) void server.refreshAuth();
  // версии харнесов (claude --version и заданные переменными бинарники) — в фоне: hello отдаёт кэш, не ждёт
  void harnesses.refresh().catch((err) => console.log(`[harness] версии не получены — ${String((err as Error)?.message ?? err)}`));
  // сторожа релизов прошлого процесса — продолжают (опрос пойдёт по очереди, не залпом)
  watchers.resume();
  // слушатель вебхуков (только loopback; локальному supervisor «этого компьютера» он не нужен): занят — строка в журнал,
  // supervisor живёт (сторож — запасной путь)
  if (opts.transport !== 'stdio') await hooks.start();

  let persistWarned = false;
  const persist = () => {
    // журнал ленты — тем же сбросом, что реестр: одна коалесценция (200 мс), одно окно потери при kill -9
    server.flushFeeds();
    // запись реестра не должна ронять сервер, но и молчать нельзя: первый отказ — в журнал (01.12 — «проекты сбросились» искали вслепую)
    try { store.save(manager.snapshot()); } catch (err) {
      if (!persistWarned) { persistWarned = true; console.error(`[persist] реестр сессий не записан (${String((err as Error)?.message ?? err).slice(0, 200)}) — дальше молчу`); }
    }
  };
  // флеш на каждом кадре с коалесценцией 200 мс: окно потери персиста при kill -9 минимально
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  manager.setPersistHook(() => {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      persist();
    }, 200);
  });
  const safetyTimer = setInterval(persist, 5000);

  const stop = async () => {
    if (flushTimer) clearTimeout(flushTimer);
    clearInterval(safetyTimer);
    manager.setPersistHook(null);
    persist();
    pool?.stop();
    await server.stop();
  };
  return { manager, server, port, hooks, stop, pool };
}
