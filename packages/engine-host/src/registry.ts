// Реестр хоста на диске (срез 1, шаг 5): что хост знает о сессиях (SessionSeed), чтобы после своего рестарта
// поднять их остывшими — без процесса, состояние dead; сообщение или wake возродят по claudeSessionId.
// Файл один, JSON, права 0600, запись атомарная и с коалесценцией (как персист реестра беты). Это слова хоста:
// реестр хаба — их зеркало, своего у хаба нет.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { EffortLevel, ProviderId } from '@perimeter/protocol';
import type { SessionSeed } from './driver.js';

export interface SeedStore {
  /** что известно о сессиях; нет файла или он битый — пусто (битый не перезаписывается до первого save) */
  load(): SessionSeed[];
  /** сохранить снимок; записи сливаются в окно коалесценции — flush() пишет немедленно */
  save(seeds: SessionSeed[]): void;
  flush(): void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Запись реестра → сведения сессии; чужие поля отбрасываются, без id и папки — не сессия (null). */
export function normalizeSeed(raw: unknown): SessionSeed | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = str(r['id']);
  const cwd = str(r['cwd']);
  if (!id || !UUID.test(id) || !cwd) return null;
  const name = str(r['name']);
  const model = str(r['model']);
  const permissionMode = str(r['permissionMode']);
  const profile = str(r['profile']);
  const projectId = str(r['projectId']);
  const harness = str(r['harness']);
  const provider = str(r['provider']);
  const claudeSessionId = str(r['claudeSessionId']);
  const effort = str(r['effort']);
  const movedTo = str(r['movedTo']);
  const movedFrom = str(r['movedFrom']);
  const parentSessionId = str(r['parentSessionId']);
  const agentOf = str(r['agentOf']);
  const forkOf = str(r['forkOf']);
  return {
    id,
    cwd,
    ...(name !== undefined ? { name } : {}),
    ...(claudeSessionId !== undefined ? { claudeSessionId } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(effort !== undefined ? { effort: effort as EffortLevel } : {}),
    // воркер делегирования (ЭП-1): родитель и инструмент, которым порождён, — переживают рестарт хоста, иначе после
    // рестарта он стал бы «родителем» и получил инструмент делегирования (глубина перестала бы быть 1)
    ...(parentSessionId !== undefined && UUID.test(parentSessionId) ? { parentSessionId } : {}),
    ...(agentOf !== undefined ? { agentOf } : {}),
    ...(r['editable'] === true ? { editable: true } : {}),
    // перенос между серверами: пометки «переехала → …» (архив) и «приехала из …» переживают рестарт хоста
    ...(r['archived'] === true ? { archived: true } : {}),
    ...(movedTo !== undefined ? { movedTo } : {}),
    ...(movedFrom !== undefined ? { movedFrom } : {}),
    // форк (ЭП-7): из чьей истории копия (справочно; без своего claudeSessionId — процесс не дожил до init — остывшая
    // возрождается снова форком, с ним — обычным resume)
    ...(forkOf !== undefined ? { forkOf } : {}),
    ...(r['ultracode'] === true ? { ultracode: true } : {}),
    ...(typeof r['compactWindow'] === 'number' && Number.isInteger(r['compactWindow']) ? { compactWindow: r['compactWindow'] } : {}),
    ...(provider !== undefined ? { provider: provider as ProviderId } : {}),
    ...(harness !== undefined ? { harness } : {}),
  };
}

/** Реестр в файле `<данные>/sessions.json`: `{ version: 1, sessions: [...] }`. */
export class FileSeedStore implements SeedStore {
  private timer: NodeJS.Timeout | null = null;
  private pending: SessionSeed[] | null = null;

  constructor(readonly file: string, private readonly coalesceMs = 200, private readonly log: (line: string) => void = () => {}) {}

  load(): SessionSeed[] {
    if (!existsSync(this.file)) return [];
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (err) {
      this.log(`[registry] реестр сессий битый (${String((err as Error)?.message ?? err).slice(0, 120)}) — пока пусто, первым сохранением перезапишется`);
      return [];
    }
    if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown })['version'] !== 1 || !Array.isArray((raw as { sessions?: unknown })['sessions'])) {
      this.log('[registry] реестр сессий не той формы — пока пусто, первым сохранением перезапишется');
      return [];
    }
    const out: SessionSeed[] = [];
    for (const s of (raw as { sessions: unknown[] })['sessions']) {
      const seed = normalizeSeed(s);
      if (seed) out.push(seed);
    }
    return out;
  }

  save(seeds: SessionSeed[]): void {
    this.pending = seeds.map((s) => ({ ...s }));
    if (this.coalesceMs <= 0) return this.flush();
    this.timer ??= setTimeout(() => { this.timer = null; this.flush(); }, this.coalesceMs);
    this.timer.unref?.();
  }

  /** Записать накопленное сейчас: временный файл + переименование, права файла сохраняются (новый — 0600). */
  flush(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    const seeds = this.pending;
    if (seeds === null) return;
    this.pending = null;
    const text = `${JSON.stringify({ version: 1, sessions: seeds })}\n`;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      let mode = 0o600;
      try { mode = statSync(this.file).mode & 0o777; } catch { /* нового файла — 0600 */ }
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, text, { encoding: 'utf8', mode });
      renameSync(tmp, this.file);
    } catch (err) {
      // реестр должен писаться, но не ронять хост: отказ — в лог; снимок остаётся в памяти до следующего save
      this.log(`[registry] реестр сессий не записан (${String((err as Error)?.message ?? err).slice(0, 200)})`);
    }
  }
}
