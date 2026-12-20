// Реестр харнесов хоста движков (Э3-6 — копия беты, packages/supervisor/src/harness/registry.ts): id → способности, версия,
// установленность. Источник ack cmd:harness.probe (версии спрашиваются на месте: `<bin> --version`).
// Установленность: Claude — бинарь SDK (PERIMETER_CLAUDE_BIN / платформенный пакет / PATH); Codex и Gemini — только
// явной переменной PERIMETER_CODEX_BIN / PERIMETER_GEMINI_BIN («node путь/к/поддельному.mjs») или пакетом из зависимостей;
// свои ACP-агенты `acp:<id>` — из <данные>/harness.json (config.ts), их команда — из записи; бинарника нет → installed: false.
// В бете реестр acp:* не знал (срез 6); здесь — знает: harness.md §19.2 «универсальный ACP-агент — сразу».

import type { HarnessInfo } from '@perimeter/protocol';
import { resolveClaudeBin, splitCmd } from './env.js';
import { runEnv, agentSdkVersion, versionOfOutput, type Runner } from './env.js';
import { HARNESS_IDS, capsOf, harnessName, type KnownHarnessId } from './caps.js';
import type { AcpAgentSpec } from './config.js';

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
  /** свои ACP-агенты `acp:<id>`: источник записей (harness.json; по умолчанию — никто) */
  agents?: () => AcpAgentSpec[];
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
  private readonly agents: () => AcpAgentSpec[];

  constructor(private readonly deps: HarnessRegistryDeps = {}) {
    this.env = deps.env ?? process.env;
    this.run = deps.run ?? runEnv;
    this.agents = deps.agents ?? (() => []);
  }

  /** Запись своего агента ACP по id (`acp:<id>`); не агент — undefined. */
  agentOf(id: string): AcpAgentSpec | undefined {
    if (!id.startsWith('acp:')) return undefined;
    const short = id.slice(4);
    return this.agents().find((a) => a.id === short);
  }

  /** Команда харнеса: claude — бинарь SDK (запасная — `claude` из PATH); codex/gemini — только явная переменная; acp:<id> — из записи. */
  binOf(id: string): string[] | null {
    if (id === 'claude') return resolveClaudeBin(this.env);
    const agent = this.agentOf(id);
    if (agent) return agent.command;
    if (id.startsWith('acp:')) return null;
    const key = BIN_ENV[id as Exclude<KnownHarnessId, 'claude'>];
    if (key === undefined) return null;
    const own = this.env[key];
    return own && own.trim() ? splitCmd(own.trim()) : null;
  }

  list(): HarnessInfo[] {
    return [...HARNESS_IDS, ...this.agents().map((a) => `acp:${a.id}`)].map((id) => this.info(id));
  }

  /** Незнакомый id — undefined: session.new с ним → UNKNOWN_HARNESS. */
  get(id: string): HarnessInfo | undefined {
    if (this.agentOf(id)) return this.info(id);
    return isKnown(id) ? this.info(id) : undefined;
  }

  /** Спросить версии установленных бинарников; обновляет кэш. Не ответившему Claude — installed: false. */
  async refresh(): Promise<HarnessInfo[]> {
    await Promise.all(this.list().map(async (h) => {
      const id = h.id;
      const bin = this.binOf(id);
      // свой агент ACP: установленность — сама запись (его --version с аргументами агента ничего не значит)
      if (id.startsWith('acp:')) { this.probed.set(id, { ok: null }); return; }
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

  private info(id: string): HarnessInfo {
    if (id.startsWith('acp:')) return this.agentInfo(id);
    const known = id as KnownHarnessId;
    const bin = this.binOf(id);
    const p = this.probed.get(id);
    const envKey = known === 'claude' ? undefined : BIN_ENV[known];
    if (known === 'claude') {
      // SDK ставится вместе с хостом: установлен, пока --version не сказал обратное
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
      ...(bin !== null && known === 'codex' && envKey === undefined ? { detail: 'бинарь из зависимостей хоста' } : {}),
      caps: capsOf(id),
    };
  }

  /** Свой ACP-агент: способности общие для ACP (как у Gemini — тот же адаптер), имя и команда — из записи harness.json. */
  private agentInfo(id: string): HarnessInfo {
    const a = this.agentOf(id)!;
    const p = this.probed.get(id);
    // «установлен» — сама запись harness.json (аргументы агента --version не понимает); version — если когда-то ответил
    return {
      id, name: a.name, installed: true,
      ...(p?.version !== undefined ? { version: p.version } : {}),
      detail: `${a.command.join(' ')} (harness.json)`,
      caps: capsOf(id),
    };
  }
}
