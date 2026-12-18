// Типы сборки v2 для скриптов на TypeScript (packages/hub/scripts/e2e-install.ts).
export declare const RELEASE_FILES: readonly string[];
export declare const APP_FILES: readonly string[];
export declare function defaultOutRoot(): string;
export declare function releaseVersion(envVersion: string | undefined, contentHash: string): string;
export interface BuiltRelease { version: string; dir: string }
export declare function buildV2(o?: { outRoot?: string; version?: string; webDist?: string }): Promise<BuiltRelease>;
export declare function buildV2App(o?: { outRoot?: string; version?: string }): Promise<BuiltRelease>;
/** терминал (Э3-2): нативный модуль — external в бандлах, в lock сервера optional, в lock приложения — обычная зависимость */
export declare const NODE_PTY: 'node-pty';
export declare function appDeps(rootLock: unknown): { dependencies: Record<string, string>; packages: Record<string, Record<string, unknown>> };
