// GitHub: общее для сторожа релизов (watchers.ts — опрос API) и вебхука (hooks.ts — событие workflow_run пришло
// само, но джобы и аннотации в событии нет — их спрашиваем тем же API). Разбор итога прогона один: «собран: windows ✓
// mac ✓, ассеты» или «провал: джобы, шаги, аннотации» — шапка зависит от источника ([сторож · релиз vX · исход] /
// [github · релиз vX · исход]), чтобы окно показало подпись записи и кнопку «Открыть релиз».
// Лимит без токена — 60 запросов/час: 403/429 — RateLimited с отступом до сброса. GITHUB_TOKEN — только в заголовок.

import { existsSync, readFileSync } from 'node:fs';

export const GITHUB_API = 'https://api.github.com';
/** Файл workflow релиза беты (тег v* → release.yml). */
export const RELEASE_WORKFLOW = 'release.yml';
/** Репозиторий по умолчанию — как scripts/relwatch.py; на сервере сборка без package.json проекта. */
export const DEFAULT_REPO = 'revealyan/perimeter';
/** Аннотаций упавших джобов в реплике — не больше (остальное — в Actions). */
export const ANNOTATION_MAX = 10;
/** Реплика целиком — не длиннее (кадр и лента окну). */
export const REPLY_MAX = 8 * 1024;
/** 403/429 без заголовка сброса — отступ на 5 минут. */
export const RATE_RETRY_MS = 5 * 60_000;
/** Один запрос к API — не дольше. */
const REQUEST_TIMEOUT_MS = 20_000;

export function releaseUrl(repo: string, tag: string): string {
  return `https://github.com/${repo}/releases/tag/${tag}`;
}
export function runUrl(repo: string, runId: number): string {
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

/** Один запрос к API по пути (`/repos/…`): бросает RateLimited / ApiFailure. */
export type GitHubApi = (path: string) => Promise<ApiResponse>;

/** 403/429 — лимит API: caller отступает до retryAt. */
export class RateLimited extends Error {
  constructor(readonly retryAt: number, message: string) { super(message); }
}
/** Другой отказ API (сеть, 5xx, 404 не там, где ждали): попробуем в следующий раз. */
export class ApiFailure extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** До какого момента отступать: x-ratelimit-reset (секунды) + запас; retry-after (секунды); иначе 5 минут. */
export function rateRetryAt(header: (name: string) => string | null, now: number): number {
  const reset = Number(header('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(now + 1000, reset * 1000 + 2000);
  const after = Number(header('retry-after'));
  if (Number.isFinite(after) && after > 0) return now + after * 1000;
  return now + RATE_RETRY_MS;
}

/**
 * Клиент API: заголовки, таймаут, лимиты. В наборе тестов — только поддельный API (baseUrl): настоящий (лимит
 * 60/час на машину) — лишь живому прогону с явного флага PERIMETER_WATCH_LIVE=1.
 */
export function githubApi(opts: { baseUrl?: string; fetchImpl?: WatchFetch; token?: string; now?: () => number } = {}): GitHubApi {
  const baseUrl = (opts.baseUrl ?? GITHUB_API).replace(/\/+$/, '');
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init) as unknown as Promise<WatchFetchResponse>);
  const now = opts.now ?? (() => Date.now());
  // токен — только для заголовка Authorization: всё вне печатного ASCII (битое значение) заголовок не примет — без токена
  const raw = opts.token !== undefined ? opts.token : process.env['GITHUB_TOKEN'];
  const token = raw && /^[\x21-\x7e]+$/.test(raw) ? raw : undefined;
  return async (path: string): Promise<ApiResponse> => {
    if (baseUrl === GITHUB_API && process.env['VITEST'] !== undefined && process.env['PERIMETER_WATCH_LIVE'] !== '1') {
      throw new ApiFailure(0, 'тесты не опрашивают настоящий API GitHub — задайте baseUrl (поддельный API) или PERIMETER_WATCH_LIVE=1 для живого прогона');
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${baseUrl}${path}`, {
        headers: {
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'perimeter-supervisor',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        },
        signal: ctrl.signal,
      });
      const text = await res.text();
      const header = (name: string): string | null => res.headers.get(name);
      if (res.status === 403 || res.status === 429) {
        const limited = res.status === 429 || header('x-ratelimit-remaining') === '0' || /rate limit/i.test(text);
        if (limited) throw new RateLimited(rateRetryAt(header, now()), `HTTP ${res.status} — лимит API GitHub`);
      }
      if (res.status >= 400) throw new ApiFailure(res.status, `HTTP ${res.status}: ${text.slice(0, 120)}`);
      let body: unknown = null;
      try { body = text === '' ? null : JSON.parse(text); } catch { body = null; }
      return { status: res.status, body, header };
    } finally {
      clearTimeout(timer);
    }
  };
}

// ─── формы ответа API ───────────────────────────────────────────────────────

export interface GhRun { id: number; head_branch?: string; head_sha?: string; name?: string; status?: string; conclusion?: string | null; created_at?: string; run_started_at?: string | null; html_url?: string }
export interface GhStep { name?: string; status?: string; conclusion?: string | null; number?: number }
export interface GhJob { id: number; name?: string; status?: string; conclusion?: string | null; started_at?: string | null; completed_at?: string | null; steps?: GhStep[]; html_url?: string }
export interface GhAnnotation { annotation_level?: string; message?: string; title?: string | null; path?: string | null; start_line?: number | null; raw_details?: string | null }
export interface GhAsset { name?: string; size?: number; browser_download_url?: string }
export interface GhRelease { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: GhAsset[]; html_url?: string }

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Массив из ответа API: только объекты, как T. */
export const objs = <T>(v: unknown): T[] => (Array.isArray(v) ? v.filter(isObj) : []) as unknown as T[];
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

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

/** Обрезать текст до limit с честной пометкой. */
export function clipText(s: string, limit: number): string {
  const one = s.replace(/\r\n/g, '\n').trim();
  return one.length <= limit ? one : `${one.slice(0, limit)}…[обрезано, всего ${one.length} знаков]`;
}

// ─── итог прогона ───────────────────────────────────────────────────────────

/** Чем закончился прогон и что сказать (state — как у сторожа: success | failure | cancelled). */
export interface RunOutcome { state: 'success' | 'failure' | 'cancelled'; text: string; detail: string }

/**
 * Итог завершённого прогона релизного workflow: джобы (`runs/<id>/jobs`), для упавших — аннотации
 * (`check-runs/<job_id>/annotations`, до ANNOTATION_MAX, сперва failure, с диффами Expected/Received из ci-annotations),
 * при успехе — ассеты релиза (`releases/tags/<tag>`; в API ещё не виден — так и скажем). Маки: раннер не выдан — словами.
 * Source — кто говорит: шапка `[<source> · релиз <tag> · собран|провал|отменён]` (окно узнаёт запись по ней).
 */
export async function runOutcome(api: GitHubApi, repo: string, run: GhRun, opts: { tag: string; source: string }): Promise<RunOutcome> {
  const { tag } = opts;
  const jobsRes = await api(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=50`);
  const jobs = objs<GhJob>(isObj(jobsRes.body) ? jobsRes.body['jobs'] : undefined);
  const byName = (re: RegExp): GhJob | undefined => jobs.find((j) => re.test(str(j.name).toLowerCase()));
  const win = byName(/win/);
  const mac = byName(/^mac|macos|darwin/);
  const release = byName(/release|публикац|релиз/);
  const winOk = win?.conclusion === 'success';
  const releaseOk = release?.conclusion === 'success';
  const failed = jobs.filter((j) => j.conclusion !== null && j.conclusion !== undefined && j.conclusion !== 'success' && j.conclusion !== 'skipped');
  const conclusion = str(run.conclusion);

  // аннотации упавших джобов (до ANNOTATION_MAX, сперва failure), с диффами Expected/Received — «БЛОК:» из ci-annotations
  const notes: Array<{ job: string; level: string; where: string; text: string }> = [];
  let annotationsFailed = false;
  for (const job of failed.slice(0, 4)) {
    if (notes.length >= ANNOTATION_MAX) break;
    let anns: GhAnnotation[] = [];
    try {
      const res = await api(`/repos/${repo}/check-runs/${job.id}/annotations?per_page=50`);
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
  const verdict = ok ? 'собран' : conclusion === 'cancelled' ? 'отменён' : 'провал';
  const lines: string[] = [`[${opts.source} · релиз ${tag} · ${verdict}]`];

  if (ok) {
    // ассеты — из релиза; релиз в API ещё не виден (fresh publish) — так и скажем
    let assets: GhAsset[] | null = null;
    try {
      const rel = await api(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
      if (rel.status === 200 && isObj(rel.body)) assets = objs<GhAsset>(rel.body['assets']);
    } catch (err) {
      if (err instanceof RateLimited) throw err;
      assets = null;
    }
    lines.push(`${tag} собран: windows ✓${mac === undefined ? '' : mac.conclusion === 'success' ? ' mac ✓' : macNotAcquired ? ' mac: раннер не выдан' : ` mac: ${str(mac.conclusion)}`}`);
    lines.push(assets === null
      ? 'ассеты: релиз в API ещё не виден — страница обновится через минуту'
      : `ассеты: ${assets.map((a) => `${str(a.name)} · ${fmtSize(num(a.size) ?? 0)}`).join('; ') || 'нет'}`);
    if (macNotAcquired) lines.push('mac: раннер не выдан — джоб отменён после ожидания в очереди; «Re-run failed jobs» на прогоне дособирает mac-файлы в тот же релиз');
    // прочие упавшие джобы при собранном релизе (npm и т. п.) — строкой, чтобы не потерять
    const others = failed.filter((j) => j !== mac);
    if (others.length > 0) lines.push(`также: ${others.map((j) => `${str(j.name)}: ${str(j.conclusion)}`).join(' · ')}`);
    lines.push(releaseUrl(repo, tag));
    const detail = `windows ✓${macNotAcquired ? ' · mac: раннер не выдан' : mac?.conclusion === 'success' ? ' · mac ✓' : ''}`;
    return { state: 'success', text: clipText(lines.join('\n'), REPLY_MAX), detail };
  }

  // провал: по джобам словами, шаг упавшего, аннотации
  const jobLine = jobs.map((j) => `${str(j.name)}: ${j.conclusion === 'cancelled' && j === mac && macNotAcquired ? 'раннер не выдан' : str(j.conclusion ?? j.status)}`).join(' · ');
  lines.push(`${tag}: ${conclusion || str(run.status)} · ${jobLine}`);
  for (const job of failed) {
    const step = (job.steps ?? []).find((s) => s.conclusion === 'failure' || s.conclusion === 'cancelled') ?? (job.steps ?? []).reverse().find((s) => s.conclusion === 'success' || s.conclusion === 'failure');
    const stepName = str(step?.name) !== '' ? str(step?.name) : (job.steps ?? []).length > 0 ? 'нет данных' : 'до шагов';
    if (job !== mac || !macNotAcquired) lines.push(`${str(job.name)} — шаг: ${stepName}`);
  }
  if (notes.length > 0) {
    lines.push(`аннотации (${Math.min(notes.length, ANNOTATION_MAX)}):`);
    for (const n of notes.slice(0, ANNOTATION_MAX)) lines.push(`- ${n.job}${n.where ? ` · ${n.where}` : ''}: ${n.text}`);
  } else if (annotationsFailed) {
    lines.push('аннотации: API не отдал (403 — нужна авторизация)');
  } else {
    lines.push('аннотаций нет');
  }
  lines.push(`аннотации и логи: ${runUrl(repo, run.id)}`);
  return { state: conclusion === 'cancelled' ? 'cancelled' : 'failure', text: clipText(lines.join('\n'), REPLY_MAX), detail: `${conclusion || 'провал'}${failed.length ? ` · ${failed.map((j) => str(j.name)).join(', ')}` : ''}` };
}

/** «идёт 12 мин» / «идёт 1 ч 03 мин» по времени хода прогона. */
export function elapsedLabel(fromIso: string | undefined, now: number): string {
  const from = fromIso ? Date.parse(fromIso) : NaN;
  if (!Number.isFinite(from)) return 'идёт';
  const m = Math.max(0, Math.round((now - from) / 60_000));
  return m < 60 ? `идёт ${m} мин` : `идёт ${Math.floor(m / 60)} ч ${String(m % 60).padStart(2, '0')} мин`;
}
