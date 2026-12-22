// Хаб — транспорт (WSS), реестр, журнал ленты и проектор (срез 1). Ядро потока — stream.ts, протокол — hub.ts,
// канал к хосту движков — hostlink.ts, адаптер «бета → хаб» (пульт уровня 2 поверх supervisor'а v1) — beta-adapter.ts,
// проекты среды — projects.ts (git-помощники — storage.ts).
export { SessionStream, type HubClient, type StreamOptions, type Draft, type EmitResult } from './stream.js';
export {
  RELEASE_API, RELEASE_REPO, assetName, checksumMatches, compareVersions, parseChecksums, pickRelease, sha256Hex, versionOfTag, versionParts,
  type ReleaseRef,
} from './release-update.js';
export { Projector, toolKind, isSignal, type Effect, type ItemRef } from './projector.js';
export { fileEdit, editOf, linesOf, type Hunk, type DiffLine, type EditInfo } from './hunks.js';
export { journalPath, readJournal, appendJournal, deleteJournal, healJournal, toLine, parseLine, type Loaded } from './journal.js';
export { Hub, queueFor, isBulky, type Challenge, type HubConn, type HubOptions, type SessionRegistry, type Dispatch, type ReplyData } from './hub.js';
export {
  SearchIndex, SECRET_RULES, maskSecrets, normalizeWord, tokenize, queryWords, highlight, snippetAt, headSnippet, replayItems, searchKindLabel, spreadByKind, fieldText,
  NAME_CHARS, STEP_INPUT_CHARS, STEP_OUTPUT_CHARS, STEP_RESULT_CHARS, type SearchIndexOptions, type Token,
} from './search.js';
export { startHubServer, originKind, tickConn, Conn, BAD_FRAMES_MAX, type HubServer, type HubServerOptions, type OriginKind, type Wire } from './wss.js';
export {
  DeviceRegistry, FileDeviceStore, MemoryDeviceStore, Pairing, deviceRecordSchema, DEVICE_SEEN_EVERY_MS, PAIR_PENDING_MAX,
  type DeviceRecord, type DeviceStore, type DeviceView, type PairTicket, type PairingOptions, type PairJoinResult, type PairConfirmResult,
} from './devices.js';
export { HostLink, HostRegistry, startHub, hostCommandTimeoutMs, SLOW_COMMANDS_MS, type HostLinkOptions, type HubWithHostOptions, type HubWithHost } from './hostlink.js';
export { BetaAdapter, BetaRegistry, startBetaHub, betaDynamicFeatures, BETA_STATIC_FEATURES, BETA_SOURCE, type BetaAdapterOptions, type BetaHubOptions, type BetaHub, type BetaSummary } from './beta-adapter.js';
export { AccountStore, loadModelsFile, loadProfilesFile, parseModels, parseProfiles, type AccountModels, type AccountProfile, type AccountView } from './models.js';
export {
  ProjectStore, defaultProjectsRoot,
  type CreateData, type CreateQuery, type InspectData, type InspectQuery, type ProjectAction, type ProjectDefaults, type ProjectInfo, type ProjectResult, type ProjectStoreOptions, type ScanData, type ScannedProject,
} from './projects.js';
export { GIT_INFO_TIMEOUT_MS, ensureProjectDir, gitTail, isDir, maskUrl, realGit, type GitInfo, type GitResult, type GitRunner, type Plan, type ProjectSource } from './storage.js';
