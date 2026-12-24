// Сторожа релизов (23.12, просьба владельца: «всё делаем в v1»). Слежение за релизным прогоном тега живёт в
// supervisor'е, а не в сессии агента: переживает рестарт supervisor'а (~/.perimeter/watchers.json) и смерть сессии
// (дважды за сутки relwatch.py в сессии умирал вместе с её процессом, итог релиза смотрели руками). Итог — internal-реплика
// в сессию, которая попросила (как итог воркера делегирования: manager.send …, { internal: true }) — она же будит сессию.
// Опрос публичного API GitHub (запасной путь — с 23.12 есть и вебхук, hooks.ts):
//   actions/workflows/release.yml/runs?branch=<tag> → run по тегу (и sha, если указан), пока status != completed;
//   по завершении — разбор итога общий с вебхуком (github.ts · runOutcome: джобы, аннотации упавших, ассеты).
//   Лимит без токена — 60 запросов/час: один сторож ≈ 15–20 запросов за релиз (опрос раз в минуту, пока идёт),
//   несколько тегов — интервал 90 с; 403/429 — отступ до сброса часа (x-ratelimit-reset).
// Сессии нет (удалена) — сторож заканчивает молча, итог — в журнал сервера. GITHUB_TOKEN окружения — только лимиты,
// в лог не пишется. Вебхук принёс итог раньше (workflow_run completed) — finishExternal снимает сторожа той же репликой.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ReleaseNote, ReleaseWatch } from '@perimeter/protocol';
import type { SessionManager } from './session/manager.js';
import {
  ANNOTATION_MAX, ApiFailure, GITHUB_API, RATE_RETRY_MS, RELEASE_WORKFLOW, REPLY_MAX, RateLimited,
  clipText, elapsedLabel, githubApi, isObj, objs, releaseRepo, releaseUrl, runOutcome, runUrl,
  type GhRun, type GitHubApi, type RunOutcome, type WatchFetch,
} from './github.js';

// публичные имена общего модуля — на прежнем месте (спеки, demo-server, index.ts)
export {
  ANNOTATION_MAX as WATCH_ANNOTATION_MAX, ApiFailure, DEFAULT_REPO, GITHUB_API, RateLimited, RELEASE_WORKFLOW, REPLY_MAX as WATCH_REPLY_MAX, RATE_RETRY_MS as WATCH_RATE_RETRY_MS,
  clipText, fmtSize, releaseRepo, releaseUrl, repoOfUrl, runUrl,
  type ApiResponse, type GhAnnotation, type GhAsset, type GhJob, type GhRelease, type GhRun, type WatchFetch, type WatchFetchResponse,
} from './github.js';

/** Опрос одного сторожа. */
export const WATCH_POLL_MS = 60_000;
/** Несколько сторожей: реже — уложиться в 60 запросов/час без токена (3 сторожа × 90 с ≈ 40 запросов/час + итоги). */
export const WATCH_POLL_MS_MANY = 90_000;
/** Дольше часа прогон не завершился (или не появился) — «не дождался», сторож снят: лимит API не бесконечный. */
export const WATCH_MAX_MS = 60 * 60_000;
/** Одновременно (каждый — запрос в минуту-полторы). */
export const WATCH_LIMIT = 5;
/** Первый опрос после рестарта — по очереди с таким шагом (не залпом). */
const RESUME_STAGGER_MS = 1500;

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

const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 5);

export class ReleaseWatchers {
  private readonly watches = new Map<string, Watch>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inflight = new Set<string>();
  private readonly file: string | undefined;
  private readonly repo: string;
  private readonly api: GitHubApi;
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
    const token = deps.token !== undefined ? deps.token : process.env['GITHUB_TOKEN'];
    if (token && !/^[\x21-\x7e]+$/.test(token)) this.log('[watch] GITHUB_TOKEN не печатаемых символов — опрос без токена');
    this.api = githubApi({ baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl, token: deps.token, now: deps.now });
    this.pollMs = deps.pollMs ?? WATCH_POLL_MS;
    this.autoPoll = deps.autoPoll !== false;
    this.now = deps.now ?? (() => Date.now());
    if (deps.onChange) this.listeners.push(deps.onChange);
  }

  /** Репозиторий, чьи прогоны смотрит сторож (вебхук сверяет с ним события workflow_run). */
  get repoName(): string { return this.repo; }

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

  /**
   * Итог пришёл вебхуком (workflow_run completed по этому тегу): сторожа тега снимаем и реплика уходит его сессии —
   * той, что просила слежение (как итог опроса). Сторожа нет — false: реплику отправляет сам вебхук (подписанной сессии).
   */
  finishExternal(tag: string, outcome: RunOutcome, runId?: number): boolean {
    const w = this.watches.get(tag);
    if (!w) return false;
    this.finish(w, outcome.state, outcome.text, outcome.detail, runId);
    this.log(`[watch] ${tag}: итог принёс вебхук — сторож снят`);
    return true;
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
    // тот же опрос с тем же результатом («прогона ещё нет») — не событие: иначе каждый опрос шлёт лишний event:watch
    // (в релизе 0.3.39 под windows-latest тест ждал [queued, success], а пришло [queued, queued, success])
    const same = next.state === w.state && next.detail === w.detail && next.conclusion === w.conclusion && next.retryAt === w.retryAt && next.runId === w.runId;
    if (!same) this.changed(next);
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
      const outcome = await runOutcome(this.api, this.repo, run, { tag: w.tag, source: 'сторож' });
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
