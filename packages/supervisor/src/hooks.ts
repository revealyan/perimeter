// Вебхук GitHub → сессия (23.12, владелец: «ssh канал подразумевает публичный ip, поэтому тут всё ок»; «ну тады
// делаем»). У беты supervisor слушает только 127.0.0.1 за ssh-туннелем (инвариант 6) — GitHub туда не достучится.
// Публичный адрес даёт установщик: Caddy на сервере (perimeter public <домен>) наружу выпускает ТОЛЬКО /hooks/* и
// проксирует их на этот слушатель (127.0.0.1:<PERIMETER_HOOKS_PORT>, по умолчанию 8797). Сторож на опросе (watchers.ts)
// остаётся запасным путём: событие workflow_run completed по тегу со сторожем завершает сторожа той же репликой.
//   POST /hooks/github — только; всё остальное 404. Подпись X-Hub-Signature-256 = HMAC-SHA256(тело, секрет) — иначе 401;
//   секрет — ~/.perimeter/hooks.json (0600), показывается один раз (cmd:hooks.subscribe / rotateSecret); файла нет —
//   слушатель «пустой»: 404 на всё. Replay — по X-GitHub-Delivery (память на 10 мин): повтор не даёт второй реплики.
//   События → internal-реплика в подписанную сессию (manager.send …, { internal: true }) — она будит сессию:
//   ping · workflow_run (completed → итог прогона: джобы, аннотации — общий разбор с сторожем, github.ts) · push ·
//   release (published) · issues / pull_request (opened · closed · assigned · commented).
// Слушатель не знает свой публичный адрес (PERIMETER_PUBLIC_ORIGIN — домен Caddy): url для окна даёт установщик
// переменной PERIMETER_HOOKS_URL (https://<домен>/hooks/github) или окно командой subscribe.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { HOOK_EVENTS_DEFAULT, type GithubHook, type GithubHookWithSecret, type HookEvent, type ReleaseNote } from '@perimeter/protocol';
import type { SessionManager } from './session/manager.js';
import { ApiFailure, RateLimited, RELEASE_WORKFLOW, clipText, fmtSize, githubApi, isObj, releaseRepo, releaseUrl, runOutcome, str, type GitHubApi, type GhRun, type RunOutcome } from './github.js';
import type { ReleaseWatchers } from './watchers.js';

/** Порт слушателя по умолчанию (PERIMETER_HOOKS_PORT; установщик пишет его в юнит службы). */
export const HOOKS_PORT_DEFAULT = 8797;
/** Память delivery-идов: GitHub повторяет доставку, если не получил 2xx, до 3 дней — но дубли приходят в минуты. */
export const HOOKS_REPLAY_MS = 10 * 60_000;
/** Тело вебхука больше — 413 (push с сотней коммитов ≈ 100 КБ; запас — на merge-коммиты с файлами). */
export const HOOKS_BODY_MAX = 2 * 1024 * 1024;
/** Коммитов в реплике push — не больше. */
const PUSH_COMMITS_MAX = 10;
/** Текст комментария в реплике — не длиннее. */
const COMMENT_MAX = 500;
/** Реплика целиком — как у сторожа. */
const REPLY_MAX = 8 * 1024;
/** Запросов в минуту с одного адреса (за Caddy — X-Forwarded-For) сверх подписи: защита от заливки перед проверкой HMAC. */
const RATE_PER_MINUTE = 120;

export type HookResult<T> = { ok: true; value: T } | { ok: false; code: 'SESSION_NOT_FOUND' | 'HOOKS_BAD_URL' | 'HOOKS_NOT_CONFIGURED'; error: string };

/** Порт слушателя из env: PERIMETER_HOOKS_PORT (число 1..65535), иначе 8797; '0' — ephemeral (только для тестов/стенда). */
export function hooksPortOf(env: Record<string, string | undefined> = process.env): number {
  const v = env['PERIMETER_HOOKS_PORT'];
  if (v === undefined || v === '') return HOOKS_PORT_DEFAULT;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : HOOKS_PORT_DEFAULT;
}

/** Адрес вебхука, каким его видит GitHub: https://<домен>/hooks/github — только https (или http на 127.0.0.1 — стенд), без пробелов. */
export function validHookUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return (x.protocol === 'https:' || (x.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(x.hostname))) && u === u.trim() && !/\s/.test(u);
  } catch { return false; }
}

/** Секрет подписи: 32 байта base64url (43 знака [A-Za-z0-9_-]) — GitHub принимает его как есть. */
export function newHookSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** Подпись запроса: `X-Hub-Signature-256: sha256=<hex>` = HMAC-SHA256(тело, секрет); сравнение — постоянное время. */
export function signatureOk(secret: string, body: Buffer, header: string | string[] | undefined): boolean {
  if (typeof header !== 'string') return false;
  const m = /^sha256=([0-9a-f]{64})$/.exec(header.trim().toLowerCase());
  if (!m) return false;
  const expect = createHmac('sha256', secret).update(body).digest();
  const got = Buffer.from(m[1]!, 'hex');
  return expect.length === got.length && timingSafeEqual(expect, got);
}

/** Подпись для тестов/стенда (тот же вид, что шлёт GitHub). */
export function signHookBody(secret: string, body: string | Buffer): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/** Форма файла ~/.perimeter/hooks.json. */
interface HookFile {
  version: 1;
  github: {
    secret: string;
    events: HookEvent[];
    sessionId?: string;
    createdAt: number;
    pingedAt?: number;
    /** адрес, каким его передали (окно/установщик) — пока нет PERIMETER_HOOKS_URL службы */
    url?: string;
  };
}

export interface HookDeps {
  manager: SessionManager;
  /** ~/.perimeter/hooks.json (0600): подписка и секрет переживают рестарт; нет — в памяти (тесты, демо-сервер) */
  file?: string;
  /** порт слушателя (только 127.0.0.1); нет — PERIMETER_HOOKS_PORT, иначе 8797. Занят — не поднимается, строка в журнал */
  port?: number;
  /** адрес вебхука для ответов (PERIMETER_HOOKS_URL службы: даёт установщик); нет — пусто, пока окно не скажет */
  url?: string;
  /** сторожа релизов: событие workflow_run completed по тегу со сторожем завершает его той же репликой */
  watchers?: Pick<ReleaseWatchers, 'get' | 'finishExternal' | 'repoName'>;
  /** API GitHub — джобы и аннотации по workflow_run; нет — настоящий (тесты — поддельный) */
  api?: GitHubApi;
  /** репозиторий «свой» (прогон release.yml по тегу — это релиз); нет — releaseRepo() */
  repo?: string;
  now?: () => number;
  log?: (line: string) => void;
  /** память delivery-идов; нет — 10 мин */
  replayMs?: number;
}

export class GitHubHooks {
  private cfg: HookFile['github'] | null = null;
  private server: Server | null = null;
  private boundPort: number | null = null;
  private readonly deliveries = new Map<string, number>();
  private readonly rate = new Map<string, { count: number; at: number }>();
  private readonly file: string | undefined;
  private readonly envUrl: string;
  private readonly port: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly replayMs: number;
  private readonly api: GitHubApi;
  private readonly ownRepo: string;

  constructor(private readonly deps: HookDeps) {
    this.log = deps.log ?? ((l) => console.log(l));
    this.file = deps.file;
    this.envUrl = (deps.url ?? process.env['PERIMETER_HOOKS_URL'] ?? '').trim();
    this.port = deps.port ?? hooksPortOf();
    this.now = deps.now ?? (() => Date.now());
    this.replayMs = deps.replayMs ?? HOOKS_REPLAY_MS;
    this.api = deps.api ?? githubApi();
    this.ownRepo = deps.repo ?? deps.watchers?.repoName ?? releaseRepo();
    this.load();
  }

  // ─── подписка ─────────────────────────────────────────────────────────────

  /** Вид подписки для клиента: без секрета; url — переменная службы (установщик), иначе переданный окном. null — подписки нет. */
  get(): GithubHook | null {
    const c = this.cfg;
    if (!c) return null;
    return this.view(c);
  }

  /** Слушатель поднят и на каком порту (null — порт занят или ещё не стартовал). */
  get listening(): number | null { return this.boundPort; }

  /** Файл есть и секрет в нём есть (перенесено после рестарта), окно ещё не видело секрет — так и скажем: secretConfigured. */
  get configured(): boolean { return this.cfg !== null; }

  /**
   * Подписать сессию на события: регистрирует в hooks.json, создаёт секрет, если его ещё не было (тогда вернёт его —
   * единственный раз). events — какие (нет — все); url — адрес вебхука от окна (нет — переменная службы, иначе прежний).
   * Повторный вызов другой сессией переводит подписку на неё (подписка одна на сервер).
   */
  subscribe(sessionId: string, events?: HookEvent[], url?: string): HookResult<{ github: GithubHook | GithubHookWithSecret; created: boolean }> {
    if (url !== undefined && url !== '' && !validHookUrl(url)) return { ok: false, code: 'HOOKS_BAD_URL', error: `адрес вебхука «${url}» не годится: нужен https://<домен>/hooks/github` };
    const session = this.deps.manager.get(sessionId);
    if (!session) return { ok: false, code: 'SESSION_NOT_FOUND', error: `нет сессии ${sessionId}` };
    const now = this.now();
    if (this.cfg === null) {
      this.cfg = { secret: newHookSecret(), events: events ?? [...HOOK_EVENTS_DEFAULT], sessionId, createdAt: now, ...(url ? { url } : {}) };
      this.persist();
      this.log(`[hooks] подписка создана для сессии «${session.name}»: ${this.cfg.events.join(', ')}${this.boundPort === null ? '' : ` · слушатель 127.0.0.1:${this.boundPort}`}`);
      return { ok: true, value: { github: { ...this.view(this.cfg), secret: this.cfg.secret }, created: true } };
    }
    this.cfg = { ...this.cfg, sessionId, events: events ?? this.cfg.events, ...(url ? { url } : {}) };
    this.persist();
    this.log(`[hooks] подписка обновлена для сессии «${session.name}»: ${this.cfg.events.join(', ')}`);
    return { ok: true, value: { github: this.view(this.cfg), created: false } };
  }

  /** Отписать: подписка и секрет удалены, слушатель снова «пустой» (404). Прежний вид — или null, если подписки не было. */
  unsubscribe(): GithubHook | null {
    const prev = this.cfg;
    if (prev === null) return null;
    this.cfg = null;
    this.persist();
    this.deliveries.clear();
    this.log('[hooks] подписка снята — слушатель отвечает 404');
    return this.view(prev);
  }

  /** Новый секрет: старый перестаёт действовать сразу. Секрет — единственный раз в ответе. */
  rotateSecret(): HookResult<GithubHookWithSecret> {
    if (this.cfg === null) return { ok: false, code: 'HOOKS_NOT_CONFIGURED', error: 'подписки нет — сначала подпишите сессию (cmd:hooks.subscribe)' };
    this.cfg = { ...this.cfg, secret: newHookSecret() };
    this.persist();
    this.deliveries.clear();
    this.log('[hooks] секрет вебхука сменён');
    return { ok: true, value: { ...this.view(this.cfg), secret: this.cfg.secret } };
  }

  // ─── слушатель ────────────────────────────────────────────────────────────

  /** Поднять http-слушатель на 127.0.0.1:<порт>. → порт; null — порт занят (строка в журнал, supervisor живёт дальше). */
  start(): Promise<number | null> {
    return new Promise((resolve) => {
      const server = createServer((req, res) => { void this.route(req, res); });
      server.on('error', (err: NodeJS.ErrnoException) => {
        this.server = null;
        this.boundPort = null;
        if (err.code === 'EADDRINUSE') this.log(`[hooks] порт ${this.port} занят — слушатель вебхуков не поднят (вебхук GitHub не доставится; PERIMETER_HOOKS_PORT — другой порт)`);
        else this.log(`[hooks] слушатель не поднялся (${String(err.message).slice(0, 160)})`);
        resolve(null);
      });
      server.listen(this.port, '127.0.0.1', () => {
        const addr = server.address();
        this.server = server;
        this.boundPort = typeof addr === 'object' && addr !== null ? addr.port : this.port;
        this.log(`[hooks] слушатель вебхуков: 127.0.0.1:${this.boundPort} (POST /hooks/github${this.cfg ? '' : ' · подписки нет — 404'})`);
        resolve(this.boundPort);
      });
    });
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.boundPort = null;
    if (!s) return;
    await new Promise<void>((resolve) => { s.close(() => resolve()); s.closeAllConnections?.(); });
  }

  /** Один запрос (настойчиво вызывают тесты и стенд): только POST /hooks/github; без подписки — 404 на всё. */
  async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: Record<string, unknown>): void => {
      if (res.headersSent) return;
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const path = (req.url ?? '').split('?')[0];
    // «пустой» слушатель: подписки нет — как будто здесь ничего и нет; с подпиской — только POST /hooks/github
    if (this.cfg === null || path !== '/hooks/github') { send(404, { error: 'not found' }); return; }
    if (req.method !== 'POST') { send(405, { error: 'method not allowed' }); return; }
    // заливка до проверки подписи: не больше RATE_PER_MINUTE запросов в минуту с адреса (X-Forwarded-For ставит Caddy)
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0]!.trim();
    if (!this.allowRate(ip)) { send(429, { error: 'too many requests' }); return; }
    const body = await this.readBody(req);
    if (body === null) { send(413, { error: 'payload too large' }); return; }
    if (!signatureOk(this.cfg.secret, body, req.headers['x-hub-signature-256'])) { send(401, { error: 'bad signature' }); return; }
    const delivery = typeof req.headers['x-github-delivery'] === 'string' ? req.headers['x-github-delivery'] : undefined;
    if (delivery && this.seenDelivery(delivery)) { this.log(`[hooks] доставка ${delivery} повторена — пропускаю`); send(200, { ok: true, duplicate: true }); return; }
    const event = typeof req.headers['x-github-event'] === 'string' ? req.headers['x-github-event'] : '';
    if (event === '') { send(400, { error: 'no X-GitHub-Event' }); return; }
    let payload: unknown;
    try { payload = JSON.parse(body.toString('utf8')); } catch { send(400, { error: 'bad json' }); return; }
    // GitHub ждёт быстрый 2xx — разбор (джобы по API) идёт после ответа
    send(200, { ok: true });
    void this.deliver(event, payload).catch((err) => this.log(`[hooks] событие ${event}: разбор упал (${String((err as Error)?.message ?? err).slice(0, 200)})`));
  }

  // ─── события → реплики ────────────────────────────────────────────────────

  /** Разобрать событие и отправить реплику. Возвращает текст (тесты) или null — событие не для реплики. */
  async deliver(event: string, payload: unknown): Promise<string | null> {
    const c = this.cfg;
    if (c === null || !isObj(payload)) return null;
    const repoFull = str(isObj(payload['repository']) ? payload['repository']['full_name'] : '');
    const repo = repoFull || this.ownRepo;
    const repoUrl = `https://github.com/${repo}`;
    if (event === 'ping') {
      this.notePing();
      const hook = isObj(payload['hook']) ? payload['hook'] : {};
      return this.reply(c, `[github · ping]\nGitHub ping — вебхук доставлен: ${repo}${str(hook['name']) ? ` («${str(hook['name'])}»)` : ''}\n${repoUrl}/settings/hooks`);
    }
    if (!c.events.includes(event as HookEvent) && event !== 'issue_comment') return null;
    if (event === 'issue_comment' && !c.events.includes(isObj(payload['issue']) && isObj(payload['issue']['pull_request']) ? 'pull_request' : 'issues')) return null;
    switch (event) {
      case 'push': return this.reply(c, pushText(payload, repo));
      case 'release': {
        if (str(payload['action']) !== 'published') return null;
        const rel = isObj(payload['release']) ? payload['release'] : {};
        const tag = str(rel['tag_name']);
        const author = isObj(rel['author']) ? str(rel['author']['login']) : '';
        const assets = Array.isArray(rel['assets']) ? rel['assets'].filter(isObj) : [];
        const url = str(rel['html_url']) || (tag ? releaseUrl(repo, tag) : repoUrl);
        const lines = [`[github · релиз ${tag || '?'} · опубликован]`];
        lines.push(`${tag}${str(rel['name']) && rel['name'] !== tag ? ` «${str(rel['name'])}»` : ''} — ${author ? `@${author}` : 'релиз'}${rel['prerelease'] === true ? ' (пре-релиз)' : ''}: ${assets.length ? `ассеты: ${assets.map((a) => `${str(a['name'])} · ${fmtSize(Number(a['size']) || 0)}`).join('; ')}` : 'без ассетов'}`);
        lines.push(url);
        return this.reply(c, clipText(lines.join('\n'), REPLY_MAX), tag ? { tag, url, ok: true } : undefined);
      }
      case 'workflow_run': return this.workflowRun(payload, repo, c);
      case 'issues':
      case 'pull_request': {
        const isPr = event === 'pull_request';
        const action = str(payload['action']);
        if (!['opened', 'closed', 'assigned', 'reopened'].includes(action)) return null;
        // issues → payload.issue, pull_request → payload.pull_request
        const key = isPr ? 'pull_request' : 'issue';
        const item: unknown = payload[key];
        const o: Record<string, unknown> = isObj(item) ? item : {};
        return this.reply(c, issueText(isPr, action, o, payload, repo));
      }
      case 'issue_comment': {
        if (str(payload['action']) !== 'created') return null;
        const issue = isObj(payload['issue']) ? payload['issue'] : {};
        const isPr = isObj(issue['pull_request']);
        const cmt = isObj(payload['comment']) ? payload['comment'] : {};
        const author = isObj(cmt['user']) ? str(cmt['user']['login']) : '';
        const n = Number(issue['number']) || 0;
        return this.reply(c, clipText(`[github · ${isPr ? 'pull_request' : 'issues'} · #${n} · commented]\n@${author}: ${clipText(str(cmt['body']), COMMENT_MAX)}\n${str(issue['html_url']) || repoUrl}`, REPLY_MAX));
      }
      default: return null;
    }
  }

  /** workflow_run completed: прогон release.yml по тегу — итог прогона общим разбором (джобы, аннотации); сторож тега — завершить той же репликой. */
  private async workflowRun(payload: Record<string, unknown>, repo: string, c: NonNullable<HookFile['github']>): Promise<string | null> {
    const run = (isObj(payload['workflow_run']) ? payload['workflow_run'] : {}) as unknown as GhRun & { name?: string; display_title?: string };
    if (str(payload['action']) !== 'completed') return null;
    const tag = str(run.head_branch);
    const url = str(run.html_url) || (run.id ? `https://github.com/${repo}/actions/runs/${run.id}` : `https://github.com/${repo}/actions`);
    const conclusion = str(run.conclusion) || str(run.status) || 'completed';
    const isRelease = str(run.name) === RELEASE_WORKFLOW || /^v\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$/.test(tag);
    if (!isRelease) {
      // прочий workflow (test-windows и т. п.) — одной строкой
      return this.reply(c, `[github · workflow_run · ${str(run.name) || 'workflow'} · ${conclusion}]\n${str(run.display_title ?? run.name) || 'прогон'} на ${tag || str(run.head_branch) || '?'}: ${conclusion}\n${url}`);
    }
    let outcome: RunOutcome;
    try { outcome = await runOutcome(this.api, repo, run, { tag, source: 'github' }); }
    catch (err) { outcome = this.outcomeFallback(tag, conclusion, url, err); }
    // сторож тега жив: его сессия просила итог — реплика уйдёт туда и сторож снимется (мгновенный путь вместо опроса)
    if (this.deps.watchers && tag && this.deps.watchers.get(tag) && this.deps.watchers.finishExternal(tag, outcome, run.id)) return outcome.text;
    return this.reply(c, outcome.text, { tag, url: releaseUrl(repo, tag), ok: outcome.state === 'success' });
  }

  private outcomeFallback(tag: string, conclusion: string, url: string, err: unknown): { state: 'success' | 'failure' | 'cancelled'; text: string; detail: string } {
    const why = err instanceof RateLimited ? 'лимит API GitHub — джобы и аннотации недоступны' : err instanceof ApiFailure ? `API ${err.status}` : 'API недоступен — джобы и аннотации неизвестны';
    const ok = conclusion === 'success';
    return { state: ok ? 'success' : conclusion === 'cancelled' ? 'cancelled' : 'failure', text: `[github · релиз ${tag} · ${ok ? 'собран' : conclusion === 'cancelled' ? 'отменён' : 'провал'}]\n${tag}: ${conclusion} (${why})\n${url}`, detail: conclusion };
  }

  /** Реплика в подписанную сессию (и разбудит её); сессии нет — в журнал. Возвращает текст. */
  private reply(c: NonNullable<HookFile['github']>, text: string, release?: ReleaseNote): string {
    const session = c.sessionId ? this.deps.manager.get(c.sessionId) : undefined;
    if (!session) { this.log(`[hooks] реплика без сессии — в журнал:\n${text}`); return text; }
    try {
      this.deps.manager.send(c.sessionId!, text, undefined, { internal: true, ...(release ? { release } : {}) });
      this.log(`[hooks] реплика в сессию «${session.name}»: ${text.split('\n')[0]}`);
    } catch (err) {
      this.log(`[hooks] реплика не ушла (${String((err as Error)?.message ?? err).slice(0, 160)}) — в журнал:\n${text}`);
    }
    return text;
  }

  /** ping от GitHub: время — в hooks.json (окно показывает «GitHub доставлял ping в 12:03»). */
  notePing(): void {
    if (this.cfg === null) return;
    this.cfg = { ...this.cfg, pingedAt: this.now() };
    this.persist();
  }

  // ─── запрос: тело, повторы, темп ──────────────────────────────────────────

  private readBody(req: IncomingMessage): Promise<Buffer | null> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      req.on('data', (d: Buffer) => {
        if (done) return;
        size += d.length;
        // сверх лимита: остальное не копим (читаем и выбрасываем) — клиент получит 413, а не обрыв
        if (size > HOOKS_BODY_MAX) { done = true; chunks.length = 0; resolve(null); req.resume(); return; }
        chunks.push(d);
      });
      req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
      req.on('error', () => { if (!done) { done = true; resolve(null); } });
    });
  }

  private seenDelivery(id: string): boolean {
    const now = this.now();
    for (const [k, exp] of this.deliveries) if (exp <= now) this.deliveries.delete(k);
    if (this.deliveries.has(id)) return true;
    this.deliveries.set(id, now + this.replayMs);
    if (this.deliveries.size > 5000) this.deliveries.delete(this.deliveries.keys().next().value as string);
    return false;
  }

  private allowRate(ip: string): boolean {
    const now = this.now();
    const key = ip || '?';
    const r = this.rate.get(key);
    if (!r || now - r.at >= 60_000) {
      if (this.rate.size > 1000) for (const [k, v] of this.rate) if (now - v.at >= 60_000) this.rate.delete(k);
      this.rate.set(key, { count: 1, at: now });
      return true;
    }
    r.count += 1;
    return r.count <= RATE_PER_MINUTE;
  }

  // ─── файл ──────────────────────────────────────────────────────────────────

  private view(c: NonNullable<HookFile['github']>): GithubHook {
    return {
      url: this.envUrl || c.url || '',
      events: [...c.events],
      secretConfigured: typeof c.secret === 'string' && c.secret !== '',
      ...(c.sessionId ? { sessionId: c.sessionId } : {}),
      ...(c.pingedAt !== undefined ? { pingedAt: c.pingedAt } : {}),
    };
  }

  /** Файл — атомарно и 0600 (в нём секрет); отписка — файл удалён. */
  private persist(): void {
    if (!this.file) return;
    try {
      if (this.cfg === null) { rmSync(this.file, { force: true }); return; }
      mkdirSync(dirname(this.file), { recursive: true });
      const data: HookFile = { version: 1, github: this.cfg };
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      this.log(`[hooks] ${this.file} не записан (${String((err as Error)?.message ?? err).slice(0, 120)})`);
    }
  }

  private load(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<HookFile>;
      const g = parsed.github;
      if (parsed.version !== 1 || !isObj(g) || typeof g['secret'] !== 'string' || g['secret'] === '' || !Array.isArray(g['events'])) throw new Error('не той формы');
      this.cfg = {
        secret: g['secret'], events: g['events'].filter((e): e is HookEvent => typeof e === 'string' && HOOK_EVENTS_DEFAULT.includes(e as HookEvent)), createdAt: typeof g['createdAt'] === 'number' ? g['createdAt'] : this.now(),
        ...(typeof g['sessionId'] === 'string' ? { sessionId: g['sessionId'] } : {}), ...(typeof g['pingedAt'] === 'number' ? { pingedAt: g['pingedAt'] } : {}), ...(typeof g['url'] === 'string' && g['url'] ? { url: g['url'] } : {}),
      };
      this.log(`[hooks] подписка прочитана: ${this.cfg.events.join(', ')}${this.cfg.sessionId ? ` · сессия ${this.cfg.sessionId}` : ' · без сессии'}`);
    } catch (err) {
      this.log(`[hooks] ${this.file} не прочитан (${String((err as Error)?.message ?? err).slice(0, 120)}) — подписки нет, слушатель пуст`);
    }
  }
}

// ─── тексты реплик ──────────────────────────────────────────────────────────

const firstLine = (s: string): string => { const t = s.replace(/\r\n/g, '\n'); const i = t.indexOf('\n'); return (i === -1 ? t : t.slice(0, i)).trim(); };
const plural = (n: number, one: string, few: string, many: string): string => { const m10 = n % 10; const m100 = n % 100; return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many; };

/** push: ветка (коммиты) или тег. */
export function pushText(payload: Record<string, unknown>, repo: string): string {
  const ref = str(payload['ref']);
  const pusher = isObj(payload['pusher']) ? str(payload['pusher']['name']) || str(payload['pusher']['login']) : '';
  const repoUrl = `https://github.com/${repo}`;
  const m = /^refs\/(heads|tags)\/(.+)$/.exec(ref);
  if (!m) return `[github · push · ${ref}]\n${pusher}: ${ref}\n${repoUrl}`;
  const kind = m[1] ?? '';
  const name = m[2] ?? '';
  if (kind === 'tags') {
    return `[github · push · тег ${name}]\nТег ${name} ${payload['deleted'] === true ? 'удалён' : 'создан'}${pusher ? ` — ${pusher}` : ''}\n${repoUrl}/releases/tag/${encodeURIComponent(name)}`;
  }
  if (payload['deleted'] === true) return `[github · push · ${name}]\nВетка ${name} удалена${pusher ? ` — ${pusher}` : ''}\n${repoUrl}`;
  const commits = (Array.isArray(payload['commits']) ? payload['commits'].filter(isObj) : []);
  const n = Number(payload['size']) || commits.length;
  const authorOf = (c: Record<string, unknown>): string => { const a = isObj(c['author']) ? str(c['author']['name']) || str(c['author']['username']) : ''; return a ? ` (${a})` : ''; };
  const lines = [`[github · push · ${name}]`];
  lines.push(`${n} ${plural(n, 'коммит', 'коммита', 'коммитов')}${pusher ? ` от ${pusher}` : ''}:`);
  for (const c of commits.slice(0, PUSH_COMMITS_MAX)) lines.push(`- ${str(c['id']).slice(0, 7)} ${clipText(firstLine(str(c['message'])), 160)}${authorOf(c)}`);
  if (commits.length > PUSH_COMMITS_MAX) lines.push(`…ещё ${commits.length - PUSH_COMMITS_MAX}`);
  if (commits.length === 0 && isObj(payload['head_commit'])) lines.push(`- ${str(payload['head_commit']['id']).slice(0, 7)} ${clipText(firstLine(str(payload['head_commit']['message'])), 160)}`);
  lines.push(str(payload['compare']) || `${repoUrl}/commits/${encodeURIComponent(name)}`);
  return clipText(lines.join('\n'), REPLY_MAX);
}

/** issues / pull_request: opened · closed (PR: влит) · assigned · reopened. */
export function issueText(isPr: boolean, action: string, o: Record<string, unknown>, payload: Record<string, unknown>, repo: string): string {
  const kind = isPr ? 'pull_request' : 'issues';
  const n = Number(o['number']) || 0;
  const user = isObj(o['user']) ? str(o['user']['login']) : '';
  const url = str(o['html_url']) || `https://github.com/${repo}/${isPr ? 'pull' : 'issues'}/${n}`;
  let what = action;
  if (isPr && action === 'closed') what = o['merged'] === true ? 'влит' : 'closed';
  if (action === 'assigned') what = `assigned → ${isObj(payload['assignee']) ? `@${str(payload['assignee']['login'])}` : ''}`;
  const target = isPr && isObj(o['base']) && isObj(o['head']) ? ` (${str(o['head']['ref'])} → ${str(o['base']['ref'])})` : '';
  return clipText(`[github · ${kind} · #${n} · ${what}]\n#${n} ${clipText(str(o['title']), 200)}${target} — ${user ? `@${user}` : '?'}\n${url}`, REPLY_MAX);
}
