// Хост движков: движки сессий — здесь, сеть и журнал — в @perimeter/hub. Канал — protocol/host-link.ts.
export { EngineHost, type EngineHostOptions, type EngineDriver, type HostSession, type CommandResult } from './host.js';
export { SessionOutbox, type OutboxOptions } from './outbox.js';
export { SessionDriver, startEngineHost, PANELS_FEATURE, RB_FEATURE, type SessionDriverOptions, type SessionSeed, type EngineQueryFactory, type ImportSpec } from './driver.js';
export { FileSeedStore, normalizeSeed, type SeedStore } from './registry.js';
export { pickForEviction, evictUntilFree, type WarmthOptions, type WarmthCandidate } from './warmth.js';
export { rssOfPid, pidOfSession, sessionWeight, freeBytes } from './weight.js';
export { ProfileEnvs, parseEnvFile } from './profiles.js';
export { Refusal } from './refusal.js';
export { Transfers, sha256File, type TransfersOptions } from './transfer.js';
export { realGit, gitTail, GIT_INFO_TIMEOUT_MS, type GitRunner, type GitResult } from './git.js';
// панели (этап 3, Э3-1): файлы, git, порты, нагрузка — копия беты, исполняет хост; терминал (Э3-2) и браузер (Э3-3) — панели с потоком
export { PanelService, PanelError, ClientSink, PANEL_CMD_TYPES, machineStats, freeDiskBytes, type PanelServiceOptions, type PanelCmd, type TermCmd, type RbCmd, type SysStats, type ListenPort, type FsEntry, type FsListResult, type FsReadResult, type GitFile, type GitStatus } from './panels/index.js';
export { TerminalManager, loadNodePty, resolveShell, loginShellOf, killTree, LineDiscipline, TextRing, spawnProcAuto, type TermSubscriber, type TermInfo, type TerminalManagerOptions, type TermMode, type TermBackendPref } from './panels/terminal.js';
// удалённый браузер (этап 3, Э3-3) — копия беты: Chromium на машине хоста (Xvfb / headless), CDP-ретрансляция, кадры JPEG
export { RemoteBrowserManager, chromiumLauncher, findChromium, sweepTmpProfiles, displayMode, normalizeUrl, type RbSubscriber, type RbInfo, type RemoteBrowserOptions, type BrowserLauncher, type LaunchedBrowser } from './panels/rbrowser.js';
