// Перенос сессий между серверами (этап 2, Э2-6) — файлы ручек и git-часть. Семантика — бета (wss.ts cmd:session.export
// / import): источник отдаёт транскрипт с настройками и помечает сессию «переехала → <среда>», цель кладёт транскрипт
// в папку Claude Code своего проекта и заводит сессию остывшей. В v2 транскрипт едет кусками через ручку: экспорт
// копирует файл в <переносы>/<handle>.jsonl, импорт принимает кусками в <переносы>/<handle>.part; ручка живёт
// ≤ ttl и до release/commit, при остановке хоста всё убирается, после SIGKILL — при следующем старте.
// Правки источника — git (git.ts): HEAD, патч незакоммиченных, новые файлы; на цели патч применяется только на ту же базу.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, closeSync, copyFileSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { TRANSFER_CHUNK_MAX, TRANSFER_MAX, TRANSFER_MAX_BYTES, TRANSFER_PATCH_MAX_CHARS, TRANSFER_TTL_MS, type ExportMeta } from '@perimeter/protocol';
import { Refusal } from './refusal.js';
import { GIT_INFO_TIMEOUT_MS, gitTail, realGit, type GitRunner } from './git.js';

interface ExportItem { kind: 'export'; file: string; bytes: number; sha256: string; expiresAt: number }
/** Импорт: файл растёт кусками; received — сколько байт принято (сверка с bytes на commit); meta — слова сеанса из begin (вернётся на commit). */
interface ImportItem { kind: 'import'; file: string; bytes: number; sha256: string; received: number; expiresAt: number; meta: unknown }
type Item = ExportItem | ImportItem;

/** Истёкших ручек помним столько, чтобы читающий после таймаута получил HANDLE_EXPIRED, а не HANDLE_UNKNOWN. */
const EXPIRED_REMEMBER = 200;

export interface TransfersOptions {
  /** папка файлов ручек `<dir>/<handle>.jsonl|part`; создаётся 0700; файлы — 0600 */
  dir: string;
  /** срок жизни ручки (по умолчанию TRANSFER_TTL_MS) */
  ttlMs?: number;
  git?: GitRunner;
  log?: (line: string) => void;
}

/** sha256 файла потоково (транскрипты — до гигабайта). */
export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (c: Buffer) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

/** Файл ручки: каталог 0700, файл 0600. */
function privateFile(file: string): void { try { chmodSync(file, 0o600); } catch { /* нет файла — некуда ставить права */ } }

/**
 * Ручки переносов хоста — в памяти, файлы — в каталоге переносов. Каталог создаётся лениво — первой ручкой (хост без
 * переносов ничего на диск не пишет) — и при этом чистится: ручки прошлого воплощения хоста никому не нужны (клиент,
 * не договоривший до SIGKILL, начинает заново).
 */
export class Transfers {
  private readonly items = new Map<string, Item>();
  private readonly expired: string[] = [];
  private readonly ttlMs: number;
  private timer: NodeJS.Timeout | null = null;
  private readonly log: (line: string) => void;
  private ready = false;

  constructor(private readonly o: TransfersOptions) {
    this.ttlMs = o.ttlMs ?? TRANSFER_TTL_MS;
    this.log = o.log ?? (() => {});
  }

  /** Каталог переносов: 0700; первый раз — вычистить остатки прошлого воплощения хоста и завести просрочку. */
  private ensureDir(): void {
    if (this.ready) return;
    this.ready = true;
    mkdirSync(this.o.dir, { recursive: true, mode: 0o700 });
    try { chmodSync(this.o.dir, 0o700); } catch { /* некуда */ }
    for (const name of readdirSync(this.o.dir)) {
      if (/\.(jsonl|part|tmp)$/.test(name)) { try { unlinkSync(join(this.o.dir, name)); } catch { /* уже нет */ } }
    }
    // просроченные ручки и их файлы убираются не реже раза в ttl/4 (но не чаще раза в секунду) — диск не ждёт читателя
    this.timer = setInterval(() => this.sweep(), Math.max(1000, Math.floor(this.ttlMs / 4)));
    this.timer.unref?.();
  }

  get git(): GitRunner { return this.o.git ?? realGit; }
  /** Открытые ручки (диагностика). */
  size(): number { return this.items.size; }

  private room(): void {
    if (this.items.size >= TRANSFER_MAX) throw new Refusal('LIMIT', `открытых переносов не больше ${TRANSFER_MAX} — дождитесь конца или отпустите прежние`, { max: TRANSFER_MAX, open: this.items.size });
  }

  private get<T extends Item['kind']>(handle: string, kind: T): Extract<Item, { kind: T }> {
    const it = this.items.get(handle);
    if (!it) {
      if (this.expired.includes(handle)) throw new Refusal('HANDLE_EXPIRED', 'ручка переноса истекла — начните заново');
      throw new Refusal('HANDLE_UNKNOWN', 'ручки переноса нет: чужая, уже отпущена или другого рода');
    }
    if (it.kind !== kind) throw new Refusal('HANDLE_UNKNOWN', `ручка — ${it.kind === 'export' ? 'экспорта' : 'импорта'}, а не ${kind === 'export' ? 'экспорта' : 'импорта'}`);
    if (Date.now() > it.expiresAt) { this.drop(handle, 'expired'); throw new Refusal('HANDLE_EXPIRED', 'ручка переноса истекла — начните заново'); }
    return it as Extract<Item, { kind: T }>;
  }

  /** Снять ручку: файл удаляется; истёкшая помнится такой (читавший после таймаута получит HANDLE_EXPIRED, а не UNKNOWN). */
  private drop(handle: string, reason: 'expired' | 'gone'): void {
    const it = this.items.get(handle);
    if (!it) return;
    rmSync(it.file, { force: true });
    this.items.delete(handle);
    if (reason === 'expired') {
      this.expired.push(handle);
      if (this.expired.length > EXPIRED_REMEMBER) this.expired.shift();
    }
  }

  /** Хост останавливается (SIGTERM → host.close → driver.stop): файлы и каталог — прочь (каталога не было — нечего убирать). */
  clear(): void {
    if (this.timer !== null) { clearInterval(this.timer); this.timer = null; }
    for (const it of this.items.values()) rmSync(it.file, { force: true });
    this.items.clear();
    if (!this.ready) return;
    this.ready = false;
    try { rmSync(this.o.dir, { recursive: true, force: true }); } catch (err) { this.log(`[transfer] каталог переносов не убран: ${String((err as Error)?.message ?? err).slice(0, 120)}`); }
  }

  /** Истёкшие ручки: файлы и записи уходят (читавший их получит HANDLE_EXPIRED). */
  private sweep(): void {
    const now = Date.now();
    for (const [handle, it] of this.items) if (now > it.expiresAt) this.drop(handle, 'expired');
  }

  /* ───── экспорт ───── */

  /** Копия транскрипта источника под ручкой: размер и sha256 — цели для сверки после приёма. */
  async exportFile(src: string): Promise<{ handle: string; bytes: number; sha256: string }> {
    this.room();
    this.ensureDir();
    const handle = randomUUID();
    const file = join(this.o.dir, `${handle}.jsonl`);
    try {
      copyFileSync(src, file);
      privateFile(file);
      const bytes = statSync(file).size;
      if (bytes > TRANSFER_MAX_BYTES) { rmSync(file, { force: true }); throw new Refusal('LIMIT', `транскрипт ${Math.round(bytes / 2 ** 20)} МБ больше предела ${TRANSFER_MAX_BYTES / 2 ** 20} МБ`, { max: TRANSFER_MAX_BYTES, bytes }); }
      const sha256 = await sha256File(file);
      this.items.set(handle, { kind: 'export', file, bytes, sha256, expiresAt: Date.now() + this.ttlMs });
      return { handle, bytes, sha256 };
    } catch (err) {
      rmSync(file, { force: true });
      if (err instanceof Refusal) throw err;
      throw new Refusal('NO_TRANSCRIPT', `транскрипт не читается: ${src} (${String((err as Error)?.message ?? err).slice(0, 120)})`);
    }
  }

  /** Кусок файла ручки: base64; eof — это был последний байт. */
  read(handle: string, offset: number, length = TRANSFER_CHUNK_MAX): { data: string; offset: number; bytes: number; eof: boolean } {
    const it = this.get(handle, 'export');
    const fd = openSync(it.file, 'r');
    try {
      const size = fstatSync(fd).size;
      const n = Math.max(0, Math.min(length, size - offset));
      const buf = Buffer.allocUnsafe(n);
      if (n > 0) readSync(fd, buf, 0, n, offset);
      return { data: buf.toString('base64'), offset, bytes: size, eof: offset + n >= size };
    } catch (err) {
      throw new Refusal('HANDLE_UNKNOWN', `файл ручки не читается: ${String((err as Error)?.message ?? err).slice(0, 120)}`);
    } finally { closeSync(fd); }
  }

  /** Отпустить ручку экспорта (файл удаляется); чужой — false. */
  release(handle: string): boolean {
    const it = this.items.get(handle);
    if (!it || it.kind !== 'export') return false;
    this.drop(handle, 'gone');
    return true;
  }

  /* ───── импорт ───── */

  /** Начать приём: пустой файл под ручкой; bytes/sha256 — что должно прийти; meta — что запомнил begin о сеансе. */
  importFile<M>(bytes: number, sha256: string, meta: M): { handle: string } {
    this.room();
    this.ensureDir();
    const handle = randomUUID();
    const file = join(this.o.dir, `${handle}.part`);
    writeFileSync(file, '', { mode: 0o600 });
    this.items.set(handle, { kind: 'import', file, bytes, sha256, received: 0, expiresAt: Date.now() + this.ttlMs, meta });
    return { handle };
  }

  /** Кусок по порядку; больше chunkMax байт — BAD_REQUEST (base64 считает четверками: схема пускает ещё один байт), больше заявленного — SIZE_MISMATCH и ручка снята (начинать заново). */
  append(handle: string, chunk: Buffer): { received: number } {
    if (chunk.length > TRANSFER_CHUNK_MAX) throw new Refusal('BAD_REQUEST', `кусок ${chunk.length} байт больше ${TRANSFER_CHUNK_MAX}`, { max: TRANSFER_CHUNK_MAX, bytes: chunk.length });
    const it = this.get(handle, 'import');
    if (it.received + chunk.length > it.bytes) {
      this.drop(handle, 'gone');
      throw new Refusal('SIZE_MISMATCH', `лишние байты: заявлено ${it.bytes}, пришло ${it.received + chunk.length}`, { received: it.received, bytes: it.bytes });
    }
    appendFileSync(it.file, chunk, { mode: 0o600 });
    it.received += chunk.length;
    return { received: it.received };
  }

  /**
   * Файл принят целиком и сверен: путь и слова begin отдаются заводу сессии (файл убирает remove), ручка
   * снимается — повторный commit даст HANDLE_UNKNOWN. Мало байт — SIZE_MISMATCH, ручка жива (можно дослать);
   * сумма не сошлась — SHA256_MISMATCH, ручка снята.
   */
  async takeImport(handle: string): Promise<{ file: string; meta: unknown; remove: () => void }> {
    const it = this.get(handle, 'import');
    if (it.received !== it.bytes) throw new Refusal('SIZE_MISMATCH', `принято ${it.received} из ${it.bytes} байт — досланьте куски`, { received: it.received, bytes: it.bytes });
    const actual = await sha256File(it.file);
    if (actual !== it.sha256) {
      this.drop(handle, 'gone');
      throw new Refusal('SHA256_MISMATCH', 'контрольная сумма не совпала — передача повреждена, начните заново', { expected: it.sha256, actual });
    }
    this.items.delete(handle);
    return { file: it.file, meta: it.meta, remove: () => rmSync(it.file, { force: true }) };
  }

  /* ───── правки источника (git) ───── */

  /** HEAD папки; null — не git-репозиторий или без коммитов. */
  async headOf(cwd: string): Promise<string | null> {
    const r = await this.git(['-C', cwd, 'rev-parse', 'HEAD'], { timeoutMs: GIT_INFO_TIMEOUT_MS });
    return r.code === 0 && r.stdout.trim() !== '' ? r.stdout.trim() : null;
  }

  /** Слова источника о правках: HEAD, патч незакоммиченных (tracked, с binary), новые файлы вне git. */
  async stateOf(cwd: string): Promise<{ headCommit: string | null; patch: string | null; patchOmitted: boolean; untracked: string[] }> {
    const t = GIT_INFO_TIMEOUT_MS;
    const [head, diff, others] = await Promise.all([
      this.git(['-C', cwd, 'rev-parse', 'HEAD'], { timeoutMs: t }),
      this.git(['-C', cwd, 'diff', 'HEAD', '--binary'], { timeoutMs: t }),
      this.git(['-C', cwd, 'ls-files', '--others', '--exclude-standard'], { timeoutMs: t }),
    ]);
    const full = diff.code === 0 ? diff.stdout : '';
    return {
      headCommit: head.code === 0 && head.stdout.trim() !== '' ? head.stdout.trim() : null,
      patch: full.trim() !== '' && full.length <= TRANSFER_PATCH_MAX_CHARS ? full : null,
      patchOmitted: full.trim() !== '' && full.length > TRANSFER_PATCH_MAX_CHARS,
      untracked: others.code === 0 ? others.stdout.split(/\r?\n/).filter((l) => l.trim() !== '') : [],
    };
  }

  /** Патч — только на ту же базу: HEAD цели должен равняться baseCommit источника (расхождение веток ловим до применения). */
  async checkBase(cwd: string, patch: string | undefined, baseCommit: string | undefined): Promise<void> {
    if (patch === undefined) return;
    const here = await this.headOf(cwd);
    if (here === null || baseCommit === undefined || here !== baseCommit) {
      throw new Refusal('PATCH_BASE_MISMATCH', `ветки разошлись: источник на ${baseCommit?.slice(0, 7) ?? '—'}, здесь ${here?.slice(0, 7) ?? 'не git'} — правки не переношу`, { baseCommit: baseCommit ?? null, head: here });
    }
  }

  /** Применить патч: сначала git apply --check, потом apply (stdin). */
  async applyPatch(cwd: string, patch: string): Promise<void> {
    const check = await this.git(['-C', cwd, 'apply', '--check', '-'], { timeoutMs: GIT_INFO_TIMEOUT_MS, input: patch });
    if (check.code !== 0) throw new Refusal('PATCH_FAILED', `патч не ложится: ${gitTail(check) || 'git apply --check завершился с ошибкой'}`);
    const apply = await this.git(['-C', cwd, 'apply', '-'], { timeoutMs: GIT_INFO_TIMEOUT_MS, input: patch });
    if (apply.code !== 0) throw new Refusal('PATCH_FAILED', `патч не применился: ${gitTail(apply) || 'git apply завершился с ошибкой'}`);
  }
}

/** meta экспорта — те же слова, что старое окно читает из ответа v1 (ExportedSession.meta): имя, claudeSessionId, cwd, настройки. */
export type { ExportMeta };

/** Транскрипт одним куском (v1): читается целиком; тяжелее предела — FRAME_TOO_LARGE с подсказкой (кусками — v2). */
export const TRANSFER_V1_MAX_BYTES = 64 * 1024 * 1024;
export function readTranscriptWhole(file: string): string {
  let size: number;
  try { size = statSync(file).size; } catch (err) { throw new Refusal('NO_TRANSCRIPT', `транскрипт не читается: ${file} (${String((err as Error)?.message ?? err).slice(0, 120)})`); }
  if (size > TRANSFER_V1_MAX_BYTES) throw new Refusal('FRAME_TOO_LARGE', `транскрипт ${Math.round(size / 2 ** 20)} МБ не влезет в один кадр — перенесите кусками (cmd:session.export.begin/read/release)`, { bytes: size, max: TRANSFER_V1_MAX_BYTES });
  try { return readFileSync(file, 'utf8'); } catch (err) { throw new Refusal('NO_TRANSCRIPT', `транскрипт не читается: ${file} (${String((err as Error)?.message ?? err).slice(0, 120)})`); }
}

/** base64 куска → байты; не base64 — BAD_REQUEST (схема кадра отсекла очевидное, это — остаток). */
export function decodeChunk(data: string): Buffer {
  const buf = Buffer.from(data, 'base64');
  if (buf.length === 0 && data !== '') throw new Refusal('BAD_REQUEST', 'кусок — не base64');
  return buf;
}
