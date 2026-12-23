// Сторожа релизов (23.12, просьба владельца: «всё делаем в v1»). Слежение за релизным прогоном тега живёт в
// supervisor'е, а не в сессии агента: переживает рестарт supervisor'а (~/.perimeter/watchers.json) и смерть сессии
// (дважды за сутки relwatch.py в сессии умирал вместе с её процессом, итог релиза смотрели руками). Итог — internal-реплика
// в сессию, которая попросила (как итог воркера делегирования: manager.send …, { internal: true }) — она же будит сессию.
// Опрос публичного API GitHub (supervisor слушает только 127.0.0.1 за ssh-туннелем — инвариант 6, вебхуков нет):
//   actions/workflows/release.yml/runs?branch=<tag> → run по тегу (и sha, если указан), пока status != completed;
//   по завершении — runs/<id>/jobs, для упавших — check-runs/<job_id>/annotations (до 10, с диффами Expected/Received),
//   releases/tags/<tag> — ассеты. Лимит без токена — 60 запросов/час: один сторож ≈ 15–20 запросов за релиз (опрос
//   раз в минуту, пока идёт), несколько тегов — интервал 90 с; 403/429 — отступ до сброса часа (x-ratelimit-reset).
// Сессии нет (удалена) — сторож заканчивает молча, итог — в журнал сервера. GITHUB_TOKEN окружения — только лимиты,
// в лог не пишется.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ReleaseNote, ReleaseWatch } from '@perimeter/protocol';
import type { SessionManager } from './session/manager.js';

/** Опрос одного сторожа. */
export const WATCH_POLL_MS = 60_000;
/** Несколько сторожей: реже — уложиться в 60 запросов/час без токена (3 сторожа × 90 с ≈ 40 запросов/час + итоги). */
export const WATCH_POLL_MS_MANY = 90_000;
/** Дольше часа прогон не завершился (или не появился) — «не дождался», сторож снят: лимит API не бесконечный. */
export const WATCH_MAX_MS = 60 * 60_000;
/** 403/429 без заголовка сброса — отступ на 5 минут. */
export const WATCH_RATE_RETRY_MS = 5 * 60_000;
/** Одновременно (каждый — запрос в минуту-полторы). */
export const WATCH_LIMIT = 5;
/** Аннотаций упавших джобов в реплике — не больше (остальное — в Actions). */
export const WATCH_ANNOTATION_MAX = 10;
/** Реплика целиком — не длиннее (кадр и лента окну). */
export const WATCH_REPLY_MAX = 8 * 1024;
export const GITHUB_API = 'https://api.github.com';
/** Файл workflow релиза беты (тег v* → release.yml). */
export const RELEASE_WORKFLOW = 'release.yml';
/** Репозиторий по умолчанию — как scripts/relwatch.py; на сервере сборка без package.json проекта. */
export const DEFAULT_REPO = 'revealyan/perimeter';
/** Первый опрос после рестарта — по очереди с таким шагом (не залпом). */
const RESUME_STAGGER_MS = 1500;
/** Один запрос к API — не дольше. */
const REQUEST_TIMEOUT_MS = 20_000;

export function releaseUrl(repo: string, tag: string): string {
  return `https://github.com/${repo}/releases/tag/${tag}`;
}
function runUrl(repo: string, runId: number): string {
  return `https://github.com/${repo}/actions/runs/${runId}`;
}

/** `git+https://github.com/owner/repo.git` | `https://github.com/owner/repo` | `ssh://git@github.com/owner/repo.git` | `owner/repo` → `owner/repo`; иначе null. */
export function repoOfUrl(url: string | undefined): string | null {
  if (!url) return null;
  const m = /(?:github\.com[:/]|^)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * Репозиторий релизов: PERIMETER_RELEASE_REPO (`owner/repo` или url) → `repository.url` в package.json приложения
 * (путь даёт startSupervisor: запуск из исходников; сборка сервера — один файл, package.json проекта при ней нет) →
 * по умолчанию — репозиторий Perimeter, как в relwatch.py.
 */
export function releaseRepo(appPackageJson?: string): string {
  const env = process.env['PERIMETER_RELEASE_REPO'];
  const fromEnv = repoOfUrl(env) ?? (env && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env) ? env : null);
  if (fromEnv) return fromEnv;
  if (appPackageJson && existsSync(appPackageJson)) {
    try {
      const pkg = JSON.parse(readFileSync(appPackageJson, 'utf8')) as { repository?: string | { url?: string } };
      const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
      const repo = repoOfUrl(url);
      if (repo) return repo;
    } catch { /* битый — умолчание */ }
  }
  return DEFAULT_REPO;
}

export interface WatchFetchResponse {
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
  headers: { get(name: string): string | null };
}
export type WatchFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<WatchFetchResponse>;

/** Ответ API, который ждёт разбор: статус, тело, заголовки (Headers настоящего fetch или словарь фейка). */
export interface ApiResponse {
  status: number;
  body: unknown;
  header(name: string): string | null;
}

/** 403/429 — лимит API: сторож отступает до retryAt. */
export class RateLimited extends Error {
  constructor(readonly retryAt: number, message: string) { super(message); }
}
/** Другой отказ API (сеть, 5xx, 404 не там, где ждали): сторож попробует в следующий опрос. */
export class ApiFailure extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Зависимости сторожей — всё уже есть в startSupervisor; в тестах подменяется API (fetchImpl + baseUrl) и часы. */
export interface WatchDeps {
  manager: SessionManager;
  /** файл ~/.perimeter/watchers.json (0600): сторожа переживают рестарт supervisor'а; нет — в памяти */
  file?: string;
  /** `owner/repo`; нет — releaseRepo() */
  repo?: string;
  /** корень API; нет — api.github.com (тесты — локальный http-сервер) */
  baseUrl?: string;
  fetchImpl?: WatchFetch;
  /** токен для лимитов (GITHUB_TOKEN окружения supervisor'а); в лог не пишется */
  token?: string;
  /** интервал опроса; нет — 60 с (90 с при нескольких сторожах) */
  pollMs?: number;
  /** false — опрос только по pollNow (тесты): таймеров нет */
  autoPoll?: boolean;
  now?: () => number;
  /** сторож изменился → event:watch клиентам (ставит WssServer) */
  onChange?: (w: ReleaseWatch) => void;
  log?: (line: string) => void;
}

/** Запись в файле: чем продолжить после рестарта. */
interface SavedWatch { id: string; tag: string; sessionId: string; sha?: string; createdAt: number; runId?: number }
interface WatchFile { version: 1; watches: SavedWatch[] }

type Watch = ReleaseWatch;
type StartResult = { ok: true; watch: ReleaseWatch; existing: boolean } | { ok: false; code: 'SESSION_NOT_FOUND' | 'WATCH_EXISTS' | 'WATCH_LIMIT'; error: string };

interface GhRun { id: number; head_branch?: string; head_sha?: string; name?: string; status?: string; conclusion?: string | null; created_at?: string; run_started_at?: string | null; html_url?: string }
interface GhStep { name?: string; status?: string; conclusion?: string | null; number?: number }
interface GhJob { id: number; name?: string; status?: string; conclusion?: string | null; started_at?: string | null; completed_at?: string | null; steps?: GhStep[]; html_url?: string }
interface GhAnnotation { annotation_level?: string; message?: string; title?: string | null; path?: string | null; start_line?: number | null; raw_details?: string | null }
interface GhAsset { name?: string; size?: number; browser_download_url?: string }
interface GhRelease { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: GhAsset[]; html_url?: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Массив из ответа API: только объекты, как T. */
const objs = <T>(v: unknown): T[] => (Array.isArray(v) ? v.filter(isObj) : []) as unknown as T[];
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** «96,2 МБ» / «96 МБ» / «48 КБ» / «1,2 ГБ» / «512 Б» (от 100 МБ — целое, без лишнего «,0»). */
export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} КБ`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, '').replace('.', ',')} МБ`;
  const gb = mb / 1024;
  return `${(gb >= 100 ? Math.round(gb) : gb.toFixed(2).replace(/\.?0+$/, '')).toString().replace('.', ',')} ГБ`;
}

/** «12 мин» / «1 ч 03 мин» по времени хода прогона. */
function elapsedLabel(fromIso: string | undefined, now: number): string {
  const from = fromIso ? Date.parse(fromIso) : NaN;
  if (!Number.isFinite(from)) return 'идёт';
  const m = Math.max(0, Math.round((now - from) / 60_000));
  return m < 60 ? `идёт ${m} мин` : `идёт ${Math.floor(m / 60)} ч ${String(m % 60).padStart(2, '0')} мин`;
}

const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 5);

/** Обрезать текст до limit с честной пометкой. */
export function clipText(s: string, limit: number): string {
  const one = s.replace(/\r\n/g, '\n').trim();
  return one.length <= limit ? one : `${one.slice(0, limit)}…[обрезано, всего ${one.length} знаков]`;
}

export class ReleaseWatchers {
  private readonly watches = new Map<string, Watch>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inflight = new Set<string>();
  private readonly file: string | undefined;
  private readonly repo: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: WatchFetch;
  private readonly token: string | undefined;
  private readonly pollMs: number;
  private readonly autoPoll: boolean;
  private readonly now: () => number;
  private readonly listeners: Array<(w: ReleaseWatch) => void> = [];
  private readonly log: (line: string) => void;
  private stopped = false;

  constructor(private readonly deps: WatchDeps) {
    this.log = deps.log ?? ((l) => console.log(l));
    this.file = deps.file;
    this.repo = deps.repo ?? releaseRepo();
    this.baseUrl = (deps.baseUrl ?? GITHUB_API).replace(/\/+$/, '');
    this.fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init) as unknown as Promise<WatchFetchResponse>);
    // токен — только для заголовка Authorization: всё вне печатного ASCII (битое значение) заголовок не примет — без токена
    const token = deps.token !== undefined ? deps.token : process.env['GITHUB_TOKEN'];
    this.token = token && /^[\x21-\x7e]+$/.test(token) ? token : undefined;
    if (token && this.token === undefined) this.log('[watch] GITHUB_TOKEN не печатаемых символов — опрос без токена');
    this.pollMs = deps.pollMs ?? WATCH_POLL_MS;
    this.autoPoll = deps.autoPoll !== false;
    this.now = deps.now ?? (() => Date.now());
    if (deps.onChange) this.listeners.push(deps.onChange);
  }

  /** Подписаться на изменения сторожей (WssServer → event:watch клиентам). */
  onChange(fn: (w: ReleaseWatch) => void): void {
    this.listeners.push(fn);
  }

  /** Сторожа сейчас (по порядку постановки). */
  list(): ReleaseWatch[] {
    return [...this.watches.values()].map((w) => ({ ...w })).sort((a, b) => a.createdAt - b.createdAt);
  }

  get(tag: string): ReleaseWatch | undefined {
    const w = this.watches.get(tag);
    return w ? { ...w } : undefined;
  }

  /**
   * Следить за тегом: одна реплика на тег — повторный запрос той же сессии даёт того же сторожа (existing), чужой —
   * WATCH_EXISTS. Первый опрос — сразу (готовый релиз отвечает репликой через секунду).
   */
  start(tag: string, sessionId: string, sha?: string): StartResult {
    const now = this.now();
    const have = this.watches.get(tag);
    if (have) {
      if (have.sessionId === sessionId) return { ok: true, watch: { ...have }, existing: true };
      const other = this.deps.manager.get(have.sessionId);
      return { ok: false, code: 'WATCH_EXISTS', error: `за тегом ${tag} уже следит сессия «${other?.name ?? have.sessionId}» — итог придёт туда` };
    }
    if (!this.deps.manager.get(sessionId)) return { ok: false, code: 'SESSION_NOT_FOUND', error: `нет сессии ${sessionId}` };
    if (this.watches.size >= WATCH_LIMIT) return { ok: false, code: 'WATCH_LIMIT', error: `сторожей больше ${WATCH_LIMIT}: ${[...this.watches.keys()].join(', ')}` };
    const watch: Watch = {
      id: randomUUID(), tag, sessionId, ...(sha !== undefined ? { sha } : {}), state: 'queued', createdAt: now, updatedAt: now,
      detail: 'прогона ещё нет',
    };
    this.watches.set(tag, watch);
    this.persist();
    this.changed(watch);
    this.log(`[watch] ${tag}: слежу для сессии «${this.deps.manager.get(sessionId)?.name ?? sessionId}»`);
    if (this.autoPoll) void this.poll(tag);
    return { ok: true, watch: { ...watch }, existing: false };
  }

  /** Снять сторожа: итог в сессию не придёт. Сторожа не было — null. */
  stop(tag: string): ReleaseWatch | null {
    const w = this.watches.get(tag);
    if (!w) return null;
    this.watches.delete(tag);
    this.clearTimer(tag);
    this.persist();
    const final: Watch = { ...w, state: 'stopped', updatedAt: this.now(), detail: 'снят командой' };
    this.changed(final);
    this.log(`[watch] ${tag}: снят (${w.detail ?? w.state})`);
    return { ...final };
  }

  /** Поднять сторожей из файла после рестарта: продолжают с того же тега и сессии. Вернуло — сколько. */
  resume(): number {
    const saved = this.load();
    saved.forEach((s, i) => {
      if (this.watches.has(s.tag)) return;
      const watch: Watch = {
        id: s.id, tag: s.tag, sessionId: s.sessionId, ...(s.sha !== undefined ? { sha: s.sha } : {}), state: 'queued',
        createdAt: s.createdAt, updatedAt: this.now(), ...(s.runId !== undefined ? { runId: s.runId } : {}),
        detail: 'после рестарта supervisor — продолжаю',
      };
      this.watches.set(s.tag, watch);
      if (!this.autoPoll) return;
      const timer = setTimeout(() => { this.timers.delete(s.tag); void this.poll(s.tag); }, i * RESUME_STAGGER_MS);
      (timer as { unref?: () => void }).unref?.();
      this.timers.set(s.tag, timer);
    });
    if (saved.length > 0) this.log(`[watch] после рестарта продолжаю: ${saved.map((s) => s.tag).join(', ')}`);
    return saved.length;
  }

  /** Остановка supervisor'а: таймеры сняты, файл — как есть (продолжит следующий процесс). */
  stopAll(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /** Опросить сейчас (тесты; в работе — по таймеру). */
  async pollNow(tag: string): Promise<void> {
    await this.poll(tag);
  }

  // ─── опрос ─────────────────────────────────────────────────────────────────

  private schedule(tag: string, delayMs: number): void {
    this.clearTimer(tag);
    if (this.stopped || !this.autoPoll) return;
    const timer = setTimeout(() => { this.timers.delete(tag); void this.poll(tag); }, Math.max(50, delayMs));
    (timer as { unref?: () => void }).unref?.(); // фон: не держим процесс supervisor'а ради опроса
    this.timers.set(tag, timer);
  }

  private clearTimer(tag: string): void {
    const t = this.timers.get(tag);
    if (t) clearTimeout(t);
    this.timers.delete(tag);
  }

  /** Интервал до следующего опроса: один сторож — pollMs; несколько — 90 с (тестам с собственным pollMs — ×1,5). */
  intervalMs(): number {
    if (this.watches.size <= 1) return this.pollMs;
    return this.deps.pollMs === undefined ? WATCH_POLL_MS_MANY : Math.round(this.pollMs * 1.5);
  }

  private patch(w: Watch, patch: Partial<Watch>): void {
    const next = { ...w, ...patch, updatedAt: this.now() };
    this.watches.set(w.tag, next);
    if (patch.runId !== undefined && patch.runId !== w.runId) this.persist();
    this.changed(next);
  }

  private changed(w: Watch): void {
    for (const fn of this.listeners) {
      try { fn({ ...w }); } catch { /* клиент уйдёт — событие не повод падать */ }
    }
  }

  private async poll(tag: string): Promise<void> {
    const w = this.watches.get(tag);
    if (!w || this.stopped) return;
    if (this.inflight.has(tag)) return;
    const now = this.now();
    // сессию удалили — молча заканчиваем (итога некому вручить; API не тратим)
    const session = this.deps.manager.get(w.sessionId);
    if (!session) { this.finish(w, 'stopped', null, 'сессия удалена'); return; }
    if (w.retryAt !== undefined && now < w.retryAt) { this.schedule(tag, w.retryAt - now); return; }
    this.inflight.add(tag);
    try {
      const runs = await this.api(`/repos/${this.repo}/actions/workflows/${RELEASE_WORKFLOW}/runs?branch=${encodeURIComponent(tag)}&per_page=20`);
      const list = objs<GhRun>(isObj(runs.body) ? runs.body['workflow_runs'] : undefined);
      const run = list.find((r) => r.head_branch === tag && (w.sha === undefined || r.head_sha === w.sha));
      if (!run) {
        if (now - w.createdAt >= WATCH_MAX_MS) { this.finish(w, 'not-found', `за час не увидел прогона ${RELEASE_WORKFLOW} по тегу ${tag} — проверь в Actions`, 'за час не увидел прогона'); return; }
        this.patch(w, { state: 'queued', detail: 'прогона ещё нет' });
        this.schedule(tag, this.intervalMs());
        return;
      }
      if (run.status !== 'completed') {
        if (now - w.createdAt >= WATCH_MAX_MS) { this.finish(w, 'not-found', `прогон идёт дольше часа (${run.status}) — дальше смотри сам: ${runUrl(this.repo, run.id)}`, 'прогон дольше часа', run.id); return; }
        this.patch(w, { state: 'running', runId: run.id, detail: elapsedLabel(run.run_started_at ?? run.created_at, now), conclusion: undefined });
        this.schedule(tag, this.intervalMs());
        return;
      }
      const outcome = await this.collect(w, run);
      this.finish(w, outcome.state, outcome.text, outcome.detail, run.id);
    } catch (err) {
      if (err instanceof RateLimited) {
        this.patch(w, { state: 'rate-limited', retryAt: err.retryAt, detail: `лимит API — до ${clock(err.retryAt)}` });
        this.log(`[watch] ${tag}: лимит API (${err.message}) — отступил до ${clock(err.retryAt)}`);
        this.schedule(tag, Math.max(1000, err.retryAt - this.now()));
      } else {
        // ApiFailure: HTTP-статус словами (а статус 0 — отказ до сети, всё сообщение); прочее — текст исключения
        const what = err instanceof ApiFailure ? (err.status > 0 ? `API ${err.status}` : err.message.slice(0, 160)) : String((err as Error)?.message ?? err).slice(0, 160);
        this.log(`[watch] ${tag}: ${what} — повторю через опрос`);
        this.patch(w, { detail: `API: ${what.slice(0, 120)}` });
        this.schedule(tag, this.intervalMs());
      }
    } finally {
      this.inflight.delete(tag);
    }
  }

  /** Завершение: сторож снят, реплика — в сессию (нет сессии — в журнал), файл перезаписан, событие — клиентам. */
  private finish(w: Watch, state: Watch['state'], text: string | null, detail: string | undefined, runId?: number): void {
    this.watches.delete(w.tag);
    this.clearTimer(w.tag);
    this.persist();
    // итог сторожа — клиентам сперва (список честен к моменту, когда реплика разбудит агента), затем — реплика
    this.changed({ ...w, state, updatedAt: this.now(), detail, ...(runId !== undefined ? { runId } : {}), retryAt: undefined });
    const session = this.deps.manager.get(w.sessionId);
    if (text === null) {
      this.log(`[watch] ${w.tag}: ${detail ?? 'закончен'}`);
    } else if (!session) {
      this.log(`[watch] ${w.tag}: сессии ${w.sessionId} нет — итог в журнал:\n${text}`);
    } else {
      try {
        const ok = state === 'success';
        const release: ReleaseNote = { tag: w.tag, url: releaseUrl(this.repo, w.tag), ok };
        this.deps.manager.send(w.sessionId, text, undefined, { internal: true, release });
        this.log(`[watch] ${w.tag}: ${ok ? 'собран' : 'провал'} — итог в сессию «${session.name}»`);
      } catch (err) {
        this.log(`[watch] ${w.tag}: реплика не ушла (${String((err as Error)?.message ?? err).slice(0, 160)}) — итог в журнал:\n${text}`);
      }
    }
  }

  // ─── итог прогона: джобы, аннотации, ассеты ────────────────────────────────

  private async collect(w: Watch, run: GhRun): Promise<{ state: Watch['state']; text: string; detail: string }> {
    const jobsRes = await this.api(`/repos/${this.repo}/actions/runs/${run.id}/jobs?per_page=50`);
    const jobs = objs<GhJob>(isObj(jobsRes.body) ? jobsRes.body['jobs'] : undefined);
    const byName = (re: RegExp): GhJob | undefined => jobs.find((j) => re.test(str(j.name).toLowerCase()));
    const win = byName(/win/);
    const mac = byName(/^mac|macos|darwin/);
    const release = byName(/release|публикац|релиз/);
    const winOk = win?.conclusion === 'success';
    const releaseOk = release?.conclusion === 'success';
    const failed = jobs.filter((j) => j.conclusion !== null && j.conclusion !== undefined && j.conclusion !== 'success' && j.conclusion !== 'skipped');
    const conclusion = str(run.conclusion);

    // аннотации упавших джобов (до WATCH_ANNOTATION_MAX, сперва failure), с диффами Expected/Received — «БЛОК:» из ci-annotations
    const notes: Array<{ job: string; level: string; where: string; text: string }> = [];
    let annotationsFailed = false;
    for (const job of failed.slice(0, 4)) {
      if (notes.length >= WATCH_ANNOTATION_MAX) break;
      let anns: GhAnnotation[] = [];
      try {
        const res = await this.api(`/repos/${this.repo}/check-runs/${job.id}/annotations?per_page=50`);
        anns = objs<GhAnnotation>(res.body);
      } catch (err) {
        if (err instanceof RateLimited) throw err;
        annotationsFailed = true; // 403 «нужен токен» на некоторых джобах — без аннотаций, но с итогом
        continue;
      }
      for (const a of anns) {
        const msg = clipText(str(a.message), 1500);
        if (msg === '') continue;
        const where = [str(a.path).replace(/^.*[\\/]perimeter[\\/]/, ''), a.start_line ? `:${a.start_line}` : ''].join('');
        notes.push({ job: str(job.name), level: str(a.annotation_level) || 'notice', where, text: msg });
      }
    }
    notes.sort((a, b) => (a.level === 'failure' ? 0 : 1) - (b.level === 'failure' ? 0 : 1));

    // мак: раннер не выдан — словами (джоб отменён до шагов либо аннотации GitHub о runner/capacity)
    const macNotes = notes.filter((n) => n.job === str(mac?.name));
    const macText = `${macNotes.map((n) => n.text).join('\n')} ${str(mac?.conclusion)}`;
    const macNotAcquired = mac !== undefined && mac.conclusion !== 'success' && mac.conclusion !== 'skipped'
      && (/not acquired by Runner|capacity constraints|runner of type/i.test(macText)
        || (mac.conclusion === 'cancelled' && !(mac.steps ?? []).some((s) => s.conclusion === 'success' || s.conclusion === 'failure')));

    const ok = winOk && releaseOk;
    const head = `[сторож · релиз ${w.tag} · ${ok ? 'собран' : conclusion === 'cancelled' ? 'отменён' : 'провал'}]`;
    const lines: string[] = [head];

    if (ok) {
      // ассеты — из релиза; релиз в API ещё не виден (fresh publish) — так и скажем
      let assets: GhAsset[] | null = null;
      try {
        const rel = await this.api(`/repos/${this.repo}/releases/tags/${encodeURIComponent(w.tag)}`);
        if (rel.status === 200 && isObj(rel.body)) assets = objs<GhAsset>(rel.body['assets']);
      } catch (err) {
        if (err instanceof RateLimited) throw err;
        assets = null;
      }
      lines.push(`${w.tag} собран: windows ✓${mac === undefined ? '' : mac.conclusion === 'success' ? ' mac ✓' : macNotAcquired ? ' mac: раннер не выдан' : ` mac: ${str(mac.conclusion)}`}`);
      lines.push(assets === null
        ? 'ассеты: релиз в API ещё не виден — страница обновится через минуту'
        : `ассеты: ${assets.map((a) => `${str(a.name)} · ${fmtSize(num(a.size) ?? 0)}`).join('; ') || 'нет'}`);
      if (macNotAcquired) lines.push('mac: раннер не выдан — джоб отменён после ожидания в очереди; «Re-run failed jobs» на прогоне дособирает mac-файлы в тот же релиз');
      // прочие упавшие джобы при собранном релизе (npm и т. п.) — строкой, чтобы не потерять
      const others = failed.filter((j) => j !== mac);
      if (others.length > 0) lines.push(`также: ${others.map((j) => `${str(j.name)}: ${str(j.conclusion)}`).join(' · ')}`);
      lines.push(releaseUrl(this.repo, w.tag));
      const detail = `windows ✓${macNotAcquired ? ' · mac: раннер не выдан' : mac?.conclusion === 'success' ? ' · mac ✓' : ''}`;
      return { state: 'success', text: clipText(lines.join('\n'), WATCH_REPLY_MAX), detail };
    }

    // провал: по джобам словами, шаг упавшего, аннотации
    const jobLine = jobs.map((j) => `${str(j.name)}: ${j.conclusion === 'cancelled' && j === mac && macNotAcquired ? 'раннер не выдан' : str(j.conclusion ?? j.status)}`).join(' · ');
    lines.push(`${w.tag}: ${conclusion || str(run.status)} · ${jobLine}`);
    for (const job of failed) {
      const step = (job.steps ?? []).find((s) => s.conclusion === 'failure' || s.conclusion === 'cancelled') ?? (job.steps ?? []).reverse().find((s) => s.conclusion === 'success' || s.conclusion === 'failure');
      const stepName = str(step?.name) !== '' ? str(step?.name) : (job.steps ?? []).length > 0 ? 'нет данных' : 'до шагов';
      if (job !== mac || !macNotAcquired) lines.push(`${str(job.name)} — шаг: ${stepName}`);
    }
    if (notes.length > 0) {
      lines.push(`аннотации (${Math.min(notes.length, WATCH_ANNOTATION_MAX)}):`);
      for (const n of notes.slice(0, WATCH_ANNOTATION_MAX)) lines.push(`- ${n.job}${n.where ? ` · ${n.where}` : ''}: ${n.text}`);
    } else if (annotationsFailed) {
      lines.push('аннотации: API не отдал (403 — нужна авторизация)');
    } else {
      lines.push('аннотаций нет');
    }
    lines.push(`аннотации и логи: ${runUrl(this.repo, run.id)}`);
    return { state: conclusion === 'cancelled' ? 'cancelled' : 'failure', text: clipText(lines.join('\n'), WATCH_REPLY_MAX), detail: `${conclusion || 'провал'}${failed.length ? ` · ${failed.map((j) => str(j.name)).join(', ')}` : ''}` };
  }

  // ─── API ───────────────────────────────────────────────────────────────────

  private async api(path: string): Promise<ApiResponse> {
    // в наборе тестов — только поддельный API: настоящий (лимит 60/час на машину) — лишь живому прогону с явного флага
    if (this.baseUrl === GITHUB_API && process.env['VITEST'] !== undefined && process.env['PERIMETER_WATCH_LIVE'] !== '1') {
      throw new ApiFailure(0, 'тесты не опрашивают настоящий API GitHub — задайте baseUrl (поддельный API) или PERIMETER_WATCH_LIVE=1 для живого прогона');
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        headers: {
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'perimeter-supervisor',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(this.token ? { 'Authorization': `Bearer ${this.token}` } : {}),
        },
        signal: ctrl.signal,
      });
      const text = await res.text();
      const header = (name: string): string | null => res.headers.get(name);
      if (res.status === 403 || res.status === 429) {
        const limited = res.status === 429 || header('x-ratelimit-remaining') === '0' || /rate limit/i.test(text);
        if (limited) throw new RateLimited(this.retryAtFrom(header, this.now()), `HTTP ${res.status} — лимит API GitHub`);
      }
      if (res.status >= 400) throw new ApiFailure(res.status, `HTTP ${res.status}: ${text.slice(0, 120)}`);
      let body: unknown = null;
      try { body = text === '' ? null : JSON.parse(text); } catch { body = null; }
      return { status: res.status, body, header };
    } finally {
      clearTimeout(timer);
    }
  }

  /** До какого момента отступать: x-ratelimit-reset (секунды) + запас; retry-after (секунды); иначе 5 минут. */
  private retryAtFrom(header: (name: string) => string | null, now: number): number {
    const reset = Number(header('x-ratelimit-reset'));
    if (Number.isFinite(reset) && reset > 0) return Math.max(now + 1000, reset * 1000 + 2000);
    const after = Number(header('retry-after'));
    if (Number.isFinite(after) && after > 0) return now + after * 1000;
    return now + WATCH_RATE_RETRY_MS;
  }

  // ─── файл ──────────────────────────────────────────────────────────────────

  private persist(): void {
    if (!this.file) return;
    const data: WatchFile = {
      version: 1,
      watches: this.list().map((w) => ({ id: w.id, tag: w.tag, sessionId: w.sessionId, ...(w.sha !== undefined ? { sha: w.sha } : {}), createdAt: w.createdAt, ...(w.runId !== undefined ? { runId: w.runId } : {}) })),
    };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      this.log(`[watch] ${this.file} не записан (${String((err as Error)?.message ?? err).slice(0, 120)})`);
    }
  }

  private load(): SavedWatch[] {
    if (!this.file || !existsSync(this.file)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<WatchFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.watches)) throw new Error('не той формы');
      return parsed.watches.filter((s) => typeof s?.id === 'string' && typeof s.tag === 'string' && typeof s.sessionId === 'string' && typeof s.createdAt === 'number');
    } catch (err) {
      this.log(`[watch] ${this.file} не прочитан (${String((err as Error)?.message ?? err).slice(0, 120)}) — сторожей после рестарта нет`);
      return [];
    }
  }
}
