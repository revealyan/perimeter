// Команды аккаунтов в хосте движков (этап 3.5, ЭП-3 — паритет с бетой, supervisor/src/wss.ts · cmd:profile.*): добавить,
// править, удалить аккаунт, проверить ключ, войти в подписку Claude, выпустить токен подписки, список моделей, лимиты.
// Формы ответов и коды — беты, чтобы старое окно уровня 1 работало без переделок (кадры идут через dispatch хаба на обоих
// уровнях; права — по rightFor: чтение моделей/лимитов — read, остальное — admin). Данные — реестр data/profiles.json
// (ProfileStore: запись атомарно, чужие поля целы) и env-файлы data/profiles/<имя>.env (0600; ключ клиенту не уходит —
// только keyHint). Изменилось — всем клиентам event:profiles (host.broadcast); ход входа — event:profile.login; лимиты —
// event:usage. Сессии аккаунта знает драйвер (ProfileHostBridge): смена ключа гасит спокойные (следующее сообщение
// поднимет с новым env), лимит ответа — живым сразу, удаление аккаунта с сессиями — PROFILE_IN_USE.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { HostBroadcastEvent, ModelInfoFrame, ProfileInfoFrame, SessionState, UsageInfo } from '@perimeter/protocol';
import {
  LoginManager, accountsRoot, checkKey, checkToken, findOAuthToken, prepareAccountDir, removeAccountDirIfUnused,
  type KeyCheckResult, type LoginDeps, type LoginEvent,
} from './accounts.js';
import { accountKeyOf } from './mcpShared.js';
import { envFileText, gatewayHost, gatewayModels, isGatewayEnv, keyHint, keyVar, profileFromTemplate, randomSlug, slugify, usesKey, usesSubToken, KEY_TEMPLATES, type KeyTemplateId, type ProfilePatch } from './profiles.js';
import type { ProfileEnvs, ProfileStore } from './profiles.js';
import { Refusal } from './refusal.js';
import { isZaiHost, usageFromRateLimit } from './usage.js';

/**
 * Что сервису аккаунтов нужно от MCP (ЭП-5, mcpService.ts ставит себя после сборки хоста): новый аккаунт получает
 * общие серверы (и набор z.ai по шаблону), смена ключа — старый ключ в серверах заменяется новым. Секреты в лог не идут.
 */
export interface McpHooks {
  accountAdded(name: string, template?: string): void;
  keyChanged(name: string, oldKey: string, newKey: string): void;
}

/** Что сервису нужно от драйвера: сессии хоста (занятость аккаунта, перезапуск) и широковещательный кадр клиентам. */
export interface ProfileHostBridge {
  /** сессии хоста: id, профиль, состояние, усилие (для лимита ответа) */
  sessions(): Array<{ id: string; profile?: string; state: SessionState; effort?: string }>;
  /** остановить спокойную сессию (следующее сообщение поднимет её с новым окружением) */
  halt(id: string): Promise<void>;
  /** лимит ответа живой сессии (applyFlags); false — харнес не умеет */
  setOutputTokens(id: string, n: number | null): Promise<boolean>;
  /** кадр всем клиентам хаба (event:profiles / event:usage / event:profile.login) */
  broadcast(frame: HostBroadcastEvent): void;
  /**
   * тёплый процесс профиля (ЭП-6, пул) пересоздать: новый ключ, инструменты (tasks/nativeAgents) фиксируются на prewarm;
   * профиль добавлен — завести (если PERIMETER_POOL_PROFILES его покрывает), удалён — убрать. Пула нет — ничего.
   */
  resetWarm?(profile: string | undefined): void;
}

export interface ProfileServiceOptions {
  store: ProfileStore;
  envs: ProfileEnvs;
  /** мост к драйверу — ставится attach() при создании драйвера (сервис собирает host-main раньше) */
  bridge?: ProfileHostBridge;
  /** папка данных: accounts/ — папки входа новых аккаунтов */
  dataDir: string;
  /** общая папка Claude Code службы: из неё новый аккаунт получает симлинки общего (plugins, skills…) */
  sharedConfigDir: string;
  /** окружение процесса хоста — вход, пробы (без него процесс Claude Code не найдёт PATH/HOME) */
  baseEnv: Record<string, string>;
  /** вкладка браузера на сервере и бинарь Claude Code для входа (тесты подменяют) */
  login?: Partial<Omit<LoginDeps, 'emit'>>;
  /** проверка ключа мини-запросом и токена подписки через Claude Code (тесты подменяют) */
  checkKey?: typeof checkKey;
  checkToken?: (token: string) => Promise<KeyCheckResult>;
  /** список моделей аккаунта у провайдера / Claude Code (нет — MODELS_FAILED на refresh) */
  modelsFetcher?: (profile: string) => Promise<ModelInfoFrame[] | { models: ModelInfoFrame[]; from: 'provider' | 'claude-code' }>;
  /** лимиты аккаунта у источника (z.ai — квота; Claude — /usage); null — источник не ответил */
  usageFetcher?: (profile: string) => Promise<UsageInfo | null>;
  log?: (line: string) => void;
}

/** Папка Claude Code аккаунта входа (подписка в своей папке): CLAUDE_CONFIG_DIR из env, иначе общая папка службы. */
const configDirOf = (env: Record<string, string> | undefined, fallback: string): string => env?.['CLAUDE_CONFIG_DIR'] ?? fallback;

const plural = (n: number, one: string, few: string, many: string): string => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

export class ProfileService {
  private readonly logins: LoginManager;
  private readonly log: (line: string) => void;
  private bridge: ProfileHostBridge | undefined;
  /** вход аккаунтов-подписок (в памяти: проверяется при старте и после входа) */
  private readonly auth = new Map<string, { loggedIn: boolean; email?: string; plan?: string }>();
  /** последние известные лимиты по аккаунту (undefined — аккаунт службы) */
  private readonly usage = new Map<string | undefined, UsageInfo>();
  /** подписки, у которых /usage недоступен (вход токеном) — не поднимаем ради него Claude Code на каждый запрос */
  private readonly usageApiDead = new Set<string | undefined>();
  private readonly modelsInflight = new Map<string, Promise<void>>();

  constructor(private readonly o: ProfileServiceOptions) {
    this.log = o.log ?? (() => {});
    this.logins = new LoginManager({
      ...(o.login ?? {}),
      emit: (e) => this.send({ v: 1, ts: Date.now(), seq: 0, type: 'event:profile.login', ...e }),
    });
    this.bridge = o.bridge;
  }

  /** Мост к драйверу: сессии хоста, перезапуск, лимит ответа, широковещательный кадр (SessionDriver — при создании). */
  attach(bridge: ProfileHostBridge): void { this.bridge = bridge; }

  /** MCP (ЭП-5): сервис общих серверов — новый аккаунт и смена ключа уходят сюда (mcpService.ts ставит себя после сборки). */
  mcp: McpHooks | undefined;
  /** Кадр всем клиентам от смежного сервиса (event:mcp): тот же мост и накопитель тестов, что event:profiles. */
  broadcast(frame: HostBroadcastEvent): void { this.send(frame); }

  /** Реестр профилей (чтение по mtime): флаги запуска и env аккаунтов — драйверу для лимита ответа при смене усилия. */
  get envs(): ProfileEnvs { return this.o.envs; }
  /** Реестр профилей (запись). */
  get store(): ProfileStore { return this.o.store; }

  /** Менеджер входа (остановка хоста гасит идущие входы). */
  get loginManager(): LoginManager { return this.logins; }

  /** Кадр всем клиентам: моста нет (сервис без драйвера — тесты) — кадр в накопитель, иначе — хосту. */
  private send(frame: HostBroadcastEvent): void {
    if (this.bridge) this.bridge.broadcast(frame);
    else this.sent.push(frame);
  }
  /** Кадры, отправленные без моста (юнит-тесты сервиса без драйвера). */
  private readonly sent: HostBroadcastEvent[] = [];

  /** Папка Claude Code аккаунта: своя из env, иначе общая папка службы. */
  configDir(name: string | undefined): string { return configDirOf(this.o.envs.envFor(name), this.o.sharedConfigDir); }

  // ─── сведения для клиента ───

  /** Что уходит клиенту (ack профиля, event:profiles): запись реестра + сведения из env (ключ — только последние символы). */
  info(name: string): ProfileInfoFrame | undefined {
    const rec = this.o.envs.view(name);
    if (!rec) return undefined;
    const env = this.o.envs.envFor(name);
    const gateway = isGatewayEnv(env);
    const src = this.usageSource(env);
    const models = rec.models;
    const ot = rec.outputTokens;
    const a = this.auth.get(name);
    return {
      name: rec.name,
      ...(rec.displayName !== undefined ? { displayName: rec.displayName } : {}),
      ...(rec.description !== undefined ? { description: rec.description } : {}),
      ...(rec.model !== undefined ? { model: rec.model } : {}),
      ...(models !== undefined ? { models } : {}),
      modelsSource: rec.modelsAt !== undefined ? 'auto' : 'manual',
      ...(rec.modelsAt !== undefined ? { modelsAt: rec.modelsAt } : {}),
      ...(rec.modelsFrom !== undefined ? { modelsFrom: rec.modelsFrom } : {}),
      ultracode: this.o.envs.ultracodeAllowed(name),
      autoModeServer: env?.['CLAUDE_CODE_AUTO_MODE_SERVER'] !== '0',
      delegate: this.o.envs.delegateAllowed(name),
      nativeAgents: this.o.envs.nativeAgentsAllowed(name),
      ...(ot?.default !== undefined ? { maxOutput: ot.default } : {}),
      ...(ot?.high !== undefined ? { maxOutputHigh: ot.high } : {}),
      tasks: this.o.envs.tasksAllowed(name),
      effortFallback: gateway,
      compact: {},
      ...(rec.compactWindow !== undefined ? { compactWindow: rec.compactWindow } : {}),
      ...(src !== undefined ? { usageSource: src, usage: true } : {}),
      ...(keyHint(env) !== undefined ? { keyHint: keyHint(env)! } : {}),
      keyEditable: usesKey(env),
      ...(gatewayHost(env) !== undefined ? { gatewayHost: gatewayHost(env)! } : {}),
      ...(a !== undefined && (!usesKey(env) || usesSubToken(env)) ? { auth: a } : {}),
    };
  }

  infos(): ProfileInfoFrame[] { return this.o.envs.views().map((p) => this.info(p.name)).filter((x): x is ProfileInfoFrame => x !== undefined); }

  /** Откуда лимиты аккаунта: z.ai — квота GLM Coding Plan; claude — подписка (папка без ключа); ключ API/иной шлюз — нет. */
  usageSource(env: Record<string, string> | undefined): 'claude' | 'zai' | undefined {
    if (env === undefined) return undefined;
    if (isZaiHost(gatewayHost(env))) return 'zai';
    if (isGatewayEnv(env)) return undefined;
    if (env['ANTHROPIC_API_KEY'] !== undefined || env['ANTHROPIC_AUTH_TOKEN'] !== undefined) return undefined;
    return 'claude';
  }

  private broadcastProfiles(): void { this.send({ v: 1, ts: Date.now(), seq: 0, type: 'event:profiles', profiles: this.infos() }); }
  private broadcastUsage(profile: string | undefined, usage: UsageInfo): void {
    this.send({ v: 1, ts: Date.now(), seq: 0, type: 'event:usage', profile: profile ?? '', usage });
  }

  /** Лимиты подписки пришли с ответом API в сессии (rate_limit_event — driver.onRateLimit): копим и рассылаем. */
  onRateLimit(profile: string | undefined, info: unknown): void {
    const u = usageFromRateLimit(info);
    if (!u) return;
    this.usage.set(profile, u);
    this.broadcastUsage(profile, u);
  }

  /** Профили изменились вовне (установщик, руки) — клиентам свежий список; вызывается хостом по таймеру/после команд. */
  announce(): void { this.broadcastProfiles(); }

  // ─── модели ───

  /** Список моделей аккаунта у провайдера / Claude Code → в запись реестра → всем event:profiles. Повторный вызов ждёт идущий. */
  refreshModels(name: string): Promise<void> {
    const running = this.modelsInflight.get(name);
    if (running) return running;
    const fetcher = this.o.modelsFetcher;
    if (!fetcher) return Promise.reject(new Error('получение списка моделей на этом хосте не настроено'));
    const job = (async () => {
      const got = await fetcher(name);
      const { models: raw, from } = Array.isArray(got) ? { models: got, from: 'claude-code' as const } : got;
      // список Claude Code у шлюза — только модели, которые он подменяет на модели шлюза (иначе z.ai 1211 Unknown Model);
      // у провайдера id настоящие — как есть
      const models = from === 'claude-code' ? gatewayModels(this.o.envs.envFor(name), raw) : raw;
      this.o.store.setModels(name, models, from);
      this.broadcastProfiles();
    })().finally(() => this.modelsInflight.delete(name));
    this.modelsInflight.set(name, job);
    return job;
  }

  /** В фоне обновить устаревшие списки auto-аккаунтов (вызывает host-main после старта). */
  async refreshStaleModels(maxAgeMs: number): Promise<void> {
    if (!this.o.modelsFetcher) return;
    for (const p of this.o.envs.views()) {
      // ручной список (установщик, приложение, окно) без отметки времени — не трогаем; auto-список устарел или его нет — спросим
      if (p.models !== undefined && p.modelsAt === undefined) continue;
      if (p.modelsAt !== undefined && p.modelsAt >= Date.now() - maxAgeMs) continue;
      await this.refreshModels(p.name).catch((err: unknown) => this.log(`[models] ${p.name}: список моделей не получен — ${String((err as Error)?.message ?? err)}`));
    }
  }

  /** Проверить вход аккаунтов-подписок (`claude auth status`) — для «не вошёл · Войти» в UI (host-main после старта, после входа). */
  async refreshAuth(only?: string[]): Promise<void> {
    let changed = false;
    for (const name of only ?? this.o.envs.views().map((p) => p.name)) {
      const env = this.o.envs.envFor(name);
      if (usesKey(env) && !usesSubToken(env)) continue;
      try {
        const token: Record<string, string> = usesSubToken(env) ? { CLAUDE_CODE_OAUTH_TOKEN: env!['CLAUDE_CODE_OAUTH_TOKEN']! } : {};
        const st = await this.logins.status(this.configDir(name), token);
        this.auth.set(name, st);
        changed = true;
      } catch (err) { this.log(`[auth] ${name}: вход не проверен — ${String((err as Error)?.message ?? err)}`); }
    }
    if (changed) this.broadcastProfiles();
  }

  // ─── команды ───

  /** Исполнить cmd:profile.* (кадр уже проверен схемой хаба); отказ — Refusal с кодом беты. */
  async command(f: Record<string, unknown>): Promise<unknown> {
    switch (f['type']) {
      case 'cmd:profile.add': return this.add(f);
      case 'cmd:profile.update': return this.update(f);
      case 'cmd:profile.remove': return this.remove(f);
      case 'cmd:profile.check': return this.check(f);
      case 'cmd:profile.login.start': return this.loginStart(f);
      case 'cmd:profile.login.code': {
        try { this.logins.submitCode(String(f['loginId'] ?? ''), String(f['code'] ?? '')); return {}; }
        catch (err) { throw new Refusal('LOGIN_FAILED', String((err as Error).message ?? err)); }
      }
      case 'cmd:profile.login.cancel': { await this.logins.cancel(String(f['loginId'] ?? '')); return {}; }
      case 'cmd:profile.token.start': return this.tokenStart();
      case 'cmd:profile.token.take': {
        const token = this.logins.take(String(f['loginId'] ?? ''));
        if (!token) throw new Refusal('NO_TOKEN', 'токена нет — выпуск не завершён или его уже забрали');
        // длина и вид — для разбора «Anthropic не принял токен» (сам токен в журнал не пишем)
        this.log(`[profile] токен подписки выпущен и отдан окну: ${token.length} символов, ${token.slice(0, 13)}…`);
        return { token };
      }
      case 'cmd:profile.models': {
        const name = String(f['profile'] ?? '');
        if (!this.o.envs.view(name)) throw new Refusal('UNKNOWN_PROFILE', `профиля «${name}» нет`);
        if (f['refresh'] === true) {
          try { await this.refreshModels(name); }
          catch (err) { throw new Refusal('MODELS_FAILED', `список моделей не получен: ${String((err as Error)?.message ?? err)}`); }
        }
        return { profile: this.info(name) };
      }
      case 'cmd:profile.usage': return this.usageOf(f);
      default: throw new Refusal('UNSUPPORTED', `управление аккаунтами не исполняет ${String(f['type'])}`);
    }
  }

  private async add(f: Record<string, unknown>): Promise<{ profile: ProfileInfoFrame }> {
    const name = String(f['name'] ?? '');
    if (this.o.envs.view(name)) throw new Refusal('PROFILE_EXISTS', `аккаунт «${name}» уже есть — выберите другое имя`);
    const template = f['template'] as KeyTemplateId;
    let tokenDir: string | undefined;
    try {
      if (template === 'claude-token') tokenDir = prepareAccountDir(accountsRoot(this.o.dataDir), `tok-${randomSlug()}`, this.o.sharedConfigDir);
      const { record, env } = profileFromTemplate({
        name, template, apiKey: String(f['apiKey'] ?? ''),
        ...(tokenDir !== undefined ? { configDir: tokenDir } : {}),
        ...(str(f['displayName']) !== undefined ? { displayName: str(f['displayName'])! } : {}),
        ...(str(f['baseUrl']) !== undefined ? { baseUrl: str(f['baseUrl'])! } : {}),
        ...(Array.isArray(f['models']) ? { models: f['models'] as ModelInfoFrame[] } : {}),
      });
      this.o.store.create(record, envFileText(env));
      const key = String(f['apiKey'] ?? '');
      this.log(`[profile] добавлен аккаунт ${record.name} (${template}, ключ …${key.slice(-4)})`);
    } catch (err) {
      if (tokenDir !== undefined) removeAccountDirIfUnused(tokenDir);
      throw new Refusal('PROFILE_ADD_FAILED', `аккаунт не добавлен: ${String((err as Error)?.message ?? err)}`);
    }
    this.broadcastProfiles();
    // общие MCP (затем у z.ai — его стандартный набор всем), как в бете: фон, не ценой ответа
    this.mcp?.accountAdded(name, template);
    // новый аккаунт — греть, если PERIMETER_POOL_PROFILES его покрывает (ЭП-6: пул per profile; «all» — и добавленные позже)
    this.bridge?.resetWarm?.(name);
    if (template === 'claude-token') void this.refreshAuth([name]).catch(() => undefined);
    if (!Array.isArray(f['models'])) void this.refreshModels(name).catch((err: unknown) => this.log(`[models] ${name}: список моделей не получен — ${String((err as Error)?.message ?? err)}`));
    return { profile: this.info(name)! };
  }

  private async update(f: Record<string, unknown>): Promise<Record<string, unknown>> {
    const name = String(f['profile'] ?? '');
    if (!this.o.envs.view(name)) throw new Refusal('UNKNOWN_PROFILE', `профиля «${name}» нет`);
    const env = this.o.envs.envFor(name);
    const apiKey = str(f['apiKey']);
    if (apiKey !== undefined && !usesKey(env)) throw new Refusal('PROFILE_UPDATE_FAILED', 'у этого аккаунта вход через подписку Claude — ключ здесь не нужен');
    const patch: ProfilePatch = {
      ...(f['displayName'] === null ? { displayName: null } : str(f['displayName']) !== undefined ? { displayName: str(f['displayName']) } : {}),
      ...(f['model'] === null ? { model: null } : str(f['model']) !== undefined ? { model: str(f['model']) } : {}),
      ...(Array.isArray(f['models']) ? { models: f['models'] as ModelInfoFrame[] } : {}),
      ...(bool(f['ultracode']) !== undefined ? { ultracode: bool(f['ultracode']) } : {}),
      ...(bool(f['delegate']) !== undefined ? { delegate: bool(f['delegate']) } : {}),
      ...(bool(f['nativeAgents']) !== undefined ? { nativeAgents: bool(f['nativeAgents']) } : {}),
      ...(bool(f['tasks']) !== undefined ? { tasks: bool(f['tasks']) } : {}),
      ...(f['maxOutput'] === null ? { maxOutput: null } : typeof f['maxOutput'] === 'number' ? { maxOutput: f['maxOutput'] } : {}),
      ...(f['maxOutputHigh'] === null ? { maxOutputHigh: null } : typeof f['maxOutputHigh'] === 'number' ? { maxOutputHigh: f['maxOutputHigh'] } : {}),
      ...(f['compactWindow'] === null ? { compactWindow: null } : typeof f['compactWindow'] === 'number' ? { compactWindow: f['compactWindow'] } : {}),
    };
    const keyBefore = accountKeyOf(env ?? {}, usesSubToken(env)).key;
    try {
      this.o.store.update(name, patch);
      if (apiKey !== undefined) this.o.store.replaceKey(name, apiKey);
    } catch (err) { throw new Refusal('PROFILE_UPDATE_FAILED', `профиль не сохранён: ${String((err as Error)?.message ?? err)}`); }
    // новый ключ — старый в MCP-серверах (набор z.ai у других аккаунтов, копия общего списка) заменяется новым (ЭП-5, фон)
    if (apiKey !== undefined) {
      const after = this.o.envs.envFor(name);
      const keyAfter = accountKeyOf(after ?? {}, usesSubToken(after)).key;
      if (keyBefore && keyAfter && keyBefore !== keyAfter) this.mcp?.keyChanged(name, keyBefore, keyAfter);
    }
    // новый ключ — env процесса: спокойные сессии аккаунта гасим (следующее сообщение поднимет с новым env), занятым —
    // метка не нужна: конец хода или Esc остановит процесс сам, дальше возьмёт новый env
    let restarted = 0;
    let busy = 0;
    if (apiKey !== undefined) {
      for (const s of (this.bridge?.sessions() ?? [])) {
        if (s.profile !== name) continue;
        if (s.state === 'idle' || s.state === 'error' || s.state === 'interrupted') { await this.bridge?.halt(s.id).catch(() => undefined); restarted++; }
        else busy++;
      }
      this.log(`[profile] ${name}: ключ API заменён; остановлено простаивающих сессий ${restarted}, занятых ${busy} — перезапустятся в конце хода`);
      // тёплый процесс профиля прогрет со старым env (ЭП-6) — пересоздать
      this.bridge?.resetWarm?.(name);
    }
    // лимит ответа — идущим сессиям аккаунта сразу (env на ходу); снят совсем — «по умолчанию» явно
    if (f['maxOutput'] !== undefined || f['maxOutputHigh'] !== undefined) {
      for (const s of (this.bridge?.sessions() ?? [])) {
        if (s.profile !== name || s.state === 'dead') continue;
        void this.bridge?.setOutputTokens(s.id, this.o.envs.outputTokens(name, s.effort) ?? null).catch(() => undefined);
      }
    }
    // инструменты (задачи, нативные субагенты) фиксируются на старте процесса — тёплый процесс профиля пересоздать (ЭП-6)
    if (f['tasks'] !== undefined || f['nativeAgents'] !== undefined) this.bridge?.resetWarm?.(name);
    this.broadcastProfiles();
    return { profile: this.info(name), ...(apiKey !== undefined ? { restarted, busy } : {}) };
  }

  private async remove(f: Record<string, unknown>): Promise<{ removed: string; folder: boolean }> {
    const name = String(f['profile'] ?? '');
    const env = this.o.envs.envFor(name);
    if (!this.o.envs.view(name)) throw new Refusal('UNKNOWN_PROFILE', `аккаунта «${name}» нет`);
    // сессия аккаунта без аккаунта осталась бы без истории и запускалась бы под аккаунтом службы — не разрешаем,
    // пока у аккаунта есть хоть одна сессия (архив в том числе: их история лежит в папке аккаунта)
    const own = (this.bridge?.sessions() ?? []).filter((s) => s.profile === name);
    if (own.length > 0) {
      throw new Refusal('PROFILE_IN_USE', `у аккаунта ещё ${own.length} ${plural(own.length, 'сессия', 'сессии', 'сессий')} — удалите их или перенесите на другой аккаунт (шапка сессии)`);
    }
    try { this.o.store.remove(name); }
    catch (err) { throw new Refusal('PROFILE_REMOVE_FAILED', `аккаунт не удалён: ${String((err as Error)?.message ?? err)}`); }
    // папка аккаунта (ключ/токен, осиротевшие транскрипты) — только наша, из accounts/, и только когда её никто не держит
    let folder = false;
    const dir = env?.['CLAUDE_CONFIG_DIR'] !== undefined ? dirname(env['CLAUDE_CONFIG_DIR']) : undefined;
    const root = accountsRoot(this.o.dataDir);
    const rel = dir !== undefined ? relative(root, dir) : null;
    if (dir !== undefined && rel !== null && rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) {
      try { rmSync(dir, { recursive: true, force: true }); folder = true; } catch (err) { this.log(`[profile] папка ${dir} не убралась: ${String((err as Error)?.message ?? err)}`); }
    }
    this.log(`[profile] удалён аккаунт ${name}${folder ? ' (с папкой)' : ''}`);
    // тёплый процесс аккаунта больше не нужен (ЭП-6)
    this.bridge?.resetWarm?.(name);
    this.broadcastProfiles();
    return { removed: name, folder };
  }

  private async check(f: Record<string, unknown>): Promise<KeyCheckResult> {
    const token = str(f['profile']) !== undefined ? this.o.envs.envFor(str(f['profile']))?.['CLAUDE_CODE_OAUTH_TOKEN'] : f['template'] === 'claude-token' ? str(f['apiKey']) : undefined;
    if (f['template'] === 'claude-token' && !str(f['apiKey']) && str(f['profile']) === undefined) throw new Refusal('NO_KEY', 'вставьте токен');
    if (token !== undefined) return this.tokenCheck(token);
    const keyCheck = this.o.checkKey ?? checkKey;
    if (str(f['profile']) !== undefined) {
      const name = str(f['profile'])!;
      const env = this.o.envs.envFor(name);
      if (!this.o.envs.view(name)) throw new Refusal('UNKNOWN_PROFILE', `профиля «${name}» нет`);
      const kv = keyVar(env);
      const apiKey = env?.[kv];
      if (!apiKey) throw new Refusal('NO_KEY', 'у аккаунта нет ключа API');
      const baseUrl = env?.['ANTHROPIC_BASE_URL'];
      return keyCheck({ keyVar: kv === 'ANTHROPIC_API_KEY' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN', apiKey, model: str(f['model']) ?? this.o.envs.view(name)?.model ?? KEY_TEMPLATES.anthropic.checkModel, ...(baseUrl ? { baseUrl } : {}) });
    }
    const t = KEY_TEMPLATES[(str(f['template']) ?? 'anthropic') as KeyTemplateId];
    if (!str(f['apiKey'])) throw new Refusal('NO_KEY', 'вставьте ключ API');
    const baseUrl = f['template'] === 'custom' ? str(f['baseUrl']) : t.baseUrl;
    if (f['template'] === 'custom' && !baseUrl) throw new Refusal('NO_URL', 'для «Свой адрес» нужен адрес API');
    return keyCheck({ keyVar: t.keyVar === 'ANTHROPIC_API_KEY' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN', apiKey: str(f['apiKey'])!, model: str(f['model']) ?? t.checkModel, ...(baseUrl ? { baseUrl } : {}) });
  }

  private tokenCheck(token: string): Promise<KeyCheckResult> {
    return (this.o.checkToken ?? ((t) => checkToken(this.logins.claudeBin, t)))(token);
  }

  private async loginStart(f: Record<string, unknown>): Promise<{ loginId: string; rbId?: string; url?: string }> {
    let configDir: string | undefined;
    let fresh = false;
    let target: string | undefined;
    const width = typeof f['width'] === 'number' ? f['width'] : 1280;
    const height = typeof f['height'] === 'number' ? f['height'] : 800;
    if (str(f['profile']) !== undefined) {
      const name = str(f['profile'])!;
      const env = this.o.envs.envFor(name);
      if (!this.o.envs.view(name)) throw new Refusal('UNKNOWN_PROFILE', `профиля «${name}» нет`);
      if (usesKey(env)) throw new Refusal('LOGIN_NOT_NEEDED', 'этот аккаунт работает по ключу API — входить не нужно');
      configDir = this.configDir(name);
      target = name;
    } else {
      const want = str(f['name']);
      if (want !== undefined && this.o.envs.view(want)) throw new Refusal('PROFILE_EXISTS', `аккаунт «${want}» уже есть — выберите другое имя`);
      try {
        configDir = prepareAccountDir(accountsRoot(this.o.dataDir), `acc-${randomSlug()}`, this.o.sharedConfigDir);
        fresh = true;
      } catch (err) { throw new Refusal('LOGIN_FAILED', `папка аккаунта не создана: ${String((err as Error)?.message ?? err)}`); }
    }
    const dir = configDir;
    const onDone = async (a: { email?: string; plan?: string }): Promise<string> => {
      let name = target;
      if (name === undefined) {
        name = str(f['name']) ?? this.freeName(a.email ?? 'claude');
        const displayName = str(f['displayName']) ?? a.email;
        this.o.store.create(
          { name, ...(displayName !== undefined ? { displayName } : {}), description: a.plan ? `подписка ${a.plan}` : 'подписка Claude' },
          envFileText({ CLAUDE_CONFIG_DIR: dir! }),
        );
      }
      this.auth.set(name, { loggedIn: true, ...(a.email ? { email: a.email } : {}), ...(a.plan ? { plan: a.plan } : {}) });
      this.log(`[profile] вход в аккаунт ${name} выполнен`);
      this.broadcastProfiles();
      // новый аккаунт получает общие MCP-серверы (как в бете) — фон
      if (target === undefined) this.mcp?.accountAdded(name);
      if (target === undefined) void this.refreshModels(name).catch((err: unknown) => this.log(`[models] ${name}: список моделей не получен — ${String((err as Error)?.message ?? err)}`));
      return name;
    };
    try {
      const r = await this.logins.start({ configDir, fresh, width, height, onDone });
      return r;
    } catch (err) { throw new Refusal('LOGIN_FAILED', `вход не начался: ${String((err as Error)?.message ?? err)}`); }
  }

  /** Свободное имя на основе желаемого: alex, alex-2, alex-3… */
  freeName(want: string): string {
    const base = slugify(want) || 'acc';
    if (!this.o.envs.view(base)) return base;
    for (let i = 2; i < 1000; i += 1) if (!this.o.envs.view(`${base}-${i}`)) return `${base}-${i}`;
    return `${base}-${Date.now().toString(36)}`;
  }

  private async tokenStart(): Promise<{ loginId: string; url?: string }> {
    // временная папка: `setup-token` ничего не сохраняет, но настройки службы (шлюз в settings.json) ему не нужны
    let dir: string;
    try { dir = mkdtempSync(join(tmpdir(), 'cc-setup-token-')); }
    catch (err) { throw new Refusal('LOGIN_FAILED', `временная папка не создана: ${String((err as Error)?.message ?? err)}`); }
    try {
      const r = await this.logins.start({
        configDir: dir, fresh: false, width: 0, height: 0, args: ['setup-token'], ownBrowser: true,
        capture: findOAuthToken,
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
        onDone: () => '',
      });
      this.log('[profile] выпуск токена подписки: ссылку входа откроет окно кнопкой');
      return { loginId: r.loginId, ...(r.url ? { url: r.url } : {}) };
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw new Refusal('LOGIN_FAILED', `выпуск токена не начался: ${String((err as Error)?.message ?? err)}`);
    }
  }

  private async usageOf(f: Record<string, unknown>): Promise<Record<string, unknown>> {
    const name = String(f['profile'] ?? '');
    if (!this.o.envs.view(name)) throw new Refusal('UNKNOWN_PROFILE', `профиля «${name}» нет`);
    const source = this.usageSource(this.o.envs.envFor(name));
    if (source === undefined) return { usage: null, note: 'у этого аккаунта нет лимитов подписки (ключ API или шлюз без квоты)' };
    const known = this.usage.get(name);
    // свежее минуты — не дёргаем источник без просьбы
    if (known && f['refresh'] !== true && Date.now() - known.at < 60_000) return { usage: known };
    // подписка, у которой /usage недоступен, — без похода к Claude Code (кроме явного «обновить»)
    if (source === 'claude' && this.usageApiDead.has(name) && f['refresh'] !== true) {
      return known ? { usage: known } : { usage: null, note: 'Лимиты появятся после первого хода в сессии этого аккаунта: Claude Code узнаёт их из ответов API' };
    }
    let got: UsageInfo | null = null;
    let err = '';
    if (this.o.usageFetcher) {
      try { got = await this.o.usageFetcher(name); } catch (e) { err = String((e as Error)?.message ?? e).slice(0, 200); }
    }
    if (source === 'claude') { if (got) this.usageApiDead.delete(name); else this.usageApiDead.add(name); }
    if (got) { this.usage.set(name, got); this.broadcastUsage(name, got); }
    const out = got ?? known ?? null;
    const note = out ? undefined : source === 'claude'
      ? 'Лимиты появятся после первого хода в сессии этого аккаунта: Claude Code узнаёт их из ответов API'
      : `z.ai не ответил лимитами${err ? `: ${err}` : ''}`;
    return { usage: out, ...(note ? { note } : {}) };
  }
}

/** Событие входа — для тестов и стенда (ход входа виден клиенту через host.broadcast). */
export type { LoginEvent };
