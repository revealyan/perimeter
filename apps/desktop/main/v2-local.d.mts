// Типы локальной среды v2 для скриптов на TypeScript (apps/desktop/scripts/v2-local-check.mts). Сам модуль — v2-local.mjs.
import type { ChildProcess } from 'node:child_process';

/** Что видно окну: статус строкой, адрес хаба (null — не запущен), порты, версия. */
export interface V2View {
  status: string;
  wsUrl: string | null;
  hostPort: number | null;
  hubPort: number | null;
  version: string | null;
}

/** Команда компонента: аргументы для process.execPath, папка, окружение и проверка готовности. */
export interface V2Command {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  isReady: () => Promise<boolean> | boolean;
}

/** План запуска — то, что возвращает prepare. */
export interface V2LaunchPlan {
  version?: string | null;
  hostPort: number;
  hubPort: number;
  host: V2Command;
  hub: V2Command;
}

export interface V2Timings {
  pollMs: number;
  readyTimeoutMs: number;
  restartMinMs: number;
  restartMaxMs: number;
  stableMs: number;
}

export interface V2LocalDeps {
  prepare: (onStatus?: (s: string) => void) => Promise<V2LaunchPlan>;
  spawnProc: (args: string[], cwd: string, env: Record<string, string>) => ChildProcess;
  killTree: (child: ChildProcess) => void;
  onStatus?: (view: V2View) => void;
  onLog?: (name: 'host' | 'hub', line: string) => void;
  now?: () => number;
  timings?: Partial<V2Timings>;
}

/** Профиль аккаунта этого компьютера в форме localProfiles() (server-install-v2.mjs). */
export interface LocalProfile {
  name: string;
  description: string;
  model: string;
  env: Record<string, string>;
  models: Array<{ id: string; label?: string; description?: string; efforts?: string[] }>;
}

export interface MakeV2PrepareOptions {
  dist: 'packaged' | 'npm' | 'dev';
  resourcesDir: string;
  repoRoot: string;
  dataDir: string;
  version: string;
  home?: string;
  baseEnv?: NodeJS.ProcessEnv;
  /** предпочитаемые порты (по умолчанию 8791/8792; заняты — свободные рядом) */
  ports?: { host?: number; hub?: number };
  /** профили этого компьютера — на каждом старте */
  profiles: () => LocalProfile[];
  /** модель аккаунта по умолчанию (models.json); нет — файл не пишется */
  defaultModel?: string;
  /** CLI докачанной беты или undefined */
  cliPath?: () => string | undefined;
  isFree?: (port: number) => Promise<boolean>;
}

export declare const HOST_PORT: number;
export declare const HUB_PORT: number;
export declare const PORT_RANGE: readonly [number, number];
export declare const DEFAULT_TIMINGS: V2Timings;

export declare function portIsFree(port: number): Promise<boolean>;
export declare function portOpen(port: number): Promise<boolean>;
export declare function pickV2Ports(o?: { host?: number; hub?: number; isFree?: (port: number) => Promise<boolean>; range?: readonly [number, number] }): Promise<{ hostPort: number; hubPort: number }>;
export declare function v2Commands(o: { dist: string; resourcesDir: string; repoRoot: string }): { host: { args: string[]; cwd: string }; hub: { args: string[]; cwd: string } };
export declare function extraPathDirs(home: string, platform?: NodeJS.Platform): string[];
export declare function childPath(env: Record<string, string | undefined>, home?: string, platform?: NodeJS.Platform): string;
export declare function v2Env(o: { baseEnv?: NodeJS.ProcessEnv; home?: string; dataDir: string; hostPort: number; hubPort: number; version: string; dev?: boolean; cliPath?: string; platform?: NodeJS.Platform }): Record<string, string>;
export declare function spawnNode(args: string[], cwd: string, env: Record<string, string>, o?: { execPath?: string }): ChildProcess;
export declare function betaCliPath(o: { userData: string; resourcesDir: string; exists?: (p: string) => boolean; read?: (f: string) => string }): string | undefined;
export declare function syncV2Account(o: { dataDir: string; profiles: LocalProfile[]; defaultModel?: string }): { written: string[]; removed: string[] };
export declare function tokenReady(file: string): boolean;
export declare function makeV2Prepare(o: MakeV2PrepareOptions): (onStatus?: (s: string) => void) => Promise<V2LaunchPlan>;

export declare class V2Local {
  constructor(deps: V2LocalDeps);
  readonly status: string;
  start(): Promise<V2View>;
  stop(): V2View;
  view(): V2View;
}
