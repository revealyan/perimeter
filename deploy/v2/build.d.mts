// Типы сборки v2 для скриптов на TypeScript (packages/hub/scripts/e2e-install.ts).
export declare const RELEASE_FILES: readonly string[];
export declare const APP_FILES: readonly string[];
export declare function defaultOutRoot(): string;
export declare function releaseVersion(envVersion: string | undefined, contentHash: string): string;
export interface BuiltRelease { version: string; dir: string }
export declare function buildV2(o?: { outRoot?: string; version?: string; webDist?: string }): Promise<BuiltRelease>;
export declare function buildV2App(o?: { outRoot?: string; version?: string }): Promise<BuiltRelease>;
