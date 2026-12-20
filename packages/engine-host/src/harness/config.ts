// Свои ACP-агенты хоста (Э3-6; в бете срез 6 не сделан — реестр знал только claude/codex/gemini): запись в
// <данные v2>/harness.json — кто запускается по `acp:<id>`, с какой командой и каким окружением. Файл пользователя:
// читается при старте реестра и на каждый cmd:harness.probe (перечитывание по mtime) — правка не требует рестарта хоста.
//   { "version": 1, "agents": [ { "id": "opencode", "name": "OpenCode", "command": "opencode acp" | ["opencode", "acp"],
//                                "env"?: { "KEY": "value" }, "cwd"?: "/work" } ] }
// id — латиница, цифры, `_` и `-` (идёт в harness id `acp:<id>` и в кадры); command — argv (строка разбирается по кавычкам).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { splitCmd } from './env.js';

export interface AcpAgentSpec {
  id: string;
  name: string;
  /** бинарь и аргументы агента (запускается как есть, без --acp: свой агент приносит свои аргументы) */
  command: string[];
  env?: Record<string, string>;
  cwd?: string;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/;

/** Запись агента из файла → спецификация; чужие поля отбрасываются, битая запись пропускается (в errors — почему). */
export function parseAgents(raw: unknown, errors: string[] = []): AcpAgentSpec[] {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  if (o['version'] !== 1 || !Array.isArray(o['agents'])) { errors.push('файл не той формы: жду { version: 1, agents: [...] }'); return []; }
  const out: AcpAgentSpec[] = [];
  for (const a of o['agents']) {
    const r = typeof a === 'object' && a !== null ? (a as Record<string, unknown>) : {};
    const id = typeof r['id'] === 'string' ? r['id'] : '';
    if (!ID_RE.test(id)) { errors.push(`агент с id «${id}»: id — латиница, цифры, _ и -`); continue; }
    const cmd = r['command'];
    const command = Array.isArray(cmd) ? cmd.filter((x): x is string => typeof x === 'string' && x !== '') : typeof cmd === 'string' ? splitCmd(cmd) : [];
    if (command.length === 0) { errors.push(`агент «${id}»: нет command`); continue; }
    const env: Record<string, string> = {};
    if (typeof r['env'] === 'object' && r['env'] !== null) for (const [k, v] of Object.entries(r['env'] as Record<string, unknown>)) if (typeof v === 'string') env[k] = v;
    out.push({
      id, name: typeof r['name'] === 'string' && r['name'].trim() ? r['name'].trim().slice(0, 60) : id, command,
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(typeof r['cwd'] === 'string' && r['cwd'] ? { cwd: r['cwd'] } : {}),
    });
  }
  return out;
}

/** Читатель harness.json: load() — агенты файла (нет файла — пусто; битый — пусто с причинами в лог). */
export class AcpAgentFile {
  private mtimeMs: number | null = null;
  private agents: AcpAgentSpec[] = [];

  constructor(readonly file: string, private readonly log: (line: string) => void = () => {}) {}

  /** Агенты файла; перечитывает, когда mtime изменился (правка файла подхватывается без рестарта). */
  load(): AcpAgentSpec[] {
    let mtime: number | null = null;
    try { mtime = existsSync(this.file) ? statSync(this.file).mtimeMs : null; } catch { /* нет — пусто */ }
    if (mtime === this.mtimeMs) return this.agents;
    this.mtimeMs = mtime;
    if (mtime === null) { this.agents = []; return []; }
    const errors: string[] = [];
    try {
      this.agents = parseAgents(JSON.parse(readFileSync(this.file, 'utf8')), errors);
    } catch (err) {
      this.agents = [];
      errors.push(`не читается: ${String((err as Error)?.message ?? err).slice(0, 160)}`);
    }
    for (const e of errors) this.log(`[harness] ${this.file}: ${e}`);
    return this.agents;
  }
}
