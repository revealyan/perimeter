// Сквозные сабагенты в хосте v2 (этап 3.5, ЭП-1 «паритет с бетой»): копия механики беты (supervisor/src/delegate.ts),
// адаптированная к драйверу. Сессия-родитель получает встроенный MCP-инструмент delegate_to_agent (in-process,
// Options.mcpServers только этого query), который порождает ДОЧЕРНЮЮ СЕССИЮ — SessionSeed с parentSessionId/agentOf
// (переживает рестарт хоста: registry.ts), свою ленту, свои разрешения, respawn. Глубина 1: воркер сам инструмент не получает.
// Аккаунт и режим разрешений (10.12, владелец): без явного указания воркер идёт под аккаунтом родителя и в его режиме;
// иначе — как выбрано в настройках сабагентов (delegate.json: cmd:delegate.settings / .set — маршруты хоста).
// Другой аккаунт — явно аргументом account (имя профиля v2 из data/profiles.json, или displayName).
// В git-репозитории воркер получает свою копию-ветку (makeWorktree, git-раннер хоста) и правит свободно; вне git —
// read-only (readonly в SdkSessionOptions: write-инструменты запрещены обёрткой wrapReadonly, команды — с спроса).
// Итог воркера — родителю: по умолчанию (как в бете с v0.3.21) инструмент возвращается сразу («запущен»), а итог
// приезжает сообщением internal (реплика не от человека — в ленте свёрнута, в очередь не встаёт);
// с waitFirstTurn (срез 1 беты) инструмент ждёт первый ход до DELEGATE_WAIT_MS и возвращает текст + статистику в
// tool_result, дольше — «задача ещё идёт» (не ошибка), поздний итог — тем же сообщением. Воркера не убиваем никогда.
// Доступ (отличие от беты): по умолчанию включено для всех аккаунтов; выключение — запись профиля delegate: false в
// data/profiles.json или PERIMETER_DELEGATE=0 в окружении хоста.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { createSdkMcpServer, DELEGATE_SERVER, type EventDraft, type McpServerConfig } from '@perimeter/engine';
import type { DelegateSettings } from '@perimeter/protocol';
import type { SessionSeed } from './driver.js';
import { realGit, type GitRunner } from './git.js';
import type { DelegateProfiles, ProfileView } from './profiles.js';

export { DELEGATE_SERVER };
export const DELEGATE_TOOL = 'delegate_to_agent';
/** Переменная хоста: 0 — делегирование выключено (инструмент не ставится ни одной сессии). */
export const DELEGATE_ENV = 'PERIMETER_DELEGATE';
/** Сколько инструмент (в режиме waitFirstTurn) ждёт первый ход воркера: дольше — «задача ещё идёт». */
export const DELEGATE_WAIT_MS = 30 * 60_000;
/** Фоновый предел наблюдения за воркером: дольше — итог-сообщение «работает дольше обычного». */
export const DELEGATE_WATCH_MS = 2 * 60 * 60_000;
/** Режимы разрешений, которые принимает cmd:delegate.settings.set (как в бете: список селектора настроек). */
export const DELEGATE_MODES = ['acceptEdits', 'default', 'plan', 'auto', 'dontAsk', 'bypassPermissions'] as const;

/**
 * Настройки сабагентов сервера (delegate.json в данных хоста): под каким аккаунтом и в каком режиме запускать
 * воркера, когда в вызове не сказано явно. null — как у родителя.
 */
export class DelegatePrefsStore {
  private val: DelegateSettings = { account: null, mode: null };

  constructor(private readonly file?: string, private readonly log: (line: string) => void = () => {}) {
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Record<keyof DelegateSettings, unknown>>;
      this.val = {
        account: typeof raw.account === 'string' && raw.account ? raw.account : null,
        mode: typeof raw.mode === 'string' && raw.mode ? raw.mode : null,
      };
    } catch (err) {
      this.log(`[delegate] ${file} не прочитан (${String((err as Error)?.message ?? err)}) — «как у родителя»`);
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

/** Что механике нужно от реестра аккаунтов хоста — profiles.ts (ProfileView, DelegateProfiles). */
export type { ProfileView, DelegateProfiles } from './profiles.js';

/** Что механике нужно от драйвера: создать воркера, послать реплику, наблюдать кадры сессии. */
export interface DelegateHost {
  seedOf(sessionId: string): SessionSeed | undefined;
  /** завести воркера (сессия с parentSessionId/agentOf) и отправить ему задачу первым ходом */
  startWorker(seed: SessionSeed, prompt: string): void;
  /** реплика в сессию; internal — не от человека (итог воркера родителю): в ленте свёрнута, в очередь не встаёт */
  send(sessionId: string, text: string, o: { internal?: boolean }): void;
  /** наблюдать кадры сессии (движка и состояния) — пока не отписались */
  watch(sessionId: string, fn: (draft: EventDraft) => void): () => void;
}

export interface DelegateDeps {
  host: DelegateHost;
  profiles?: DelegateProfiles;
  /** настройки сабагентов: аккаунт и режим по умолчанию; нет — «как у родителя», в памяти */
  prefs?: DelegatePrefsStore;
  /** git для worktree-изоляции воркеров (по умолчанию настоящий; тесты подменяют) */
  git?: GitRunner;
  /** ждать первый ход воркера в инструменте (итог — в tool_result); иначе — сразу «запущен», итог — сообщением (бета с v0.3.21) */
  waitFirstTurn?: boolean;
  waitMs?: number;
  watchMs?: number;
  /** версия MCP-сервера делегирования (в createSdkMcpServer) */
  version?: string;
  /** имена серверов (MCP) аккаунта в user scope — чтобы сказать, чего у воркера на другом аккаунте нет (ЭП-5: mcpService.names;
   *  undefined — аккаунт службы). Нет — предупреждать не о чем */
  mcpNamesOf?: (profile: string | undefined) => string[];
}

/** Ссылка на настройку, где включаются серверы аккаунтов (кликабельна в ленте старого окна: Markdown → perimeter://settings/env). */
export const SETTINGS_MCP_LINK = 'perimeter://settings/env';

/** Worktree воркера: своя копия рабочей папки на отдельной ветке — воркер может править файлы,
 *  не мешая родителю (его незакоммиченные правки в копию НЕ попадают — честная изоляция от HEAD).
 *  Не-git папка — null: воркер пойдёт read-only в общей папке. */
export interface WorktreeInfo { path: string; branch: string }

export async function makeWorktree(git: GitRunner, cwd: string, sid: string): Promise<WorktreeInfo | null> {
  try {
    const inside = await git(['rev-parse', '--is-inside-work-tree'], { timeoutMs: 10_000, cwd });
    if (inside.code !== 0 || inside.stdout.trim() !== 'true') return null;
    const top = (await git(['rev-parse', '--show-toplevel'], { timeoutMs: 10_000, cwd })).stdout.trim();
    if (top === '') return null;
    // каноническая форма: на Windows git печатает диск маленькой буквой (c:/…) и пути в короткой форме (RUNNER~1) —
    // дальше путь сравнивается с cwd сессии и показывается человеку
    let root = top;
    try { root = realpathSync.native(top); } catch { /* оставляем как есть */ }
    // и диск — заглавной: даже после realpath Git for Windows печатает c:/… маленькой буквой
    root = root.replace(/^[a-z]:/, (d) => d.toUpperCase());
    const short = sid.replace(/-/g, '').slice(0, 8);
    const branch = `perimeter/w-${short}`;
    const path = join(root, '.perimeter', 'wt', short);
    const add = await git(['worktree', 'add', '-b', branch, path, 'HEAD'], { timeoutMs: 60_000, cwd: root });
    if (add.code !== 0) {
      // путь/ветка заняты (respawn воркера) — переиспользуем существующий worktree
      const exists = await git(['rev-parse', '--is-inside-work-tree'], { timeoutMs: 10_000, cwd: path });
      return exists.code === 0 ? { path, branch } : null;
    }
    // служебную папку прячем от git-статуса родителя локально (.git/info/exclude — .gitignore проекта не трогаем).
    // git-path отдаёт путь относительно cwd запуска (корня репозитория), а не процесса — приписываем корень сами
    try {
      const raw = (await git(['rev-parse', '--git-path', 'info/exclude'], { timeoutMs: 10_000, cwd: root })).stdout.trim();
      const exclude = raw === '' ? '' : isAbsolute(raw) ? raw : join(root, raw);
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

/** Сводка правок воркера в его worktree (незакоммиченное): строка для tool_result или сообщения, или null. */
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

/** Аргументы инструмента (модель заполняет по описанию со списком аккаунтов). */
export const delegateArgsSchema = z.object({
  account: z.string().min(1).optional().describe('аккаунт-воркер; не указан — аккаунт этой сессии (или выбранный в настройках сабагентов)'),
  prompt: z.string().min(1).describe('задача воркеру: самодостаточная, с контекстом и что вернуть'),
  model: z.string().min(1).optional().describe('модель аккаунта-воркера; нет — модель по умолчанию аккаунта'),
  name: z.string().min(1).max(80).optional().describe('короткое имя воркера для списка сессий'),
});
export type DelegateArgs = z.infer<typeof delegateArgsSchema>;

/** Кто вызывает инструмент: id сессии-родителя (известен на фабрике — модель тут не источник). */
export interface DelegateCaller { callerId: string }

/** Как называют аккаунт в словах инструмента: displayName — name, или просто name. */
function whoOf(p: ProfileView | string): string {
  const v = typeof p === 'string' ? { name: p } : p;
  return v.displayName !== undefined && v.displayName !== v.name ? `${v.displayName} — ${v.name}` : v.name;
}

/** Аккаунт родителя словами: профиль — из реестра, нет — «аккаунт службы» (окружение процесса хоста). */
function accountLabel(deps: DelegateDeps, name: string | undefined): string {
  const v = name === undefined ? undefined : deps.profiles?.views().find((x) => x.name === name);
  return name === undefined ? 'аккаунт службы' : (whoOf(v ?? name));
}

/** Описание инструмента со списком доступных аккаунтов — модель видит, кому можно делегировать.
 *  Слаг обязателен: его же ждёт аргумент account (модель не должна гадать между displayName и именем). */
export function toolDescription(profiles?: DelegateProfiles): string {
  const list = (profiles?.views() ?? []).filter((p) => p.delegate !== false).map((p) => (p.model !== undefined ? `${whoOf(p)} (${p.model})` : whoOf(p)));
  const base = `ЕДИНСТВЕННЫЙ способ субагентов здесь: запустить сабагента-воркера. Аргумент account не обязателен: без него воркер идёт под аккаунтом этой сессии (или под тем, что выбран в настройках сабагентов) — с теми же серверами (MCP) и тем же режимом разрешений, что у тебя. Другой аккаунт — только когда просили или он выбран в настройках. воркер — отдельная сессия проекта, в git-репозитории получает свою копию-ветку (может править файлы, не мешая родителю; итог — текст и сводка правок), вне git — работает только на чтение. Используй для объёмной механики (обзоры, поиск, черновики, правки). Вызов возвращается сразу: продолжай свою работу, результат придёт в эту сессию отдельным сообщением, когда воркер закончит.`;
  return list.length > 0 ? `${base}\nАккаунты (аргумент account — короткое имя): ${list.join(', ')}.` : base;
}

/** Описание инструмента, когда инструмент ждёт ход (waitFirstTurn): слова про возврат другие. */
function waitDescription(profiles?: DelegateProfiles): string {
  const text = toolDescription(profiles);
  return text.replace(
    'Вызов возвращается сразу: продолжай свою работу, результат придёт в эту сессию отдельным сообщением, когда воркер закончит.',
    'Вызов ждёт первый ход воркера (до 30 минут) и возвращает его итог текстом и статистикой; дольше — «задача ещё идёт» (не ошибка: не перезапускай задачу), поздний итог придёт в эту сессию отдельным сообщением.',
  );
}

/** Разобрать, какой аккаунт имелся в виду: имя, displayName или их начало (без учёта регистра) —
 *  модель может написать «z.ai · GLM» вместо `zai`; не совпало — null. */
export function matchAccount(profiles: DelegateProfiles | undefined, account: string): string | null {
  const q = account.trim().toLowerCase();
  if (q === '') return null;
  const views = profiles?.views() ?? [];
  const cands = views.map((p) => p.name);
  // точное совпадение, потом префикс (пустые значения не считаются — иначе матчили бы всё)
  const by = (get: (n: string) => string) => cands.find((n) => get(n).toLowerCase() === q)
    ?? cands.find((n) => { const v = get(n).toLowerCase(); return v !== '' && (v.startsWith(q) || q.startsWith(v)); });
  const byName = by((n) => n);
  if (byName !== undefined) return byName;
  const byDisplay = by((n) => views.find((p) => p.name === n)?.displayName ?? '');
  return byDisplay ?? null;
}

/** Итог ожидания воркера. */
export type ChildOutcome =
  | { kind: 'done'; text: string; numTurns?: number }
  | { kind: 'failed'; reason: string }
  | { kind: 'timeout' }
  | { kind: 'aborted' };

/**
 * Ждать первый ход дочерней сессии: финальный текст (последний text-блок) и число ходов приходят кадрами движка;
 * dead/error воркера — неудача. Отписывается во всех ветках.
 */
export function waitChildResult(
  host: DelegateHost,
  childId: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ChildOutcome> {
  const timeoutMs = opts.timeoutMs ?? DELEGATE_WAIT_MS;
  return new Promise((resolve) => {
    let lastText: string | undefined;
    let settled = false;
    let unsub = (): void => undefined;
    const done = (r: ChildOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      unsub();
      resolve(r);
    };
    unsub = host.watch(childId, (draft: EventDraft) => {
      switch (draft.type) {
        case 'event:message.assistant':
          if (draft.block.type === 'text' && draft.block.text.trim() !== '') lastText = draft.block.text;
          return;
        case 'event:turn.result':
          done({ kind: 'done', text: lastText ?? '', ...(draft.numTurns !== undefined ? { numTurns: draft.numTurns } : {}) });
          return;
        case 'event:error':
          if (draft.code.startsWith('ENGINE')) done({ kind: 'failed', reason: `воркер упал: ${draft.message.slice(0, 200)}` });
          return;
        case 'event:session.state':
          if (draft.state === 'dead') done({ kind: 'failed', reason: 'воркер остановлен до завершения хода' });
          return;
        default:
          return;
      }
    });
    const timer = setTimeout(() => done({ kind: 'timeout' }), timeoutMs);
    (timer as { unref?: () => void }).unref?.(); // фон: не держим процесс хоста ради таймера
    const onAbort = () => done({ kind: 'aborted' });
    opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Проверки до создания воркера. profile — имя профиля воркера (аргумент понял как имя реестра); не указан —
 * настройка сабагентов, а та «как у родителя» (null) — профиль родителя (undefined — аккаунт службы).
 */
export function delegateValidate(
  deps: DelegateDeps,
  callerId: string,
  account?: string,
): { ok: true; profile: string | undefined } | { ok: false; error: string } {
  const caller = deps.host.seedOf(callerId);
  if (!caller) return { ok: false, error: 'DELEGATE_NO_CALLER: родительская сессия не найдена' };
  if (caller.parentSessionId !== undefined) {
    return { ok: false, error: 'DELEGATE_DEPTH: сабагент не может делегировать дальше (глубина 1)' };
  }
  if (deps.profiles ? !deps.profiles.delegateAllowed(caller.profile) : false) {
    return { ok: false, error: `DELEGATE_DISABLED: у аккаунта «${accountLabel(deps, caller.profile)}» делегирование выключено (запись delegate: false в data/profiles.json)` };
  }
  // явный аккаунт — как понял вызов; иначе — что выбрано в настройках; null и там — аккаунт родителя
  const want = account !== undefined && account.trim() !== '' ? account : deps.prefs?.get().account ?? undefined;
  if (want === undefined) return { ok: true, profile: caller.profile };
  const resolved = matchAccount(deps.profiles, want);
  if (resolved === null) {
    const list = (deps.profiles?.views() ?? []).map((p) => p.displayName ?? p.name).join(', ');
    const where = account !== undefined && account.trim() !== '' ? '' : ' (выбран в настройках сабагентов — поправьте: Настройки → Окружение → Субагенты)';
    return { ok: false, error: `UNKNOWN_PROFILE: аккаунта «${want}» нет${where}. Доступны: ${list}` };
  }
  return { ok: true, profile: resolved };
}

/** Итог воркера сообщением в родителя: «[воркер] результат + статистика (+ правки)». */
async function workerDoneText(
  deps: DelegateDeps,
  git: GitRunner,
  wt: WorktreeInfo | null,
  args: DelegateArgs,
  profile: string | undefined,
  childId: string,
  t0: number,
  outcome: ChildOutcome,
): Promise<string> {
  const secs = Math.max(1, Math.round((Date.now() - t0) / 1000));
  const who = accountLabel(deps, profile);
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
 * Запуск воркера. По умолчанию инструмент возвращается СРАЗУ — родитель не ждёт и продолжает ход (как фоновые
 * сабагенты Claude Code): итог приезжает родителю отдельным сообщением internal, когда воркер закончит; с воркером
 * можно говорить параллельно в его сессии (он в списке вложенной строкой). waitFirstTurn — срез 1 беты: инструмент
 * ждёт первый ход до waitMs и возвращает итог в tool_result (дольше — «задача ещё идёт»), поздний итог — сообщением.
 */
export async function delegateRun(
  deps: DelegateDeps,
  callerId: string,
  args: DelegateArgs,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const t0 = Date.now();
  const valid = delegateValidate(deps, callerId, args.account);
  if (!valid.ok) return { content: [{ type: 'text', text: valid.error }], isError: true };
  const profile = valid.profile; // имя, каким его поняли (модель могла написать displayName)
  const caller = deps.host.seedOf(callerId)!;
  const sameAccount = profile === caller.profile;

  const childId = randomUUID();
  // git-проект → воркеру свой worktree (может править, не мешая родителю); иначе read-only в общей папке
  const git = deps.git ?? realGit;
  const wt = caller.cwd !== undefined ? await makeWorktree(git, caller.cwd, childId) : null;
  // режим воркера в своей ветке — как у родителя (настройка сабагентов может задать другой); у родителя без
  // явного режима — не задаём: воркер получит тот же серверный дефолт. «Авто» у родителя — «Авто» у воркера.
  const inherit = deps.prefs?.get().mode ?? caller.permissionMode;
  const seed: SessionSeed = {
    id: childId,
    name: args.name ?? `сабагент · ${caller.name ?? caller.id.slice(0, 8)}`.slice(0, 120),
    // общая папка: 'default' — read-only держится на спросе: в «Авто» классификатор пропустил бы пишущие команды;
    // write-семейство и там отрежет обёртка read-only на фабрике
    ...(wt !== null
      ? { cwd: wt.path, ...(inherit !== undefined && inherit !== null ? { permissionMode: inherit } : {}), editable: true }
      : { ...(caller.cwd !== undefined ? { cwd: caller.cwd } : {}), permissionMode: 'default' }),
    ...(args.model !== undefined ? { model: args.model } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(caller.projectId !== undefined ? { projectId: caller.projectId } : {}),
    parentSessionId: callerId,
    agentOf: DELEGATE_TOOL,
  };
  deps.host.startWorker(seed, args.prompt);

  // фон: итог воркера — родителю сообщением (родитель занят — встанет в очередь хода). В waitFirstTurn итог первого
  // хода уже приехал в tool_result — тогда сообщения не будет; подписка на отправку — только когда tool_result уже не
  // сможет «обогнать» (иначе thenOutcome срабатывает раньше продолжения await и дублирует итог)
  const outcome$ = waitChildResult(deps.host, childId, { timeoutMs: deps.watchMs ?? DELEGATE_WATCH_MS });
  const deliverLater = (): void => {
    void outcome$.then(async (outcome) => {
      const text = await workerDoneText(deps, git, wt, args, profile, childId, t0, outcome);
      try { deps.host.send(callerId, text, { internal: true }); } catch { /* родитель ушёл — итог остаётся в ленте воркера */ }
    }).catch(() => undefined);
  };

  if (deps.waitFirstTurn === true) {
    const waitMs = deps.waitMs ?? DELEGATE_WAIT_MS;
    const first = await Promise.race([
      outcome$,
      new Promise<'timeout'>((r) => { const t = setTimeout(() => r('timeout'), waitMs); (t as { unref?: () => void }).unref?.(); }),
    ]);
    if (first !== 'timeout') {
      const text = await workerDoneText(deps, git, wt, args, profile, childId, t0, first);
      return { content: [{ type: 'text', text }], ...(first.kind === 'failed' ? { isError: true } : {}) };
    }
    deliverLater(); // поздний итог — сообщением
    return {
      content: [{ type: 'text', text: `Задача ещё идёт: воркер «${args.name ?? 'сабагент'}» работает дольше ${Math.round(waitMs / 60_000)} мин — не перезапускай задачу без нужды; итог придёт в эту сессию отдельным сообщением, следи за его лентой (сессия ${childId}).` }],
    };
  }
  deliverLater();

  const who = accountLabel(deps, profile);
  // другой аккаунт: чего у воркера нет из серверов родителя (MCP, user scope — ЭП-5) — сказать явно и со ссылкой на настройку
  const parentServers = !sameAccount && deps.mcpNamesOf ? deps.mcpNamesOf(caller.profile) : [];
  const missing = parentServers.filter((n) => !deps.mcpNamesOf!(profile).includes(n));
  const lack = missing.length > 0
    ? `У аккаунта ${who} нет серверов родителя: ${missing.join(', ')} — воркер работает без них. Скажи об этом человеку прямо в своём ответе и дай ссылку на настройку, где это включается: [Настройки → MCP, аккаунт «${who}»](${SETTINGS_MCP_LINK}). `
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

/** Инструмент делегирования как определение SDK (handler — то же, что увидит Claude Code; тесты зовут его напрямую). */
export function delegateTool(deps: DelegateDeps, caller: DelegateCaller) {
  return {
    name: DELEGATE_TOOL,
    description: deps.waitFirstTurn === true ? waitDescription(deps.profiles) : toolDescription(deps.profiles),
    inputSchema: delegateArgsSchema.shape,
    handler: async (args: unknown, _extra: unknown): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> =>
      delegateRun(deps, caller.callerId, delegateArgsSchema.parse(args)),
  };
}

/**
 * Конфиг встроенного MCP-сервера делегирования для options.mcpServers конкретной сессии-родителя.
 * Политика always_ask: каждый вызов идёт через canUseTool → карточка «Разрешить делегирование» в UI
 * (в «Авто» — через классификатор: sdk.ts · setMcpPermissionModeOverride).
 */
export function createDelegateServerConfig(deps: DelegateDeps, caller: DelegateCaller): McpServerConfig {
  const server = createSdkMcpServer({
    name: DELEGATE_SERVER,
    version: deps.version ?? 'v2',
    tools: [delegateTool(deps, caller)],
  });
  return { ...server, tools: [{ name: DELEGATE_TOOL, permission_policy: 'always_ask' as const }] };
}
