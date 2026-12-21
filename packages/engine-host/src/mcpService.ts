// MCP-серверы в хосте движков (этап 3.5, ЭП-5 — паритет с бетой, supervisor/src/wss.ts · cmd:mcp.*): список аккаунта
// со статусами, добавить/убрать (user scope — `claude mcp add-json/remove` в CLAUDE_CONFIG_DIR аккаунта), общий список
// среды (mcp-shared.json: копия, «включить у аккаунта» — взять отсюда; выключенный у всех не теряется), набор z.ai,
// каталог официального реестра, вход OAuth к серверу (вкладка браузера на сервере — LoginManager аккаунтов, ход —
// event:profile.login). Формы ответов и коды — беты (MCP_FAILED, UNKNOWN_PROFILE, LOGIN_FAILED, CATALOG_FAILED), чтобы
// старое окно уровня 1 работало без переделок (кадры идут через dispatch хаба обоим уровням; право — admin).
// Аккаунты v2: записи реестра data/profiles.json (env-файл: ключ, адрес шлюза, CLAUDE_CONFIG_DIR) и «По умолчанию» —
// аккаунт службы (окружение процесса хоста; без своей папки — ~/.claude.json). Аккаунты с общим файлом настроек — одна
// цель. Изменилось — всем клиентам event:mcp (host.broadcast): клиент перечитывает список.
// Секреты (заголовки HTTP, env stdio, ключи аккаунтов) только на сервере: клиенту — имена заголовков и переменных.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ACCOUNT_KEY_MARK, globalConfigFile, mcpAdd, mcpList, mcpRemove, mergeMcp, readUserMcp, validateMcp, withAccountKey, type McpConfig, type McpDeps, type McpServerInfo, type McpStatus } from './mcp.js';
import { McpSharedStore, ZAI_KEY_HOST, ZAI_MCP_PRESET, accountKeyOf, configFor, gatewayHostOf, isZaiGateway, rekeyConfig, templateOf, toMcpConfig, type AccountKey, type StoredMcp } from './mcpShared.js';
import { searchCatalog, type CatalogDeps } from './mcpCatalog.js';
import { keyVar, settingsEnv, usesKey, usesSubToken, type ProfileEnvs } from './profiles.js';
import type { McpHooks, ProfileService } from './profileService.js';
import { Refusal } from './refusal.js';

/** Имя аккаунта службы («По умолчанию») в кадрах MCP: как базовый профиль беты. */
export const SERVICE_ACCOUNT = 'default';

/** Цель MCP: аккаунты с общим файлом настроек Claude Code (внешний вид — как McpTarget беты: id + profiles). */
export interface McpTarget {
  id: string;
  /** имена аккаунтов цели («default» — аккаунт службы) */
  members: string[];
  /** явная папка CLAUDE_CONFIG_DIR; undefined — ~/.claude.json пользователя хоста */
  dir: string | undefined;
  /** окружение поверх loginEnv: токен подписки (у аккаунта на токене) */
  env: Record<string, string>;
}

/** Аккаунт команды: папка Claude Code и его окружение (ключ для {{account-key}}). */
export interface McpAccount { name: string; dir: string | undefined; env: Record<string, string>; extraEnv: Record<string, string> }

export interface McpServiceOptions {
  /** аккаунты хоста: реестр, env, входы (LoginManager, события хода входа), сведения auth, кадр всем */
  accounts: ProfileService;
  /** копия общего списка: <данные>/mcp-shared.json (нет — в памяти, как в тестах) */
  sharedFile?: string;
  /** окружение процесса хоста — аккаунт службы: ключ и адрес шлюза, CLAUDE_CONFIG_DIR */
  baseEnv: Record<string, string>;
  /** общая папка Claude Code службы (её settings.json — блок env аккаунта службы без своей папки) */
  serviceConfigDir?: string;
  /** запуск `claude mcp …` (тесты подменяют); по умолчанию — бинарь Claude Code входов (PERIMETER_CLAUDE_BIN / пакет SDK / PATH) */
  run?: McpDeps['run'];
  /** каталог: подставной fetch/has в тестах; по умолчанию настоящий реестр и команды машины хоста */
  catalog?: CatalogDeps;
  log?: (line: string) => void;
}

export class McpService implements McpHooks {
  private readonly envs: ProfileEnvs;
  private readonly log: (line: string) => void;
  private readonly store: McpSharedStore;
  private readonly deps: McpDeps;
  private rekeyQueue: Promise<void> = Promise.resolve();

  constructor(private readonly o: McpServiceOptions) {
    this.envs = o.accounts.envs;
    this.log = o.log ?? (() => {});
    this.store = new McpSharedStore(o.sharedFile);
    this.deps = { bin: o.accounts.loginManager.claudeBin, ...(o.run ? { run: o.run } : {}) };
  }

  /** Папка Claude Code службы: CLAUDE_CONFIG_DIR процесса хоста, иначе общая папка (host-main: ~/.claude). */
  private get serviceDir(): string { return this.o.baseEnv['CLAUDE_CONFIG_DIR'] ?? this.o.serviceConfigDir ?? join(homedir(), '.claude'); }

  /** Окружение аккаунта службы: env процесса хоста + блок env из settings.json общей папки (CLI применяет его поверх). */
  private serviceEnv(): Record<string, string> { return { ...this.o.baseEnv, ...settingsEnv(this.serviceDir) }; }

  /**
   * Окружение члена цели: аккаунт службы («default», пока в реестре нет такого профиля) или запись реестра — его env-файл
   * (без файла — окружение службы, сессии под ним идут с ним); со своей папкой — ещё блок env её settings.json (как accountEnv беты).
   * Записи нет — undefined.
   */
  private envOf(name: string): Record<string, string> | undefined {
    if (name === SERVICE_ACCOUNT && this.envs.view(name) === undefined) return this.serviceEnv();
    const penv = this.envs.envFor(name);
    if (this.envs.view(name) === undefined) return undefined;
    if (penv === undefined) return this.serviceEnv();
    return { ...settingsEnv(penv['CLAUDE_CONFIG_DIR'] ?? this.serviceDir), ...penv };
  }

  /**
   * Аккаунт по имени кадра: запись реестра (env-файл; без своей CLAUDE_CONFIG_DIR — папка службы) или «default» — аккаунт
   * службы (когда в реестре нет профиля с таким именем). Нет — null (UNKNOWN_PROFILE).
   */
  resolve(name: string): McpAccount | null {
    const env = this.envOf(name);
    return env === undefined ? null : this.ofEnv(name, env);
  }

  private ofEnv(name: string, env: Record<string, string>): McpAccount {
    const dir = env['CLAUDE_CONFIG_DIR'] ?? this.o.baseEnv['CLAUDE_CONFIG_DIR'];
    return { name, dir, env, extraEnv: usesSubToken(env) ? { CLAUDE_CODE_OAUTH_TOKEN: env['CLAUDE_CODE_OAUTH_TOKEN']! } : {} };
  }

  /** Ключ аккаунта для MCP (токен шлюза или ключ API; у подписки — нет), как accountKeyOf беты. */
  accountKey(name: string): string | undefined { const e = this.envOf(name); return e ? accountKeyOf(e, usesSubToken(e)).key : undefined; }

  /**
   * Цели MCP: аккаунт службы («По умолчанию», если в реестре нет профиля «default») и записи реестра — кроме не вошедших
   * подписок (all — и они), сгруппированные по файлу настроек Claude Code (аккаунты без своей папки делят папку службы).
   */
  targets(all = false): McpTarget[] {
    const byFile = new Map<string, McpTarget>();
    const members: string[] = [];
    if (this.envs.view(SERVICE_ACCOUNT) === undefined) members.push(SERVICE_ACCOUNT);
    members.push(...this.envs.list());
    for (const name of members) {
      const env = this.envOf(name);
      if (env === undefined) continue;
      if (!all && name !== SERVICE_ACCOUNT && this.o.accounts.info(name)?.auth?.loggedIn === false && !usesKey(env)) continue;
      const file = globalConfigFile(env['CLAUDE_CONFIG_DIR'] ?? this.o.baseEnv['CLAUDE_CONFIG_DIR']);
      const t = byFile.get(file);
      if (t) { t.members.push(name); continue; }
      byFile.set(file, { id: name, members: [name], dir: env['CLAUDE_CONFIG_DIR'] ?? this.o.baseEnv['CLAUDE_CONFIG_DIR'], env: usesSubToken(env) ? { CLAUDE_CODE_OAUTH_TOKEN: env['CLAUDE_CODE_OAUTH_TOKEN']! } : {} });
    }
    return [...byFile.values()];
  }

  /** Ключи аккаунтов цели — для {{account-key}}. */
  private keysOf(t: McpTarget): AccountKey[] {
    return t.members.map((n) => { const e = this.envOf(n); return accountKeyOf(e ?? {}, usesSubToken(e)); });
  }

  /** Имена серверов аккаунта в user scope (внешнее имя; undefined — аккаунт службы): предупреждение делегирования (delegate.ts). */
  names(profile: string | undefined): string[] {
    const a = this.resolve(profile ?? SERVICE_ACCOUNT);
    return a ? Object.keys(readUserMcp(a.dir)) : [];
  }

  /** Изменилось — всем клиентам event:mcp (клиент перечитывает): профиль и имя — подсказка, список кадр не несёт. */
  private changed(profile?: string, name?: string): void {
    this.o.accounts.broadcast({ v: 1, ts: Date.now(), seq: 0, type: 'event:mcp', ...(profile !== undefined ? { profile } : {}), ...(name !== undefined ? { name } : {}) });
  }

  // ─── крючки аккаунтов (ProfileService) ───

  /** Новый аккаунт получает общие MCP (все, что включён хоть у одного другого), затем у z.ai — его стандартный набор. */
  accountAdded(name: string, template?: string): void {
    void this.syncSharedMcp(name)
      .then(() => (template === 'zai' ? this.installZaiPreset() : undefined))
      .catch((err: unknown) => this.log(`[mcp] ${name}: набор z.ai не поставлен — ${String((err as Error)?.message ?? err)}`));
  }

  /** Аккаунт сменил ключ API: старый ключ в MCP-серверах (набор z.ai у других аккаунтов — с ключом, с которым его поставили) — новым. */
  keyChanged(name: string, oldKey: string, newKey: string): void { void this.rekeyMcp(name, oldKey, newKey); }

  // ─── команды ───

  /** Исполнить cmd:mcp.* (кадр уже проверен схемой хаба); отказ — Refusal с кодом беты. */
  async command(f: Record<string, unknown>): Promise<unknown> {
    switch (f['type']) {
      case 'cmd:mcp.list': return this.accountCmd(f, 'list');
      case 'cmd:mcp.add': return this.accountCmd(f, 'add');
      case 'cmd:mcp.remove': return this.accountCmd(f, 'remove');
      case 'cmd:mcp.shared': return this.shared(f['check'] === true);
      case 'cmd:mcp.toggle': return this.toggle(f);
      case 'cmd:mcp.shared.add': return this.sharedAddCmd(f);
      case 'cmd:mcp.preset': {
        try { const r = await this.installZaiPreset(); this.changed(); return r; }
        catch (err) { throw new Refusal('MCP_FAILED', String((err as Error)?.message ?? err)); }
      }
      case 'cmd:mcp.shared.remove': return this.sharedRemove(f);
      case 'cmd:mcp.catalog.search': {
        try { return await searchCatalog(String(f['query'] ?? ''), this.o.catalog ?? {}); }
        catch (err) { throw new Refusal('CATALOG_FAILED', `каталог MCP недоступен: ${String((err as Error)?.message ?? err)}`); }
      }
      case 'cmd:mcp.login.start': return this.loginStart(f);
      default: throw new Refusal('UNSUPPORTED', `MCP-серверы: хост не исполняет ${String(f['type'])}`);
    }
  }

  /** Список / добавить / убрать у аккаунта: ack { servers } — с секретами только именами;{{account-key}} подставляет хост. */
  private async accountCmd(f: Record<string, unknown>, kind: 'list' | 'add' | 'remove'): Promise<{ servers: McpServerInfo[] }> {
    const name = String(f['profile'] ?? '');
    const a = this.resolve(name);
    if (!a) throw new Refusal('UNKNOWN_PROFILE', `профиля «${name}» нет`);
    const server = String(f['name'] ?? '');
    try {
      if (kind === 'add') {
        const cfg = f['config'] as McpConfig;
        const key = usesSubToken(a.env) ? undefined : a.env[keyVar(a.env)];
        await mcpAdd(this.deps, a.dir, server, withAccountKey(cfg, { ...(key ? { key } : {}), ...(a.env['ANTHROPIC_BASE_URL'] ? { baseUrl: a.env['ANTHROPIC_BASE_URL'] } : {}) }), a.extraEnv);
        this.log(`[mcp] ${name}: добавлен ${server} (${cfg.type})`);
      } else if (kind === 'remove') {
        await mcpRemove(this.deps, a.dir, server, a.extraEnv);
        this.log(`[mcp] ${name}: удалён ${server}`);
      }
    } catch (err) { throw new Refusal('MCP_FAILED', String((err as Error)?.message ?? err)); }
    const servers = await mcpList(this.deps, a.dir, a.extraEnv).catch((err: unknown) => { throw new Refusal('MCP_FAILED', String((err as Error)?.message ?? err)); });
    if (kind !== 'list') this.changed(name, kind === 'add' ? server : undefined);
    return { servers };
  }

  /**
   * Общий список среды: строки по именам (у кого включён — on по целям), «прочие» (из проекта, плагина, claude.ai —
   * только видны), набор z.ai, которого не хватает. check — статусы (`claude mcp list` у каждой цели, до минуты).
   */
  async shared(check: boolean): Promise<Record<string, unknown>> {
    const targets = this.targets();
    const lists = await Promise.all(targets.map(async (t) => ({
      t,
      user: readUserMcp(t.dir),
      listed: check ? await mcpList(this.deps, t.dir, t.env).catch(() => null) : null,
    })));
    const stored = this.store.all();
    const names = new Set<string>([...Object.keys(stored), ...lists.flatMap((l) => Object.keys(l.user))]);
    const servers = [...names].sort((a, b) => a.localeCompare(b)).map((name) => {
      const raw = (stored[name]?.config as unknown as Record<string, unknown> | undefined) ?? lists.map((l) => l.user[name]).find((x) => x !== undefined);
      const info = mergeMcp(new Map(), raw ? { [name]: raw } : {})[0];
      const on: Record<string, { status: McpStatus; statusText: string }> = {};
      for (const l of lists) {
        if (!l.user[name]) continue;
        const s = l.listed?.find((x) => x.name === name);
        on[l.t.id] = { status: s?.status ?? 'unknown', statusText: s?.statusText ?? 'не проверялся' };
      }
      return {
        name, transport: info?.transport ?? 'stdio', target: info?.target ?? '',
        ...(info?.headerNames ? { headerNames: info.headerNames } : {}),
        ...(info?.envNames ? { envNames: info.envNames } : {}),
        accountKey: stored[name]?.template !== undefined, stored: stored[name] !== undefined, on,
      };
    });
    // из проекта, плагина или claude.ai — не переключаются, просто видны
    const other = new Map<string, { name: string; transport: McpServerInfo['transport']; target: string; targets: string[] }>();
    for (const l of lists) {
      for (const s of l.listed ?? []) {
        if (s.scope !== 'other') continue;
        const o = other.get(s.name) ?? { name: s.name, transport: s.transport, target: s.target, targets: [] };
        o.targets.push(l.t.id);
        other.set(s.name, o);
      }
    }
    // набор z.ai: есть аккаунт z.ai, а каких-то серверов набора в общем списке нет
    const hasZai = targets.some((t) => t.members.some((m) => isZaiGateway(this.envOf(m)?.['ANTHROPIC_BASE_URL'])));
    const zaiMissing = hasZai ? Object.keys(ZAI_MCP_PRESET).filter((n) => !names.has(n)) : [];
    return {
      targets: targets.map((t) => ({ id: t.id, profiles: t.members })), servers, other: [...other.values()],
      ...(zaiMissing.length ? { presets: [{ id: 'zai', missing: zaiMissing }] } : {}),
    };
  }

  /** Включить/выключить общий сервер у аккаунта: включение — из копии (ключ аккаунта — свой, если подходит серверу). */
  private async toggle(f: Record<string, unknown>): Promise<Record<string, never>> {
    const profile = String(f['profile'] ?? '');
    const name = String(f['name'] ?? '');
    const on = f['on'] === true;
    const targets = this.targets();
    const t = targets.find((x) => x.members.includes(profile));
    if (!t) throw new Refusal('UNKNOWN_PROFILE', `аккаунта «${profile}» нет среди тех, кому доступны MCP`);
    try {
      const e = this.ensureStored(name, targets);
      if (on) {
        if (!readUserMcp(t.dir)[name]) await mcpAdd(this.deps, t.dir, name, configFor(e, this.keysOf(t)), t.env);
      } else if (readUserMcp(t.dir)[name]) {
        await mcpRemove(this.deps, t.dir, name, t.env);
      }
      this.log(`[mcp] ${t.id}: ${name} ${on ? 'включён' : 'выключен'}`);
      this.changed(profile, name);
      return {};
    } catch (err) { throw new Refusal('MCP_FAILED', String((err as Error)?.message ?? err)); }
  }

  /** Добавить сервер всем аккаунтам (или перечисленным) и в общий список. ack { results: [{ profile, ok, error? }] } */
  private async sharedAddCmd(f: Record<string, unknown>): Promise<{ results: Array<{ profile: string; ok: boolean; error?: string }> }> {
    const name = String(f['name'] ?? '');
    const config = f['config'] as McpConfig;
    const bad = validateMcp(name, config);
    if (bad) throw new Refusal('MCP_FAILED', bad);
    const only = Array.isArray(f['profiles']) ? (f['profiles'] as unknown[]).map(String) : undefined;
    const targets = this.targets().filter((t) => !only || t.members.some((m) => only.includes(m)));
    try {
      const results = await this.sharedAdd(name, config, targets);
      this.changed(undefined, name);
      return { results };
    } catch (err) { throw new Refusal('MCP_FAILED', String((err as Error)?.message ?? err)); }
  }

  /** Удалить сервер у всех аккаунтов и из общего списка. ack { results } */
  private async sharedRemove(f: Record<string, unknown>): Promise<{ results: Array<{ profile: string; ok: boolean; error?: string }> }> {
    const name = String(f['name'] ?? '');
    const results: Array<{ profile: string; ok: boolean; error?: string }> = [];
    for (const t of this.targets()) {
      if (!readUserMcp(t.dir)[name]) continue;
      try {
        await mcpRemove(this.deps, t.dir, name, t.env);
        results.push({ profile: t.id, ok: true });
      } catch (err) {
        results.push({ profile: t.id, ok: false, error: String((err as Error)?.message ?? err) });
      }
    }
    if (results.every((r) => r.ok)) this.store.remove(name);
    this.log(`[mcp] общий ${name}: удалён у ${results.filter((r) => r.ok).map((r) => r.profile).join(', ') || 'никого'}`);
    this.changed(undefined, name);
    return { results };
  }

  /** Копия сервера в общем списке; нет — снять с первого аккаунта, у кого он есть (ключ аккаунта — в метку). */
  private ensureStored(name: string, targets: McpTarget[]): StoredMcp {
    const have = this.store.get(name);
    if (have) return have;
    for (const t of targets) {
      const raw = readUserMcp(t.dir)[name];
      if (!raw) continue;
      const config = toMcpConfig(raw);
      if (!config) throw new Error(`«${name}» — такой тип сервера между аккаунтами не переносится`);
      const keys = this.keysOf(t);
      const template = templateOf(config, keys.map((a) => a.key));
      // чей ключ попал в метку — его шлюз: команде потом подставим ключ только аккаунта того же шлюза
      const owner = template ? keys.find((a) => templateOf(config, [a.key]) !== undefined) : undefined;
      const keyHost = owner ? gatewayHostOf(owner) : undefined;
      const e: StoredMcp = { config, ...(template ? { template } : {}), ...(keyHost ? { keyHost } : {}) };
      this.store.put(name, e);
      return e;
    }
    throw new Error(`сервера «${name}» нет ни у одного аккаунта`);
  }

  /**
   * Добавить сервер в общий список и всем целям. Метка ключа: копия хранит шаблон, а «как есть» — с ключом первого
   * подходящего аккаунта (ни у кого не подходит — ошибка, как у одиночного добавления). keyHost — шлюз, чей ключ
   * означает метка; у команды не задан — шлюз первого аккаунта-шлюза с ключом.
   */
  private async sharedAdd(name: string, config: McpConfig, targets: McpTarget[], keyHost?: string): Promise<Array<{ profile: string; ok: boolean; error?: string }>> {
    const marked = JSON.stringify(config).includes(ACCOUNT_KEY_MARK);
    let literal: McpConfig | undefined = marked ? undefined : config;
    let why: unknown;
    const accounts = targets.flatMap((t) => this.keysOf(t));
    let host = keyHost;
    if (marked && config.type === 'stdio' && !host) {
      host = accounts.filter((a) => a.key).map(gatewayHostOf).find((h) => h !== undefined);
      if (!host) throw new Error('ключ аккаунта в команду ставится только от аккаунта-шлюза (z.ai и т. п.), а такого с ключом нет');
    }
    if (marked) {
      for (const a of accounts) {
        try {
          literal = withAccountKey(config, a, host);
          host ??= gatewayHostOf(a);
          break;
        } catch (err) { why = err; }
      }
    }
    if (!literal) throw why instanceof Error ? why : new Error('ни у одного аккаунта нет ключа для этого сервера');
    const e: StoredMcp = { config: literal, ...(marked ? { template: config } : {}), ...(marked && host ? { keyHost: host } : {}) };
    this.store.put(name, e);
    const results: Array<{ profile: string; ok: boolean; error?: string }> = [];
    for (const t of targets) {
      if (readUserMcp(t.dir)[name]) { results.push({ profile: t.id, ok: false, error: 'у аккаунта уже есть сервер с таким именем' }); continue; }
      try {
        await mcpAdd(this.deps, t.dir, name, configFor(e, this.keysOf(t)), t.env);
        results.push({ profile: t.id, ok: true });
      } catch (err) {
        results.push({ profile: t.id, ok: false, error: String((err as Error)?.message ?? err) });
      }
    }
    this.log(`[mcp] общий ${name} (${config.type}): добавлен у ${results.filter((r) => r.ok).map((r) => r.profile).join(', ') || 'никого'}`);
    return results;
  }

  /** Набор z.ai всем аккаунтам — те серверы, которых ещё нет ни в общем списке, ни у кого из аккаунтов. */
  private async installZaiPreset(): Promise<{ added: string[]; results: Record<string, Array<{ profile: string; ok: boolean; error?: string }>> }> {
    const targets = this.targets();
    const present = new Set([...Object.keys(this.store.all()), ...targets.flatMap((t) => Object.keys(readUserMcp(t.dir)))]);
    const added: string[] = [];
    const results: Record<string, Array<{ profile: string; ok: boolean; error?: string }>> = {};
    for (const [name, cfg] of Object.entries(ZAI_MCP_PRESET)) {
      if (present.has(name)) continue;
      results[name] = await this.sharedAdd(name, cfg, targets, ZAI_KEY_HOST);
      if (results[name]!.some((r) => r.ok)) added.push(name);
    }
    if (added.length) this.changed();
    return { added, results };
  }

  /** Новый аккаунт получает общие MCP — все, что включены хоть у одного другого аккаунта (фоном, по одному). */
  private async syncSharedMcp(name: string): Promise<void> {
    try {
      const targets = this.targets(true);
      const mine = targets.find((t) => t.members.includes(name));
      if (!mine) return;
      const have = readUserMcp(mine.dir);
      const names = new Set(targets.filter((t) => t !== mine).flatMap((t) => Object.keys(readUserMcp(t.dir))));
      let added = 0;
      for (const n of names) {
        if (have[n]) continue;
        try {
          await mcpAdd(this.deps, mine.dir, n, configFor(this.ensureStored(n, targets), this.keysOf(mine)), mine.env);
          added += 1;
        } catch (err) {
          this.log(`[mcp] ${name}: общий ${n} не добавлен — ${String((err as Error)?.message ?? err)}`);
        }
      }
      if (added > 0) { this.log(`[mcp] ${name}: добавлено общих MCP-серверов ${added}`); this.changed(name); }
    } catch (err) {
      this.log(`[mcp] ${name}: общие MCP не розданы — ${String((err as Error)?.message ?? err)}`);
    }
  }

  /**
   * Аккаунт сменил ключ API: старый ключ в MCP-серверах (набор z.ai у других аккаунтов — с ключом, с которым его
   * поставили) заменить новым — в запасной копии сразу, у аккаунтов (`claude mcp remove` + `add-json`) — фоном, по
   * очереди. Аккаунт, у которого старый ключ — его собственный (тот же ключ у двух аккаунтов), не трогаем.
   * Секреты не логируются: только имена серверов и аккаунтов.
   */
  private rekeyMcp(name: string, oldKey: string, newKey: string): Promise<void> {
    const stored = this.store.rekey(oldKey, newKey);
    if (stored.length) this.log(`[mcp] ${name}: новый ключ — в копиях общего списка (${stored.join(', ')})`);
    const job = async () => {
      const done: string[] = [];
      for (const t of this.targets(true)) {
        const mine = t.members.includes(name);
        if (!mine && this.keysOf(t).some((a) => a.key === oldKey)) continue;
        for (const [n, raw] of Object.entries(readUserMcp(t.dir))) {
          const cfg = toMcpConfig(raw);
          const next = cfg ? rekeyConfig(cfg, oldKey, newKey) : null;
          if (!cfg || !next) continue;
          try {
            // add-json поверх существующего Claude Code не пишет — сначала убрать; не добавился — вернуть как было
            await mcpRemove(this.deps, t.dir, n, t.env);
            try {
              await mcpAdd(this.deps, t.dir, n, next, t.env);
            } catch (err) {
              await mcpAdd(this.deps, t.dir, n, cfg, t.env).catch(() => undefined);
              throw err;
            }
            done.push(`${t.id}/${n}`);
          } catch (err) {
            const why = String((err as Error)?.message ?? err).split(newKey).join('***').split(oldKey).join('***');
            this.log(`[mcp] ${name}: новый ключ у ${t.id}/${n} не записан — ${why}`);
          }
        }
      }
      if (done.length) { this.log(`[mcp] ${name}: новый ключ — в MCP аккаунтов (${done.join(', ')})`); this.changed(); }
    };
    this.rekeyQueue = this.rekeyQueue.then(job).catch((err: unknown) => {
      this.log(`[mcp] ${name}: новый ключ в MCP не разнесён — ${String((err as Error)?.message ?? err)}`);
    });
    return this.rekeyQueue;
  }

  /** Вход OAuth в MCP-сервер (`claude mcp login --no-browser`): вкладка браузера на сервере, ход — event:profile.login. ack { loginId, rbId?, url? } */
  private async loginStart(f: Record<string, unknown>): Promise<{ loginId: string; rbId?: string; url?: string }> {
    const name = String(f['profile'] ?? '');
    const a = this.resolve(name);
    if (!a) throw new Refusal('UNKNOWN_PROFILE', `профиля «${name}» нет`);
    const server = String(f['name'] ?? '');
    const width = typeof f['width'] === 'number' ? f['width'] : 1280;
    const height = typeof f['height'] === 'number' ? f['height'] : 800;
    try {
      const r = await this.o.accounts.loginManager.start({
        configDir: a.dir, fresh: false, width, height,
        args: ['mcp', 'login', server, '--no-browser'],
        // возврат на http://localhost:<порт>/callback сервера Claude Code ловит сам — вставлять нечего
        extractCode: () => null,
        check: async () => {
          const s = (await mcpList(this.deps, a.dir, a.extraEnv)).find((x) => x.name === server);
          return { loggedIn: s?.status === 'connected' };
        },
        onDone: () => { this.log(`[mcp] ${name}: вход в ${server} выполнен`); this.changed(name, server); return name; },
      });
      return r;
    } catch (err) {
      throw new Refusal('LOGIN_FAILED', `вход не начался: ${String((err as Error)?.message ?? err)}`);
    }
  }
}

