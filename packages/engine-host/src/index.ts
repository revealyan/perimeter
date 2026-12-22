// Хост движков: движки сессий — здесь, сеть и журнал — в @perimeter/hub. Канал — protocol/host-link.ts.
export { EngineHost, type EngineHostOptions, type EngineDriver, type HostSession, type CommandResult } from './host.js';
export { SessionOutbox, type OutboxOptions } from './outbox.js';
export { SessionDriver, startEngineHost, PANELS_FEATURE, RB_FEATURE, HARNESS_FEATURE, DELEGATE_FEATURE, ACCOUNTS_FEATURE, MCP_FEATURE, KEYS_FEATURE, harnessInstallHint, type SessionDriverOptions, type SessionSeed, type EngineQueryFactory, type ImportSpec, type HarnessRegistryLike, type LaunchExtras, type DelegateOptions, type ProfileSource, type WarmthMeasure } from './driver.js';
// настройки хоста «сколько живут сессии» (22.12): data/server.json (0600) — простой, N, порог, M; умолчания — из env (host-main.ts)
export { HostServerSettingsStore, MemoryServerSettingsStore, hostSettingsFromEnv, normalizeHostSettings, toWire, applyWire, type HostServerSettings, type ServerSettingsStoreLike } from './serverSettings.js';
export { FileSeedStore, normalizeSeed, type SeedStore } from './registry.js';
export { pickForEviction, evictUntilFree, type WarmthOptions, type WarmthCandidate } from './warmth.js';
export { rssOfPid, pidOfSession, sessionWeight, freeBytes } from './weight.js';
// аккаунты (этап 3.5, ЭП-3 — паритет с бетой): реестр data/profiles.json в единой форме (protocol/profile.ts) — ProfileEnvs читает
// по mtime, ProfileStore пишет; env-файлы data/profiles/<имя>.env (0600) — только хост; изоляция кредов службы (ACCOUNT_CRED_ENV)
export {
  ProfileEnvs, ProfileStore, ProfileFileError, parseEnvFile, envFileText, parseProfiles, normalizeProfile, inheritedEnv, withoutCreds, settingsEnv, sharedSettingsEnv, routingEnvOverlay,
  gatewayHost, isGatewayEnv, keyVar, keyHint, usesKey, usesSubToken, slugify, randomSlug, defaultClaudeConfigDir, outputTokensFor, isHighEffort,
  ACCOUNT_CRED_ENV, MODEL_VARS, ROUTING_ENV_KEYS, KEY_TEMPLATES, profileFromTemplate,
  type ProfileView, type ProfileRecord, type ProfilePatch, type ProfileEnvsOptions, type ProfileStoreOptions, type KeyTemplateDef, type KeyTemplateId, type DelegateProfiles,
} from './profiles.js';
// вход в подписку, папки аккаунтов, проверка ключа (копия беты accounts.ts), модели у провайдера и лимиты (usage.ts)
export {
  LoginManager, accountsRoot, prepareAccountDir, removeAccountDirIfUnused, resolveClaudeBin, stripAnsi, findLoginUrl, extractCallbackCode, findOAuthToken, parseAuthStatus,
  loginEnv, authStatus, checkToken, checkKey, SHARED_ITEMS, LOGIN_TIMEOUT_MS,
  type LoginEvent, type LoginState, type LoginStartOptions, type LoginDeps, type KeyCheckResult,
} from './accounts.js';
export { ANTHROPIC_API, providerAccess, providerHeaders, toModel, fetchProviderModels, type ProviderAccess, type FetchLike } from './providerModels.js';
export { usageFromRateLimit, usageFromUsageApi, usageFromZai, isZaiHost, fetchZaiUsage } from './usage.js';
// команды аккаунтов в хосте (cmd:profile.*): формы и коды беты, обоим уровням; кадры клиентам — host.broadcast
export { ProfileService, type ProfileServiceOptions, type ProfileHostBridge, type McpHooks } from './profileService.js';
// MCP-серверы аккаунтов (этап 3.5, ЭП-5 — паритет с бетой): копии mcp.ts / mcpShared.ts / mcpCatalog.ts (user scope Claude Code,
// общий список mcp-shared.json, каталог реестра) и mcpService.ts — команды cmd:mcp.* обоим уровням, вход OAuth, event:mcp
export {
  parseMcpList, globalConfigFile, readUserMcp, mergeMcp, validateMcp, mcpList, mcpAdd, mcpRemove, withAccountKey, ACCOUNT_KEY_MARK, MCP_NAME_RE,
  type McpTransport, type McpStatus, type McpServerInfo, type McpConfig, type McpDeps,
} from './mcp.js';
export {
  McpSharedStore, ZAI_KEY_HOST, ZAI_MCP_PRESET, isZaiGateway, accountKeyOf, toMcpConfig, templateOf, rekeyConfig, configFor, gatewayHostOf, guessKeyHost,
  type StoredMcp, type AccountKey,
} from './mcpShared.js';
export { searchCatalog, clearCatalogCache, toEntry, variantsOf, scoreEntry, suggestName, publisherOf, hasCommand, canRun, REGISTRY_URL, type McpCatalogEntry, type McpVariant, type McpField, type McpTemplate, type CatalogDeps, type CatalogResult, type RegItem } from './mcpCatalog.js';
export { McpService, SERVICE_ACCOUNT, type McpServiceOptions, type McpTarget, type McpAccount } from './mcpService.js';
// делегирование (этап 3.5, ЭП-1) — копия механики беты (supervisor/src/delegate.ts), адаптированная к драйверу: инструмент
// delegate_to_agent родителю, воркер — сессия с parentSessionId/agentOf, worktree в git / read-only вне git, итог — родителю
export {
  DelegatePrefsStore, delegateRun, delegateValidate, delegateTool, createDelegateServerConfig, makeWorktree, worktreeChanges, waitChildResult, matchAccount, toolDescription, SETTINGS_MCP_LINK,
  delegateArgsSchema, DELEGATE_TOOL, DELEGATE_SERVER, DELEGATE_ENV, DELEGATE_MODES, DELEGATE_WAIT_MS, DELEGATE_WATCH_MS,
  type DelegateDeps, type DelegateHost, type DelegateCaller, type DelegateArgs, type ChildOutcome, type WorktreeInfo,
} from './delegate.js';
export { Refusal } from './refusal.js';
export { Transfers, sha256File, type TransfersOptions } from './transfer.js';
export { realGit, gitTail, GIT_INFO_TIMEOUT_MS, type GitRunner, type GitResult } from './git.js';
// панели (этап 3, Э3-1): файлы, git, порты, нагрузка — копия беты, исполняет хост; терминал (Э3-2) и браузер (Э3-3) — панели с потоком
export { PanelService, PanelError, ClientSink, PANEL_CMD_TYPES, machineStats, freeDiskBytes, type PanelServiceOptions, type PanelCmd, type TermCmd, type RbCmd, type SysStats, type ListenPort, type FsEntry, type FsListResult, type FsReadResult, type GitFile, type GitStatus } from './panels/index.js';
export { TerminalManager, loadNodePty, resolveShell, loginShellOf, killTree, LineDiscipline, TextRing, spawnProcAuto, type TermSubscriber, type TermInfo, type TerminalManagerOptions, type TermMode, type TermBackendPref } from './panels/terminal.js';
// удалённый браузер (этап 3, Э3-3) — копия беты: Chromium на машине хоста (Xvfb / headless), CDP-ретрансляция, кадры JPEG
export { RemoteBrowserManager, chromiumLauncher, findChromium, sweepTmpProfiles, displayMode, normalizeUrl, type RbSubscriber, type RbInfo, type RemoteBrowserOptions, type BrowserLauncher, type LaunchedBrowser } from './panels/rbrowser.js';
// харнесы codex / ACP (этап 3, Э3-6) — копия беты + свои ACP-агенты из <данные>/harness.json; движок на рантайме выбирает SessionDriver по seed.harness
export { HarnessRegistry, CodexRuntimes, AcpRuntimes, AcpAgentFile, resolveCodexBin, resolveGeminiBin, splitCmd, capsOf, harnessName, type AcpAgentSpec } from './harness/index.js';
// задачи сессии (этап 3, Э3-7b) — копия беты: TaskCreate/TaskUpdate/TaskList/TaskGet в allowedTools Claude (PERIMETER_TASKS=0 — выключено); launch Claude-сессии — host-main.ts
export { TASK_TOOLS, TASKS_ENV, NATIVE_AGENT_TOOLS, taskTools, claudeLaunch, accountLaunchEnv, type ClaudeLaunchDeps } from './tasks.js';
// пул тёплых процессов (этап 3.5, ЭП-6 — паритет с бетой, supervisor/src/pool.ts): prewarm/claim SDK, по аккаунту; launchPool — поверх claudeLaunch
export {
  PrewarmPool, ProfilePools, LaunchPool, launchPool, poolProfiles, spareClaimFactory, claimSettings, claimParamsOf,
  type PoolLike, type PoolSlot, type ClaimParams, type PrewarmPoolExtra, type LaunchFn, type LaunchPoolDeps,
} from './pool.js';
// мелкое от беты (этап 3.5, ЭП-7 — «паритет с бетой»): копии supervisor/src/{serverKeys,envProbe,transcript}.ts — ключи ssh
// пользователя службы (cmd:keys.*), проба окружения (cmd:env.probe), картинка результата инструмента из транскрипта (cmd:transcript.image);
// команды — маршруты драйвера обоим уровням (там же cmd:session.fork / archive / runtime)
export { listKeys, createKey, checkGithub, parseGithubAuth, parsePub, fingerprintOf, identityFiles, runCmd, GITHUB_HOST_KEYS, type SshKeyInfo, type Runner as SshRunner } from './serverKeys.js';
export { probeEnv, inPath, type ProbeDeps } from './envProbe.js';
export { rootlessDockerHost } from './dockerEnv.js';
export { findToolResultImage } from './transcript.js';
