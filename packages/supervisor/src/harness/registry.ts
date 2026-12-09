// Реестр харнесов: id → способности, версия, установленность. Источник event:hello.harnesses и ack cmd:harness.probe
// (H0.3). Версия — `<bin> --version` той же формулой, что «Окружение» (envProbe.ts); hello синхронный и отдаёт
// кэш, версии спрашивает refresh() — при старте supervisor'а в фоне и по cmd:harness.probe.
// Установленность: Claude — бинарь Agent SDK, он ставится вместе с supervisor'ом (нет только если не запускается);
// Codex и Gemini до своих установщиков (H1.9, H2.10) — только явной переменной PERIMETER_CODEX_BIN /
// PERIMETER_GEMINI_BIN («node путь/к/поддельному.mjs», по образцу resolveClaudeBin); бинарника нет → installed: false.

import type { HarnessInfo } from '@perimeter/protocol';
import { resolveClaudeBin, splitCmd } from '../accounts.js';
import { runEnv, agentSdkVersion, versionOfOutput, type Runner } from '../envProbe.js';
import { HARNESS_IDS, capsOf, harnessName, type KnownHarnessId } from './caps.js';

export type { HarnessInfo };

/** Что wss нужно от реестра: список для hello, один для session.new, пересчёт версий для probe. */
export interface HarnessRegistryLike {
  list(): HarnessInfo[];
  get(id: string): HarnessInfo | undefined;
  refresh(): Promise<HarnessInfo[]>;
}

export interface HarnessRegistryDeps {
  env?: NodeJS.ProcessEnv;
  /** запуск без shell (по умолчанию настоящий; в тестах — мок) */
  run?: Runner;
  /** версия Agent SDK для строки-пояснения Claude (по умолчанию — из package.json) */
  sdkVersion?: () => string | undefined;
}

const BIN_ENV: Record<Exclude<KnownHarnessId, 'claude'>, string> = { codex: 'PERIMETER_CODEX_BIN', gemini: 'PERIMETER_GEMINI_BIN' };

function isKnown(id: string): id is KnownHarnessId {
  return (HARNESS_IDS as readonly string[]).includes(id);
}

/** Что узнал refresh(): ok — бинарник ответил на --version (null — не спрашивали). */
interface Probed {
  ok: boolean | null;
  version?: string;
}

export class HarnessRegistry implements HarnessRegistryLike {
  private readonly env: NodeJS.ProcessEnv;
  private readonly run: Runner;
  private readonly probed = new Map<string, Probed>();

  constructor(private readonly deps: HarnessRegistryDeps = {}) {
    this.env = deps.env ?? process.env;
    this.run = deps.run ?? runEnv;
  }

  /** Команда харнеса: claude — бинарь SDK (запасная — `claude` из PATH); codex/gemini — только явная переменная. */
  binOf(id: string): string[] | null {
    if (id === 'claude') return resolveClaudeBin(this.env);
    const key = BIN_ENV[id as Exclude<KnownHarnessId, 'claude'>];
    if (key === undefined) return null;
    const own = this.env[key];
    return own && own.trim() ? splitCmd(own.trim()) : null;
  }

  list(): HarnessInfo[] {
    return HARNESS_IDS.map((id) => this.info(id));
  }

  /** Незнакомый id (в том числе acp:* до среза 6) — undefined: session.new с ним → HARNESS_UNAVAILABLE. */
  get(id: string): HarnessInfo | undefined {
    return isKnown(id) ? this.info(id) : undefined;
  }

  /** Спросить версии установленных бинарников; обновляет кэш. Не ответившему Claude — installed: false. */
  async refresh(): Promise<HarnessInfo[]> {
    await Promise.all(HARNESS_IDS.map(async (id) => {
      const bin = this.binOf(id);
      if (!bin) {
        this.probed.set(id, { ok: null });
        return;
      }
      const r = await this.run(bin[0]!, [...bin.slice(1), '--version'], 15_000);
      const ok = r.code === 0;
      const version = ok ? versionOfOutput(r) : undefined;
      this.probed.set(id, { ok, ...(version !== undefined ? { version } : {}) });
    }));
    return this.list();
  }

  private info(id: KnownHarnessId): HarnessInfo {
    const bin = this.binOf(id);
    const p = this.probed.get(id);
    const envKey = id === 'claude' ? undefined : BIN_ENV[id];
    if (id === 'claude') {
      // SDK ставится вместе с supervisor'ом: установлен, пока --version не сказал обратное
      const installed = p?.ok !== false;
      const sdk = (this.deps.sdkVersion ?? agentSdkVersion)();
      return {
        id, name: harnessName(id), installed,
        ...(p?.version !== undefined ? { version: p.version } : {}),
        ...(sdk !== undefined ? { detail: `Agent SDK ${sdk} · обновляется вместе с supervisor'ом` } : {}),
        caps: capsOf(id),
      };
    }
    return {
      id, name: harnessName(id), installed: bin !== null,
      ...(p?.version !== undefined ? { version: p.version } : {}),
      ...(bin !== null && envKey !== undefined ? { detail: `до установщика — из ${envKey}` } : {}),
      caps: capsOf(id),
    };
  }
}
