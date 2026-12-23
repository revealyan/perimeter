// Сквозные сабагенты (срез 1): сессия-родитель получает встроенный MCP-инструмент delegate_to_agent, который
// порождает ДОЧЕРНЮЮ СЕССИЮ в том же cwd. Воркер — настоящая сессия в реестре: своя лента, свои разрешения, respawn.
// Глубина 1: воркер сам инструмент не получает.
// Аккаунт и режим разрешений (10.12, владелец): без явного указания воркер идёт под аккаунтом родителя и в его
// режиме — с теми же серверами (MCP) и тем же «Авто»; иначе — как выбрано в настройках сабагентов (delegate.json).
// Другой аккаунт — явно аргументом account; тогда инструмент говорит, каких серверов родителя у воркера нет.
// В git-репозитории воркер получает свою копию-ветку и правит свободно; вне git — read-only (write-инструменты
// запрещены обёрткой в sdk.ts, команды — с спроса).
// Инструмент ждёт первый ход воркера и возвращает его финальный текст + статистику; таймаут —
// статус «задача ещё идёт» (не ошибка, чтобы родитель не ретраил); воркера не убиваем никогда.

import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { createSdkMcpServer, type McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { HOOK_EVENTS_DEFAULT, type DelegateSettings, type Event, type HookEvent } from '@perimeter/protocol';
import type { SessionManager, SessionCreateOptions, SpawnInfo } from './session/manager.js';
import type { ProfileRegistry } from './profiles.js';
import { realGit, type GitRunner } from './storage.js';
import { SUPERVISOR_VERSION } from './version.js';
import type { ReleaseWatchers } from './watchers.js';
import type { GitHubHooks } from './hooks.js';

// имя сервера делегирования — в ядре сессии (фабрика SDK выставляет ему режим разрешений)
import { DELEGATE_SERVER } from '@perimeter/engine/src/session/sdk';
export { DELEGATE_SERVER };
export const DELEGATE_TOOL = 'delegate_to_agent';
/** Второй инструмент сервера perimeter (23.12): слежение за релизом — итог придёт в сессию internal-репликой. */
export const WATCH_TOOL = 'watch_release';
/** Как инструмент зовёт Claude Code (allowedTools — без вопроса: наблюдение безвредно). */
export const WATCH_TOOL_NAME = `mcp__${DELEGATE_SERVER}__${WATCH_TOOL}`;
/** Третий инструмент сервера perimeter (23.12): подписка на события GitHub через вебхук — реплики придут в сессию. */
export const GITHUB_SUBSCRIBE_TOOL = 'github_subscribe';
export const GITHUB_SUBSCRIBE_TOOL_NAME = `mcp__${DELEGATE_SERVER}__${GITHUB_SUBSCRIBE_TOOL}`;
/** Сколько наблюдатель ждёт первый ход воркера (итог всё равно приедет родителю сообщением). */
export const DELEGATE_WAIT_MS = 30 * 60_000;
/** Фоновый предел наблюдения за воркером: дольше — сообщение «работает дольше обычного». */
export const DELEGATE_WATCH_MS = 2 * 60 * 60_000;
/** Ссылка на настройку, где включаются серверы аккаунтов (кликабельна в ленте: lib/markdown + App). */
export const SETTINGS_MCP_LINK = 'perimeter://settings/env';

/**
 * Настройки сабагентов сервера (delegate.json рядом с реестром аккаунтов): под каким аккаунтом и в каком режиме
 * запускать воркера, когда в вызове не сказано явно. null — как у родителя.
 */
export class DelegatePrefsStore {
  private val: DelegateSettings = { account: null, mode: null };

  constructor(private readonly file?: string) {
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Record<keyof DelegateSettings, unknown>>;
      this.val = {
        account: typeof raw.account === 'string' && raw.account ? raw.account : null,
        mode: typeof raw.mode === 'string' && raw.mode ? raw.mode : null,
      };
    } catch (err) {
      console.log(`[delegate] ${file} не прочитан (${String((err as Error)?.message ?? err)}) — «как у родителя»`);
    }
  }

  get(): DelegateSettings { return { ...this.val }; }

  /** Изменить переданные поля (null — «как у родителя»), записать файл. */
  set(patch: { account?: string | null; mode?: string | null }): DelegateSettings {
    this.val = {
      account: patch.account === undefined ? this.val.account : patch.account,
      mode: patch.mode === undefined ? this.val.mode : patch.mode,
    };
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.val, null, 2));
      renameSync(tmp, this.file);
    }
    return this.get();
  }
}

/** Зависимости делегирования — всё уже есть в startSupervisor; в тестах подменяется. */
export interface DelegateDeps {
  manager: SessionManager;
  profiles: ProfileRegistry;
  /** фабрика движка воркера (buildOptions + readonly, БЕЗ mcpServers) */
  factoryFor: (sess: SpawnInfo & { parentSessionId?: string; editable?: boolean }, sessionId: string) => SessionCreateOptions['factory'];
  resumeFactory: SessionCreateOptions['resumeFactory'];
  /** git для worktree-изоляции воркеров (по умолчанию настоящий; тесты подменяют) */
  git?: GitRunner;
  /** настройки сабагентов: аккаунт и режим по умолчанию; нет — «как у родителя» */
  prefs?: DelegatePrefsStore;
  /** имена серверов (MCP) аккаунта во user scope (внешнее имя, как в сессии) — чтобы сказать, чего у воркера на
   *  другом аккаунте нет */
  mcpNamesOf?: (profileExternal: string | undefined) => string[];
  /** сторожа релизов (23.12) для инструмента watch_release; нет — инструмент отвечает «недоступно» (тесты делегирования) */
  watchers?: Pick<ReleaseWatchers, 'start'>;
  /** вебхук GitHub (23.12) для инструмента github_subscribe; нет — «недоступно» */
  hooks?: Pick<GitHubHooks, 'subscribe' | 'get'>;
}

/** Worktree воркера: своя копия рабочей папки на отдельной ветке — воркер может править файлы,
 *  не мешая родителю (его незакоммиченные правки в копию НЕ попадают — честная изоляция от HEAD).
 *  Не-git папка — null: воркер пойдёт read-only в общей папке. */
export interface WorktreeInfo { path: string; branch: string }

export async function makeWorktree(git: GitRunner, cwd: string, sid: string): Promise<WorktreeInfo | null> {
  try {
    const inside = await git(['rev-parse', '--is-inside-work-tree'], { timeoutMs: 10_000, cwd });
    if (inside.code !== 0 || inside.stdout.trim() !== 'true') return null;
    const root = (await git(['rev-parse', '--show-toplevel'], { timeoutMs: 10_000, cwd })).stdout.trim();
    if (root === '') return null;
    const short = sid.replace(/-/g, '').slice(0, 8);
    const branch = `perimeter/w-${short}`;
    const path = join(root, '.perimeter', 'wt', short);
    const add = await git(['worktree', 'add', '-b', branch, path, 'HEAD'], { timeoutMs: 60_000, cwd: root });
    if (add.code !== 0) {
      // путь/ветка заняты (respawn воркера) — переиспользуем существующий worktree
      const exists = await git(['rev-parse', '--is-inside-work-tree'], { timeoutMs: 10_000, cwd: path });
      return exists.code === 0 ? { path, branch } : null;
    }
    // служебную папку прячем от git-статуса родителя локально (.git/info/exclude — .gitignore проекта не трогаем)
    try {
      const exclude = (await git(['rev-parse', '--git-path', 'info/exclude'], { timeoutMs: 10_000, cwd: root })).stdout.trim();
      if (exclude !== '') {
        const have = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
        if (!have.split(/\r?\n/).includes('.perimeter/wt/')) appendFileSync(exclude, '\n.perimeter/wt/\n', 'utf8');
      }
    } catch { /* exclude — приятная мелочь, не повод отказываться от worktree */ }
    return { path, branch };
  } catch {
    return null; // git недоступен/ошибка — воркер пойдёт read-only, это не блокер
  }
}

/** Сводка правок воркера в его worktree (незакоммиченное): строка для tool_result или null. */
export async function worktreeChanges(git: GitRunner, wt: WorktreeInfo): Promise<string | null> {
  try {
    const st = await git(['status', '--porcelain=v1'], { timeoutMs: 10_000, cwd: wt.path });
    if (st.code !== 0 || st.stdout.trim() === '') return null;
    const files = st.stdout.trim().split('\n').length;
    const [d, staged] = await Promise.all([
      git(['diff', '--shortstat'], { timeoutMs: 10_000, cwd: wt.path }),
      git(['diff', '--cached', '--shortstat'], { timeoutMs: 10_000, cwd: wt.path }),
    ]);
    const stat = [d.stdout.trim(), staged.stdout.trim()].filter(Boolean).join('; ');
    const filesWord = files === 1 ? 'файл' : files < 5 ? 'файла' : 'файлов';
    return `Правки воркера: ${files} ${filesWord} (${stat || 'новые файлы'}) в ветке ${wt.branch} — забрать в проект: git merge ${wt.branch}`;
  } catch {
    return null;
  }
}

/** Кто вызывает инструмент: id сессии-родителя (инжектится на фабрике — модель тут не источник). */
export interface DelegateCaller {
  callerId: string;
}

/** Аргументы инструмента (модель заполняет по описанию со списком аккаунтов). */
export const delegateArgsSchema = z.object({
  account: z.string().min(1).optional().describe('аккаунт-воркер; не указан — аккаунт этой сессии (или выбранный в настройках сабагентов)'),
  prompt: z.string().min(1).describe('задача воркеру: самодостаточная, с контекстом и что вернуть'),
  model: z.string().min(1).optional().describe('модель аккаунта-воркера; нет — модель по умолчанию аккаунта'),
  name: z.string().min(1).max(80).optional().describe('короткое имя воркера для списка сессий'),
});
export type DelegateArgs = z.infer<typeof delegateArgsSchema>;

/** Аргументы watch_release: только тег (sha — дело API: run по head_branch). */
export const watchArgsSchema = z.object({
  tag: z.string().min(2).max(120).regex(/^v\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$/).describe('тег релиза: vX.Y.Z (например v0.3.37)'),
});
export type WatchArgs = z.infer<typeof watchArgsSchema>;

/** Аргументы github_subscribe: какие события (нет — все). */
export const githubSubscribeArgsSchema = z.object({
  events: z.array(z.enum([...HOOK_EVENTS_DEFAULT] as [HookEvent, ...HookEvent[]])).min(1).max(10).optional().describe('какие события получать (нет — все): workflow_run · push · release · issues · pull_request'),
});
export type GithubSubscribeArgs = z.infer<typeof githubSubscribeArgsSchema>;

/** Описание github_subscribe: события GitHub приходят в сессию сообщениями; вебхук в настройках репозитория ставит человек. */
export const GITHUB_SUBSCRIBE_TOOL_DESCRIPTION = 'Подписать ЭТУ сессию на события репозитория GitHub через вебхук сервера Perimeter: push, pull_request, issues, release, workflow_run (итог прогона релиза — с джобами и аннотациями) придут сюда отдельными сообщениями вида [github · push · main]. Работает только если у сервера включён публичный адрес (окно Perimeter → Серверы → Публичный адрес) и вебхук добавлен в настройках репозитория (Settings → Webhooks: адрес и секрет — там же в окне). Секрет в сессию не выводится. Для итога конкретного релиза prefer watch_release { tag }: он не зависит от вебхука. Повторный вызов ничего не дублирует (можно сменить набор событий).';

/** Описание watch_release: модель не должна слежить сама (relwatch.py умирал вместе с сессией — просьба владельца 23.12). */
export const WATCH_TOOL_DESCRIPTION = 'Следить за релизным прогоном тега (workflow release в GitHub Actions) и принести итог в ЭТУ сессию отдельным сообщением, когда прогон закончится (~10–15 мин; уже завершённый — через пару секунд): «собран: windows ✓ mac ✓, ассеты с размерами» или «провал: джобы, шаги, аннотации». Слежение живёт в supervisor и переживает рестарт процесса сессии. После пуска релиза (пуш тега) вызови это и продолжай работу — не жди. НЕ запускай relwatch.py, не опрашивай API GitHub через curl и не спи в ожидании: только этот инструмент. Повторный вызов с тем же тегом ничего не дублирует.';

/** Описание инструмента со списком доступных аккаунтов — модель видит, кому можно делегировать.
 *  Слаг обязателен: его же ждёт аргумент account (модель не должна гадать между displayName и именем). */
export function toolDescription(profiles: ProfileRegistry): string {
  const list = profiles.publicList().map((p) => {
    const who = p.displayName !== undefined && p.displayName !== p.name ? `${p.displayName} — ${p.name}` : p.name;
    return p.model !== undefined ? `${who} (${p.model})` : who;
  });
  const base = `ЕДИНСТВЕННЫЙ способ субагентов здесь: запустить сабагента-воркера. Аргумент account не обязателен: без него воркер идёт под аккаунтом этой сессии (или под тем, что выбран в настройках сабагентов) — с теми же серверами (MCP) и тем же режимом разрешений, что у тебя. Другой аккаунт — только когда просили или он выбран в настройках. воркер — отдельная сессия проекта, в git-репозитории получает свою копию-ветку (может править файлы, не мешая родителю; итог — текст и сводка правок), вне git — работает только на чтение. Используй для объёмной механики (обзоры, поиск, черновики, правки). Вызов возвращается сразу: продолжай свою работу, результат придёт в эту сессию отдельным сообщением, когда воркер закончит. Если в ответе сказано, что воркеру чего-то не хватает, скажи об этом человеку прямо и дай ссылку на настройку.`;
  return list.length > 0 ? `${base}\nАккаунты (аргумент account — короткое имя): ${list.join(', ')}.` : base;
}

/** Разобрать, какой аккаунт имелся в виду: слаг, displayName или их начало (без учёта регистра) —
 *  модель может написать «z.ai · GLM» вместо `zai`; не совпало — null. */
export function matchAccount(profiles: ProfileRegistry, account: string): string | null {
  const q = account.trim().toLowerCase();
  if (q === '') return null;
  const base = profiles.baseName();
  const cands = [base, ...profiles.publicList().map((p) => p.name)].filter((n): n is string => typeof n === 'string');
  // точное совпадение, потом префикс (пустые значения не считаются — иначе матчили бы всё)
  const by = (get: (n: string) => string) => cands.find((n) => get(n).toLowerCase() === q)
    ?? cands.find((n) => { const v = get(n).toLowerCase(); return v !== '' && (v.startsWith(q) || q.startsWith(v)); });
  const byName = by((n) => n);
  if (byName !== undefined) return byName;
  const byDisplay = by((n) => profiles.get(n)?.displayName ?? '');
  if (byDisplay !== undefined) return byDisplay;
  return null;
}

/** Итог ожидания воркера. */
export type ChildOutcome =
  | { kind: 'done'; text: string; numTurns?: number }
  | { kind: 'failed'; reason: string }
  | { kind: 'timeout' }
  | { kind: 'aborted' };

/**
 * Ждать первый ход дочерней сессии: финальный текст (последний text-блок) и число ходов приходят
 * событиями менеджера; dead/error воркера — неудача. Отписывается во всех ветках.
 */
export function waitChildResult(
  manager: SessionManager,
  childId: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ChildOutcome> {
  const timeoutMs = opts.timeoutMs ?? DELEGATE_WAIT_MS;
  return new Promise((resolve) => {
    let lastText: string | undefined;
    let settled = false;
    const done = (r: ChildOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      unsub();
      resolve(r);
    };
    const unsub = manager.subscribe((e: Event) => {
      if (e.sessionId !== childId) return;
      switch (e.type) {
        case 'event:message.assistant':
          if (e.block.type === 'text' && e.block.text.trim() !== '') lastText = e.block.text;
          return;
        case 'event:turn.result':
          done({ kind: 'done', text: lastText ?? '', ...(e.numTurns !== undefined ? { numTurns: e.numTurns } : {}) });
          return;
        case 'event:error':
          if (e.code.startsWith('ENGINE')) done({ kind: 'failed', reason: `воркер упал: ${e.message.slice(0, 200)}` });
          return;
        case 'event:session.state':
          if (e.state === 'dead') done({ kind: 'failed', reason: 'воркер остановлен до завершения хода' });
          return;
        default:
          return;
      }
    });
    const timer = setTimeout(() => done({ kind: 'timeout' }), timeoutMs);
    (timer as { unref?: () => void }).unref?.(); // фон: не держим процесс supervisor'а ради таймера
    const onAbort = () => done({ kind: 'aborted' });
    opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Проверки до создания воркера. ok.account — внешний слаг, каким его поняли (модель могла написать displayName);
 * account не указан — настройка сабагентов, а та «как у родителя» (null) — аккаунт родителя.
 */
export function delegateValidate(
  deps: DelegateDeps,
  callerId: string,
  account?: string
): { ok: true; account: string } | { ok: false; error: string } {
  const caller = deps.manager.get(callerId);
  if (!caller) return { ok: false, error: 'DELEGATE_NO_CALLER: родительская сессия не найдена' };
  if (caller.parentSessionId !== undefined) {
    return { ok: false, error: 'DELEGATE_DEPTH: сабагент не может делегировать дальше (глубина 1)' };
  }
  if (!deps.profiles.delegateAllowed(caller.profile)) {
    const who = deps.profiles.external(caller.profile) ?? 'этот аккаунт';
    return { ok: false, error: `DELEGATE_DISABLED: у аккаунта «${who}» делегирование выключено (Настройки → Аккаунты)` };
  }
  // явный аккаунт — как понял вызов; иначе — что выбрано в настройках; null и там — аккаунт родителя
  const want = account !== undefined && account.trim() !== '' ? account : deps.prefs?.get().account ?? undefined;
  if (want === undefined) {
    const own = deps.profiles.external(caller.profile);
    return own === undefined ? { ok: false, error: 'UNKNOWN_PROFILE: у сервера нет аккаунтов — делегирование недоступно' } : { ok: true, account: own };
  }
  const resolved = matchAccount(deps.profiles, want);
  if (resolved === null) {
    const base = deps.profiles.baseName();
    const list = [...deps.profiles.publicList().map((p) => p.displayName ?? p.name), base].filter((n): n is string => typeof n === 'string').join(', ');
    const where = account !== undefined && account.trim() !== '' ? '' : ' (выбран в настройках сабагентов — поправьте: Настройки → Окружение → Субагенты)';
    return { ok: false, error: `UNKNOWN_PROFILE: аккаунта «${want}» нет${where}. Доступны: ${list}` };
  }
  return { ok: true, account: resolved };
}

/** Итог воркера сообщением в родителя: «[воркер] результат + статистика (+ правки)». */
async function workerDoneText(
  deps: DelegateDeps,
  git: GitRunner,
  wt: WorktreeInfo | null,
  args: DelegateArgs,
  account: string,
  childId: string,
  t0: number,
  outcome: ChildOutcome,
): Promise<string> {
  const secs = Math.max(1, Math.round((Date.now() - t0) / 1000));
  const who = deps.profiles.external(deps.profiles.internal(account)) ?? account;
  const head = `[воркер «${args.name ?? 'сабагент'}» · ${who} · ${secs} с${outcome.kind === 'done' && outcome.numTurns !== undefined ? ` · ходов ${outcome.numTurns}` : ''} · сессия ${childId}]`;
  const changes = wt !== null && (outcome.kind === 'done' || outcome.kind === 'timeout')
    ? await worktreeChanges(git, wt)
    : null;
  switch (outcome.kind) {
    case 'done':
      return `${head}\n${outcome.text}${changes !== null ? `\n${changes}` : ''}`;
    case 'failed':
      return `${head}\n${outcome.reason}`;
    case 'timeout':
      return `${head}\nВоркер работает дольше обычного — не перезапускай задачу без нужды; следи за его лентой.`;
    case 'aborted':
      return `${head}\nОжидание прервано — воркер продолжает в своей сессии.`;
  }
}

/**
 * Запуск воркера: инструмент возвращается СРАЗУ — родитель не ждёт и продолжает ход (как фоновые
 * сабагенты Claude Code). Итог приезжает родителю отдельным сообщением, когда воркер закончит;
 * с воркером можно говорить параллельно в его сессии (он в списке вложенной строкой).
 */
export async function delegateRun(
  deps: DelegateDeps,
  callerId: string,
  args: DelegateArgs,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const t0 = Date.now();
  const valid = delegateValidate(deps, callerId, args.account);
  if (!valid.ok) return { content: [{ type: 'text', text: valid.error }], isError: true };
  const account = valid.account; // слаг, каким его поняли (модель могла написать displayName)
  const caller = deps.manager.get(callerId)!;
  const profile = deps.profiles.internal(account);
  // тот же аккаунт, что у родителя: сравниваем внешние имена (у родителя может быть записано имя базового)
  const own = deps.profiles.external(caller.profile);
  const sameAccount = account === own;

  const childId = randomUUID();
  // git-проект → воркеру свой worktree (может править, не мешая родителю); иначе read-only в общей папке
  const git = deps.git ?? realGit;
  const wt = caller.cwd !== undefined ? await makeWorktree(git, caller.cwd, childId) : null;
  // режим воркера в своей ветке — как у родителя (настройка сабагентов может задать другой); у родителя без
  // явного режима — не задаём: воркер получит тот же серверный дефолт. «Авто» у родителя — «Авто» у воркера.
  const inherit = deps.prefs?.get().mode ?? caller.permissionMode;
  const spawn: SpawnInfo & { parentSessionId?: string; editable?: boolean } = {
    ...(wt !== null || caller.cwd !== undefined ? { cwd: wt?.path ?? caller.cwd } : {}),
    ...(args.model !== undefined ? { model: args.model } : {}),
    // общая папка: 'default' — read-only держится на спросе: в «Авто» классификатор пропустил бы пишущие команды;
    // write-семейство и там отрежет обёртка read-only на фабрике
    ...(wt !== null ? (inherit !== undefined && inherit !== null ? { permissionMode: inherit } : {}) : { permissionMode: 'default' }),
    ...(wt !== null ? { editable: true } : {}),
    ...(profile !== undefined ? { profile } : {}),
    parentSessionId: callerId,
  };
  deps.manager.create({
    id: childId,
    name: args.name ?? `сабагент · ${caller.name}`.slice(0, 120),
    // spawn несёт cwd/model/permissionMode/profile/parentSessionId — реестр и persist видят воркера целиком
    ...spawn,
    ...(caller.projectId !== undefined ? { projectId: caller.projectId } : {}),
    agentOf: DELEGATE_TOOL,
    factory: deps.factoryFor(spawn, childId),
    ...(deps.resumeFactory ? { resumeFactory: deps.resumeFactory } : {}),
  });
  deps.manager.send(childId, args.prompt);

  // фон: родитель не блокируется — итог придёт ему сообщением (родитель занят — встанет в очередь хода)
  void (async () => {
    const outcome = await waitChildResult(deps.manager, childId, { timeoutMs: DELEGATE_WATCH_MS });
    const text = await workerDoneText(deps, git, wt, args, account, childId, t0, outcome);
    try { deps.manager.send(callerId, text, undefined, { internal: true }); } catch { /* родитель ушёл — итог остаётся в ленте воркера */ }
  })().catch(() => undefined);

  // другой аккаунт: чего у воркера нет из серверов родителя (MCP) — сказать явно и со ссылкой на настройку
  const parentServers = !sameAccount && deps.mcpNamesOf ? deps.mcpNamesOf(own) : [];
  const missing = parentServers.filter((n) => !deps.mcpNamesOf!(account).includes(n));
  const who = deps.profiles.external(profile) ?? account;
  const lack = missing.length > 0
    ? `У аккаунта ${who} нет серверов родителя: ${missing.join(', ')} — воркер работает без них. Скажи об этом человеку прямо в своём ответе и дай ссылку на настройку, где это включается: [Настройки → Окружение → MCP, аккаунт «${who}»](${SETTINGS_MCP_LINK}). `
    : '';
  return {
    content: [{
      type: 'text',
      text: `Воркер «${args.name ?? 'сабагент'}» запущен ${sameAccount ? 'под аккаунтом этой сессии' : `на аккаунте ${who}`}${wt !== null ? ` в своей ветке ${wt.branch}` : ' — вне git: только чтение, команды с спроса'} — сессия ${childId}. `
        + lack
        + 'Не жди его в этом ходе: продолжай свою работу. С воркером можно говорить напрямую (его сессия в списке). '
        + 'Когда он закончит, результат придёт сюда отдельным сообщением.',
    }],
  };
}

/**
 * watch_release { tag }: поставить сторожа релиза для сессии-клиента (callerId — сессия инструмента, не модель). Инструмент
 * возвращается сразу («следит»); итог придёт в сессию internal-репликой и разбудит её. Обработчик напрямую — для тестов.
 */
export async function watchReleaseTool(
  deps: DelegateDeps,
  callerId: string,
  args: WatchArgs,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  if (!deps.watchers) return { content: [{ type: 'text', text: 'WATCH_UNAVAILABLE: этот сервер не следит за релизами' }], isError: true };
  if (!deps.manager.get(callerId)) return { content: [{ type: 'text', text: 'WATCH_NO_CALLER: сессия не найдена' }], isError: true };
  const r = deps.watchers.start(args.tag, callerId);
  if (!r.ok) return { content: [{ type: 'text', text: `${r.code}: ${r.error}` }], isError: true };
  return {
    content: [{
      type: 'text',
      text: r.existing
        ? `За релизом ${args.tag} уже слежу — итог придёт в эту сессию отдельным сообщением, когда прогон закончится. Ничего не делай: не переспрашивай и не жди.`
        : `Слежу за релизом ${args.tag} (прогон release в GitHub Actions). Итог придёт в эту сессию отдельным сообщением, когда прогон закончится — обычно через 10–15 минут, для уже завершённого почти сразу. Продолжай свою работу и не жди: не опрашивай API и не спи. Статус — cmd:watch.list (в окне сервера).`,
    }],
  };
}

/**
 * github_subscribe { events? }: подписать сессию-клиента на события GitHub (callerId — сессия инструмента, не модель). Секрет
 * в ответ не входит (в транскрипте ему не место): если он создан этим вызовом — человек берёт его в окне («Сменить секрет»).
 */
export async function githubSubscribeTool(
  deps: DelegateDeps,
  callerId: string,
  args: GithubSubscribeArgs,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  if (!deps.hooks) return { content: [{ type: 'text', text: 'GITHUB_HOOKS_UNAVAILABLE: этот сервер не принимает вебхуки GitHub' }], isError: true };
  if (!deps.manager.get(callerId)) return { content: [{ type: 'text', text: 'GITHUB_HOOKS_NO_CALLER: сессия не найдена' }], isError: true };
  const r = deps.hooks.subscribe(callerId, args.events);
  if (!r.ok) return { content: [{ type: 'text', text: `${r.code}: ${r.error}` }], isError: true };
  const g = r.value.github;
  const events = g.events.join(', ');
  const where = g.url
    ? `Вебхук в настройках репозитория: ${g.url} (Content type application/json, Secret — секрет сервера, события — Send me everything).`
    : 'Публичный адрес сервера не включён: включите его в окне Perimeter (Серверы → Публичный адрес), затем добавьте вебхук в настройках репозитория.';
  return {
    content: [{
      type: 'text',
      text: r.value.created
        ? `Подписал эту сессию на события GitHub: ${events}. Секрет вебхука создан, но сюда не выводится — его покажет окно Perimeter (Серверы → Вебхук GitHub → «Сменить секрет», один раз). ${where} События придут сюда отдельными сообщениями, ничего не жди.`
        : `Эта сессия уже подписана на события GitHub: ${events}. ${where} События приходят сюда отдельными сообщениями; ничего не жди и не опрашивай GitHub.`,
    }],
  };
}

/**
 * Конфиг встроенного MCP-сервера делегирования для options.mcpServers конкретной сессии-родителя.
 * Политика always_ask: каждый вызов delegate_to_agent идёт через canUseTool → карточка «Разрешить делегирование» в UI.
 * watch_release и github_subscribe — без вопроса (наблюдение безвредно): имена уходят в allowedTools фабрики (supervisor.ts).
 */
export function createDelegateServerConfig(deps: DelegateDeps, caller: DelegateCaller): McpServerConfig {
  const server = createSdkMcpServer({
    name: DELEGATE_SERVER,
    version: SUPERVISOR_VERSION,
    tools: [{
      name: DELEGATE_TOOL,
      description: toolDescription(deps.profiles),
      inputSchema: delegateArgsSchema.shape,
      handler: async (args) => delegateRun(deps, caller.callerId, delegateArgsSchema.parse(args)),
    }, {
      name: WATCH_TOOL,
      description: WATCH_TOOL_DESCRIPTION,
      inputSchema: watchArgsSchema.shape,
      handler: async (args) => watchReleaseTool(deps, caller.callerId, watchArgsSchema.parse(args)),
    }, {
      name: GITHUB_SUBSCRIBE_TOOL,
      description: GITHUB_SUBSCRIBE_TOOL_DESCRIPTION,
      inputSchema: githubSubscribeArgsSchema.shape,
      handler: async (args) => githubSubscribeTool(deps, caller.callerId, githubSubscribeArgsSchema.parse(args)),
    }],
  });
  return { ...server, tools: [{ name: DELEGATE_TOOL, permission_policy: 'always_ask' as const }] };
}
