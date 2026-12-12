// Вес сессии — память её процесса Claude Code. pid ищется по claudeSessionId в реестре самого CLI
// (<CLAUDE_CONFIG_DIR>/sessions/<pid>.json), память — /proc/<pid>/status (Linux). Не Linux, реестра или процесса
// нет — undefined: политика тепла таких не взвешивает, а кандидатом считает.
import { readFileSync, readdirSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';

/** RSS процесса, байт; нет процесса или не Linux — undefined. */
export function rssOfPid(pid: number, platform: string = process.platform): number | undefined {
  if (platform !== 'linux') return undefined;
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = /VmRSS:\s+(\d+) kB/.exec(status);
    return rss ? Number(rss[1]) * 1024 : undefined;
  } catch {
    return undefined;
  }
}

/** pid процесса сессии Claude Code по её настоящему id — из реестра CLI; нет — undefined. */
export function pidOfSession(claudeSessionId: string | undefined, configDir: string): number | undefined {
  if (!claudeSessionId) return undefined;
  const dir = join(configDir, 'sessions');
  let names: string[];
  try { names = readdirSync(dir); } catch { return undefined; }
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    try {
      const rec = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { sessionId?: unknown; pid?: unknown };
      if (rec.sessionId === claudeSessionId) return typeof rec.pid === 'number' ? rec.pid : Number(name.slice(0, -5));
    } catch { /* битый файл реестра — мимо */ }
  }
  return undefined;
}

/** Вес сессии по claudeSessionId (см. pidOfSession, rssOfPid). */
export function sessionWeight(claudeSessionId: string | undefined, configDir: string, platform: string = process.platform): number | undefined {
  const pid = pidOfSession(claudeSessionId, configDir);
  return pid === undefined ? undefined : rssOfPid(pid, platform);
}

/** Свободная память машины, байт. */
export function freeBytes(): number { return freemem(); }

